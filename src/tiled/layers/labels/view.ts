import { Group, type Scene } from 'three';
import type { Vec2 } from '../../../geo/vec2';
import type { LabelCandidate } from '../../../render/labels';
import { nightDepth } from '../../../render/lighting';
import {
  Labels3D,
  loadLabelAtlas,
  Occluders,
  sampleLines,
  type LabelLines,
  type PreparedLabels,
  type Prism,
} from '../../../render3d/labels';
import type { LayerFrame, LayerTile, LayerView, LayerViewContext, LayerViewModule } from '../types';
import {
  byRank,
  lineCandidates,
  pointCandidate,
  tilePrisms,
  type PlaceExtra,
  type StreetExtra,
} from './format';
import { placeNameCandidates, placeNameNear } from '../../place-names';

/**
 * Tiled region, phase D: the labels drawn (build.ts makes their tiles; format.ts says what they
 * hold). One `Labels3D` (the app's: its placement when the camera settles, its glyph atlas and
 * its two instanced draws over the scene) for both layers, fed what `Labels3D.prepare` would
 * give it for a focus, from the tiles shown: their candidates in placement order, their street
 * lines sampled (`sampleLines`), their areas, and the occluders of the near tiles shown. The
 * set is made again when the tiles shown change (`apply`, keeping the labels placed until the
 * next placement, as the app's refocus does). Each tile's own part is decoded once. Large regions:
 * the region's place names (place-names.ts, one file for the release) are candidates too, placed
 * before every other label wherever the tiles are.
 *
 * The face is the style's (`looks[style].labels`: serif in the Model style), the inks the
 * palette's by day. TASK-583: toward the night inks (labels.ts `nightLabel`) as the light drawn goes
 * into night (`nightDepth`), so they ease with the light and follow the clock. A point label stands on the ground (the view's `ground`: 0 on a flat place); the set
 * is made again when the ground's heights change.
 */

interface TilePart {
  /** The empty object the host shows, hides and drops with the tile. */
  object: Group;
  /** Street lines by id, each with its candidates and samples. */
  lines: { id: number; candidates: LabelCandidate[]; samples: LabelLines }[];
  points: { candidate: LabelCandidate; area?: readonly Vec2[] }[];
  buildings: Prism[];
  decks: Prism[];
}

/** Everything placed round all of it: the labels kept across a change of tiles. */
const everywhere = {
  minX: -Infinity,
  minY: -Infinity,
  maxX: Infinity,
  maxY: Infinity,
  centre: { x: 0, y: 0 },
};

class LabelHub {
  readonly labels = new Labels3D(loadLabelAtlas(), { haloScreenPx: 1.25 });
  private readonly parts = new Set<TilePart>();
  /** The region's place names (place-names.ts), placed with the tiles' labels wherever they are. */
  private names: LabelCandidate[] = [];
  private shownKey = '';
  private lastNow = -1;
  /** The tiles' sets as last applied, for the page's stats. */
  stats = { tiles: 0, candidates: 0, names: 0, lines: 0, buildings: 0, decks: 0, applyMs: 0 };
  /** The last placement's time, ms. */
  private placeMs = 0;

  constructor(private readonly ctx: LayerViewContext) {
    this.labels.group.name = 'labels';
    // Over the finished frame, sharp (look.ts `overlay`); in the scene where the host has none.
    (ctx.overlay ?? ctx.scene).add(this.labels.group);
    this.labels.setColours(ctx.look.palette.label);
    void ctx.placeNames?.().then((names) => {
      // TASK-719: each sized by its kind's importance near the camera.
      this.names = placeNameCandidates(names).map((c, i) => ({
        ...c,
        ...placeNameNear(names[i]!.kind),
      }));
      this.shownKey = '';
    });
    // Test mode: what the labels hold and place, for the page's checks.
    if (import.meta.env.MODE === 'test')
      (window as unknown as { cityflowsTiledLabels?: () => unknown }).cityflowsTiledLabels =
        () => ({
          ...this.stats,
          placeMs: this.placeMs,
          counts: this.labels.counts,
        });
  }

  add(part: TilePart) {
    this.parts.add(part);
    part.object.addEventListener('removed', () => this.parts.delete(part));
  }

