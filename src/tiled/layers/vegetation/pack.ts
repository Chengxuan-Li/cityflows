import {
  Color,
  InstancedBufferAttribute,
  InstancedMesh,
  type BufferGeometry,
  type Material,
} from 'three';
import type { Tree } from '../../../render/vegetation';
import type { TiledArray } from '../../format';
import { TREE_SOURCES } from './look';

/**
 * Tiled region, phase D: the vegetation tiles' instance layouts, shared by the builder (node) and
 * the view (the page).
 *
 * - Trees (`trees`, `groves`): one record a tree, as the app places it (render/vegetation.ts
 *   `Tree`), so the page builds them with the app's own `buildVegetation` and `crownTwins`: `p`
 *   x, ground, z from the tile's corner (Float32), `d` height and crown (Float32), `k` its source's
 *   index times two, plus one for a conifer (Uint8).
 * - Placed things (shrubs, flower beds, tufts, blooms): what the app's builder made, one
 *   instance each, turned about the vertical alone: `q` x and z from the tile's corner in
 *   65,535ths of the tile (Uint16, 7.6 mm), `y` its height (Float32),
 *   `t` the turn in 256ths of a circle (Uint8), `s` the scale in millimetres (Uint16; one value
 *   when uniform, else x, y, z), `c` the colour as sRGB bytes.
 */

export type Packed = Record<string, { array: TiledArray; itemSize: number }>;
interface Origin {
  x: number;
  z: number;
}

export function packTrees(
  trees: readonly Tree[],
  groundAt: (x: number, z: number) => number,
  origin: Origin,
): Packed {
  const p = new Float32Array(trees.length * 3),
    d = new Float32Array(trees.length * 2),
    k = new Uint8Array(trees.length);
  trees.forEach((tree, i) => {
    p[i * 3] = tree.pos.x - origin.x;
    p[i * 3 + 1] = groundAt(tree.pos.x, tree.pos.y);
    p[i * 3 + 2] = tree.pos.y - origin.z;
    d[i * 2] = tree.heightM;
    d[i * 2 + 1] = tree.crownM;
    k[i] = TREE_SOURCES.indexOf(tree.source) * 2 + (tree.leafType === 'needleleaved' ? 1 : 0);
  });
  return {
    p: { array: p, itemSize: 3 },
    d: { array: d, itemSize: 2 },
    k: { array: k, itemSize: 1 },
  };
}

/** The trees of a tile's set, and where each stands on the ground (by its position object). */
export function unpackTrees(set: Packed, origin: Origin) {
  const p = set.p!.array,
    d = set.d!.array,
    k = set.k!.array;
  const trees: Tree[] = [];
  const ground = new Map<object, number>();
  for (let i = 0; i < k.length; i++) {
    const pos = { x: origin.x + p[i * 3]!, y: origin.z + p[i * 3 + 2]! };
    trees.push({
      pos,
      heightM: d[i * 2]!,
      crownM: d[i * 2 + 1]!,
      leafType: k[i]! & 1 ? 'needleleaved' : 'broadleaved',
      source: TREE_SOURCES[k[i]! >> 1] ?? 'osm',
    });
    ground.set(pos, p[i * 3 + 1]!);
  }
  return { trees, groundAt: (q: { x: number; y: number }) => ground.get(q) ?? 0 };
}

const TURN = 256 / (Math.PI * 2);
/** A placed thing's x or z from the tile's corner (a tile keeps those in its square): up to
 * 1,024 m (a release's near blocks are 721 to 784 m), in steps of 1.6 cm. */
const QUANTUM = 1024 / 65535;
const quantise = (v: number) => Math.min(65535, Math.max(0, Math.round(v / QUANTUM)));
const colour = new Color();

/** The instances of `meshes` (all of one prototype) that `keep` keeps (by world x and z), packed;
 * null when none. Each instance's matrix is a turn about y and a scale (as the app makes them). */
