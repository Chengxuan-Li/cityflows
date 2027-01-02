/** How a model of a place file stands: the same for the page, which draws it, and for the command that
 * checks it (bench/earth-place.ts). */
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import type { Model } from './types';

/** A model may hold so many bytes: one is loaded with its town. */
export const MODEL_BYTES = 10 * 2 ** 20;

/** From the model's own coordinates to metres about the middle of its building's box: x east, y up from
 * the ground, z south. */
export function modelMatrix({ scale = 1, turnDeg = 0, offsetM = [0, 0, 0] }: Partial<Model>) {
  const [east, north, up] = offsetM;
  return new Matrix4().compose(
    new Vector3(east, up, -north),
    new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (-turnDeg * Math.PI) / 180),
    new Vector3(scale, scale, scale),
  );
}

interface Gltf {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: {
    mesh?: number;
    children?: number[];
    matrix?: number[];
    translation?: [number, number, number];
    rotation?: [number, number, number, number];
    scale?: [number, number, number];
  }[];
  meshes?: { primitives: { attributes: { POSITION?: number } }[] }[];
  accessors?: Accessor[];
  bufferViews?: { byteOffset?: number; byteStride?: number }[];
}
interface Accessor {
  min?: number[];
  max?: number[];
  bufferView?: number;
  byteOffset?: number;
  componentType?: number;
  count?: number;
  sparse?: unknown;
}
const MAGIC = 0x46546c67,
  JSON_CHUNK = 0x4e4f534a;
/** Goes through the surfaces of a `.glb`: where the corners of each are written, and how they stand in
 * the model. `binary` is where its second chunk begins. False for a file that is none. */
export function eachPart(
  glb: ArrayBuffer,
  tell: (gltf: Gltf, corners: Accessor, here: Matrix4, binary?: number) => void,
): boolean {
  if (glb.byteLength < 20) return false;
  const view = new DataView(glb);
  if (view.getUint32(0, true) !== MAGIC || view.getUint32(16, true) !== JSON_CHUNK) return false;
  const length = view.getUint32(12, true);
  if (20 + length > glb.byteLength) return false;
  const binary = 20 + length + 8 <= glb.byteLength ? 20 + length + 8 : undefined;
  // A node has one parent at most: a file where one comes twice is none, and could be endless.
  const seen = new Set<number>();
  try {
    const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, length))) as Gltf;
    const visit = (at: number, above: Matrix4, deep = 0) => {
      const node = gltf.nodes?.[at];
      if (!node) return;
      if (seen.has(at) || deep > 50) throw new Error('not a tree');
      seen.add(at);
      const own = node.matrix
        ? new Matrix4().fromArray(node.matrix)
        : new Matrix4().compose(
            new Vector3(...(node.translation ?? [0, 0, 0])),
            new Quaternion(...(node.rotation ?? [0, 0, 0, 1])),
            new Vector3(...(node.scale ?? [1, 1, 1])),
          );
      const here = above.clone().multiply(own);
      for (const { attributes } of gltf.meshes?.[node.mesh ?? -1]?.primitives ?? []) {
        const corners = gltf.accessors?.[attributes.POSITION ?? -1];
        if (corners) tell(gltf, corners, here, binary);
      }
      for (const child of node.children ?? []) visit(child, here, deep + 1);
    };
    for (const at of gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? []) visit(at, new Matrix4());
  } catch {
    return false;
  }
  return true;
}
/** The box round a `.glb`, in its own coordinates, as its parts say it: nothing is drawn or decoded.
 * Undefined for a file that is none. */
export function boxOf(glb: ArrayBuffer): Box3 | undefined {
  const whole = new Box3();
  const read = eachPart(glb, (_, { min, max }, here) => {
    if (min?.length !== 3 || max?.length !== 3) return;
    const box = new Box3(new Vector3().fromArray(min), new Vector3().fromArray(max));
    whole.union(box.applyMatrix4(here));
  });
  return read && !whole.isEmpty() ? whole : undefined;
}

/** So far a model's height may be from what its entry says, metres or a part of it. */
const NEAR_M = 1,
  NEAR = 0.15;
/** Why a file is not the model that an entry speaks of; undefined where it is. */
export function wrongWith(model: Model, glb: ArrayBuffer, sha256: string): string | undefined {
  if (glb.byteLength > MODEL_BYTES)
    return `it is larger than ${MODEL_BYTES / 2 ** 20} MB: take out detail`;
  if (sha256 !== model.sha256) return `its sha256 is ${sha256}`;
  const box = boxOf(glb)?.applyMatrix4(modelMatrix(model));
  if (!box) return 'it is no .glb file with a surface in it';
  const highM = box.max.y;
  if (Math.abs(highM - model.heightM) > Math.max(NEAR_M, NEAR * model.heightM))
    return `it reaches ${highM.toFixed(1)} m over the ground, not ${model.heightM} m: see to its scale and its origin`;
  return undefined;
}
