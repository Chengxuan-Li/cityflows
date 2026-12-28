import type { GeoReference, LonLat } from '../geo/projection';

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
 *
 * The grid's arithmetic does not depend on the frame: a frame (`Frame`, at the end) gives the grid
 * in its own coordinates. A place's local frame (`localFrame`) is the one above; the world frame
 * (`worldFrame`) counts integer units, 4,096 a z14 tile, from the world's north-west corner.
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

/**
 * The frame a release's tiles are in (docs/decisions/2026-12-28-shared-basis.md, "The frame"):
 * the grid in the frame's coordinates, how a tile stores its positions and where they go in a
 * view's scene. Two kinds:
 * - `local-mercator`: a place's local frame (geo/projection.ts), metres, on the 1/1024 m lattice;
 *   a tile stores its positions from its corner in frame metres, snapped to the lattice, so a
 *   point on a seam is the same Float32 on both sides. One frame a place; its scene is the frame.
 * - `world-units`: integer units, 4,096 a z14 tile and 2^26 round the world, from the world's
 *   north-west corner (Web Mercator, y south). Every corner down to z26 is an integer. A tile
 *   stores its positions in metres of its own frame (Web Mercator scaled by the cosine of the
 *   latitude at its middle, from its middle), and is placed into a session's scene by a translate
 *   and a scale.
 */
export type FrameId =
  | { kind: 'local-mercator'; origin: LonLat; scale: number; lattice: number }
  | { kind: 'world-units'; extent: number; zoom: number };

/** A view's scene, metres, x east and y south (the 3D view's z): frame coordinates `p` are at
 * `(p - origin) * mPerUnit` (`toScene`). */
export interface Scene {
  origin: { x: number; y: number };
  mPerUnit: number;
}

/** Where a tile's stored positions go in a scene: `(x + stored.x * scale, y + stored.y * scale)`. */
export interface Placement {
  x: number;
  y: number;
  scale: number;
}

export interface Frame {
  readonly id: FrameId;
  /** The grid in the frame's coordinates (`tileSquare`, `tileAt`, `tileRange`, `sizeAt`). */
  readonly grid: GlobalGrid;
  /** The snap step of stored positions, frame units: positions on it meet exactly at a seam. */
  readonly quantum: number;
  /** Whether a tile's positions are stored from its corner (min x, min y) or its middle. */
  readonly from: 'corner' | 'middle';
  fromLonLat(p: LonLat): { x: number; y: number };
  toLonLat(p: { x: number; y: number }): LonLat;
  /** Stored units (of tile `t`'s positions) a frame unit. */
  storedPerUnit(t: TileKey): number;
  /** A session's scene round `at`. */
  scene(at: LonLat): Scene;
  /** Where tile `t`'s stored positions go in `scene`. */
  place(t: TileKey, scene: Scene): Placement;
}

const mercatorY = (lat: number) =>
  EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2));

/** Frame coordinates `p` in `scene`. */
export const toScene = (scene: Scene, p: { x: number; y: number }) => ({
  x: (p.x - scene.origin.x) * scene.mPerUnit,
  y: (p.y - scene.origin.y) * scene.mPerUnit,
});

function placer(
  grid: GlobalGrid,
  from: Frame['from'],
  storedPerUnit: (t: TileKey) => number,
): Frame['place'] {
  return (t, scene) => {
    const s = tileSquare(grid, t.z, t.x, t.y);
    const anchor =
      from === 'corner'
        ? { x: s.minX, y: s.minY }
        : { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
    return { ...toScene(scene, anchor), scale: scene.mPerUnit / storedPerUnit(t) };
  };
}

/** A place's local frame: `geo`'s (geo/projection.ts, whose arithmetic it repeats), its grid
 * `globalGrid(geo)`. Its scene round the frame's origin is the frame itself. */
export function localFrame(geo: GeoReference): Frame {
  const grid = globalGrid(geo);
  const storedPerUnit = () => 1;
  const y0 = mercatorY(geo.origin.lat);
  const fromLonLat = (p: LonLat) => ({
    x: EARTH_RADIUS_M * (p.lon - geo.origin.lon) * DEG * geo.scale,
    y: (y0 - mercatorY(p.lat)) * geo.scale,
  });
  return {
    id: { kind: 'local-mercator', origin: geo.origin, scale: geo.scale, lattice: LATTICE },
    grid,
    quantum: 1 / LATTICE,
    from: 'corner',
    fromLonLat,
    toLonLat(p) {
      const my = y0 - p.y / geo.scale;
      return {
        lon: geo.origin.lon + p.x / (EARTH_RADIUS_M * geo.scale * DEG),
        lat: (2 * Math.atan(Math.exp(my / EARTH_RADIUS_M)) - Math.PI / 2) / DEG,
      };
    },
    storedPerUnit,
    scene: (at) => ({ origin: fromLonLat(at), mPerUnit: 1 }),
    place: placer(grid, 'corner', storedPerUnit),
  };
}

/** The world frame's units a z14 tile, and round the world. */
export const WORLD_EXTENT = 4096;
export const WORLD_UNITS = WORLD_EXTENT * 2 ** 14;
/** Metres (Web Mercator, at the equator) a world unit. */
const M_PER_UNIT = WORLD_M / WORLD_UNITS;

const unitToLonLat = (p: { x: number; y: number }): LonLat => ({
  lon: (p.x / WORLD_UNITS) * 360 - 180,
  lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * p.y) / WORLD_UNITS))) * 180) / Math.PI,
});

/** The world frame: integer units (the globe's, dev/globe/overture.ts). A tile's own frame is
 * scaled by the cosine of the latitude at its middle; a session's scene round `at` by the cosine
 * at `at` (the globe's tiles.ts `enter`, `toScene` and a tile's group). Its arithmetic is the
 * globe's, written the same way, so the two agree to the bit. */
export function worldFrame(): Frame {
  const grid: GlobalGrid = { tileM: WORLD_EXTENT / 4, origin: { x: 0, y: 0 } };
  const storedPerUnit = (t: TileKey) => {
    const s = sizeAt(grid, t.z);
    const { lat } = unitToLonLat({ x: (t.x + 0.5) * s, y: (t.y + 0.5) * s });
    return M_PER_UNIT * Math.cos((lat * Math.PI) / 180);
  };
  const fromLonLat = (p: LonLat) => {
    const s = Math.sin((p.lat * Math.PI) / 180);
    return {
      x: ((p.lon + 180) / 360) * WORLD_UNITS,
      y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD_UNITS,
    };
  };
  return {
    id: { kind: 'world-units', extent: WORLD_EXTENT, zoom: 14 },
    grid,
    quantum: 1,
    from: 'middle',
    fromLonLat,
    toLonLat: unitToLonLat,
    storedPerUnit,
    scene: (at) => ({
      origin: fromLonLat(at),
      mPerUnit: M_PER_UNIT * Math.cos((at.lat * Math.PI) / 180),
    }),
    place: placer(grid, 'middle', storedPerUnit),
  };
}

/** The frame an id names (a release's or a pack's); throws for a frame this code does not know. */
export function frameOf(id: FrameId): Frame {
  if (id.kind === 'local-mercator' && id.lattice === LATTICE)
    return localFrame({ origin: id.origin, scale: id.scale });
  if (id.kind === 'world-units' && id.extent === WORLD_EXTENT && id.zoom === 14)
    return worldFrame();
  throw new Error(`A frame this page does not know: ${JSON.stringify(id)}`);
}