export function packPlaced(
  meshes: readonly InstancedMesh[],
  origin: Origin,
  keep: (x: number, z: number) => boolean,
): Packed | null {
  const kept: { m: ArrayLike<number>; at: number; c: number }[] = [];
  for (const mesh of meshes) {
    const m = mesh.instanceMatrix.array;
    for (let i = 0; i < mesh.count; i++) {
      if (!keep(m[i * 16 + 12]!, m[i * 16 + 14]!)) continue;
      if (mesh.instanceColor) mesh.getColorAt(i, colour);
      else colour.setRGB(1, 1, 1);
      kept.push({ m, at: i * 16, c: colour.getHex() });
    }
  }
  if (!kept.length) return null;
  const n = kept.length;
  const scales = kept.map(({ m, at }) => [
    Math.hypot(m[at]!, m[at + 2]!),
    m[at + 5]!,
    Math.hypot(m[at + 8]!, m[at + 10]!),
  ]);
  const uniform = scales.every(([x, y, z]) => Math.abs(x! - y!) < 5e-4 && Math.abs(x! - z!) < 5e-4);
  const q = new Uint16Array(n * 2),
    y = new Float32Array(n),
    t = new Uint8Array(n),
    s = new Uint16Array(n * (uniform ? 1 : 3)),
    c = new Uint8Array(n * 3);
  const mm = (v: number) => Math.min(65535, Math.max(0, Math.round(v * 1000)));
  kept.forEach(({ m, at, c: hex }, i) => {
    q[i * 2] = quantise(m[at + 12]! - origin.x);
    y[i] = m[at + 13]!;
    q[i * 2 + 1] = quantise(m[at + 14]! - origin.z);
    const turn = Math.atan2(-m[at + 2]!, m[at]!);
    t[i] = ((Math.round(turn * TURN) % 256) + 256) % 256;
    const [sx, sy, sz] = scales[i]!;
    if (uniform) s[i] = mm(sx!);
    else {
      s[i * 3] = mm(sx!);
      s[i * 3 + 1] = mm(sy!);
      s[i * 3 + 2] = mm(sz!);
    }
    c[i * 3] = (hex >> 16) & 255;
    c[i * 3 + 1] = (hex >> 8) & 255;
    c[i * 3 + 2] = hex & 255;
  });
  return {
    q: { array: q, itemSize: 2 },
    y: { array: y, itemSize: 1 },
    t: { array: t, itemSize: 1 },
    s: { array: s, itemSize: uniform ? 1 : 3 },
    c: { array: c, itemSize: 3 },
  };
}

/** The count of a packed set. */
export const countOf = (set: Packed) => {
  const first = Object.values(set)[0];
  return first ? first.array.length / first.itemSize : 0;
};

/** An instanced mesh of `geometry` in `material` with a packed set's instances, in the world. */
export function placedMesh(
  set: Packed,
  geometry: BufferGeometry,
  material: Material,
  origin: Origin,
): InstancedMesh {
  const q = set.q!.array,
    y = set.y!.array,
    t = set.t!.array,
    s = set.s!,
    c = set.c!.array;
  const n = t.length;
  const mesh = new InstancedMesh(geometry, material, n);
  const m = mesh.instanceMatrix.array as Float32Array;
  const colours = new Float32Array(n * 3);
  const uniform = s.itemSize === 1;
  for (let i = 0; i < n; i++) {
    const turn = t[i]! / TURN,
      cs = Math.cos(turn),
      sn = Math.sin(turn);
    const sx = (uniform ? s.array[i]! : s.array[i * 3]!) / 1000,
      sy = (uniform ? s.array[i]! : s.array[i * 3 + 1]!) / 1000,
      sz = (uniform ? s.array[i]! : s.array[i * 3 + 2]!) / 1000;
    // Column-major: a turn about y, then the scale.
    const o = i * 16;
    m[o] = cs * sx;
    m[o + 1] = 0;
    m[o + 2] = -sn * sx;
    m[o + 3] = 0;
    m[o + 4] = 0;
    m[o + 5] = sy;
    m[o + 6] = 0;
    m[o + 7] = 0;
    m[o + 8] = sn * sz;
    m[o + 9] = 0;
    m[o + 10] = cs * sz;
    m[o + 11] = 0;
    m[o + 12] = origin.x + q[i * 2]! * QUANTUM;
    m[o + 13] = y[i]!;
    m[o + 14] = origin.z + q[i * 2 + 1]! * QUANTUM;
    m[o + 15] = 1;
    colour.setRGB(c[i * 3]! / 255, c[i * 3 + 1]! / 255, c[i * 3 + 2]! / 255, 'srgb');
    colours[i * 3] = colour.r;
    colours[i * 3 + 1] = colour.g;
    colours[i * 3 + 2] = colour.b;
  }
  mesh.instanceColor = new InstancedBufferAttribute(colours, 3);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}
