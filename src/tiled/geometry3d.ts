import { BufferAttribute, BufferGeometry } from 'three';
import { decodeTiled, encodeTiled, type TiledArray, type TiledFile } from './format';

/**
 * Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase C1: a 3D tile's geometry in the
 * tiled format. A near tile (500 m) holds what the 3D view's tile build makes for it
 * (render3d/geometry.ts `buildGeometrySteps` with a tile's focus): the road surfaces, slabs, paint,
 * crossings, both building sets and the piers; a far tile (2 km) holds the far layer's prisms and
 * ribbons (render3d/far.ts) whose middle lies in it. Each mesh keeps every attribute its geometry
 * carries, so each kind's material reads what it reads in the app:
 *
 * - positions relative to the tile's corner (`meta.origin`, x and z), Float32 (the mesh is placed
 *   at the corner);
 * - `normal` and `smoothNormal` as Int8, normalised (1/127, half a degree);
 * - `color` as Uint8, normalised (1/255, linear), as the far layer's buildings already carry it;
 * - everything else (uv, paintLine, windowInfo, windowSeed, facade, farCentre) as built: Float32,
 *   `farCentre` in world metres (the far shader compares it with the focus's world box);
 * - the buildings' `uv` left out: zeros on the walls and read by no building material (no map;
 *   it is there so that walls and roofs merge);
 * - the vertices welded: a vertex equal in every attribute (after the above) to an earlier one is
 *   that one, through an index (Uint16 under 65,536 vertices, else Uint32). The triangles are
 *   unchanged, in order. The index is stored a byte plane after another (all its values' low
 *   bytes, then the next ones'): gzip finds the slowly rising numbers there, a third of their size.
 *
 * The decoder needs no three; `toBufferGeometry` makes a mesh's geometry for the browser.
 */

export const TILE3D_KIND = 'cityflows-tiled-3d';
export const FAR3D_KIND = 'cityflows-tiled-far';

/** A near tile's meshes, by the key the 3D view gives each (scene.ts `pooledKinds`). */
export const NEAR_MESHES = [
  'surfaces',
  'slabs',
  'markings',
  'crossings',
  'buildings',
  'detailedBuildings',
] as const;
export const FAR_MESHES = ['farBuildings', 'farRoads'] as const;
export type MeshKind = (typeof NEAR_MESHES)[number] | (typeof FAR_MESHES)[number];

/** What each kind's material reads, with its item size (scene.ts `addMesh`, `addPaint`, context.ts
 * `buildingMaterial`, markings.ts `thinPaint`, style-pass.ts, far.ts). A tile's mesh carries at
 * least these. */
export const MATERIAL_ATTRIBUTES: Record<MeshKind, Record<string, number>> = {
  surfaces: { position: 3, normal: 3, uv: 2 },
  slabs: { position: 3, normal: 3 },
  markings: { position: 3, normal: 3, color: 3, paintLine: 3 },
  crossings: { position: 3, normal: 3 },
  buildings: {
    position: 3,
    normal: 3,
    color: 3,
    windowInfo: 3,
    windowSeed: 1,
    facade: 4,
    smoothNormal: 3,
  },
  detailedBuildings: {
    position: 3,
    normal: 3,
    color: 3,
    windowInfo: 3,
    windowSeed: 1,
    facade: 4,
    smoothNormal: 3,
  },
  farBuildings: { position: 3, color: 3, farCentre: 4, windowSeed: 1, facade: 1 },
  farRoads: { position: 3, color: 3, farCentre: 2 },
};

/** A mesh as plain arrays: its attributes and its index. */
export interface PlainMesh {
  attributes: Record<string, { array: TiledArray; itemSize: number; normalized: boolean }>;
  index: Uint16Array | Uint32Array;
}

