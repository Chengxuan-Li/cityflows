import { readFileSync } from 'node:fs';
import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import type { Vec2 } from '../../src/geo/vec2';
import { compile } from '../../src/network';
import { TILE_M } from '../../src/render/focus';
import { labelCandidates, type LabelCandidate, type Measure } from '../../src/render/labels';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import {
  Labels3D,
  Occluders,
  placeLabels3D,
  sampleLines,
  textKinds,
  type LabelLines,
  type Prism,
} from '../../src/render3d/labels';
import { finish } from '../../src/render3d/steps';
import { placeLabels, prepareLabels, streetLabels } from '../../src/tiled/layers/labels/build';
import {
  byRank,
  lineCandidates,
  pointCandidate,
  tilePrisms,
  type PlaceExtra,
  type StreetExtra,
} from '../../src/tiled/layers/labels/format';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import type { LayerBuildContext, LayerTile } from '../../src/tiled/layers/types';
import { limit } from '../timeouts';

// Tiled region, phase D (docs/decisions/2026-12-20-tiled-region.md): the labels' candidates and
// occluders by tile, on Lübeck's old town, placed by the app's 3D placement as the whole
// place's are.

function oldTownContext(): LayerBuildContext {
  const imported = importOsmCached(readFileSync('fixtures/osm/luebeck-altstadt.osm', 'utf8'), {
    importerVersion: 'test',
  });
  if (!imported.ok) throw new Error('Import failed');
  const result = compile(imported.city);
  if (!result.ok) throw new Error('Compile failed');
  const compiled = result.compiled,
    source = imported.city;
  const painted = paintedCity(compiled);
  const heights = cityHeights(painted, source);
  const { origin, cols, rows } = grid3d(compiled, source);
  return {
    place: 'luebeck-altstadt',
    compiled,
    source,
    painted,
    heights,
    origin,
    cols,
    rows,
    tileM: TILE_M,
    farM: 2000,
    palette: mapPalettes.light,
  };
}

/** Every tile of both layers, encoded and read back. */
const tiles = (() => {
  let cached: ReturnType<typeof build> | undefined;
  return () => (cached ??= build());
})();
function build() {
  const ctx = oldTownContext();
  const near: LayerTile[] = [],
    ground: LayerTile[] = [];
  for (const [builder, out, sizeM, sep] of [
    [streetLabels, near, TILE_M, '_'],
    [placeLabels, ground, 2000, '-'],
  ] as const) {
    const per = sizeM / TILE_M;
    for (let j = 0; j < Math.ceil(ctx.rows / per); j++)
      for (let i = 0; i < Math.ceil(ctx.cols / per); i++) {
        const content = builder.tile(ctx, i, j);
        if (!content) continue;
        const origin = { x: ctx.origin.x + i * sizeM, z: ctx.origin.y + j * sizeM };
        const encoded = encodeLayerTile(builder.name, `${i}${sep}${j}`, origin, content)!;
        out.push(decodeLayerTile(encoded.bytes));
      }
  }
  return { ctx, near, ground };
}

/** The tiles' candidates, lines, areas and occluders merged as the view merges them. */
function merged(near: LayerTile[], ground: LayerTile[]) {
  const seen = new Set<number>();
  const candidates: LabelCandidate[] = [];
  const lines: LabelLines = new Map();
  const areas = new Map<LabelCandidate, readonly Vec2[]>();
  const buildings: Prism[] = [],
    decks: Prism[] = [];
  for (const tile of near) {
    for (const entry of (tile.extra as StreetExtra).lines) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      const { candidates: list, heights } = lineCandidates(entry);
      candidates.push(...list);
      for (const [k, v] of sampleLines(list, (p) => heights.get(p) ?? 0)) lines.set(k, v);
    }
    buildings.push(...tilePrisms(tile, 'b'));
    decks.push(...tilePrisms(tile, 'd'));
  }
  for (const tile of ground)
    for (const entry of (tile.extra as PlaceExtra).points) {
      const { candidate, area } = pointCandidate(entry);
      candidates.push(candidate);
      if (area) areas.set(candidate, area);
    }
  candidates.sort(byRank);
  return { candidates, lines, areas, buildings, decks };
}

/** A fixed-width face: 7 px a glyph, 13 px high. */
const measure: Measure = (text) => {
  const glyphs = Array.from(text);
  return {
    glyphs,
    offsets: glyphs.map((_, i) => i * 7),
    widths: glyphs.map(() => 7),
    width: glyphs.length * 7,
    height: 13,
  };
};

