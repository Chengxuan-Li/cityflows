/** How high the ground lies under the app's scene, behind `terrain=1`: the elevation tiles
 * (../tiles/elevation.ts) as the grids that the app's terrain is made of (render3d/terrain.ts). No DOM: it
 * runs in the workers.
 *
 * The plain town's tiles, the full piece and the land far off are made one by one, by several workers, and
 * must meet. So all of them read one ground: the plain town's, which is flat between the points of one
 * lattice over the whole world. The piece, whose own grid is finer, takes that ground at its edge. */
import type { City } from '../../schema/city';
import { ELEVATION, Elevation, type Heights } from '../tiles/elevation';
import type { Extent } from './open-water';
import { WATER_OVER } from './water-level';
import {
  EARTH_M,
  EXTENT,
  lonLatToUnit,
  tileFrame,
  unitToLonLat,
  WORLD,
  type Box,
  type TileId,
} from './streets/facts';

export type Grid = NonNullable<City['terrain']>;
/** Metres above the sea at a place in units (streets/facts.ts). */
export type HeightAt = (x: number, y: number) => number;

/** The zoom the town's ground is read at: a point every 6 m in central Europe, 10 m at the equator. */
const TOWN_Z = 13;
/** And the land far off, whose points lie a hundred metres and more apart. */
const FAR_Z = 10;
/** Cells of the lattice to a side of a tile of the plain town: 20 m each in central Europe. */
const CELLS = 80;
const STEP = EXTENT / CELLS;
/** So many more lie round a tile: a house or a street of it stands over its edge. */
const OVER = 4;

/** The ground of a box, from the tiles it lies on. */
export async function readGround(elevation: Elevation, box: Box, z: number): Promise<HeightAt> {
  const span = WORLD / 2 ** z;
  const point = span / ELEVATION.tileSize;
  const across = 2 ** z;
  const tiles = new Map<number, Heights>();
  const reads: Promise<unknown>[] = [];
  // One point further: between two points of different tiles the ground is asked for, too.
  for (let y = Math.floor(box.minY / span); y * span <= box.maxY + point; y++)
    for (let x = Math.floor(box.minX / span); x * span <= box.maxX + point; x++) {
      const tile = {
        z,
        x: ((x % across) + across) % across,
        y: Math.min(across - 1, Math.max(0, y)),
      };
      reads.push(
        elevation.heightsIn(tile).then((heights) => tiles.set(y * 2 * across + x, heights)),
      );
    }
  await Promise.all(reads);
  const pointAt = (px: number, py: number) => {
    const x = Math.floor(px / ELEVATION.tileSize),
      y = Math.floor(py / ELEVATION.tileSize);
    const { heights, side } = tiles.get(y * 2 * across + x)!;
    return heights[(py - y * ELEVATION.tileSize) * side + px - x * ELEVATION.tileSize]!;
  };
  return (x, y) => {
    const [px, py] = [x / point, y / point];
    const [x0, y0] = [Math.floor(px), Math.floor(py)];
    const [u, v] = [px - x0, py - y0];
    return (
      (pointAt(x0, y0) * (1 - u) + pointAt(x0 + 1, y0) * u) * (1 - v) +
      (pointAt(x0, y0 + 1) * (1 - u) + pointAt(x0 + 1, y0 + 1) * u) * v
    );
  };
}

const wider = ({ minX, minY, maxX, maxY }: Box, by: number): Box => ({
  ...{ minX: minX - by, minY: minY - by },
  ...{ maxX: maxX + by, maxY: maxY + by },
});
/** The ground is read so far past a box, units: round a tile, and round a piece, whose own cells reach
 * further the further from the equator it lies (`pieceLand`); and by what the water's level is found. */
const overOf = ({ minY, maxY }: Box) => {
  const { lat } = unitToLonLat(0, (minY + maxY) / 2);
  const unitM = (EARTH_M / WORLD) * Math.cos((lat * Math.PI) / 180);
  return WATER_OVER + Math.max((OVER + 1) * STEP, ((ROUND + 1) * CELL_M) / unitM + 2 * STEP);
};
export const readTown = (elevation: Elevation, box: Box) =>
  readGround(elevation, wider(box, overOf(box)), TOWN_Z);

/** Heights as a city's terrain has them: decimetres over a whole metre. */
function gridOf(
  { x, y }: { x: number; y: number },
  cellM: number,
  side: number,
  at: (col: number, row: number) => number,
): Grid {
  const heights = Float64Array.from({ length: side * side }, (_, i) =>
    at(i % side, Math.floor(i / side)),
  );
  const [low, high] = rangeOf(heights);
  const baseM = Math.floor((low + high) / 2);
  const bytes = new Uint8Array(2 * heights.length);
  const view = new DataView(bytes.buffer);
  heights.forEach((h, i) => view.setInt16(2 * i, Math.round((h - baseM) * 10), true));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return {
    source: 'Mapterhorn',
    ...{ originM: { x, y }, cellM, cols: side, rows: side, baseM, heights: btoa(binary) },
  };
}
export function rangeOf(heights: ArrayLike<number>): [low: number, high: number] {
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < heights.length; i++) {
    low = Math.min(low, heights[i]!);
    high = Math.max(high, heights[i]!);
  }
  return [low, high];
}