export interface Tile3dMeta {
  /** The tile's corner, world x (east) and z (south), metres: add it to the positions. */
  origin: { x: number; z: number };
  /** Its place in the grid: (i, j) of 500 m for a near tile, (c, r) of 2 km for a far one. */
  tile: [number, number];
  meshes: Record<
    string,
    {
      vertices: number;
      triangles: number;
      /** 2 or 4: the index's bytes a value (`<mesh>:index`, byte planes). */
      indexBytes: number;
      attributes: { name: string; itemSize: number; normalized: boolean }[];
    }
  >;
  /** Piers (near tiles): x, z (world), height, base, Float32 each, in `piers`. */
  piers: number;
  /** The box of every position, world metres, y up; absent for an empty tile. */
  box?: { min: [number, number, number]; max: [number, number, number] };
}

/** A geometry's attributes and index as plain arrays (a three BufferGeometry, or one decoded). */
export interface MeshSource {
  attributes: Record<string, { array: ArrayLike<number>; itemSize: number; normalized: boolean }>;
  index: { array: ArrayLike<number> } | null;
}

const asSource = (geometry: BufferGeometry): MeshSource => ({
  attributes: geometry.attributes as unknown as MeshSource['attributes'],
  index: geometry.index,
});

function quantised(
  name: string,
  attribute: MeshSource['attributes'][string],
  origin: { x: number; z: number },
): { array: TiledArray; normalized: boolean } {
  const values = attribute.array;
  if (name === 'position') {
    const out = new Float32Array(values.length);
    for (let i = 0; i < values.length; i += 3) {
      out[i] = values[i]! - origin.x;
      out[i + 1] = values[i + 1]!;
      out[i + 2] = values[i + 2]! - origin.z;
    }
    return { array: out, normalized: false };
  }
  if ((name === 'normal' || name === 'smoothNormal') && !attribute.normalized) {
    const out = new Int8Array(values.length);
    for (let i = 0; i < values.length; i++)
      out[i] = Math.max(-127, Math.min(127, Math.round(values[i]! * 127)));
    return { array: out, normalized: true };
  }
  if (name === 'color' && !attribute.normalized) {
    const out = new Uint8Array(values.length);
    for (let i = 0; i < values.length; i++)
      out[i] = Math.max(0, Math.min(255, Math.round(values[i]! * 255)));
    return { array: out, normalized: true };
  }
  if (values instanceof Float32Array || values instanceof Uint8Array)
    return { array: values.slice(), normalized: attribute.normalized };
  throw new Error(`geometry3d: ${name} is a ${values.constructor.name}`);
}

/** Attributes of a kind that no material reads (see above). */
export const unreadAttribute = (mesh: string, name: string) =>
  name === 'uv' && (mesh === 'buildings' || mesh === 'detailedBuildings');

/** An array's bytes a plane at a time: byte k of every value, for k = 0, 1, ... */
export function planes(array: Uint16Array | Uint32Array): Uint8Array {
  const size = array.BYTES_PER_ELEMENT,
    n = array.length;
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) out[k * n + i] = bytes[i * size + k]!;
  return out;
}

export function unplanes(bytes: Uint8Array, size: number): Uint16Array | Uint32Array {
  const n = bytes.length / size;
  const out = size === 2 ? new Uint16Array(n) : new Uint32Array(n);
  const view = new Uint8Array(out.buffer);
  for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) view[i * size + k] = bytes[k * n + i]!;
  return out;
}

/** The mesh's attributes (as `quantised` keeps them) and its vertices welded: equal ones made one
 * through the index, the triangles as they were. */
