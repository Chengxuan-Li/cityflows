/** Instances of many tiles, chosen round what the camera looks at, in one mesh in the scene's frame. */
import { DynamicDrawUsage, InstancedBufferAttribute, type InstancedMesh } from 'three';

/** From a tile's frame to the scene's: metres and a scale. */
export interface Lie {
  x: number;
  y: number;
  k: number;
}
/** Matrices and colours of instances in a tile's frame. */
export interface Instances {
  matrices: ArrayLike<number>;
  colours: ArrayLike<number>;
}
export type Picked = [from: Instances, i: number, at: Lie][];

/** Puts the chosen instances into a mesh. */
export function fill(mesh: InstancedMesh, picked: Picked) {
  if (picked.length > mesh.instanceMatrix.count) {
    // A quarter more, so that the next few steps need no new memory.
    const room = Math.ceil(picked.length * 1.25);
    mesh.dispose();
    mesh.instanceMatrix = new InstancedBufferAttribute(new Float32Array(16 * room), 16);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(3 * room), 3);
  }
  mesh.count = picked.length;
  mesh.visible = picked.length > 0;
  if (!picked.length) return;
  const to = mesh.instanceMatrix.array,
    toColours = mesh.instanceColor!.array;
  picked.forEach(([{ matrices, colours }, i, { x, y, k }], n) => {
    for (let c = 0; c < 16; c++) to[16 * n + c] = matrices[16 * i + c]!;
    // As the tile lies: each column's x and z, and the place.
    for (const c of [0, 2, 4, 6, 8, 10]) to[16 * n + c]! *= k;
    to[16 * n + 12] = x + to[16 * n + 12]! * k;
    to[16 * n + 14] = y + to[16 * n + 14]! * k;
    for (let c = 0; c < 3; c++) toColours[3 * n + c] = colours[3 * i + c]!;
  });
  mesh.instanceMatrix.needsUpdate = mesh.instanceColor!.needsUpdate = true;
}
