import type { GeoReference } from '../src/geo/projection';
import type { Credit } from '../src/importers/terrain-sources';
import { TILE_M } from '../src/render/focus';
import {
  globalGrid,
  keyOf,
  BLOCK_ZOOM,
  NEAR_ZOOM,
  parseKey,
  SPLIT_ZOOM,
  shardsOf,
  sizeAt,
  tileRange,
  tileSquare,
  type TileKey,
} from '../src/tiled/grid';
import type { Key, Option } from './tiles-pool';

// Large regions, Stage 1: which tiles a build makes. On a place's own grid (the tiled test's: 500 m
// and 2 km tiles from the 2 km multiple below the place's lowest x and y) or on the global grid by
// shard (src/tiled/grid.ts).

/** What a build knows of a place before opening it (kept in the cache by its input). */
export interface PlaceInfo {
  /** The lowest and highest x and y of its road surfaces, nodes and context features. */
  box: { minX: number; minY: number; maxX: number; maxY: number };
  geo: GeoReference;
  /** Its things (roads, nodes, context features) by the z10 tile of their middle, `x/y`. */
  density: Record<string, number>;
  terrain: boolean;
  /** The notices its data ask for (OSM, each terrain model); absent in infos cached before them. */
  credits?: Credit[];
}

/** A z10 shard with more things than this splits into its four z11 children (`--split-over`).
 * The pilot measures Frankfurt's centre against it. */
export const SPLIT_OVER = 1_500_000;

const FAR_M = 2000;
type GridKind = 'near' | 'far' | 'ground' | 'coarse';

const near = (
  box: { minX: number; minY: number; maxX: number; maxY: number },
  at: { x: number; y: number } | null,
  radius: number,
) =>
  !at ||
  Math.hypot(
    Math.max(box.minX - at.x, 0, at.x - box.maxX),
    Math.max(box.minY - at.y, 0, at.y - box.maxY),
  ) <= radius;

/** The tiles of a place's own grid of `kind`, row by row (keys `<i>_<j>` near, `<c>-<r>` else). */
export function placeKeys(
  box: PlaceInfo['box'],
  kind: GridKind,
  at: { x: number; y: number } | null,
  radius: number,
): Key[] {
  const origin = {
    x: Math.floor(box.minX / FAR_M) * FAR_M,
    y: Math.floor(box.minY / FAR_M) * FAR_M,
  };
  const cols = Math.floor((box.maxX - origin.x) / TILE_M) + 1,
    rows = Math.floor((box.maxY - origin.y) / TILE_M) + 1;
  const tileM = kind === 'near' ? TILE_M : FAR_M;
  const per = tileM / TILE_M;
  const sep = kind === 'near' ? '_' : '-';
  const keys: Key[] = [];
  for (let j = 0; j < Math.ceil(rows / per); j++)
    for (let i = 0; i < Math.ceil(cols / per); i++) {
      const x0 = origin.x + i * tileM,
        y0 = origin.y + j * tileM;
      if (near({ minX: x0, minY: y0, maxX: x0 + tileM, maxY: y0 + tileM }, at, radius))
        keys.push({ i, j, key: `${i}${sep}${j}` });
    }
  return keys;
}

/** The global grid of a place, its z16 range and its shards, and those the build asks for
 * (`--shards z/x/y,...`, all by default). A z11 shard asked for splits its z10 parent whatever
 * the place's density: a shard import (one unit of a region, its square and a margin) is built
 * as the unit the region's import split it into. */
export function globalPlan(info: PlaceInfo, option: Option) {
  const grid = globalGrid(info.geo);
  const range = tileRange(grid, NEAR_ZOOM, info.box);
  const over = Number(option('split-over') ?? SPLIT_OVER);
  const asked = option('shards')?.split(',');
  const split = new Set(
    (asked ?? [])
      .map(parseKey)
      .filter((t) => t.z === SPLIT_ZOOM)
      .map((t) => `${t.x >> 1}/${t.y >> 1}`),
  );
  const shards = shardsOf(
    range,
    (s) => split.has(`${s.x}/${s.y}`) || (info.density[`${s.x}/${s.y}`] ?? 0) > over,
  );
  const chosen = asked ? shards.filter((s) => asked.includes(keyOf(s))) : shards;
  if (asked)
    for (const a of asked)
      if (!shards.some((s) => keyOf(s) === a)) {
        const t = parseKey(a);
        throw new Error(`No shard ${keyOf(t)} in this place (${shards.map(keyOf).join(' ')})`);
      }
  return { grid, range, shards, chosen };
}
export type GlobalPlan = ReturnType<typeof globalPlan>;

/** The zoom of a grid kind's tiles: near in blocks of L0 (z15, grid.ts `BLOCK_ZOOM`), far and
 * ground on L1 (z14), the coarse stand-ins' first level on L2 (z12; coarse.ts). */
export const zoomOfGrid = (kind: GridKind) =>
  kind === 'near' ? BLOCK_ZOOM : kind === 'coarse' ? 12 : 14;

/** The tiles of `kind` in `shard` that meet the place's range, row by row, keyed by their global x
 * and y at their zoom (`<x>_<y>` near, `<x>-<y>` else). */
export function shardKeys(
  plan: GlobalPlan,
  shard: TileKey,
  kind: GridKind,
  at: { x: number; y: number } | null,
  radius: number,
): Key[] {
  const z = zoomOfGrid(kind);
  const down = 2 ** (NEAR_ZOOM - z),
    per = 2 ** (z - shard.z);
  const x0 = Math.max(Math.floor(plan.range.x0 / down), shard.x * per),
    x1 = Math.min(Math.floor(plan.range.x1 / down), shard.x * per + per - 1),
    y0 = Math.max(Math.floor(plan.range.y0 / down), shard.y * per),
    y1 = Math.min(Math.floor(plan.range.y1 / down), shard.y * per + per - 1);
  const sep = kind === 'near' ? '_' : '-';
  const keys: Key[] = [];
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++)
      if (near(tileSquare(plan.grid, z, x, y), at, radius))
        keys.push({ i: x, j: y, key: `${x}${sep}${y}` });
  return keys;
}

/** A shard's square in the frame. */
export const shardSquare = (plan: GlobalPlan, shard: TileKey) =>
  tileSquare(plan.grid, shard.z, shard.x, shard.y);

export { sizeAt };
