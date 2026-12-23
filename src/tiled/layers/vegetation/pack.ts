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

/** The compact trees' crown: 20 cm times 1.025 to the stored byte (to 108 m, within 1.25%). */
const CROWN_BASE = 0.2,
  CROWN_STEP = Math.log(1.025);
const crownByte = (m: number) =>
  Math.min(
    255,
    Math.max(0, Math.round(Math.log(Math.max(m, CROWN_BASE) / CROWN_BASE) / CROWN_STEP)),
  );
const crownOf = (byte: number) => CROWN_BASE * Math.exp(byte * CROWN_STEP);

/** A tree's x or z as a compact step from the tile's corner: the nearest whose position lies in
 * the same decimetre the app's hashes round it to (render3d/vegetation.ts `treeKit`, `treeHash`),
 * so a tree keeps its kit and tone. */
function treeStep(world: number, corner: number) {
  const cell = Math.round(world * 10);
  const q0 = quantise(world - corner);
  for (const d of [0, -1, 1, -2, 2, -3, 3]) {
    const q = q0 + d;
    if (q >= 0 && q <= 65535 && Math.round((corner + q * QUANTUM) * 10) === cell) return q;
  }
  return q0;
}

/** The ground's height over the terrain's (the `terrain-heights` layer's, which the page samples)
 * as a byte: where the app grades the ground for its roads (render3d/heights.ts), a tree stands on
 * the graded ground. Decimetres to 6.4 m either way, then 40 cm steps to 31.6 m (`groundOver`). */
export function groundByte(graded: number, terrain: number) {
  const d = graded - terrain,
    a = Math.abs(d);
  const b = a <= 6.4 ? Math.round(a * 10) : Math.min(127, 64 + Math.round((a - 6.4) / 0.4));
  return d < 0 ? -Math.min(128, b) : b;
}
/** The metres over the terrain a ground byte stands for (`groundByte`). */
export const groundOver = (b: number) =>
  Math.sign(b) * (Math.abs(b) <= 64 ? Math.abs(b) / 10 : 6.4 + (Math.abs(b) - 64) * 0.4);

/**
 * The compact trees (layer `vegetation-lite`): `q` x and z from the tile's corner in 65,535ths of
 * 1,024 m (Uint16, 1.6 cm; in the decimetre the app's hashes read, `treeStep`), `h` the height in
 * centimetres (Uint16), `c` the crown (Uint8, `crownByte`), `k` as the trees' set, `g` the ground
 * over the terrain's heights (Int8, `groundByte`). `ground(tree, i)` is where tree i
 * stands (the app's graded ground), `terrainAt` the terrain's height the page samples.
 */
export function packTreesLite(
  trees: readonly Tree[],
  ground: (tree: Tree, i: number) => number,
  terrainAt: (x: number, z: number) => number,
  origin: Origin,
): Packed {
  const n = trees.length;
  const q = new Uint16Array(n * 2),
    h = new Uint16Array(n),
    c = new Uint8Array(n),
    k = new Uint8Array(n),
    g = new Int8Array(n);
  trees.forEach((tree, i) => {
    q[i * 2] = treeStep(tree.pos.x, origin.x);
    q[i * 2 + 1] = treeStep(tree.pos.y, origin.z);
    h[i] = Math.min(65535, Math.round(tree.heightM * 100));
    c[i] = crownByte(tree.crownM);
    k[i] = TREE_SOURCES.indexOf(tree.source) * 2 + (tree.leafType === 'needleleaved' ? 1 : 0);
    g[i] = groundByte(ground(tree, i), terrainAt(tree.pos.x, tree.pos.y));
  });
  return {
    q: { array: q, itemSize: 2 },
    h: { array: h, itemSize: 1 },
    c: { array: c, itemSize: 1 },
    k: { array: k, itemSize: 1 },
    g: { array: g, itemSize: 1 },
  };
}

/** The trees of a compact set, and the ground under each (the terrain's, `terrainAt`, and the
 * set's `g`), by its position object. */
export function unpackTreesLite(
  set: Packed,
  origin: Origin,
  terrainAt: (x: number, z: number) => number,
) {
  const q = set.q!.array,
    h = set.h!.array,
    c = set.c!.array,
    k = set.k!.array,
    g = set.g!.array;
  const trees: Tree[] = [];
  const ground = new Map<object, number>();
  for (let i = 0; i < k.length; i++) {
    const pos = { x: origin.x + q[i * 2]! * QUANTUM, y: origin.z + q[i * 2 + 1]! * QUANTUM };
    trees.push({
      pos,
      heightM: h[i]! / 100,
      crownM: crownOf(c[i]!),
      leafType: k[i]! & 1 ? 'needleleaved' : 'broadleaved',
      source: TREE_SOURCES[k[i]! >> 1] ?? 'osm',
    });
    ground.set(pos, terrainAt(pos.x, pos.y) + groundOver(g[i]!));
  }
  return { trees, ground };
}
const colour = new Color();

/** The instances of `meshes` (all of one prototype) that `keep` keeps (by world x and z), packed;
 * null when none. Each instance's matrix is a turn about y and a scale (as the app makes them).
 * With `terrainAt` (layer `vegetation-lite`), its height as `g`, centimetres over the terrain's
 * there (Int16), in place of `y`. */
export function packPlaced(
  meshes: readonly InstancedMesh[],
  origin: Origin,
  keep: (x: number, z: number) => boolean,
  terrainAt?: (x: number, z: number) => number,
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
    y = terrainAt ? new Int16Array(n) : new Float32Array(n),
    t = new Uint8Array(n),
    s = new Uint16Array(n * (uniform ? 1 : 3)),
    c = new Uint8Array(n * 3);
  const mm = (v: number) => Math.min(65535, Math.max(0, Math.round(v * 1000)));
  kept.forEach(({ m, at, c: hex }, i) => {
    q[i * 2] = quantise(m[at + 12]! - origin.x);
    q[i * 2 + 1] = quantise(m[at + 14]! - origin.z);
    y[i] = terrainAt
      ? Math.round(
          (m[at + 13]! -
            terrainAt(origin.x + q[i * 2]! * QUANTUM, origin.z + q[i * 2 + 1]! * QUANTUM)) *
            100,
        )
      : m[at + 13]!;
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
    [terrainAt ? 'g' : 'y']: { array: y, itemSize: 1 },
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

/** An instanced mesh of `geometry` in `material` with a packed set's instances, in the world; a
 * set with `g` (`packPlaced`'s `terrainAt`) on `terrainAt`. */
export function placedMesh(
  set: Packed,
  geometry: BufferGeometry,
  material: Material,
  origin: Origin,
  terrainAt?: (x: number, z: number) => number,
): InstancedMesh {
  const q = set.q!.array,
    y = set.y?.array,
    g = set.g?.array,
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
    const x = origin.x + q[i * 2]! * QUANTUM,
      z = origin.z + q[i * 2 + 1]! * QUANTUM;
    m[o + 12] = x;
    m[o + 13] = y ? y[i]! : terrainAt!(x, z) + g![i]! / 100;
    m[o + 14] = z;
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