export function welded(
  kind: string,
  mesh: MeshSource,
  origin: { x: number; z: number },
): PlainMesh {
  const names = Object.keys(mesh.attributes)
    .filter((name) => !unreadAttribute(kind, name))
    .sort();
  const position = mesh.attributes.position;
  if (!position) throw new Error('geometry3d: a mesh without positions');
  const count = position.array.length / 3;
  const kept = names.map((name) => {
    const attribute = mesh.attributes[name]!;
    if (attribute.array.length !== count * attribute.itemSize)
      throw new Error(`geometry3d: ${name} has ${attribute.array.length} values for ${count}`);
    const { array, normalized } = quantised(name, attribute, origin);
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    return {
      name,
      array,
      normalized,
      itemSize: attribute.itemSize,
      bytes,
      stride: bytes.length / count,
    };
  });
  // An open-addressed table of the new vertices, by a hash of each one's bytes.
  let size = 1;
  while (size < count * 2) size <<= 1;
  const table = new Int32Array(size).fill(-1);
  const first: number[] = [];
  const newOf = new Uint32Array(count);
  const same = (a: number, b: number) => {
    for (const { bytes, stride } of kept)
      for (let k = 0; k < stride; k++)
        if (bytes[a * stride + k] !== bytes[b * stride + k]) return false;
    return true;
  };
  for (let v = 0; v < count; v++) {
    let h = 0x811c9dc5;
    for (const { bytes, stride } of kept)
      for (let k = v * stride, end = k + stride; k < end; k++)
        h = Math.imul(h ^ bytes[k]!, 0x01000193);
    let slot = (h >>> 0) & (size - 1);
    for (;;) {
      const at = table[slot]!;
      if (at < 0) {
        table[slot] = first.length;
        newOf[v] = first.length;
        first.push(v);
        break;
      }
      if (same(first[at]!, v)) {
        newOf[v] = at;
        break;
      }
      slot = (slot + 1) & (size - 1);
    }
  }
  const vertices = first.length;
  const attributes: PlainMesh['attributes'] = {};
  for (const { name, array, normalized, itemSize } of kept) {
    const out = new (array.constructor as new (n: number) => TiledArray)(vertices * itemSize);
    for (let n = 0; n < vertices; n++)
      for (let k = 0; k < itemSize; k++) out[n * itemSize + k] = array[first[n]! * itemSize + k]!;
    attributes[name] = { array: out, itemSize, normalized };
  }
  const source = mesh.index?.array;
  const length = source ? source.length : count;
  const index = vertices < 65536 ? new Uint16Array(length) : new Uint32Array(length);
  for (let k = 0; k < length; k++) index[k] = newOf[source ? source[k]! : k]!;
  return { attributes, index };
}

/** A tile's file (before gzip): its meshes by kind (empty ones left out), and its piers. */
export function encodeTile3d(
  kind: typeof TILE3D_KIND | typeof FAR3D_KIND,
  tile: [number, number],
  origin: { x: number; z: number },
  meshes: Partial<Record<MeshKind, BufferGeometry | MeshSource>>,
  piers: readonly { x: number; y: number; height: number; base: number }[] = [],
): { bytes: Uint8Array; meta: Tile3dMeta } {
  const arrays: Record<string, TiledArray> = {};
  const meta: Tile3dMeta = { origin, tile, meshes: {}, piers: piers.length };
  const min: [number, number, number] = [Infinity, Infinity, Infinity],
    max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const [name, geometry] of Object.entries(meshes)) {
    const source = geometry instanceof BufferGeometry ? asSource(geometry) : geometry;
    if (!source?.attributes.position?.array.length) continue;
    const mesh = welded(name, source, origin);
    const p = mesh.attributes.position!.array;
    for (let i = 0; i < p.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const v = p[i + k]! + (k === 0 ? origin.x : k === 2 ? origin.z : 0);
        if (v < min[k]!) min[k] = v;
        if (v > max[k]!) max[k] = v;
      }
    meta.meshes[name] = {
      vertices: p.length / 3,
      triangles: mesh.index.length / 3,
      indexBytes: mesh.index.BYTES_PER_ELEMENT,
      attributes: Object.entries(mesh.attributes).map(([attribute, a]) => ({
        name: attribute,
        itemSize: a.itemSize,
        normalized: a.normalized,
      })),
    };
    for (const [attribute, a] of Object.entries(mesh.attributes))
      arrays[`${name}:${attribute}`] = a.array;
    arrays[`${name}:index`] = planes(mesh.index);
  }
  if (piers.length)
    arrays.piers = new Float32Array(piers.flatMap((p) => [p.x, p.y, p.height, p.base]));
  if (min[0] <= max[0]) meta.box = { min, max };
  return { bytes: encodeTiled(kind, meta, arrays), meta };
}

/** A tile's meshes and piers from its file (after gunzip): the attributes are views on its
 * bytes, the indices made again from their byte planes. */
