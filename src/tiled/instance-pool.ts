import {
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';

/**
 * The tiled 3D view's instanced things drawn across tiles (2026-12-23, A2 frame time). The layers
 * make one instanced mesh a kind a tile (a lamp pole, a sign post, a roof's tank, a shrub's
 * shape), so central Frankfurt's near tiles draw each kind some twenty times, a draw each, and
 * the frame is bound by its draws. Here the shown instances of every kind alike (the same
 * material, the same shape, the same shadows, order and layers) are one mesh's, placed from a
 * corner of their own (the float32 instance matrices stay within a few kilometres of it), and the
 * tiles' own meshes are kept out of the drawing by their default layer. A pool is made again when
 * what it holds changes: a member shown or hidden, its instances or colours changed.
 *
 * Not pooled: transparent materials (they sort by object), meshes not frustum culled (their
 * shaders place them), shapes over `MAX_VERTICES` (the pool holds its own copy), materials with
 * an array of materials or objects with their own render hooks.
 */

const MAX_VERTICES = 4096;

export interface PoolMember {
  mesh: InstancedMesh;
  /** Whether it is to be drawn (shown, in a tile shown, not too small to see). */
  drawn: boolean;
}

/** The shape's identity: its attributes' contents, hashed (the tiles' copies of one prototype). */
const shapeKeys = new WeakMap<BufferGeometry, string>();
function shapeKey(geometry: BufferGeometry) {
  let key = shapeKeys.get(geometry);
  if (key) return key;
  let h = 2166136261;
  const mix = (v: number) => {
    h ^= v;
    h = Math.imul(h, 16777619);
  };
  const parts: string[] = [];
  for (const [name, a] of Object.entries(geometry.attributes)) {
    parts.push(`${name}:${a.itemSize}:${a.array.constructor.name}`);
    const array = a.array as ArrayLike<number>;
    for (let i = 0; i < array.length; i++) mix(Math.round(array[i]! * 4096));
  }
  const index = geometry.index?.array;
  if (index) for (let i = 0; i < index.length; i++) mix(index[i]!);
  key = `${parts.join(',')}|${index?.length ?? -1}|${h >>> 0}`;
  shapeKeys.set(geometry, key);
  return key;
}

/** Whether `mesh` may be pooled. */
export function poolable(mesh: InstancedMesh) {
  const m = mesh.material as Material;
  return (
    !Array.isArray(mesh.material) &&
    !m.transparent &&
    mesh.frustumCulled &&
    mesh.onBeforeRender === InstancedMesh.prototype.onBeforeRender &&
    !mesh.morphTexture &&
    !Object.keys(mesh.geometry.morphAttributes).length &&
    (mesh.geometry.getAttribute('position')?.count ?? Infinity) <= MAX_VERTICES
  );
}

interface Pool {
  mesh: InstancedMesh | null;
  members: InstancedMesh[];
  /** What it was made from: each member and its instances' and colours' versions. */
  made: string;
}

export function createInstancePools(options: {
  /** Where the pools are drawn. */
  parent: Object3D;
  /** A pool made, from its first member (its part in the drawn style, its shadow's material). */
  made(pool: InstancedMesh, from: InstancedMesh): void;
  /** A pool dropped. */
  dropped(pool: InstancedMesh): void;
}) {
  const pools = new Map<string, Pool>();
  const ids = new WeakMap<InstancedMesh, number>();
  let next = 0;
  const idOf = (mesh: InstancedMesh) => {
    let id = ids.get(mesh);
    if (id === undefined) ids.set(mesh, (id = next++));
    return id;
  };
  const corner = new Matrix4();
  const relative = new Matrix4();
  const instance = new Matrix4();

  const keys = new WeakMap<InstancedMesh, string>();
  function keyOf(mesh: InstancedMesh) {
    let key = keys.get(mesh);
    if (!key) keys.set(mesh, (key = makeKey(mesh)));
    return key;
  }
  function makeKey(mesh: InstancedMesh) {
    const m = mesh.material as Material;
    return [
      m.id,
      shapeKey(mesh.geometry),
      mesh.castShadow,
      mesh.receiveShadow,
      mesh.renderOrder,
      // Without the default layer, which the pool keeps the members out of the drawing by.
      mesh.layers.mask | 1,
      !!mesh.instanceColor,
    ].join('|');
  }

  function make(pool: Pool) {
    const members = pool.members;
    let count = 0;
    for (const m of members) count += m.count;
    const first = members[0]!;
    if (pool.mesh && pool.mesh.instanceMatrix.count < count) drop(pool);
    if (!pool.mesh) {
      let size = 16;
      while (size < count) size *= 2;
      const mesh = new InstancedMesh(first.geometry.clone(), first.material, size);
      if (first.instanceColor)
        mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(size * 3), 3);
      mesh.castShadow = first.castShadow;
      mesh.receiveShadow = first.receiveShadow;
      mesh.renderOrder = first.renderOrder;
      mesh.layers.mask = first.layers.mask | 1;
      mesh.matrixAutoUpdate = false;
      mesh.raycast = () => {};
      // Its corner: the first member's, to the kilometre.
      first.updateWorldMatrix(true, false);
      const e = first.matrixWorld.elements;
      mesh.position.set(Math.round(e[12]! / 1000) * 1000, 0, Math.round(e[14]! / 1000) * 1000);
      mesh.updateMatrix();
      mesh.updateMatrixWorld(true);
      options.parent.add(mesh);
      options.made(mesh, first);
      pool.mesh = mesh;
    }
    const mesh = pool.mesh;
    corner.copy(mesh.matrixWorld).invert();
    const out = mesh.instanceMatrix.array as Float32Array;
    const colours = mesh.instanceColor?.array as Float32Array | undefined;
    let at = 0;
    for (const m of members) {
      m.updateWorldMatrix(true, false);
      relative.multiplyMatrices(corner, m.matrixWorld);
      const source = m.instanceMatrix.array as Float32Array;
      // (A layer's colours may be bytes, normalised: read as numbers 0 to 1.)
      const tint = m.instanceColor;
      for (let i = 0; i < m.count; i++, at++) {
        instance.fromArray(source, 16 * i).premultiply(relative);
        instance.toArray(out, 16 * at);
        if (colours && tint) {
          colours[3 * at] = tint.getX(i);
          colours[3 * at + 1] = tint.getY(i);
          colours[3 * at + 2] = tint.getZ(i);
        }
      }
    }
    mesh.count = count;
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, 16 * count);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, 3 * count);
      mesh.instanceColor.needsUpdate = true;
    }
    mesh.boundingSphere = null;
    mesh.boundingBox = null;
  }

  function drop(pool: Pool) {
    if (!pool.mesh) return;
    pool.mesh.removeFromParent();
    options.dropped(pool.mesh);
    pool.mesh.geometry.dispose();
    pool.mesh.dispose();
    pool.mesh = null;
  }

  return {
    /** Once a frame: every poolable mesh of the tiles in the scene, and whether it is drawn. */
    update(members: Iterable<PoolMember>) {
      const drawn = new Map<string, InstancedMesh[]>();
      for (const { mesh, drawn: on } of members) {
        // Each member out of the drawing by its default layer; the pool draws its instances.
        mesh.layers.disable(0);
        if (!on || !mesh.count) continue;
        const key = keyOf(mesh);
        const list = drawn.get(key);
        if (list) list.push(mesh);
        else drawn.set(key, [mesh]);
      }
      for (const [key, pool] of pools)
        if (!drawn.has(key)) {
          drop(pool);
          pools.delete(key);
        }
      for (const [key, members] of drawn) {
        let pool = pools.get(key);
        if (!pool) pools.set(key, (pool = { mesh: null, members, made: '' }));
        pool.members = members;
        const made = members
          .map(
            (m) =>
              `${idOf(m)}:${m.count}:${m.instanceMatrix.version}:${m.instanceColor?.version ?? 0}`,
          )
          .join();
        if (made === pool.made && pool.mesh) continue;
        pool.made = made;
        make(pool);
      }
    },
    stats() {
      let meshes = 0,
        members = 0;
      for (const pool of pools.values()) {
        meshes++;
        members += pool.members.length;
      }
      return { pools: meshes, members };
    },
    dispose() {
      for (const pool of pools.values()) drop(pool);
      pools.clear();
    },
  };
}
