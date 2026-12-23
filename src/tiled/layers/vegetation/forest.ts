import { landCoverTypes, valueNoise, type Cover } from '../../../render/land-cover';
import { mix32 } from '../../../render/lighting';
import type { Tree } from '../../../render/vegetation';
import { groveDensity } from '../../../render3d/ground-cover';
import {
  GROVE_KINDS,
  GROVE_STEP,
  groveCell,
  growGrove,
  type GroveOrigin,
} from '../../../render3d/groves';

/**
 * Tiled region: the lighter trees' forests (layer `vegetation-lite`). Where an area's land cover
 * fills it with plants (render/land-cover.ts `Cover`: woods, scrub, parks, orchards, vineyards),
 * a tile carries no tree records but a raster of its square: each cell the area whose cover grows
 * there (none where the builder found the ground taken: a road, a building, water, a track bed,
 * another tree's crown, the area's edge), the areas' covers and the share of the plants each keeps.
 * `forestTrees` places the plants from it, the same in the builder (node) and the page:
 *
 * - a scattered or clustered cover's plants come from one pattern of points over the world, the
 *   cover's own (`patternOf`: points at least its spacing apart on a square that repeats, laid
 *   turned or mirrored by a hash of each square, so the repeat does not show), kept where the
 *   raster names the area and, for clusters, by the thickets' noise as the app keeps them;
 * - a cover in rows has its area's lattice along its axis, as the app's (`placeCover`), each plant
 *   missing, moved and kept by a hash of its place on the lattice;
 *
 * each plant's size and leaf drawn by a hash of its place as the app's `plantAt` draws them, and
 * thinned to the area's share (`keep`: the builder sets it so that a tile has as many plants as
 * the app's placement put in it).
 */

/** About the raster's cell, metres: a tile's side is `forestCells` cells. */
export const FOREST_CELL_M = 2;
export const forestCells = (tileM: number) => Math.max(1, Math.round(tileM / FOREST_CELL_M));

/** One of a tile's forests: its land cover's key (`landCoverTypes`), the share of its plants it
 * keeps (in 255ths), and for a cover in rows its lattice's axis and start (world metres along and
 * across the axis, render/vegetation.ts `placeCover`). */
export interface ForestArea {
  cover: string;
  keep: number;
  rows?: { angle: number; u0: number; v0: number };
}

/** A tile's forests: `cells` (n by n, row by row from the tile's corner, z then x) holds the
 * index in `areas` plus one of the area growing in each cell, 0 for none; with `layers` 2, two
 * such bytes (Uint16: the first area, and over it another of another cover, or 0). */
export interface Forest {
  n: number;
  cells: Uint8Array | Uint16Array;
  areas: ForestArea[];
  layers?: 2;
}

/** A pattern's points: a scattered cover's this many to its density (the share thins them to the
 * app's count), a clustered cover's this many over its density's share in thickets (0.43: the
 * mean of `clusterChance`). */
const SCATTER_MORE = 1.5,
  CLUSTER_MORE = 1.3 / 0.43;
/** A pattern holds about this many points. */
const PATTERN_POINTS = 1500;
const FOREST_SEED = 0x6a09e667;

/** A cluster cover's chance of a plant at (x, y): two octaves of noise, high in thickets
 * (render/vegetation.ts `placeCover`). */
function clusterChance(x: number, y: number, scaleM: number) {
  const n =
    0.65 * valueNoise(x / scaleM, y / scaleM) +
    0.35 * valueNoise(x / (scaleM * 0.37) + 5.2, y / (scaleM * 0.37) - 1.7);
  const t = Math.min(1, Math.max(0, (n - 0.38) / 0.3));
  return t * t * (3 - 2 * t);
}

/** The least distance between two plants of a cover (render/vegetation.ts `placeCover`). */
export function coverSpacing(cover: Cover) {
  if (cover.kind === 'rows') return Math.min(cover.rowM, cover.alongM) * 0.6;
  return cover.kind === 'scatter' ? Math.sqrt(cover.m2) * 0.7 : cover.spacingM;
}

export function forestCover(area: ForestArea): Cover {
  const cover = landCoverTypes[area.cover]?.cover;
  if (!cover) throw new Error(`forest: ${area.cover} has no cover`);
  return cover;
}

