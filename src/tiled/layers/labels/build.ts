import { cumulativeLengths } from '../../../geo/polyline';
import type { Vec2 } from '../../../geo/vec2';
import { labelCandidates, type PointCandidate, type StreetCandidate } from '../../../render/labels';
import {
  buildingPrisms,
  deckPrisms,
  pointAreas,
  textKinds,
  type Prism,
} from '../../../render3d/labels';
import { heightAt } from '../../../render3d/heights';
import type { LayerBuildContext, LayerBuilder } from '../types';
import {
  lineEntry,
  pointEntry,
  prismInstances,
  type LineEntry,
  type PlaceExtra,
  type PointEntry,
  type StreetExtra,
} from './format';

/**
 * Tiled region, phase D: the labels' builders (format.ts says what their tiles hold). The
 * candidates are the app's (`labelCandidates` on the compiled city and its drawn source); each
 * street line's corner heights as `Labels3D.prepare` takes them (the road surface's height where
 * a corner is a road's reference point, else the ground); the occluders as it makes them for its
 * focus (`buildingPrisms` on the context features, `deckPrisms`), each to the tile of its middle.
 */

interface Prepared {
  /** Per near tile key, its street lines' entries. */
  lines: Map<string, LineEntry[]>;
  buildings: Map<string, Prism[]>;
  decks: Map<string, Prism[]>;
  /** Per ground tile key, its point labels. */
  points: Map<string, PointEntry[]>;
}

const prepared = new WeakMap<LayerBuildContext, Prepared>();

/** The tiles of size `sizeM` from `origin` a box meets (`touch`) or whose middle lies in it. */
const tileOf = (origin: { x: number; y: number }, sizeM: number, x: number, y: number) =>
  [Math.floor((x - origin.x) / sizeM), Math.floor((y - origin.y) / sizeM)] as const;

function push<K, T>(map: Map<K, T[]>, key: K, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function prismMiddle(p: Prism) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const ring of p.rings)
    for (const q of ring) {
      if (q.x < minX) minX = q.x;
      if (q.x > maxX) maxX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.y > maxY) maxY = q.y;
    }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

/** The whole place's labels and occluders, cut by tile: once a place. */
export function prepareLabels(ctx: LayerBuildContext): Prepared {
  const cached = prepared.get(ctx);
  if (cached) return cached;
  const { compiled: city, source, heights, origin, tileM, farM } = ctx;
  // The candidates the app's 3D labels place as text (stations and stops are its icon chips).
  const candidates = textKinds(labelCandidates(city, source));
  // A street label sits on the road surface: decks and ramps at their height (Labels3D.prepare).
  const surface = new Map<Vec2, number>();
  for (const road of city.roads) {
    const lengths = cumulativeLengths(road.reference),
      profile = heights.roads[road.idx]!;
    road.reference.forEach((p, i) =>
      surface.set(
        p,
        heightAt(profile, Math.min(profile.lengthM, Math.max(0, lengths[i]! - road.stations[0]!))),
      ),
    );
  }
  const heightOf = (p: Vec2) => surface.get(p) ?? heights.terrain.groundAt(p.x, p.y);

  const byLine = new Map<readonly Vec2[], StreetCandidate[]>();
  const points: PointCandidate[] = [];
  for (const c of candidates)
    if (c.kind === 'street') push(byLine, c.line, c);
    else points.push(c);
  const lines = new Map<string, LineEntry[]>();
  let id = 0;
  for (const [line, list] of byLine) {
    const entry = lineEntry(id++, line, list, heightOf);
    // Every near tile a segment's box meets.
    const keys = new Set<string>();
    for (let k = 0; k + 1 < line.length; k++) {
      const a = line[k]!,
        b = line[k + 1]!;
      const [i0, j0] = tileOf(origin, tileM, Math.min(a.x, b.x), Math.min(a.y, b.y));
      const [i1, j1] = tileOf(origin, tileM, Math.max(a.x, b.x), Math.max(a.y, b.y));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) keys.add(`${i}_${j}`);
    }
    for (const key of keys) push(lines, key, entry);
  }

  const areas = pointAreas(city, source, points);
  const pointTiles = new Map<string, PointEntry[]>();
  for (const c of points) {
    const [c0, r0] = tileOf(origin, farM, c.pos.x, c.pos.y);
    push(pointTiles, `${c0}-${r0}`, pointEntry(c, areas.get(c)));
  }

  const cut = (prisms: readonly Prism[]) => {
    const out = new Map<string, Prism[]>();
    for (const p of prisms) {
      const m = prismMiddle(p);
      const [i, j] = tileOf(origin, tileM, m.x, m.y);
      push(out, `${i}_${j}`, p);
    }
    return out;
  };
  const result: Prepared = {
    lines,
    buildings: cut(buildingPrisms(source.context?.features ?? [], heights.terrain, city.walk)),
    decks: cut(deckPrisms(city, heights)),
    points: pointTiles,
  };
  prepared.set(ctx, result);
  return result;
}

export const streetLabels: LayerBuilder = {
  name: 'labels',
  grid: 'near',
  prepare(ctx) {
    prepareLabels(ctx);
  },
  tile(ctx, i, j) {
    const p = prepareLabels(ctx);
    const key = `${i}_${j}`;
    const lines = p.lines.get(key) ?? [];
    const buildings = p.buildings.get(key) ?? [],
      decks = p.decks.get(key) ?? [];
    if (!lines.length && !buildings.length && !decks.length) return null;
    const origin = { x: ctx.origin.x + i * ctx.tileM, z: ctx.origin.y + j * ctx.tileM };
    const extra: StreetExtra = { lines };
    return {
      instances: {
        ...prismInstances('b', buildings, origin),
        ...prismInstances('d', decks, origin),
      },
      extra,
    };
  },
};

export const placeLabels: LayerBuilder = {
  name: 'place-labels',
  grid: 'ground',
  prepare(ctx) {
    prepareLabels(ctx);
  },
  tile(ctx, c, r) {
    const points = prepareLabels(ctx).points.get(`${c}-${r}`);
    if (!points?.length) return null;
    const extra: PlaceExtra = { points };
    return { extra };
  },
};

/** Tiled region, phase D: the labels layers' builders (bench/tiles-build-layers.ts runs them). */
export const builders: LayerBuilder[] = [streetLabels, placeLabels];