/** The ground of a tile of the plain town in its own frame. */
export function tileLand(tile: TileId, raw: HeightAt): Grid {
  const { sideM } = tileFrame(tile);
  const cellM = sideM / CELLS;
  const corner = -sideM / 2 - OVER * cellM;
  return gridOf({ x: corner, y: corner }, cellM, CELLS + 2 * OVER + 1, (col, row) =>
    raw(tile.x * EXTENT + (col - OVER) * STEP, tile.y * EXTENT + (row - OVER) * STEP),
  );
}

/** That ground at any place: flat between the points of the lattice, folded as the app folds a cell. */
export function townGround(raw: HeightAt): HeightAt {
  const point = (col: number, row: number) => Math.round(raw(col * STEP, row * STEP) * 10) / 10;
  return (x, y) => {
    const [col, row] = [Math.floor(x / STEP), Math.floor(y / STEP)];
    const [u, v] = [x / STEP - col, y / STEP - row];
    const [east, south] = [point(col + 1, row), point(col, row + 1)];
    const far = u + v > 1;
    const h = far ? point(col + 1, row + 1) : point(col, row);
    return far
      ? h + (south - h) * (1 - u) + (east - h) * (1 - v)
      : h + (east - h) * u + (south - h) * v;
  };
}

/** A cell of the piece's grid, about, metres: the app's own. */
const CELL_M = 10;
/** Cells round the piece, for what stands over its edge. */
const ROUND = 10;
/** From the edge so far in the piece's ground becomes the finer one, metres. */
export const EDGE_M = 40;

/** The ground of the full piece in its city's frame. Its edge lies on the grid's lines: they are whole
 * parts of a metre, so that this holds to the last digit. `around`: what the plain town's is made from. */
export function pieceLand(
  origin: { lon: number; lat: number },
  { min, max }: Extent,
  raw: HeightAt,
  around: HeightAt = raw,
): Grid {
  const whole = (n: number) => Math.round(n * 1024) / 1024;
  const cells = Math.round((max.x - min.x) / CELL_M);
  const cellM = whole((max.x - min.x) / cells);
  const [x, y] = [whole(min.x) - ROUND * cellM, whole(min.y) - ROUND * cellM];
  const [originX, originY] = lonLatToUnit(origin.lon, origin.lat);
  const unitM = (EARTH_M / WORLD) * Math.cos((origin.lat * Math.PI) / 180);
  const town = townGround(around);
  return gridOf({ x, y }, cellM, cells + 2 * ROUND + 1, (col, row) => {
    const at = [originX + (x + col * cellM) / unitM, originY + (y + row * cellM) / unitM] as const;
    const inside = Math.min(col - ROUND, row - ROUND, cells + ROUND - col, cells + ROUND - row);
    const t = Math.min(1, Math.max(0, (inside * cellM) / EDGE_M));
    const own = t && raw(...at);
    return t === 1 ? own : town(...at) * (1 - t) + own * t;
  });
}

/** The land round a town as far as it is seen: for each tile of the plain town's zoom its own cells, so
 * that it can be left out where the tile stands. */
export interface FarLand {
  /** Its first tile, the tiles to a side, and the cells to a side of one. */
  x: number;
  y: number;
  tiles: number;
  cells: number;
  /** Row by row, `tiles * cells + 1` to a side, metres above the sea. */
  heights: Float32Array;
  /** Its middle, and its side, metres there. */
  frame: { lon: number; lat: number };
  sideM: number;
}
const FAR_CELLS = 12;
export async function readFarLand(
  elevation: Elevation,
  { lon, lat, reachM }: { lon: number; lat: number; reachM: number },
): Promise<FarLand> {
  const [ux, uy] = lonLatToUnit(lon, lat);
  const tileM = (EARTH_M / 2 ** 14) * Math.cos((lat * Math.PI) / 180);
  const round = Math.ceil(reachM / tileM);
  const [x, y] = [Math.floor(ux / EXTENT) - round, Math.floor(uy / EXTENT) - round];
  const tiles = 2 * round + 1;
  const side = tiles * FAR_CELLS + 1;
  const step = EXTENT / FAR_CELLS;
  const [minX, minY, reach] = [x * EXTENT, y * EXTENT, tiles * EXTENT];
  const box = { minX, minY, maxX: minX + reach, maxY: minY + reach };
  const raw = await readGround(elevation, box, FAR_Z);
  const heights = Float32Array.from({ length: side * side }, (_, i) =>
    raw(x * EXTENT + (i % side) * step, y * EXTENT + Math.floor(i / side) * step),
  );
  const frame = unitToLonLat(minX + reach / 2, minY + reach / 2);
  const sideM = ((EARTH_M * reach) / WORLD) * Math.cos((frame.lat * Math.PI) / 180);
  return { x, y, tiles, cells: FAR_CELLS, heights, frame, sideM };
}