export function decodeTile3d(file: TiledFile | Uint8Array) {
  const tiled =
    file instanceof Uint8Array ? decodeTiled<Tile3dMeta>(file) : (file as TiledFile<Tile3dMeta>);
  if (tiled.kind !== TILE3D_KIND && tiled.kind !== FAR3D_KIND)
    throw new Error(`Not a 3D tile: ${tiled.kind}`);
  const meta = tiled.meta;
  const meshes: Partial<Record<MeshKind, PlainMesh>> = {};
  for (const [name, { attributes, indexBytes }] of Object.entries(meta.meshes)) {
    const index = tiled.arrays[`${name}:index`];
    if (!(index instanceof Uint8Array)) throw new Error(`3D tile: no index for ${name}`);
    const mesh: PlainMesh = { attributes: {}, index: unplanes(index, indexBytes) };
    for (const { name: attribute, itemSize, normalized } of attributes) {
      const array = tiled.arrays[`${name}:${attribute}`];
      if (!array) throw new Error(`3D tile: no ${name} ${attribute}`);
      mesh.attributes[attribute] = { array, itemSize, normalized };
    }
    meshes[name as MeshKind] = mesh;
  }
  const piers = tiled.arrays.piers;
  return {
    kind: tiled.kind,
    meta,
    meshes,
    piers: piers instanceof Float32Array ? piers : new Float32Array(0),
  };
}

/** A decoded mesh as a three geometry, its positions from the tile's corner (place the mesh there). */
export function toBufferGeometry(mesh: PlainMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  for (const [name, { array, itemSize, normalized }] of Object.entries(mesh.attributes))
    geometry.setAttribute(name, new BufferAttribute(array, itemSize, normalized));
  geometry.setIndex(new BufferAttribute(mesh.index, 1));
  return geometry;
}

/**
 * The far layer (far.ts) cut into tiles of `sizeM` from `origin`: each prism and ribbon to the
 * tile its middle (`farCentre`, which every vertex of it carries) lies in, its triangles in order.
 * Keys are `<c>-<r>`.
 */
export function cutFarLayer(
  far: { buildings: BufferGeometry; roads: BufferGeometry },
  origin: { x: number; z: number },
  sizeM: number,
) {
  const tiles = new Map<
    string,
    { tile: [number, number]; meshes: Partial<Record<MeshKind, MeshSource>> }
  >();
  for (const [kind, geometry] of [
    ['farBuildings', far.buildings],
    ['farRoads', far.roads],
  ] as const) {
    const centre = geometry.getAttribute('farCentre');
    const index = geometry.index!.array;
    const stride = centre.itemSize;
    const c = centre.array;
    const groups = new Map<string, number[]>();
    for (let t = 0; t < index.length; t += 3) {
      const v = index[t]!;
      const col = Math.floor((c[v * stride]! - origin.x) / sizeM),
        row = Math.floor((c[v * stride + 1]! - origin.z) / sizeM);
      const key = `${col}-${row}`;
      let list = groups.get(key);
      if (!list) {
        groups.set(key, (list = []));
        if (!tiles.has(key)) tiles.set(key, { tile: [col, row], meshes: {} });
      }
      list.push(index[t]!, index[t + 1]!, index[t + 2]!);
    }
    for (const [key, list] of groups) {
      // The tile's vertices, in the order its triangles first use them.
      const local = new Map<number, number>();
      const order: number[] = [];
      const triangles = new Uint32Array(list.length);
      list.forEach((v, k) => {
        let n = local.get(v);
        if (n === undefined) {
          local.set(v, (n = order.length));
          order.push(v);
        }
        triangles[k] = n;
      });
      const attributes: MeshSource['attributes'] = {};
      for (const [name, a] of Object.entries(geometry.attributes)) {
        const out = new (a.array.constructor as new (n: number) => Float32Array)(
          order.length * a.itemSize,
        );
        order.forEach((v, n) => {
          for (let k = 0; k < a.itemSize; k++)
            out[n * a.itemSize + k] = a.array[v * a.itemSize + k]!;
        });
        attributes[name] = { array: out, itemSize: a.itemSize, normalized: a.normalized };
      }
      tiles.get(key)!.meshes[kind] = { attributes, index: { array: triangles } };
    }
  }
  return tiles;
}