function view(target: Vec2, distance: number, pitchDeg: number, bearingDeg: number) {
  const camera = new PerspectiveCamera(45, 1600 / 900, Math.max(0.2, distance / 10), 1e5);
  const a = (pitchDeg * Math.PI) / 180,
    b = (bearingDeg * Math.PI) / 180;
  camera.position.set(
    target.x + distance * Math.cos(a) * Math.sin(b),
    distance * Math.sin(a),
    target.y + distance * Math.cos(a) * Math.cos(b),
  );
  camera.lookAt(target.x, 0, target.y);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return { camera, width: 1600, height: 900 };
}

describe('tiled region, phase D: labels', () => {
  it(
    'TASK-D-labels-1 every candidate is in a tile once, its occluders by the middle',
    () => {
      const { ctx, near, ground } = tiles();
      // As 3D labels them: stations and stops are icon chips there, not text (782d0bed).
      const all = textKinds(labelCandidates(ctx.compiled, ctx.source));
      const { candidates, buildings } = merged(near, ground);
      expect(candidates.length).toBe(all.length);
      expect(candidates.map((c) => c.key)).toEqual(all.map((c) => c.key));
      expect(all.filter((c) => c.kind === 'street').length).toBeGreaterThan(100);
      // Places named by their kind or by aggregation carry no label since main's label layers
      // (475b357f): the old town keeps a few named places.
      expect(all.filter((c) => c.kind !== 'street').length).toBeGreaterThan(2);
      const prepared = prepareLabels(ctx);
      const whole = [...prepared.buildings.values()].flat();
      expect(buildings.length).toBe(whole.length);
      // From the tile's corner, Float32.
      for (let i = 0; i < 50; i++) {
        const a = whole[i]!.rings[0]![0]!;
        expect(
          buildings.some(
            (b) => Math.hypot(b.rings[0]![0]!.x - a.x, b.rings[0]![0]!.y - a.y) < 0.001,
          ),
        ).toBe(true);
      }
    },
    limit(240_000),
  );

  it(
    'TASK-D-labels-2 the tiles place the labels the app places for the whole place',
    () => {
      const { ctx, near, ground } = tiles();
      const app = finish(
        new Labels3D(new Promise(() => {})).prepare(ctx.compiled, ctx.source, ctx.heights),
      );
      const ours = merged(near, ground);
      const poses = [
        view({ x: -950, y: 35 }, 220, 35, 200),
        view({ x: -950, y: 35 }, 1300, 50, 30),
        view({ x: -700, y: 300 }, 600, 60, 120),
      ];
      let placed = 0;
      for (const v of poses) {
        const a = placeLabels3D(
          app.candidates,
          app.lines,
          app.pointHeight,
          v,
          measure,
          [app.buildings, app.decks],
          app.areas,
        );
        const b = placeLabels3D(
          ours.candidates,
          ours.lines,
          () => 0,
          v,
          measure,
          [new Occluders(ours.buildings), new Occluders(ours.decks)],
          ours.areas,
        );
        const keys = (list: typeof a) => list.map((l) => l.label.candidate.key);
        placed += a.length;
        // The same labels in the same places, but at most one a pose: the tiles' coordinates are
        // to the centimetre, and a label on a knife edge (a bridge's name level with its deck's
        // top, an area's spot on the edge of a roof) may go either way.
        const ka = new Set(keys(a)),
          kb = new Set(keys(b));
        const differ = [...ka].filter((k) => !kb.has(k)).length;
        expect(differ + [...kb].filter((k) => !ka.has(k)).length).toBeLessThanOrEqual(2);
        expect(differ).toBeLessThanOrEqual(1);
        // A street name on a knife edge may also take the next spot on its line: since main's
        // label sizing (475b357f) the junctions' ends to the centimetre move Beim Retteich 5.7 m in
        // the third pose (its exact ends, or any one of them rounded, keep the app's spot).
        const at = new Map(b.map((l) => [l.label.candidate.key, l.anchor]));
        let moved = 0;
        for (const l of a) {
          const o = at.get(l.label.candidate.key);
          if (!o || l.label.candidate.kind !== 'street') continue;
          if (Math.hypot(o.x - l.anchor.x, o.y - l.anchor.y) >= 0.1) moved++;
        }
        expect(moved).toBeLessThanOrEqual(1);
      }
      // Fewer since the generic place labels left (475b357f): the far pose places one or two.
      expect(placed).toBeGreaterThan(15);
    },
    limit(240_000),
  );
});
