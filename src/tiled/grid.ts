import type { GeoReference } from '../geo/projection';

/**
 * Large regions, Stage 1 (docs/decisions/2026-12-20-large-regions-plan.md): the global grid. Web
 * Mercator z/x/y everywhere; the levels sit two zooms apart, L0 = z16 (the near tiles, about 360
 * to 410 m in Germany), L1 = z14 (the far and ground tiles, four by four L0 tiles), L2 = z12,
 * L3 = z10, L4 = z8. A shard is one z10 tile, split into its four z11 children when too dense.
 *
 * A place's local frame (geo/projection.ts) is Web Mercator scaled by cos(lat0) round its origin,
 * so a Mercator tile is a square there. The grid in a frame is laid on a lattice of 1/1024 m: the
 * L0 side is the true one rounded to it, and the lattice is anchored at the corner of the z16 tile
 * that holds the frame's origin. Every tile corner is then exact in Float64 and on the lattice
 * (the layers snap their positions to it, so a point on a seam is the same Float32 on both sides),
 * the same whatever part of the place a build covers; the grid drifts from true Mercator by under
 * 1/2048 m a tile from the anchor (under 0.1 m across a pilot area, under 1 m across Germany).
 */

/** The zoom of each level, L0 first. */
export const LEVEL_ZOOMS = [16, 14, 12, 10, 8] as const;
export type Level = 0 | 1 | 2 | 3 | 4;
export const zoomOf = (level: Level) => LEVEL_ZOOMS[level];
export const NEAR_ZOOM = 16;
/** The near content (the 3D near tiles and the near layers) is built and shipped in blocks of two
 * by two L0 tiles, z15 tiles: a z16 tile a request and its own draw calls made the page slow (frames
 * and settling slower than the 500 m tiles of the tiled test), a z15 block (721 to 784 m in
 * Germany) is near those 500 m tiles. The far and ground layers stay on L1 (z14), two by two blocks. */
export const BLOCK_ZOOM = 15;
export const SHARD_ZOOM = 10;
export const SPLIT_ZOOM = 11;
/** The lattice the grid and the layers' positions are on, steps a metre. */
export const LATTICE = 1024;

const EARTH_RADIUS_M = 6378137;
const WORLD_M = 2 * Math.PI * EARTH_RADIUS_M;
const DEG = Math.PI / 180;

const lattice = (v: number) => Math.round(v * LATTICE) / LATTICE;

export interface GlobalGrid {
  /** The L0 (z16) side in the frame, on the lattice. */
  tileM: number;
  /** The corner of z16 tile (0, 0) in the frame, on the lattice: tile (x, y) at zoom z starts at
   * `origin + (x, y) * sizeAt(z)`. Far from the place (millions of metres), but exact. */
  origin: { x: number; y: number };
}

/** The global grid in the frame of `geo`. */
export function globalGrid(geo: GeoReference): GlobalGrid {
  const mx0 = EARTH_RADIUS_M * geo.origin.lon * DEG;
  const my0 = EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (geo.origin.lat * DEG) / 2));
  const half = WORLD_M / 2;
  const step = WORLD_M / 2 ** NEAR_ZOOM;
  const tileM = lattice(step * geo.scale);
  // The anchor: the z16 tile holding the frame's origin.
  const ax = Math.floor((mx0 + half) / step);
  const ay = Math.floor((half - my0) / step);
  const exactX = (ax * step - half - mx0) * geo.scale;
  const exactY = (my0 - (half - ay * step)) * geo.scale;
  return { tileM, origin: { x: lattice(exactX) - ax * tileM, y: lattice(exactY) - ay * tileM } };
}

/** A tile's side at zoom `z` (z16 or coarser). */
export const sizeAt = (grid: GlobalGrid, z: number) => grid.tileM * 2 ** (NEAR_ZOOM - z);

/** Tile (x, y) at zoom `z`: its square in the frame. */
export function tileSquare(grid: GlobalGrid, z: number, x: number, y: number) {
  const size = sizeAt(grid, z);
  const minX = grid.origin.x + x * size,
    minY = grid.origin.y + y * size;
  return { minX, minY, maxX: grid.origin.x + (x + 1) * size, maxY: grid.origin.y + (y + 1) * size };
}

/** The tile at zoom `z` holding the frame's point (`px`, `py`). */
export function tileAt(grid: GlobalGrid, z: number, px: number, py: number) {
  const size = sizeAt(grid, z);
  return {
    x: Math.floor((px - grid.origin.x) / size),
    y: Math.floor((py - grid.origin.y) / size),
  };
}

/** The tiles at zoom `z` that meet a box: their index ranges, inclusive. */
export function tileRange(
  grid: GlobalGrid,
  z: number,
  box: { minX: number; minY: number; maxX: number; maxY: number },
) {
  const a = tileAt(grid, z, box.minX, box.minY),
    b = tileAt(grid, z, box.maxX, box.maxY);
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
}

export interface TileKey {
  z: number;
  x: number;
  y: number;
}

/** The ancestor of a tile at zoom `to` (coarser). */
export const parentAt = (t: TileKey, to: number): TileKey => ({
  z: to,
  x: Math.floor(t.x / 2 ** (t.z - to)),
  y: Math.floor(t.y / 2 ** (t.z - to)),
});

/** `z/x/y`. */
export const keyOf = (t: TileKey) => `${t.z}/${t.x}/${t.y}`;
export function parseKey(key: string): TileKey {
  const [z, x, y] = key.split('/').map(Number) as [number, number, number];
  if (![z, x, y].every(Number.isInteger)) throw new Error(`Not a tile key: ${key}`);
  return { z, x, y };
}

/** Whether tile `t` lies in tile `area` (the same tile, or one of its descendants). */
export function within(t: TileKey, area: TileKey) {
  if (t.z < area.z) return false;
  const p = parentAt(t, area.z);
  return p.x === area.x && p.y === area.y;
}

/**
 * The shards of a place: the z10 tiles its z16 range meets, each split into its four z11
 * children when `dense(shard)` says so, in key order (z10 row by row, a split one's children in
 * their place, row by row).
 */
export function shardsOf(
  range: { x0: number; y0: number; x1: number; y1: number },
  dense: (shard: TileKey) => boolean,
): TileKey[] {
  const a = parentAt({ z: NEAR_ZOOM, x: range.x0, y: range.y0 }, SHARD_ZOOM),
    b = parentAt({ z: NEAR_ZOOM, x: range.x1, y: range.y1 }, SHARD_ZOOM);
  const out: TileKey[] = [];
  for (let y = a.y; y <= b.y; y++)
    for (let x = a.x; x <= b.x; x++) {
      const shard = { z: SHARD_ZOOM, x, y };
      if (!dense(shard)) out.push(shard);
      else
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) out.push({ z: SPLIT_ZOOM, x: 2 * x + dx, y: 2 * y + dy });
    }
  return out;
}

/** The shard of `shards` that owns tile `t` (z16 or coarser down to the shard's zoom), or null. A
 * coarser tile than a split shard's (a z10 tile over four z11 shards) belongs to none: it is the
 * join's. */
export function shardOf(shards: readonly TileKey[], t: TileKey): TileKey | null {
  for (const s of shards) if (within(t, s)) return s;
  return null;
}
