import {
  Color,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import type { Box } from '../../../render/focus';
import {
  growth,
  hash2,
  TUFT_BUDGET,
  tuftGeometry,
  tuftStep,
  valueNoise,
} from '../../../render3d/ground-cover';
import { SEASON, ZONE } from './look';

/**
 * Tiled region, phase D: the model city's grass tufts by tile. `groundCoverSteps` lays them on a
 * jittered grid over the lawns and meadows (a point a cell, its jitter a hash of the cell), kept
 * where the clearance lets them stand; their size, colour and turn are hashes of where they stand.
 * So a tile carries only which cells of its square hold a tuft, and which of those are a
 * meadow's (bit masks, a few kB), and the page makes the tufts it draws from them as the app does:
 * round the target, the nearest first, at most the app's budget.
 */

/** The tuft grid's cell (ground-cover.ts `tuftStep`). */
export const TUFT_STEP = tuftStep(growth[ZONE].amount);

/** The scene's ground cover round the target (scene.ts `updateGroundCover`): within 450 m, at
 * most `TUFT_BUDGET` tufts, built again once the target has moved 200 m. */
export const COVER_M = 450;
export { TUFT_BUDGET };
export const COVER_MOVE_M = 200;

/** The cells of a tile's square: the first column and row and their counts. */
export interface TuftGrid {
  k0: number;
  m0: number;
  w: number;
  h: number;
}

export function tuftGrid(own: Box): TuftGrid {
  const k0 = Math.floor(own.minX / TUFT_STEP),
    m0 = Math.floor(own.minY / TUFT_STEP);
  return {
    k0,
    m0,
    w: Math.floor(own.maxX / TUFT_STEP) - k0 + 1,
    h: Math.floor(own.maxY / TUFT_STEP) - m0 + 1,
  };
}

/** Where the tuft of cell (k, m) stands (ground-cover.ts's jitter). */
export function tuftAt(k: number, m: number) {
  const gx = k * TUFT_STEP,
    gy = m * TUFT_STEP;
  return {
    x: gx + hash2(gx, gy) * TUFT_STEP,
    y: gy + hash2(gy + 7, gx - 3) * TUFT_STEP,
  };
}

/** The masks of the tufts `tufts` holds (as `groundCoverSteps` made them) in the square `own`:
 * a bit a cell, row by row, and a bit for a meadow's (its tufts a third larger). */
export function packTufts(tufts: InstancedMesh, own: Box) {
  const grid = tuftGrid(own);
  const cells = grid.w * grid.h;
  const bits = new Uint8Array(Math.ceil(cells / 8)),
    meadow = new Uint8Array(bits.length);
  const m = tufts.instanceMatrix.array;
  let count = 0;
  for (let i = 0; i < tufts.count; i++) {
    const x = m[i * 16 + 12]!,
      z = m[i * 16 + 14]!;
    if (x < own.minX || x >= own.maxX || z < own.minY || z >= own.maxY) continue;
    // The cell whose jittered point it is (float32 places it within a millimetre or so).
    let found: { k: number; m: number } | undefined;
    const k = Math.floor(x / TUFT_STEP),
      n = Math.floor(z / TUFT_STEP);
    for (let dk = -1; dk <= 1 && !found; dk++)
      for (let dm = -1; dm <= 1 && !found; dm++) {
        const p = tuftAt(k + dk, n + dm);
        if (Math.abs(p.x - x) < 0.01 && Math.abs(p.y - z) < 0.01) found = { k: k + dk, m: n + dm };
      }
    if (!found) continue;
    const ck = found.k - grid.k0,
      cm = found.m - grid.m0;
    if (ck < 0 || cm < 0 || ck >= grid.w || cm >= grid.h) continue;
    const cell = cm * grid.w + ck;
    bits[cell >> 3]! |= 1 << (cell & 7);
    // Its scale is (0.75 + 0.25 meadow) (0.85 + 0.3 r): a meadow's from 0.85, a lawn's to 0.8625.
    const s = Math.hypot(m[i * 16]!, m[i * 16 + 2]!);
    const p = tuftAt(found.k, found.m);
    const r = hash2(p.x * 3.7, p.y * 1.9);
    const isMeadow = s > 0.8625 || (s >= 0.85 && s / (0.85 + 0.3 * r) > 0.875);
    if (isMeadow) meadow[cell >> 3]! |= 1 << (cell & 7);
    count++;
  }
  return { grid, bits, meadow, count };
}

/** A tile's tufts as the page holds them. */
export interface TileTufts {
  grid: TuftGrid;
  bits: ArrayLike<number>;
  meadow: ArrayLike<number>;
}

/** The zone's tuft green (ground-cover.ts): turned a little to straw in a dry climate or season. */
const green = (() => {
  const { tuft } = growth[ZONE];
  const dryness =
    ZONE === 'arid' ? 0.6 : ZONE === 'mediterranean' && SEASON === 'summer' ? 0.5 : 0.15;
  return new Color(tuft[0]).lerp(new Color(tuft[1]), dryness);
})();

/** The tufts of `tiles` within `COVER_M` of `centre`, the nearest `TUFT_BUDGET`: per tile, its
 * cells (by index in the tile's list), nearest first. */
export function* nearestTufts(
  tiles: readonly TileTufts[],
  centre: { x: number; y: number },
): Generator<unknown, number[][], unknown> {
  const found: { tile: number; cell: number; d: number }[] = [];
  for (let t = 0; t < tiles.length; t++) {
    const { grid, bits } = tiles[t]!;
    for (let cm = 0; cm < grid.h; cm++) {
      const y = (grid.m0 + cm) * TUFT_STEP;
      if (Math.abs(y - centre.y) > COVER_M + TUFT_STEP) continue;
      for (let ck = 0; ck < grid.w; ck++) {
        const cell = cm * grid.w + ck;
        if (!(bits[cell >> 3]! & (1 << (cell & 7)))) continue;
        const p = tuftAt(grid.k0 + ck, grid.m0 + cm);
        const d = Math.hypot(p.x - centre.x, p.y - centre.y);
        if (d <= COVER_M) found.push({ tile: t, cell, d });
      }
      yield;
    }
  }
  found.sort((a, b) => a.d - b.d);
  yield;
  const out: number[][] = tiles.map(() => []);
  for (let i = 0; i < found.length && i < TUFT_BUDGET; i++)
    out[found[i]!.tile]!.push(found[i]!.cell);
  return out;
}

let prototype: ReturnType<typeof tuftGeometry> | undefined;

/** The tufts of a tile's `cells` (ground-cover.ts: their size, colour and turn by where they
 * stand), in `material`, on the ground (`groundAt`; flat at 0 without). */
export function tuftMesh(
  tile: TileTufts,
  cells: readonly number[],
  material: Material,
  groundAt?: (x: number, z: number) => number,
) {
  prototype ??= tuftGeometry();
  const mesh = new InstancedMesh(prototype, material, cells.length);
  const matrix = new Matrix4(),
    turn = new Quaternion(),
    up = new Vector3(0, 1, 0),
    scale = new Vector3(),
    at = new Vector3(),
    colour = new Color();
  cells.forEach((cell, i) => {
    const ck = cell % tile.grid.w,
      cm = (cell - ck) / tile.grid.w;
    const p = tuftAt(tile.grid.k0 + ck, tile.grid.m0 + cm);
    const meadow = tile.meadow[cell >> 3]! & (1 << (cell & 7)) ? 1 : 0;
    const r = hash2(p.x * 3.7, p.y * 1.9);
    at.set(p.x, groundAt ? groundAt(p.x, p.y) : 0, p.y);
    turn.setFromAxisAngle(up, hash2(at.x, at.z + 1.3) * Math.PI * 2);
    mesh.setMatrixAt(
      i,
      matrix.compose(at, turn, scale.setScalar((0.75 + 0.25 * meadow) * (0.85 + 0.3 * r))),
    );
    mesh.setColorAt(i, colour.copy(green).multiplyScalar(0.94 + 0.12 * r));
  });
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.name = 'tufts';
  return mesh;
}

/**
 * TASK-580: the wildflowers among a tile's tufts `cells` (the release, built in winter, has none):
 * the ground cover's patches (ground-cover.ts: where its noise is over 0.62, a tenth of a lawn's
 * points and a third of a meadow's), one flower a tuft cell kept, so as many to the square metre as
 * the ground cover's four a point. Its instance colour is (its patch's colour index, the share of
 * the season's bloom it needs, 0), read by season.ts `seasonalBlooms`; null for none.
 */
export function bloomMesh(
  tile: TileTufts,
  cells: readonly number[],
  geometry: BufferGeometry,
  material: Material,
  groundAt?: (x: number, z: number) => number,
): InstancedMesh | null {
  const kept: { x: number; y: number; r: number }[] = [];
  for (const cell of cells) {
    const ck = cell % tile.grid.w,
      cm = (cell - ck) / tile.grid.w;
    const p = tuftAt(tile.grid.k0 + ck, tile.grid.m0 + cm);
    const meadow = tile.meadow[cell >> 3]! & (1 << (cell & 7)) ? 1 : 0;
    const h = hash2(p.x * 1.7 + 11.3, p.y * 0.9 - 4.1);
    if (h >= (0.1 + 0.25 * meadow) * TUFT_STEP * TUFT_STEP) continue;
    if (valueNoise(p.x / 13 + 4, p.y / 13) <= 0.62) continue;
    kept.push({ ...p, r: h });
  }
  if (!kept.length) return null;
  const mesh = new InstancedMesh(geometry, material, kept.length);
  const matrix = new Matrix4(),
    turn = new Quaternion(),
    scale = new Vector3(),
    at = new Vector3(),
    colour = new Color();
  kept.forEach((p, i) => {
    // Off the tuft's own point, so the flower stands beside it.
    const x = p.x + (hash2(p.x, p.y + 2.1) - 0.5) * 0.8,
      z = p.y + (hash2(p.y - 1.7, p.x) - 0.5) * 0.8;
    at.set(x, groundAt ? groundAt(x, z) : 0, z);
    mesh.setMatrixAt(i, matrix.compose(at, turn, scale.setScalar(0.6 + 0.5 * hash2(z, x))));
    mesh.setColorAt(i, colour.setRGB(valueNoise(x / 9, z / 9), hash2(x * 2.3, z * 0.7 + 9), 0));
  });
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.name = 'wildflowers';
  return mesh;
}
