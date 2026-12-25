import { mix32 } from '../../../render/lighting';
import type { Tree } from '../../../render/vegetation';
import { groundByte, type Packed } from '../vegetation/pack';
import { QUARTER, type Clump } from './pack';

/**
 * Large regions: the far tier's tree clumps (pack.ts), from the trees the near tier draws. The
 * near trees beyond 1.2 km are each a flattened sphere (render3d/vegetation.ts `buildVegetation`'s
 * blobs), so a wood there is a speckle of them; a far tile draws, in place of its some 50,000
 * trees, a few thousand larger such spheres, each standing for the trees round one point of a
 * jittered lattice `CLUMP_M` apart (the trees nearest it):
 *
 * - its middle is their crowns' middle (weighted by crown area), and its outline the ellipse their
 *   spread gives (the axes of their crowns' second moments: a row of street trees becomes a long
 *   clump along the street, a wood's cell a round one), shrunk to the ground their blobs hide
 *   where they stand apart (a few trees in a park cover less than their spread);
 * - its top their mean height (a little toward the tallest), its depth the near blobs' share of
 *   it, its ground their ground;
 * - its colour (in the view) their mix of conifers and broadleaves.
 *
 * Plants under `MIN_HEIGHT_M` and clumps whose crowns cover under `MIN_AREA_M2` (a shrub or two)
 * are left out.
 */

/** The lattice's step, metres: some 4 px a clump at the far tier's nearest. */
export const CLUMP_M = 28;
const MIN_AREA_M2 = 10;
/** Plants lower than this (vineyards' vines, heath, low scrub) are left out: their near blobs are
 * under a pixel at the far tier's nearest, the ground's pattern shows them there. */
const MIN_HEIGHT_M = 2.5;
/** The ground a near tree's blob hides seen from the side, over its crown's area (a blob is about
 * as tall as wide: seen at 45° it hides some two and a half times its area; the floor between
 * near blobs shows dark, so a clump hides a little more). */
const HIDES = 5;
/** The near blobs' depth: from 0.36 of a tree's height to its top (render3d/vegetation.ts). */
const DEPTH = 0.64;

/** Accumulated over a lattice point's trees, weighted by crown area. */
interface Sums {
  w: number;
  n: number;
  x: number;
  z: number;
  xx: number;
  zz: number;
  xz: number;
  h: number;
  top: number;
  g: number;
  needle: number;
  crown: number;
}

/**
 * The clumps of a far tile (corner `origin`, side `sizeM`) from its trees and the ground under
 * each over the terrain (`groundOver(i)`, metres), in a fixed order (by lattice point).
 */
