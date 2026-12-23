import { landCoverTypes, valueNoise, type Cover } from '../../../render/land-cover';
import { mix32 } from '../../../render/lighting';
import type { Tree } from '../../../render/vegetation';

/**
 * Tiled region: the lighter trees' forests (layer `vegetation-lite`). Where an area's land cover
 * fills it with plants (render/land-cover.ts `Cover`: woods, scrub, parks, orchards, vineyards),
 * a tile carries no tree records but a raster of its square: each cell the area whose cover grows
 * there (none where the builder found the ground taken: a road, a building, water, a track bed, a
 * mapped tree's crown, the area's edge), the areas' covers and the share of the plants each keeps.
 * `forestTrees` places the plants from it, the same in the builder (node) and the page: candidates
 * on a lattice of the cover's spacing from the tile's corner, each drawn by a hash of the tile, the
 * area and the lattice cell, kept where the raster names its area and no plant kept before stands
 * within the spacing (in the lattice's order), each with its size and leaf drawn as the app's
 * `plantAt` draws them, then thinned to the area's share (`keep`), so a tile has as many as the
 * app's placement put in it.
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
 * index in `areas` plus one of the area growing in each cell, 0 for none. */
export interface Forest {
  n: number;
  cells: Uint8Array | Uint16Array;
  areas: ForestArea[];
}

/** A cluster cover's candidates: about this many more than its density asks for, before the
 * spacing and the share thin them (0.43: the mean of the clusters' keep chance, `clusterChance`). */
