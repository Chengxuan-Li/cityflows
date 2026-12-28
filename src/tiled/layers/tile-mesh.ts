import {
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  type BufferAttribute,
  type Material,
} from 'three';
import { toBufferGeometry } from '../three-adapter';
import type { LayerTile, StyleRole } from './types';

/**
 * Tiled region: helpers the step-3 layers share (monorail, waterworks).
 */

/** The triangles of `geometry` (any, its attributes plain) whose middle lies in the box, half
 * open (min included, max not), each whole: every triangle of a mesh built whole goes to one
 * tile, so two tiles' parts neither gap nor double. Null when none does. */
export function ownTriangles(
  geometry: BufferGeometry,
  box: { minX: number; minY: number; maxX: number; maxY: number },
): BufferGeometry | null {
  const source = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = source.getAttribute('position');
  const attributes = Object.entries(source.attributes).map(([name, a]) => ({
    name,
    array: a.array,
    itemSize: a.itemSize,
    out: [] as number[],
  }));
  for (let v = 0; v + 2 < p.count; v += 3) {
    const x = (p.getX(v) + p.getX(v + 1) + p.getX(v + 2)) / 3,
      z = (p.getZ(v) + p.getZ(v + 1) + p.getZ(v + 2)) / 3;
    if (x < box.minX || x >= box.maxX || z < box.minY || z >= box.maxY) continue;
    for (const { array, itemSize, out } of attributes)
      for (let k = v * itemSize; k < (v + 3) * itemSize; k++) out.push(array[k]!);
  }
  if (source !== geometry) source.dispose();
  if (!attributes[0]?.out.length) return null;
  const out = new BufferGeometry();
  for (const { name, itemSize, out: values } of attributes)
    out.setAttribute(name, new Float32BufferAttribute(values, itemSize));
  return out;
}

/** A tile's mesh `name` in `material`, placed at the tile's corner, its bounds computed and its
 * arrays let go once uploaded; tagged `role` for the drawn styles. Null when the tile has none. */
export function tileMesh(
  tile: LayerTile,
  name: string,
  material: Material,
  role: StyleRole,
  shadows: { cast: boolean; receive: boolean },
): Mesh | null {
  const plain = tile.meshes[name];
  if (!plain) return null;
  const geometry = toBufferGeometry(plain);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  for (const attribute of [...Object.values(geometry.attributes), geometry.index!])
    (attribute as BufferAttribute).onUpload(function (this: { array: unknown }) {
      this.array = null;
    });
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(tile.origin.x, 0, tile.origin.z);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.castShadow = shadows.cast;
  mesh.receiveShadow = shadows.receive;
  mesh.raycast = () => {};
  mesh.userData.styleRole = role;
  return mesh;
}