/** A 32-bit hash of a string (FNV-1a). */
function hashOf(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** A 32-bit hash of two integers under `salt`. */
const hash2 = (salt: number, i: number, j: number) => mix32((mix32((salt ^ i) >>> 0) ^ j) >>> 0);

/** A scattered or clustered cover's pattern: points (x, z pairs) on a square of side `sideM` that
 * repeats, each at least the cover's spacing from every other across the square's edges too
 * (random sequential addition by a seeded hash: the same in node and the browser), made once for
 * each spacing and density (the woods' kinds share one). */
interface Pattern {
  sideM: number;
  points: Float64Array;
}
const patterns = new Map<string, Pattern>();
function patternOf(cover: Exclude<Cover, { kind: 'rows' }>): Pattern {
  const spacing = coverSpacing(cover);
  // At most 92% of the density at which such points jam (0.696 / spacing²): about as dense as
  // random addition gets in sixty tries a point.
  const density = Math.min(
    (cover.kind === 'scatter' ? SCATTER_MORE : CLUSTER_MORE) / cover.m2,
    (0.92 * 0.696) / spacing ** 2,
  );
  const key = `${spacing}/${density}`;
  let pattern = patterns.get(key);
  if (pattern) return pattern;
  const side = Math.max(3, Math.round(Math.sqrt(PATTERN_POINTS / density) / spacing));
  const sideM = side * spacing;
  const want = Math.round(density * sideM * sideM);
  // A grid of cells the spacing a side, up to four points a cell (more cannot fit): a point's
  // neighbours within the spacing are in the 3 by 3 cells round its own.
  const grid = new Int32Array(side * side * 4).fill(-1);
  const points: number[] = [];
  let h = mix32(hashOf(key));
  const u = () => (h = mix32((h + 0x6d2b79f5) >>> 0)) / 4294967296;
  for (let attempt = 0; points.length / 2 < want && attempt < want * 60; attempt++) {
    const x = u() * sideM,
      z = u() * sideM;
    const cx = Math.min(side - 1, Math.floor(x / spacing)),
      cz = Math.min(side - 1, Math.floor(z / spacing));
    let free = true;
    for (let dz = -1; dz <= 1 && free; dz++)
      for (let dx = -1; dx <= 1 && free; dx++) {
        const at = (((cz + dz + side) % side) * side + ((cx + dx + side) % side)) * 4;
        for (let s = 0; s < 4; s++) {
          const k = grid[at + s]!;
          if (k < 0) break;
          let ex = Math.abs(points[k]! - x),
            ez = Math.abs(points[k + 1]! - z);
          ex = Math.min(ex, sideM - ex);
          ez = Math.min(ez, sideM - ez);
          if (ex * ex + ez * ez < spacing * spacing) {
            free = false;
            break;
          }
        }
      }
    if (!free) continue;
    const at = (cz * side + cx) * 4;
    let s = 0;
    while (grid[at + s]! >= 0) s++;
    grid[at + s] = points.length;
    points.push(x, z);
  }
  pattern = { sideM, points: Float64Array.from(points) };
  patterns.set(key, pattern);
  return pattern;
}

/**
 * The plants of a tile's forests (`origin` its corner, `tileM` its side), in the world, and the
 * index of each one's area. With `all`, every plant before the areas' shares thin them (the
 * builder counts them to set the shares).
 */
export function forestTrees(
  forest: Forest,
  origin: { x: number; z: number },
  tileM: number,
  all = false,
): { trees: Tree[]; areaOf: number[] } {
  const { n, cells, areas } = forest;
  const two = forest.layers === 2;
  const c = tileM / n;
  const trees: Tree[] = [],
    areaOf: number[] = [];
  // Each area's cells' bounds, in cells.
  const q0 = new Int32Array(areas.length).fill(n),
    r0 = new Int32Array(areas.length).fill(n),
    q1 = new Int32Array(areas.length).fill(-1),
    r1 = new Int32Array(areas.length).fill(-1);
  for (let r = 0; r < n; r++)
    for (let q = 0; q < n; q++) {
      const v = cells[r * n + q]!;
      for (const a of two ? [(v & 255) - 1, (v >> 8) - 1] : [v - 1]) {
        if (a < 0) continue;
        if (q < q0[a]!) q0[a] = q;
        if (q > q1[a]!) q1[a] = q;
        if (r < r0[a]!) r0[a] = r;
        if (r > r1[a]!) r1[a] = r;
      }
    }
  for (let k = 0; k < areas.length; k++) {
    if (q1[k]! < 0) continue;
    const area = areas[k]!;
    const own = k + 1;
    const cover = forestCover(area);
    const plant = cover.plant;
    const salt = (hashOf(area.cover) ^ FOREST_SEED) >>> 0;
    /** Whether the area's share keeps a plant whose place hashes to `h`. */
    const kept = (h: number) => all || mix32((h ^ 0x9e3779b9) >>> 0) >>> 24 < area.keep;
    /** Whether the area grows at local (x, z). */
    const grows = (x: number, z: number) => {
      if (!(x >= 0 && x < tileM && z >= 0 && z < tileM)) return false;
      const v = cells[Math.min(n - 1, Math.floor(z / c)) * n + Math.min(n - 1, Math.floor(x / c))]!;
      return two ? (v & 255) === own || v >> 8 === own : v === own;
    };
    /** A plant at local (x, z), its size and leaf by `h` (a hash of its place). */
    const add = (x: number, z: number, h: number) => {
      const g = mix32((h ^ 0x9e3779b9) >>> 0);
      trees.push({
        pos: { x: origin.x + x, y: origin.z + z },
        heightM: plant.heightM[0] + ((plant.heightM[1] - plant.heightM[0]) * (h >>> 16)) / 65536,
        crownM: plant.crownM[0] + ((plant.crownM[1] - plant.crownM[0]) * (h & 0xffff)) / 65536,
        leafType: (g & 0xffff) / 65536 < plant.needle ? 'needleleaved' : 'broadleaved',
        source: plant.source,
      });
      areaOf.push(k);
    };
    // Its cells' bounds, world metres.
    const x0 = origin.x + q0[k]! * c,
      x1 = origin.x + (q1[k]! + 1) * c,
      z0 = origin.z + r0[k]! * c,
      z1 = origin.z + (r1[k]! + 1) * c;
    if (cover.kind === 'rows') {
      // The area's lattice along its axis (as `placeCover` lays it), over its cells' bounds.
      const { angle, u0, v0 } = area.rows!;
      const ux = Math.cos(angle),
        uy = Math.sin(angle);
      let a0 = Infinity,
        a1 = -Infinity,
        b0 = Infinity,
        b1 = -Infinity;
      for (const [x, z] of [
        [x0, z0],
        [x1, z0],
        [x0, z1],
        [x1, z1],
      ] as const) {
        const a = x * ux + z * uy,
          b = -x * uy + z * ux;
        a0 = Math.min(a0, a - cover.jitterM);
        a1 = Math.max(a1, a + cover.jitterM);
        b0 = Math.min(b0, b - cover.jitterM);
        b1 = Math.max(b1, b + cover.jitterM);
      }
      for (let j = Math.ceil((b0 - v0 - cover.rowM / 2) / cover.rowM); ; j++) {
        const b = v0 + cover.rowM / 2 + j * cover.rowM;
        if (b > b1) break;
        for (let i = Math.ceil((a0 - u0 - cover.alongM / 2) / cover.alongM); ; i++) {
          const a = u0 + cover.alongM / 2 + i * cover.alongM;
          if (a > a1) break;
          const h = hash2(salt, i, j);
          if (!kept(h)) continue;
          const e = mix32((h ^ 0x85ebca6b) >>> 0);
          // Gaps: a plant missing now and then, a few in a run where the noise is low.
          if (e >>> 16 < cover.gaps * 65536) continue;
          const ja = (((e & 0xff) / 255) * 2 - 1) * cover.jitterM,
            jb = ((((e >>> 8) & 0xff) / 255) * 2 - 1) * cover.jitterM * 0.5;
          const x = ux * (a + ja) - uy * (b + jb) - origin.x,
            z = uy * (a + ja) + ux * (b + jb) - origin.z;
          if (!grows(x, z) || valueNoise(a / 23 + 11.3, b / 31 - 7.1) < cover.gaps * 0.8) continue;
          add(x, z, h);
        }
      }
      continue;
    }
    const { sideM, points } = patternOf(cover);
    const clusters = cover.kind === 'clusters' ? cover.scaleM : 0;
    for (let sz = Math.floor(z0 / sideM); sz * sideM < z1; sz++)
      for (let sx = Math.floor(x0 / sideM); sx * sideM < x1; sx++) {
        // Each square of the pattern turned or mirrored by a hash of it: one of eight ways.
        const square = hash2(salt, sx, sz);
        const swap = square & 1,
          flipX = square & 2,
          flipZ = square & 4;
        for (let p = 0; p < points.length; p += 2) {
          let x = points[swap ? p + 1 : p]!,
            z = points[swap ? p : p + 1]!;
          if (flipX) x = sideM - x;
          if (flipZ) z = sideM - z;
          const wx = sx * sideM + x,
            wz = sz * sideM + z;
          if (wx < x0 || wx >= x1 || wz < z0 || wz >= z1 || !grows(wx - origin.x, wz - origin.z))
            continue;
          const h = hash2(salt, Math.round(wx * 100), Math.round(wz * 100));
          if (!kept(h)) continue;
          if (
            clusters &&
            mix32((h ^ 0x85ebca6b) >>> 0) / 4294967296 >= clusterChance(wx, wz, clusters)
          )
            continue;
          add(wx - origin.x, wz - origin.z, h);
        }
      }
  }
  return { trees, areaOf };
}

/**
 * A tile's grove trees (the model city's groves, render3d/groves.ts) from its grove cells (layer
 * `vegetation-lite`): each cell of the groves' grid that holds one of the tile's (`c`: its x and
 * z in cells from the cell the tile's corner is in, Int16 pairs) and `f` (Uint16): its kind
 * (`GROVE_KINDS`, bits 0 and 1), whether its tree stands in the tile (bit 2), which of its tree's
 * three shrub draws found room (bits 3 to 5) and which of those stand in the tile (bits 6 to 8).
 * Grown as the groves grow them (`groveCell`, `growGrove`), the tree first, then its shrubs.
 */
export function groveTrees(
  c: ArrayLike<number>,
  f: ArrayLike<number>,
  origin: { x: number; z: number },
): Tree[] {
  const ox = Math.floor(origin.x / GROVE_STEP),
    oz = Math.floor(origin.z / GROVE_STEP);
  const trees: Tree[] = [];
  for (let e = 0; e < f.length; e++) {
    const flags = f[e]!;
    const { p, u } = groveCell((ox + c[e * 2]!) * GROVE_STEP, (oz + c[e * 2 + 1]!) * GROVE_STEP);
    // Its chance, drawn before it grows.
    u();
    const kind = GROVE_KINDS[flags & 3]!;
    let draw = 0;
    const grown = growGrove(
      kind,
      p,
      kind === 'yard' ? 0 : groveDensity(p.x, p.y),
      u,
      () => true,
      () => ((flags >> (3 + draw++)) & 1) === 1,
    )!;
    if (flags & 4) trees.push(grown.tree);
    // The shrubs that found room, by their draws.
    let k = 0;
    for (let i = 0; i < 3; i++)
      if ((flags >> (3 + i)) & 1) {
        const shrub = grown.shrubs[k++]!;
        if ((flags >> (6 + i)) & 1) trees.push(shrub);
      }
  }
  return trees;
}

/** The grove cells (`groveTrees`) of a tile's grove trees, by where each comes from. */
export function groveCellsOf(
  trees: readonly Tree[],
  origins: Map<Tree, GroveOrigin>,
  origin: { x: number; z: number },
) {
  const cells = new Map<string, { i: number; j: number; flags: number }>();
  const ox = Math.floor(origin.x / GROVE_STEP),
    oz = Math.floor(origin.z / GROVE_STEP);
  for (const t of trees) {
    const o = origins.get(t)!;
    const i = Math.round(o.gx / GROVE_STEP) - ox,
      j = Math.round(o.gy / GROVE_STEP) - oz;
    const key = `${i},${j}`;
    let cell = cells.get(key);
    if (!cell)
      cells.set(key, (cell = { i, j, flags: GROVE_KINDS.indexOf(o.kind) | (o.stood << 3) }));
    cell.flags |= o.draw ? 1 << (5 + o.draw) : 4;
  }
  const sorted = [...cells.values()].sort((a, b) => a.j - b.j || a.i - b.i);
  return {
    c: Int16Array.from(sorted.flatMap((s) => [s.i, s.j])),
    f: Uint16Array.from(sorted, (s) => s.flags),
  };
}