  /** Once a frame (whichever layer's view comes first). */
  frame(frame: LayerFrame) {
    if (frame.nowMs === this.lastNow) return;
    this.lastNow = frame.nowMs;
    const { look, camera, renderer } = this.ctx;
    this.labels.setColours(look.palette.label);
    this.labels.setNight(look.light ? nightDepth(look.light) : 0);
    const shown = [...this.parts].filter((p) => p.object.parent && p.object.visible);
    const key = `${shown.map((p) => p.object.id).join()}|${this.ctx.ground.version}`;
    if (key !== this.shownKey) {
      this.shownKey = key;
      this.apply(shown);
    }
    const canvas = renderer.domElement;
    this.labels.setInteracting(!!frame.held);
    const t0 = performance.now();
    const placed = this.labels.update(
      { camera, width: canvas.clientWidth, height: canvas.clientHeight },
      frame.nowMs,
      !!frame.placeLabels,
    );
    if (placed) this.placeMs = Math.round((performance.now() - t0) * 10) / 10;
  }

  private apply(shown: TilePart[]) {
    const t0 = performance.now();
    const seen = new Set<number>();
    const candidates: LabelCandidate[] = [...this.names];
    const lines: LabelLines = new Map();
    const areas = new Map<LabelCandidate, readonly Vec2[]>();
    const buildings: Prism[] = [],
      decks: Prism[] = [];
    for (const part of shown) {
      for (const line of part.lines) {
        if (seen.has(line.id)) continue;
        seen.add(line.id);
        candidates.push(...line.candidates);
        for (const [k, v] of line.samples) lines.set(k, v);
      }
      for (const { candidate, area } of part.points) {
        candidates.push(candidate);
        if (area) areas.set(candidate, area);
      }
      for (const p of part.buildings) buildings.push(p);
      for (const p of part.decks) decks.push(p);
    }
    candidates.sort(byRank);
    // What `Labels3D.prepare` returns for a focus; its city and source are what it would build
    // from, which nothing here does.
    const prepared = {
      city: undefined,
      source: undefined,
      focus: undefined,
      all: candidates,
      candidates,
      areas,
      pointHeight: (p: Vec2) => this.ctx.ground.at(p.x, p.y),
      lines,
      buildings: new Occluders(buildings),
      decks: new Occluders(decks),
    } as unknown as PreparedLabels;
    this.labels.apply(prepared, everywhere);
    this.stats = {
      tiles: shown.length,
      candidates: candidates.length,
      names: this.names.length,
      lines: seen.size,
      buildings: buildings.length,
      decks: decks.length,
      applyMs: Math.round((performance.now() - t0) * 10) / 10,
    };
  }

  dispose() {
    this.labels.group.removeFromParent();
    this.labels.destroy();
  }
}

const hubs = new WeakMap<Scene, { hub: LabelHub; users: number }>();

/** TASK-711: the labels drawn in `scene` (for the vehicle labels' overlap rule), if any. */
export const sceneLabels = (scene: Scene): Labels3D | undefined => hubs.get(scene)?.hub.labels;

function hubFor(ctx: LayerViewContext) {
  let entry = hubs.get(ctx.scene);
  if (!entry) hubs.set(ctx.scene, (entry = { hub: new LabelHub(ctx), users: 0 }));
  entry.users++;
  return entry;
}

function labelView(ctx: LayerViewContext, part: (tile: LayerTile) => Omit<TilePart, 'object'>) {
  const entry = hubFor(ctx);
  const view: LayerView = {
    objects(tile) {
      const object = new Group();
      object.name = `labels ${tile.layer} ${tile.key}`;
      entry.hub.add({ object, ...part(tile) });
      return [object];
    },
    frame: (frame) => entry.hub.frame(frame),
    dispose() {
      if (--entry.users === 0) {
        entry.hub.dispose();
        hubs.delete(ctx.scene);
      }
    },
  };
  return view;
}

export const streetLabelsView: LayerViewModule = {
  name: 'labels',
  grid: 'near',
  create: (ctx) =>
    labelView(ctx, (tile) => {
      const extra = tile.extra as StreetExtra | undefined;
      const lines = (extra?.lines ?? []).map((entry) => {
        const { candidates, heights } = lineCandidates(entry);
        return {
          id: entry.id,
          candidates,
          samples: sampleLines(candidates, (p) => heights.get(p) ?? 0),
        };
      });
      return {
        lines,
        points: [],
        buildings: tilePrisms(tile, 'b'),
        decks: tilePrisms(tile, 'd'),
      };
    }),
};

export const placeLabelsView: LayerViewModule = {
  name: 'place-labels',
  grid: 'ground',
  create: (ctx) =>
    labelView(ctx, (tile) => {
      const extra = tile.extra as PlaceExtra | undefined;
      return {
        lines: [],
        points: (extra?.points ?? []).map(pointCandidate),
        buildings: [],
        decks: [],
      };
    }),
};

/** Tiled region, phase D: the labels layers' views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [streetLabelsView, placeLabelsView];