const CLUSTER_GAIN = 1.5 / 0.43;
/** Accepted plants are looked up in buckets of this side, metres. */
const BUCKET_M = 8;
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
  const c = tileM / n;
  const trees: Tree[] = [],
    areaOf: number[] = [];
  // Every candidate kept by the spacing (thinned or not), by bucket: local x, z.
  const nb = Math.ceil(tileM / BUCKET_M);
  const head = new Int32Array(nb * nb).fill(-1);
  const next: number[] = [],
    xs: number[] = [],
    zs: number[] = [];
  const near = (x: number, z: number, d: number) => {
    const b0 = Math.max(0, Math.floor((x - d) / BUCKET_M)),
      b1 = Math.min(nb - 1, Math.floor((x + d) / BUCKET_M));
    const r0 = Math.max(0, Math.floor((z - d) / BUCKET_M)),
      r1 = Math.min(nb - 1, Math.floor((z + d) / BUCKET_M));
    const d2 = d * d;
    for (let r = r0; r <= r1; r++)
      for (let b = b0; b <= b1; b++)
        for (let k = head[r * nb + b]!; k >= 0; k = next[k]!) {
          const dx = xs[k]! - x,
            dz = zs[k]! - z;
          if (dx * dx + dz * dz < d2) return true;
        }
    return false;
  };
  const accept = (x: number, z: number) => {
    const bucket = Math.floor(z / BUCKET_M) * nb + Math.floor(x / BUCKET_M);
    xs.push(x);
    zs.push(z);
    next.push(head[bucket]!);
    head[bucket] = xs.length - 1;
  };
  // Each area's cells' bounds, local metres.
  const bounds = areas.map(() => ({ x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity }));
  for (let r = 0; r < n; r++)
    for (let q = 0; q < n; q++) {
      const a = cells[r * n + q]!;
      if (!a) continue;
      const b = bounds[a - 1]!;
      b.x0 = Math.min(b.x0, q * c);
      b.x1 = Math.max(b.x1, (q + 1) * c);
      b.z0 = Math.min(b.z0, r * c);
      b.z1 = Math.max(b.z1, (r + 1) * c);
    }
  const tile = mix32(
    (Math.imul(Math.round(origin.x), 0x9e3779b1) ^
      Math.imul(Math.round(origin.z), 0x85ebca6b) ^
      FOREST_SEED) >>>
      0,
  );
  areas.forEach((area, k) => {
    const b = bounds[k]!;
    if (b.x0 > b.x1) return;
    const cover = forestCover(area);
    const plant = cover.plant;
    const spacing = coverSpacing(cover);
    const own = k + 1;
    const salt = mix32((tile ^ Math.imul(own, 0xc2b2ae35)) >>> 0);
    /** A candidate at local (x, z) from lattice cell (i, j): kept or not. */
    const consider = (x: number, z: number, u: () => number) => {
      if (!(x >= 0 && x < tileM && z >= 0 && z < tileM)) return;
      const q = Math.min(n - 1, Math.floor(x / c)),
        r = Math.min(n - 1, Math.floor(z / c));
      if (cells[r * n + q] !== own || near(x, z, spacing)) return;
      accept(x, z);
      const heightM = plant.heightM[0] + (plant.heightM[1] - plant.heightM[0]) * u();
      const crownM = plant.crownM[0] + (plant.crownM[1] - plant.crownM[0]) * u();
      const needle = u() < plant.needle;
      if (!all && u() * 255 >= area.keep) return;
      trees.push({
        pos: { x: origin.x + x, y: origin.z + z },
        heightM,
        crownM,
        leafType: needle ? 'needleleaved' : 'broadleaved',
        source: plant.source,
      });
      areaOf.push(k);
    };
    const sequence = (i: number, j: number) => {
      let h = mix32((mix32((salt ^ i) >>> 0) ^ j) >>> 0);
      return () => (h = mix32((h + 0x6d2b79f5) >>> 0)) / 4294967296;
    };
    if (cover.kind === 'rows') {
      // The area's lattice along its axis (as `placeCover` lays it), over the tile's part.
      const { angle, u0, v0 } = area.rows!;
      const ux = Math.cos(angle),
        uy = Math.sin(angle);
      const corners = [
        [b.x0, b.z0],
        [b.x1, b.z0],
        [b.x0, b.z1],
        [b.x1, b.z1],
      ].map(([x, z]) => {
        const wx = origin.x + x!,
          wz = origin.z + z!;
        return { a: wx * ux + wz * uy, b: -wx * uy + wz * ux };
      });
      const a0 = Math.min(...corners.map((p) => p.a)) - cover.jitterM,
        a1 = Math.max(...corners.map((p) => p.a)) + cover.jitterM,
        bMin = Math.min(...corners.map((p) => p.b)) - cover.jitterM,
        bMax = Math.max(...corners.map((p) => p.b)) + cover.jitterM;
      const j0 = Math.ceil((bMin - v0 - cover.rowM / 2) / cover.rowM),
        j1 = Math.floor((bMax - v0 - cover.rowM / 2) / cover.rowM);
      const i0 = Math.ceil((a0 - u0 - cover.alongM / 2) / cover.alongM),
        i1 = Math.floor((a1 - u0 - cover.alongM / 2) / cover.alongM);
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const a = u0 + cover.alongM / 2 + i * cover.alongM,
            bb = v0 + cover.rowM / 2 + j * cover.rowM;
          const u = sequence(i, j);
          // Gaps: a plant missing now and then, a few in a run where the noise is low.
          if (u() < cover.gaps) continue;
          const ja = (u() * 2 - 1) * cover.jitterM,
            jb = (u() * 2 - 1) * cover.jitterM * 0.5;
          if (valueNoise(a / 23 + 11.3, bb / 31 - 7.1) < cover.gaps * 0.8) continue;
          const wx = ux * (a + ja) - uy * (bb + jb),
            wz = uy * (a + ja) + ux * (bb + jb);
          consider(wx - origin.x, wz - origin.z, u);
        }
      return;
    }
    const chance =
      cover.kind === 'clusters' ? Math.min(1, (CLUSTER_GAIN * spacing ** 2) / cover.m2) : 1;
    for (let j = Math.floor(b.z0 / spacing); j * spacing < b.z1; j++)
      for (let i = Math.floor(b.x0 / spacing); i * spacing < b.x1; i++) {
        const u = sequence(i, j);
        const x = (i + u()) * spacing,
          z = (j + u()) * spacing;
        const keep =
          cover.kind === 'clusters'
            ? chance * clusterChance(origin.x + x, origin.z + z, cover.scaleM)
            : chance;
        if (u() >= keep) continue;
        consider(x, z, u);
      }
  });
  return { trees, areaOf };
}
