import { BufferGeometry } from 'three';
import { decodeTiled, encodeTiled, type TiledArray } from '../format';
import { planes, unplanes, welded, type MeshSource, type PlainMesh } from '../geometry3d';
import type { LayerTile, LayerTileContent } from './types';

/**
 * Tiled region, phase D: a layer's tile file in the tiled format (kind `cityflows-tiled-layer`).
 * Its meshes are kept as the 3D tiles' are (geometry3d.ts: positions from the tile's corner,
 * normals Int8, colours Uint8, vertices welded, the index in byte planes), as arrays
 * `m:<mesh>:<attribute>` and `m:<mesh>:index`; its instances as given, `i:<set>:<attribute>`;
 * its own JSON in `meta.extra`.
 */

export const LAYER_KIND = 'cityflows-tiled-layer';

export interface LayerTileMeta {
  layer: string;
  key: string;
  origin: { x: number; z: number };
  meshes: Record<
    string,
    {
      vertices: number;
      triangles: number;
      indexBytes: number;
      attributes: { name: string; itemSize: number; normalized: boolean }[];
    }
  >;
  instances: Record<string, { count: number; attributes: { name: string; itemSize: number }[] }>;
  extra?: unknown;
  box?: { min: [number, number, number]; max: [number, number, number] };
}

const asSource = (geometry: BufferGeometry): MeshSource => ({
  attributes: geometry.attributes as unknown as MeshSource['attributes'],
  index: geometry.index,
});

/** A layer tile's file (before gzip), or null when the content holds nothing. */
export function encodeLayerTile(
  layer: string,
  key: string,
  origin: { x: number; z: number },
  content: LayerTileContent,
): { bytes: Uint8Array; meta: LayerTileMeta } | null {
  const arrays: Record<string, TiledArray> = {};
  const meta: LayerTileMeta = { layer, key, origin, meshes: {}, instances: {} };
  const min: [number, number, number] = [Infinity, Infinity, Infinity],
    max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const [name, geometry] of Object.entries(content.meshes ?? {})) {
    const source = geometry instanceof BufferGeometry ? asSource(geometry) : geometry;
    if (!source?.attributes.position?.array.length) continue;
    const mesh = welded(source, origin);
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
      arrays[`m:${name}:${attribute}`] = a.array;
    arrays[`m:${name}:index`] = planes(mesh.index);
    any = true;
  }
  for (const [set, attributes] of Object.entries(content.instances ?? {})) {
    const entries = Object.entries(attributes);
    if (!entries.length) continue;
    const [first, a0] = entries[0]!;
    const count = a0.array.length / a0.itemSize;
    if (!count) continue;
    for (const [name, a] of entries) {
      if (a.array.length !== count * a.itemSize)
        throw new Error(`layer ${layer}: ${set} ${name} is not ${count} (from ${first})`);
      arrays[`i:${set}:${name}`] = a.array;
    }
    meta.instances[set] = {
      count,
      attributes: entries.map(([name, a]) => ({ name, itemSize: a.itemSize })),
    };
    any = true;
  }
  if (content.extra !== undefined) {
    meta.extra = content.extra;
    any = true;
  }
  if (!any) return null;
  if (min[0] <= max[0]) meta.box = { min, max };
  return { bytes: encodeTiled(LAYER_KIND, meta, arrays), meta };
}

/** A layer tile from its file (after gunzip); the arrays are views on its bytes. */
export function decodeLayerTile(bytes: Uint8Array): LayerTile {
  const tiled = decodeTiled<LayerTileMeta>(bytes);
  if (tiled.kind !== LAYER_KIND) throw new Error(`Not a layer tile: ${tiled.kind}`);
  const meta = tiled.meta;
  const meshes: Record<string, PlainMesh> = {};
  for (const [name, { attributes, indexBytes }] of Object.entries(meta.meshes)) {
    const index = tiled.arrays[`m:${name}:index`];
    if (!(index instanceof Uint8Array)) throw new Error(`layer tile: no index for ${name}`);
    const mesh: PlainMesh = { attributes: {}, index: unplanes(index, indexBytes) };
    for (const { name: attribute, itemSize, normalized } of attributes) {
      const array = tiled.arrays[`m:${name}:${attribute}`];
      if (!array) throw new Error(`layer tile: no ${name} ${attribute}`);
      mesh.attributes[attribute] = { array, itemSize, normalized };
    }
    meshes[name] = mesh;
  }
  const instances: LayerTile['instances'] = {};
  for (const [set, { attributes }] of Object.entries(meta.instances)) {
    const out: LayerTile['instances'][string] = {};
    for (const { name, itemSize } of attributes) {
      const array = tiled.arrays[`i:${set}:${name}`];
      if (!array) throw new Error(`layer tile: no ${set} ${name}`);
      out[name] = { array, itemSize };
    }
    instances[set] = out;
  }
  return {
    layer: meta.layer,
    key: meta.key,
    origin: meta.origin,
    meshes,
    instances,
    extra: meta.extra,
    box: meta.box,
  };
}

/** A layer's manifest (`layers/<name>/manifest.json`). */
export interface LayerManifest {
  layer: string;
  grid: 'near' | 'far' | 'ground';
  /** The grid's corner and tile size, metres (the 3D grid's corner; 500 or 2,000). */
  origin: { x: number; z: number };
  tileM: number;
  complete: boolean;
  /** TASK-584: a release's manifest, filled as its packs open (release.ts), counts its changes;
   * a view indexes it again only when this moved. Absent in a place folder's (never changes). */
  version?: number;
  tiles: Record<
    string,
    {
      bytes: number;
      raw: number;
      ms: number;
      box?: { min: [number, number, number]; max: [number, number, number] };
      triangles: number;
      instances: number;
    }
  >;
}
