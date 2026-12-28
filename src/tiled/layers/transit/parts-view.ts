import {
  BufferAttribute,
  BufferGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  type Material,
  type Object3D,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { groundTier, setGroundTier } from '../../../render3d/ground-depth';
import { thinPaint } from '../../../render3d/markings';
import { fadePaint } from '../../../render3d/track-detail';
import { surfaceTexture } from '../../../render3d/vegetation';
import { toBufferGeometry } from '../../three-adapter';
import type { LayerTile, StyleRole } from '../types';
import type { MaterialDesc, PartDesc } from './parts';

/**
 * Tiled region, phase D, transit (page): a tile's parts (parts.ts) made again as the app made
 * them, with materials shared across tiles (the host disposes geometries, never materials).
 */

/** Within this distance of the camera the rail paint the track detail replaces is discarded
 * (track-detail.ts `fadePaint`); the near view sets it each frame. */
export const paintRadius = { value: 0 };

export class Materials {
  private readonly made = new Map<string, Material>();
  get(desc: MaterialDesc): Material {
    const key = JSON.stringify(desc);
    let m = this.made.get(key);
    if (!m) this.made.set(key, (m = make(desc)));
    return m;
  }
  dispose() {
    for (const m of this.made.values()) m.dispose();
    this.made.clear();
  }
}

function make(d: MaterialDesc): Material {
  const common = {
    color: d.color,
    ...(d.transparent ? { transparent: true } : {}),
    ...(d.opacity !== undefined ? { opacity: d.opacity } : {}),
    ...(d.depthWrite === false ? { depthWrite: false } : {}),
    ...(d.depthTest === false ? { depthTest: false } : {}),
    ...(d.blending !== undefined ? { blending: d.blending as 1 } : {}),
  };
  let m: Material;
  if (d.type === 'line') m = new LineBasicMaterial(common);
  else {
    const face = {
      ...common,
      ...(d.vertexColors ? { vertexColors: true } : {}),
      ...(d.side !== undefined ? { side: d.side as 0 } : {}),
    };
    m =
      d.type === 'basic'
        ? new MeshBasicMaterial(face)
        : new MeshLambertMaterial({
            ...face,
            ...(d.emissive !== undefined
              ? { emissive: d.emissive, emissiveIntensity: d.emissiveIntensity ?? 1 }
              : {}),
          });
  }
  if (d.colorWrite === false) m.colorWrite = false;
  if (d.stencil) {
    const [write, ref, func, zpass, fail, zfail, writeMask, funcMask] = d.stencil;
    Object.assign(m, {
      stencilWrite: write,
      stencilRef: ref,
      stencilFunc: func,
      stencilZPass: zpass,
      stencilFail: fail,
      stencilZFail: zfail,
      stencilWriteMask: writeMask,
      stencilFuncMask: funcMask,
    });
  }
  if (d.polygonOffset) {
    m.polygonOffset = true;
    [m.polygonOffsetFactor, m.polygonOffsetUnits] = d.polygonOffset;
  }
  if (d.lit) m.userData.lit = true;
  switch (d.hook) {
    case 'paint-fade':
      fadePaint(m, paintRadius);
      break;
    case 'tier-apron':
    case 'tier-taxiway':
    case 'tier-runway':
      setGroundTier(m, groundTier[d.hook.slice(5) as 'apron' | 'taxiway' | 'runway']);
      break;
    case 'thin-paint':
      thinPaint(m);
      break;
    case 'asphalt':
      (m as MeshLambertMaterial).map = surfaceTexture('asphalt');
      break;
  }
  return m;
}

/** An instanced part's base geometry from its sets. */
function baseGeometry(tile: LayerTile, key: string) {
  const geometry = new BufferGeometry();
  for (const [name, { array, itemSize }] of Object.entries(tile.instances[`${key}~g`] ?? {}))
    geometry.setAttribute(name, new BufferAttribute(array, itemSize));
  const index = tile.instances[`${key}~i`]?.index;
  if (index) geometry.setIndex(new BufferAttribute(index.array, 1));
  return geometry;
}

/** Places `object` at the tile's corner, once. */
export function atCorner<T extends Object3D>(object: T, tile: LayerTile): T {
  object.position.set(tile.origin.x, 0, tile.origin.z);
  object.matrixAutoUpdate = false;
  object.updateMatrix();
  return object;
}

/** The tile's parts, one group a role (its `userData.styleRole`), each part its child by name.
 * The opaque meshes alike (their material, name, order, shadows and culling) are one mesh: a
 * level crossing is some thirty small parts, and central Frankfurt's near tiles had 528 of them,
 * each a draw. */
export function partObjects(tile: LayerTile, parts: readonly PartDesc[], materials: Materials) {
  const groups = new Map<StyleRole, Group>();
  /** Each part drawn, with the parts merged into it (itself first). */
  const drawn = new Map<PartDesc, PartDesc[]>();
  const alike = new Map<string, PartDesc[]>();
  for (const part of parts) {
    const plain = tile.meshes[part.key];
    if (part.kind !== 'mesh' || part.material.transparent || !plain) {
      drawn.set(part, [part]);
      continue;
    }
    // Alike to the last attribute: mergeGeometries joins only meshes with the same ones.
    const look = { ...part, key: undefined };
    const attributes = Object.entries(plain.attributes).map(
      ([name, a]) => `${name}:${a.itemSize}:${a.normalized}:${a.array.constructor.name}`,
    );
    const key = JSON.stringify([look, attributes]);
    const list = alike.get(key);
    if (list) list.push(part);
    else {
      const first = [part];
      alike.set(key, first);
      drawn.set(part, first);
    }
  }
  for (const [part, joined] of drawn) {
    const material = materials.get(part.material);
    let object: Mesh | LineSegments | InstancedMesh;
    if (part.kind === 'instanced') {
      const set = tile.instances[part.key];
      if (!set?.m) continue;
      const m = set.m.array;
      const count = m.length / 12;
      const mesh = new InstancedMesh(baseGeometry(tile, part.key), material, count);
      const e = mesh.instanceMatrix.array as Float32Array;
      for (let i = 0; i < count; i++) {
        const s = i * 12,
          t = i * 16;
        for (let c = 0; c < 3; c++)
          for (let r = 0; r < 3; r++) e[t + c * 4 + r] = m[s + c * 3 + r]!;
        e[t + 3] = e[t + 7] = e[t + 11] = 0;
        e[t + 12] = m[s + 9]!;
        e[t + 13] = m[s + 10]!;
        e[t + 14] = m[s + 11]!;
        e[t + 15] = 1;
      }
      if (set.c) mesh.instanceColor = new InstancedBufferAttribute(set.c.array, 3, true);
      object = mesh;
    } else {
      const plain = tile.meshes[part.key];
      if (!plain) continue;
      const geometry =
        joined.length > 1
          ? mergeGeometries(joined.map((p) => toBufferGeometry(tile.meshes[p.key]!)))
          : toBufferGeometry(plain);
      object =
        part.kind === 'lines'
          ? new LineSegments(geometry, material as LineBasicMaterial)
          : new Mesh(geometry, material);
    }
    object.name = part.name;
    if (part.order) object.renderOrder = part.order;
    object.castShadow = !!part.cast;
    object.receiveShadow = !!part.receive;
    if (part.culled === false) object.frustumCulled = false;
    object.raycast = () => {};
    atCorner(object, tile);
    let group = groups.get(part.role);
    if (!group) {
      groups.set(part.role, (group = new Group()));
      group.userData.styleRole = part.role;
      group.name = `transit ${part.role}`;
    }
    group.add(object);
  }
  return [...groups.values()];
}
