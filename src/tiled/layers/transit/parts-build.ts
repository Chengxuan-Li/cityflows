import {
  BufferAttribute,
  BufferGeometry,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  type Material,
  type Object3D,
} from 'three';
import type { TiledArray } from '../../format';
import type { MeshSource } from '../../geometry3d';
import type { LayerTileContent, StyleRole } from '../types';
import type { Hook, MaterialDesc, PartDesc, TransitExtra } from './parts';

/**
 * Tiled region, phase D, transit (node): the app's objects cut by tile (parts.ts). A triangle or
 * a line goes to the tile of its middle, an instance to the tile of its place.
 */

/** A layer's tiles as they are filled: content and extra by key. */
export class TileSet {
  readonly tiles = new Map<string, { content: LayerTileContent; extra: TransitExtra }>();
  constructor(
    /** The grid's corner (world x, z) and tile size; keys `<i>_<j>` (near) or `<c>-<r>`. */
    readonly origin: { x: number; z: number },
    readonly tileM: number,
    readonly sep: '_' | '-',
  ) {}
  keyOf(x: number, z: number) {
    const i = Math.floor((x - this.origin.x) / this.tileM),
      j = Math.floor((z - this.origin.z) / this.tileM);
    return `${i}${this.sep}${j}`;
  }
  cornerOf(key: string) {
    const [i, j] = key.split(this.sep).map(Number) as [number, number];
    return { x: this.origin.x + i * this.tileM, z: this.origin.z + j * this.tileM };
  }
  get(key: string) {
    let t = this.tiles.get(key);
    if (!t) this.tiles.set(key, (t = { content: { meshes: {}, instances: {} }, extra: {} }));
    return t;
  }
  /** The tile's content with its extra, or null when it has nothing. */
  content(key: string): LayerTileContent | null {
    const t = this.tiles.get(key);
    if (!t) return null;
    return { ...t.content, extra: t.extra };
  }
}

/** The values the app gave a material, for the page to make it again. */
export function describeMaterial(m: Material, hook?: Hook): MaterialDesc {
  const type =
    m instanceof MeshLambertMaterial
      ? 'lambert'
      : m instanceof MeshBasicMaterial
        ? 'basic'
        : m instanceof LineBasicMaterial
          ? 'line'
          : null;
  if (!type) throw new Error(`transit: no description for ${m.type}`);
  const c = m as MeshLambertMaterial;
  const d: MaterialDesc = { type, color: c.color.getHex() };
  if (c instanceof MeshLambertMaterial && c.emissive.getHex()) {
    d.emissive = c.emissive.getHex();
    d.emissiveIntensity = c.emissiveIntensity;
  }
  if (m.vertexColors) d.vertexColors = true;
  if (m.side) d.side = m.side;
  if (m.transparent) d.transparent = true;
  if (m.opacity !== 1) d.opacity = m.opacity;
  if (!m.depthWrite) d.depthWrite = false;
  if (!m.depthTest) d.depthTest = false;
  if (!m.colorWrite) d.colorWrite = false;
  if (m.stencilWrite)
    d.stencil = [
      m.stencilWrite,
      m.stencilRef,
      m.stencilFunc,
      m.stencilZPass,
      m.stencilFail,
      m.stencilZFail,
      m.stencilWriteMask,
      m.stencilFuncMask,
    ];
  if (m.polygonOffset) d.polygonOffset = [m.polygonOffsetFactor, m.polygonOffsetUnits];
  if (m.blending !== 1) d.blending = m.blending;
  if (m.userData.lit) d.lit = true;
  if (hook) d.hook = hook;
  return d;
}

/** Attributes read as 0 or 1 by the app's shaders, kept as bytes (0 or 255, normalised). */
const FLAGS = new Set(['replaced', 'gravel']);

function attributeSource(name: string, a: BufferAttribute) {
  let array: TiledArray = a.array as TiledArray;
  let normalized = a.normalized;
  if (FLAGS.has(name)) {
    array = Uint8Array.from(a.array as ArrayLike<number>, (v) => (v > 0.5 ? 255 : 0));
    normalized = true;
  }
  return { array, itemSize: a.itemSize, normalized };
}

/** `geometry`'s triangles (`per` 3) or segments (`per` 2) by the key of their middle, each set
 * unindexed, its attributes as the geometry's. */
export function cutGeometry(
  geometry: BufferGeometry,
  per: 2 | 3,
  keyOf: (x: number, z: number) => string,
): Map<string, MeshSource> {
  const position = geometry.getAttribute('position');
  const index = geometry.index?.array;
  const count = index ? index.length : position.count;
  const byKey = new Map<string, number[]>();
  for (let t = 0; t + per - 1 < count; t += per) {
    let x = 0,
      z = 0;
    for (let k = 0; k < per; k++) {
      const v = index ? index[t + k]! : t + k;
      x += position.getX(v);
      z += position.getZ(v);
    }
    const key = keyOf(x / per, z / per);
    let list = byKey.get(key);
    if (!list) byKey.set(key, (list = []));
    for (let k = 0; k < per; k++) list.push(index ? index[t + k]! : t + k);
  }
  const sources = Object.entries(geometry.attributes).map(([name, a]) => [
    name,
    attributeSource(name, a as BufferAttribute),
  ]) as [string, { array: TiledArray; itemSize: number; normalized: boolean }][];
  const out = new Map<string, MeshSource>();
  for (const [key, vertices] of byKey) {
    const attributes: MeshSource['attributes'] = {};
    for (const [name, { array, itemSize, normalized }] of sources) {
      const values = new (array.constructor as new (n: number) => TiledArray)(
        vertices.length * itemSize,
      );
      vertices.forEach((v, i) => {
        for (let k = 0; k < itemSize; k++) values[i * itemSize + k] = array[v * itemSize + k]!;
      });
      attributes[name] = { array: values, itemSize, normalized };
    }
    out.set(key, { attributes, index: null });
  }
  return out;
}

