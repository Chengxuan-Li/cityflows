import {
  BufferAttribute,
  BufferGeometry,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
  type Material,
} from 'three';
import type { TiledArray } from '../../format';
import type { LayerTileContent } from '../types';

/**
 * Tiled region, phase D (street): instanced things in a layer tile. Each set holds, per instance,
 * `p` its place from the tile's corner (Float32: x, y, z), `q` its turn (a quaternion, Int16 over
 * 32,767) and, when any of the set is scaled, `s` its scale (Float32 x, y, z); and attributes of
 * the set's own (`k` a kind, Uint8; `plan` a light's plan, Uint16). The node builder decomposes
 * the app's own instance matrices into them; the page composes them back.
 */

export type InstanceAttributes = Record<string, { array: TiledArray; itemSize: number }>;

const OWN_TYPES: Record<string, (values: number[]) => TiledArray> = {
  k: (values) => Uint8Array.from(values),
  plan: (values) => Uint16Array.from(values),
};

interface SetValues {
  p: number[];
  q: number[];
  s: number[];
  scaled: boolean;
  own: Record<string, number[]>;
}

const at = new Vector3(),
  turn = new Quaternion(),
  size = new Vector3();

/** A tile's instance sets as they are gathered (node). */
export class InstanceSets {
  private readonly sets = new Map<string, SetValues>();

  constructor(readonly origin: { x: number; z: number }) {}

  /** An instance of `set` at `matrix` (world), with its own attributes `own`. */
  add(set: string, matrix: Matrix4, own: Record<string, number> = {}) {
    let values = this.sets.get(set);
    if (!values) this.sets.set(set, (values = { p: [], q: [], s: [], scaled: false, own: {} }));
    matrix.decompose(at, turn, size);
    values.p.push(at.x - this.origin.x, at.y, at.z - this.origin.z);
    // One sign for the turn (q and -q are the same), w never negative.
    const sign = turn.w < 0 ? -1 : 1;
    for (const v of [turn.x, turn.y, turn.z, turn.w])
      values.q.push(Math.max(-32767, Math.min(32767, Math.round(sign * v * 32767))));
    values.s.push(size.x, size.y, size.z);
    if (Math.abs(size.x - 1) > 1e-6 || Math.abs(size.y - 1) > 1e-6 || Math.abs(size.z - 1) > 1e-6)
      values.scaled = true;
    for (const [name, value] of Object.entries(own)) (values.own[name] ??= []).push(value);
  }

  get count() {
    let n = 0;
    for (const v of this.sets.values()) n += v.p.length / 3;
    return n;
  }

  /** The sets as a layer tile's `instances`. */
  content(): NonNullable<LayerTileContent['instances']> {
    const out: NonNullable<LayerTileContent['instances']> = {};
    for (const [name, v] of this.sets) {
      const set: InstanceAttributes = {
        p: { array: Float32Array.from(v.p), itemSize: 3 },
        q: { array: Int16Array.from(v.q), itemSize: 4 },
      };
      if (v.scaled) set.s = { array: Float32Array.from(v.s), itemSize: 3 };
      for (const [own, values] of Object.entries(v.own)) {
        const make = OWN_TYPES[own];
        set[own] = { array: make ? make(values) : Float32Array.from(values), itemSize: 1 };
      }
      out[name] = set;
    }
    return out;
  }
}

/** The key of the near tile (500 m) at world (x, z) on a grid from `origin`. */
export const nearKey = (origin: { x: number; y: number }, tileM: number, x: number, z: number) =>
  `${Math.floor((x - origin.x) / tileM)}_${Math.floor((z - origin.y) / tileM)}`;

/** Gathers instances and triangles of whole-place objects by the near tile they stand in. */
export class ByTile {
  readonly tiles = new Map<string, InstanceSets>();
  private readonly m = new Matrix4();

  constructor(
    readonly origin: { x: number; y: number },
    readonly tileM: number,
  ) {}

  sets(key: string) {
    let sets = this.tiles.get(key);
    if (!sets) {
      const [i, j] = key.split('_').map(Number) as [number, number];
      sets = new InstanceSets({
        x: this.origin.x + i * this.tileM,
        z: this.origin.y + j * this.tileM,
      });
      this.tiles.set(key, sets);
    }
    return sets;
  }

  /** Each instance of `mesh` (its matrices in world, the mesh itself unmoved) to the tile its
   * place lies in, as set `set`; `own(i)` its attributes of the set's own. */
  addMesh(set: string, mesh: InstancedMesh, own?: (i: number) => Record<string, number>) {
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, this.m);
      const e = this.m.elements;
      this.sets(nearKey(this.origin, this.tileM, e[12]!, e[14]!)).add(set, this.m, own?.(i));
    }
  }
}

/** The triangles of a plain (unindexed or indexed) geometry by the near tile their middle lies in,
 * each tile's an unindexed geometry with the same attributes (world positions). */
export function cutTriangles(
  geometry: BufferGeometry,
  origin: { x: number; y: number },
  tileM: number,
): Map<string, BufferGeometry> {
  const position = geometry.getAttribute('position');
  if (!position) return new Map();
  const index = geometry.index?.array;
  const corners = index ? index.length : position.count;
  const names = Object.keys(geometry.attributes);
  const byTile = new Map<string, Record<string, number[]>>();
  for (let t = 0; t + 2 < corners; t += 3) {
    const v = [0, 1, 2].map((k) => (index ? index[t + k]! : t + k));
    let x = 0,
      z = 0;
    for (const n of v) {
      x += position.getX(n) / 3;
      z += position.getZ(n) / 3;
    }
    const key = nearKey(origin, tileM, x, z);
    let out = byTile.get(key);
    if (!out) byTile.set(key, (out = Object.fromEntries(names.map((name) => [name, []]))));
    for (const name of names) {
      const a = geometry.getAttribute(name);
      for (const n of v)
        for (let k = 0; k < a.itemSize; k++) out[name]!.push(a.array[n * a.itemSize + k]!);
    }
  }
  const result = new Map<string, BufferGeometry>();
  for (const [key, values] of byTile) {
    const g = new BufferGeometry();
    for (const name of names) {
      const a = geometry.getAttribute(name);
      g.setAttribute(
        name,
        new BufferAttribute(Float32Array.from(values[name]!), a.itemSize, a.normalized),
      );
    }
    result.set(key, g);
  }
  return result;
}

const matrix = new Matrix4();

/** An instance set of a decoded tile as an `InstancedMesh` of `geometry` and `material`, placed
 * at the tile's corner (page). */
export function instancedFrom(
  set: InstanceAttributes,
  geometry: BufferGeometry,
  material: Material | Material[],
  origin: { x: number; z: number },
): InstancedMesh {
  const p = set.p!.array,
    q = set.q!.array,
    s = set.s?.array;
  const count = p.length / 3;
  const mesh = new InstancedMesh(geometry, material, count);
  for (let i = 0; i < count; i++) {
    at.set(p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!);
    turn.set(
      q[i * 4]! / 32767,
      q[i * 4 + 1]! / 32767,
      q[i * 4 + 2]! / 32767,
      q[i * 4 + 3]! / 32767,
    );
    turn.normalize();
    if (s) size.set(s[i * 3]!, s[i * 3 + 1]!, s[i * 3 + 2]!);
    else size.set(1, 1, 1);
    mesh.setMatrixAt(i, matrix.compose(at, turn, size));
  }
  mesh.position.set(origin.x, 0, origin.z);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.computeBoundingSphere();
  mesh.raycast = () => {};
  return mesh;
}