export function clumpsOf(
  trees: readonly Tree[],
  groundOver: (i: number) => number,
  origin: { x: number; z: number },
  sizeM: number,
): Clump[] {
  const n = Math.max(1, Math.round(sizeM / CLUMP_M));
  const c = sizeM / n;
  // Each lattice point's jitter, by a hash of its place in the world (the same in every build).
  const salt = mix32((Math.round(origin.x) * 73856093) ^ (Math.round(origin.z) * 19349663));
  const seeds = new Float64Array(n * n * 2);
  for (let r = 0; r < n; r++)
    for (let q = 0; q < n; q++) {
      const h = mix32((salt ^ Math.imul(r * n + q + 1, 0x9e3779b1)) >>> 0);
      const k = (r * n + q) * 2;
      seeds[k] = (q + 0.5 + 0.7 * ((h & 0xffff) / 65535 - 0.5)) * c;
      seeds[k + 1] = (r + 0.5 + 0.7 * ((h >>> 16) / 65535 - 0.5)) * c;
    }
  const sums: (Sums | undefined)[] = new Array(n * n);
  trees.forEach((tree, i) => {
    if (tree.heightM < MIN_HEIGHT_M) return;
    const x = tree.pos.x - origin.x,
      z = tree.pos.y - origin.z;
    const q0 = Math.min(n - 1, Math.max(0, Math.floor(x / c))),
      r0 = Math.min(n - 1, Math.max(0, Math.floor(z / c)));
    // The nearest lattice point: in its cell or a neighbour's (each is jittered within its cell).
    let best = -1,
      bestD = Infinity;
    for (let r = Math.max(0, r0 - 1); r <= Math.min(n - 1, r0 + 1); r++)
      for (let q = Math.max(0, q0 - 1); q <= Math.min(n - 1, q0 + 1); q++) {
        const k = r * n + q;
        const d = (seeds[k * 2]! - x) ** 2 + (seeds[k * 2 + 1]! - z) ** 2;
        if (d < bestD) [best, bestD] = [k, d];
      }
    const w = Math.PI * (tree.crownM / 2) ** 2;
    const s = (sums[best] ??= {
      w: 0,
      n: 0,
      x: 0,
      z: 0,
      xx: 0,
      zz: 0,
      xz: 0,
      h: 0,
      top: 0,
      g: 0,
      needle: 0,
      crown: 0,
    });
    s.w += w;
    s.n++;
    s.x += w * x;
    s.z += w * z;
    s.xx += w * x * x;
    s.zz += w * z * z;
    s.xz += w * x * z;
    s.h += w * tree.heightM;
    s.top = Math.max(s.top, tree.heightM);
    s.g += w * groundOver(i);
    if (tree.leafType === 'needleleaved') s.needle += w;
    s.crown += tree.crownM / 2;
  });
  const out: Clump[] = [];
  for (const s of sums) {
    if (!s || s.w < MIN_AREA_M2) continue;
    const mx = s.x / s.w,
      mz = s.z / s.w;
    // The spread's second moments, and their axes.
    const vxx = Math.max(0, s.xx / s.w - mx * mx),
      vzz = Math.max(0, s.zz / s.w - mz * mz),
      vxz = s.xz / s.w - mx * mz;
    const mean = (vxx + vzz) / 2,
      dev = Math.sqrt(((vxx - vzz) / 2) ** 2 + vxz * vxz);
    const l1 = mean + dev,
      l2 = Math.max(0, mean - dev);
    const turn = 0.5 * Math.atan2(2 * vxz, vxx - vzz);
    // A uniform spread over a length L has a variance of L² / 12: its half length is √(3 var).
    const crown = s.crown / s.n;
    let a = Math.sqrt(3 * l1) + crown,
      b = Math.sqrt(3 * l2) + crown;
    // Shrunk to the ground their crowns hide where they stand apart, never under one crown.
    const shrink = Math.min(1, Math.sqrt((HIDES * s.w) / (Math.PI * a * b)));
    a = Math.max(crown, a * shrink);
    b = Math.max(Math.min(crown, a), b * shrink);
    const height = s.h / s.w;
    const top = height + 0.25 * (s.top - height);
    out.push({
      x: origin.x + mx,
      z: origin.z + mz,
      ground: s.g / s.w,
      a,
      b,
      turn,
      top,
      depth: top * DEPTH,
      needle: s.needle / s.w,
    });
  }
  return out;
}

const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v)));

/** Clumps (positions in the world) as their tile stores them (pack.ts). */
export function packClumps(
  clumps: readonly Clump[],
  origin: { x: number; z: number },
  sizeM: number,
): Packed {
  const n = clumps.length;
  const q = new Uint16Array(n * 2),
    g = new Int8Array(n),
    s = new Uint8Array(n * 2),
    t = new Uint8Array(n),
    h = new Uint8Array(n * 2),
    k = new Uint8Array(n);
  const step = sizeM / 65535;
  clumps.forEach((c, i) => {
    q[i * 2] = Math.min(65535, Math.max(0, Math.round((c.x - origin.x) / step)));
    q[i * 2 + 1] = Math.min(65535, Math.max(0, Math.round((c.z - origin.z) / step)));
    g[i] = groundByte(c.ground, 0);
    s[i * 2] = Math.max(1, byte(c.a / QUARTER));
    s[i * 2 + 1] = Math.max(1, byte(c.b / QUARTER));
    t[i] = ((Math.round((c.turn / Math.PI) * 256) % 256) + 256) % 256;
    h[i * 2] = Math.max(1, byte(c.top / QUARTER));
    h[i * 2 + 1] = Math.max(1, byte(c.depth / QUARTER));
    k[i] = byte(c.needle * 255);
  });
  return {
    q: { array: q, itemSize: 2 },
    g: { array: g, itemSize: 1 },
    s: { array: s, itemSize: 2 },
    t: { array: t, itemSize: 1 },
    h: { array: h, itemSize: 2 },
    n: { array: k, itemSize: 1 },
  };
}