/** An instanced mesh's base geometry as two instance sets (attributes, and the index). */
function baseSets(geometry: BufferGeometry) {
  const sets: NonNullable<LayerTileContent['instances']> = {};
  const attributes: Record<string, { array: TiledArray; itemSize: number }> = {};
  for (const [name, a] of Object.entries(geometry.attributes)) {
    const array = (a as BufferAttribute).array;
    attributes[name] = {
      array: array instanceof Float32Array ? array : Float32Array.from(array as ArrayLike<number>),
      itemSize: (a as BufferAttribute).itemSize,
    };
  }
  sets.g = attributes;
  if (geometry.index) {
    const index = geometry.index.array;
    sets.i = {
      index: {
        array:
          index instanceof Uint16Array || index instanceof Uint32Array
            ? index
            : Uint32Array.from(index as ArrayLike<number>),
        itemSize: 1,
      },
    };
  }
  return sets;
}

/** Whether `o` and every parent up to `root` is visible. */
function shown(o: Object3D, root: Object3D) {
  for (let q: Object3D | null = o; q; q = q.parent) {
    if (!q.visible) return false;
    if (q === root) return true;
  }
  return true;
}

/**
 * Adds the visible meshes, line sets and instanced meshes under `root` to `tiles`, cut by tile,
 * as parts named `<prefix><n>`. `hook` names an object's shader hook; `skip` leaves one out.
 */
export function addParts(
  tiles: TileSet,
  root: Object3D,
  role: StyleRole,
  prefix: string,
  options: { hook?: (o: Object3D) => Hook | undefined; skip?: (o: Object3D) => boolean } = {},
) {
  root.updateMatrixWorld(true);
  const objects: Object3D[] = [];
  root.traverse((o) => {
    if ((o instanceof Mesh || o instanceof LineSegments) && shown(o, root) && !options.skip?.(o))
      objects.push(o);
  });
  let n = 0;
  for (const o of objects) {
    const key = `${prefix}${n++}`;
    const object = o as Mesh | LineSegments;
    const material = describeMaterial(object.material as Material, options.hook?.(o));
    const base = {
      name: o.name,
      material,
      role,
      ...(o.renderOrder ? { order: o.renderOrder } : {}),
      ...(o.castShadow ? { cast: true } : {}),
      ...(o.receiveShadow ? { receive: true } : {}),
      ...(o.frustumCulled ? {} : { culled: false }),
    };
    if (o instanceof InstancedMesh) {
      if (!o.count) continue;
      const matrix = new Matrix4();
      const byKey = new Map<string, number[]>();
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, matrix);
        matrix.premultiply(o.matrixWorld);
        const e = matrix.elements;
        const k = tiles.keyOf(e[12]!, e[14]!);
        let list = byKey.get(k);
        if (!list) byKey.set(k, (list = []));
        list.push(i);
      }
      const sets = baseSets(o.geometry);
      for (const [k, list] of byKey) {
        const corner = tiles.cornerOf(k);
        const m = new Float32Array(list.length * 12);
        const c = o.instanceColor ? new Uint8Array(list.length * 3) : undefined;
        list.forEach((i, at) => {
          o.getMatrixAt(i, matrix);
          matrix.premultiply(o.matrixWorld);
          const e = matrix.elements;
          for (let r = 0; r < 9; r++) m[at * 12 + r] = e[r + Math.floor(r / 3)]!;
          m[at * 12 + 9] = e[12]! - corner.x;
          m[at * 12 + 10] = e[13]!;
          m[at * 12 + 11] = e[14]! - corner.z;
          if (c)
            for (let r = 0; r < 3; r++)
              c[at * 3 + r] = Math.round(
                Math.max(0, Math.min(1, o.instanceColor!.array[i * 3 + r]!)) * 255,
              );
        });
        const tile = tiles.get(k);
        const instances = tile.content.instances!;
        instances[key] = {
          m: { array: m, itemSize: 12 },
          ...(c ? { c: { array: c, itemSize: 3 } } : {}),
        };
        instances[`${key}~g`] = sets.g!;
        if (sets.i) instances[`${key}~i`] = sets.i;
        (tile.extra.parts ??= []).push({ key, kind: 'instanced', ...base });
      }
      continue;
    }
    let geometry = object.geometry as BufferGeometry;
    if (!o.matrixWorld.equals(new Matrix4()))
      geometry = geometry.clone().applyMatrix4(o.matrixWorld);
    const lines = o instanceof LineSegments;
    for (const [k, source] of cutGeometry(geometry, lines ? 2 : 3, (x, z) => tiles.keyOf(x, z))) {
      const tile = tiles.get(k);
      // TASK-736: a line set's index is stored as lines (geometry3d.ts `MeshoptIndex`).
      tile.content.meshes![key] = lines ? { ...source, lines: true } : source;
      (tile.extra.parts ??= []).push({ key, kind: lines ? 'lines' : 'mesh', ...base });
    }
  }
}

export type { PartDesc };
