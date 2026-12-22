import {
  Box3,
  BufferGeometry,
  InstancedMesh,
  Matrix4,
  Sphere,
  Vector3,
  type Material,
  type Object3D,
} from 'three';

/**
 * Tiled region, step 3 (docs/decisions/2026-12-20-large-regions-plan.md): instances of shapes
 * shared by every tile (one geometry a shape for the whole view, never a copy a tile), drawn at a
 * level of detail by their distance from the camera. A tile's instances of one shape become one
 * instanced mesh a level; each instance moves to the level its distance asks for whenever the
 * camera has moved `recountM`.
 *
 * Instance matrices are kept as layer tiles carry them: the first three columns, then the
 * translation from the tile's corner (12 floats).
 */

/** The camera moves this far before the instances are sorted into their levels again. */
export const recountM = 50;

/** A geometry the view keeps for every tile: the host leaves it undisposed when a tile goes. */
export function shared<T extends BufferGeometry>(geometry: T): T {
  geometry.userData.shared = true;
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  return geometry;
}

/** The 12 floats of `m`'s columns and its translation less `origin` (x, z). */
export function packMatrix(
  m: ArrayLike<number>,
  origin: { x: number; z: number },
  out: Float32Array,
  at: number,
) {
  for (let k = 0; k < 9; k++) out[at + k] = m[k + Math.floor(k / 3)]!;
  out[at + 9] = m[12]! - origin.x;
  out[at + 10] = m[13]!;
  out[at + 11] = m[14]! - origin.z;
}

/** Matrix `i` of packed `m`, placed at `origin`. */
export function unpackMatrix(
  m: ArrayLike<number>,
  i: number,
  origin: { x: number; z: number },
  out: Matrix4,
) {
  const k = i * 12;
  return out.set(
    m[k]!,
    m[k + 3]!,
    m[k + 6]!,
    m[k + 9]! + origin.x,
    m[k + 1]!,
    m[k + 4]!,
    m[k + 7]!,
    m[k + 10]!,
    m[k + 2]!,
    m[k + 5]!,
    m[k + 8]!,
    m[k + 11]! + origin.z,
    0,
    0,
    0,
    1,
  );
}

export interface Level {
  /** The shape at this level, or null: nothing drawn. */
  geometry: BufferGeometry | null;
  /** Up to this distance from the camera (m); the last level's is Infinity. */
  untilM: number;
}

export interface Levelled {
  meshes: InstancedMesh[];
  /** Sorts the instances into their levels for a camera at `camera` (world). */
  place(camera: Vector3): void;
}

const box = new Box3();
const sphere = new Sphere();

/** One shape's instances in a tile (packed matrices from `origin`, optional sRGB colours set by
 * `colour`), as an instanced mesh per level with a geometry. Each mesh's bounds are those of all
 * the instances at the largest of the levels' shapes, so culling holds as they move. */
export function levelled(
  levels: readonly Level[],
  matrices: ArrayLike<number>,
  origin: { x: number; z: number },
  material: Material,
  name: string,
  colour?: (mesh: InstancedMesh, i: number, to: number) => void,
): Levelled {
  const n = matrices.length / 12;
  const all = Array.from({ length: n }, (_, i) => unpackMatrix(matrices, i, origin, new Matrix4()));
  const at = all.map((m) => new Vector3().setFromMatrixPosition(m));
  let radius = 0;
  for (const level of levels)
    if (level.geometry) radius = Math.max(radius, level.geometry.boundingSphere!.radius);
  box.makeEmpty();
  // Each instance's reach: its matrix's largest scale times the shapes' radius.
  for (const m of all) {
    sphere.center.setFromMatrixPosition(m);
    sphere.radius = radius * m.getMaxScaleOnAxis();
    box.union(sphere.getBoundingBox(new Box3()));
  }
  const bounds = box.getBoundingSphere(new Sphere());
  const meshes = new Map<Level, InstancedMesh>();
  for (const level of levels) {
    if (!level.geometry) continue;
    const mesh = new InstancedMesh(level.geometry, material, n);
    mesh.name = name;
    mesh.boundingSphere = bounds.clone();
    mesh.raycast = () => {};
    meshes.set(level, mesh);
  }
  const levelOf = (d: number) => levels.find((l) => d <= l.untilM) ?? levels.at(-1)!;
  let last: Vector3 | null = null;
  const place = (camera: Vector3) => {
    if (last && last.distanceTo(camera) < recountM) return;
    last = camera.clone();
    const counts = new Map<InstancedMesh, number>();
    for (const mesh of meshes.values()) counts.set(mesh, 0);
    for (let i = 0; i < n; i++) {
      const mesh = meshes.get(levelOf(at[i]!.distanceTo(camera)));
      if (!mesh) continue;
      const k = counts.get(mesh)!;
      mesh.setMatrixAt(k, all[i]!);
      colour?.(mesh, i, k);
      counts.set(mesh, k + 1);
    }
    for (const [mesh, count] of counts) {
      mesh.count = count;
      // An empty level is not drawn, so its shape goes to the GPU only once some tile needs it.
      mesh.visible = count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  };
  // Before the first frame: every instance at the first level, so its programs compile with it.
  for (const mesh of meshes.values()) {
    mesh.count = 0;
    mesh.visible = false;
  }
  const first = meshes.values().next().value;
  if (first) {
    for (let i = 0; i < n; i++) {
      first.setMatrixAt(i, all[i]!);
      colour?.(first, i, i);
    }
    first.count = n;
    first.visible = n > 0;
  }
  return { meshes: [...meshes.values()], place };
}

/** Objects of the view's tiles that a frame updates: dropped once the host has dropped them (they
 * were in the scene and are no longer). */
export class LiveTiles<T extends { root: Object3D }> {
  private readonly tiles = new Map<T, boolean>();
  constructor(private readonly drop?: (tile: T) => void) {}
  add(tile: T) {
    this.tiles.set(tile, false);
  }
  /** The tiles in the scene and shown. */
  *shown(): Generator<T> {
    for (const [tile, seen] of this.tiles) {
      const root = tile.root;
      if (!root.parent) {
        if (seen) {
          this.tiles.delete(tile);
          this.drop?.(tile);
        }
        continue;
      }
      if (!seen) this.tiles.set(tile, true);
      if (root.visible) yield tile;
    }
  }
  /** Every tile still held (for disposing). */
  all() {
    return [...this.tiles.keys()];
  }
}
