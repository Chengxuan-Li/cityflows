import { BufferAttribute, BufferGeometry, Box3, Sphere, Vector3 } from 'three';
import type { MeshKind, MeshSource, PlainMesh } from './geometry3d';

/**
 * The tiled core's one tie to three (docs/decisions/2026-12-28-shared-basis.md, cut 6): the
 * formats read and write plain arrays (geometry3d.ts, layers/format.ts), so they decode in a
 * worker without three (tile-protocol.ts, TASK-704); a view makes its geometries here, and a build
 * cuts the far layer here.
 */

export interface GeometryOptions {
  /** Its bounds from a tile's box (world metres, y up) and corner, without a pass over the
   * positions; `pad` metres more on the sphere (the far buildings' ridges rise in their shader). */
  bounds?: {
    box: { min: readonly number[]; max: readonly number[] };
    origin: { x: number; z: number };
    pad?: number;
  };
  /** Let the arrays go once they are on the GPU (`releaseAfterUpload`). */
  release?: boolean;
}

/** Once an attribute is on the GPU its array is let go (an empty one of its type in its place:
 * its `count` stays). Its bytes, counted before, are then the GPU's. */
export function releaseAfterUpload(attribute: BufferAttribute) {
  attribute.onUpload(function (this: BufferAttribute) {
    const Type = this.array.constructor as new (n: number) => BufferAttribute['array'];
    this.array = new Type(0);
  });
}

/** A decoded mesh as a three geometry, its positions from the tile's corner (place the mesh there). */
export function toBufferGeometry(mesh: PlainMesh, options: GeometryOptions = {}): BufferGeometry {
  const geometry = new BufferGeometry();
  for (const [name, { array, itemSize, normalized }] of Object.entries(mesh.attributes))
    geometry.setAttribute(name, new BufferAttribute(array, itemSize, normalized));
  geometry.setIndex(new BufferAttribute(mesh.index, 1));
  const { bounds } = options;
  if (bounds) {
    const { box, origin } = bounds;
    geometry.boundingBox = new Box3(
      new Vector3(box.min[0]! - origin.x, box.min[1]!, box.min[2]! - origin.z),
      new Vector3(box.max[0]! - origin.x, box.max[1]!, box.max[2]! - origin.z),
    );
    geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new Sphere());
    geometry.boundingSphere.radius += bounds.pad ?? 0;
  }
  if (options.release) {
    for (const attribute of Object.values(geometry.attributes))
      releaseAfterUpload(attribute as BufferAttribute);
    releaseAfterUpload(geometry.index!);
  }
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
