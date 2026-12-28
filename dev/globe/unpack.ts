// Prototype (not for main): a tile's layers from the worker (pack.ts) as three.js objects.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataArrayTexture,
  DataTexture,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  LineLoop,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshLambertMaterial,
  MeshPhongMaterial,
  MeshStandardMaterial,
  ShaderLib,
  ShaderMaterial,
  Texture,
  type Material,
  type Object3D,
} from 'three';
import { buildingMaterial } from '../../src/render3d/context';
import { grassUniforms } from '../../src/render3d/grass';
import { paintUniforms } from '../../src/render3d/markings';
import { waterUniforms } from '../../src/render3d/water-shader';
import { skyUniforms } from '../../src/render3d/effects';
import type { Element } from '../../src/render3d/style-looks';
import { setIds } from './ids';
import type { BufferRef, PackedAttribute, PackedLayer, PackedMaterial } from './pack';
import { paintedWalls, rowTexture } from './palette';

/** Uniforms the app's modules keep one of and update as they draw: a material from the worker
 * takes these in place of the copies it came with. */
const shared: Record<string, { value: unknown }> = {
  ...grassUniforms,
  ...paintUniforms,
  ...waterUniforms,
  ...skyUniforms,
};

const arrays: Record<string, new (b: ArrayBuffer, o: number, n: number) => ArrayBufferView> = {
  Float32Array,
  Float64Array,
  Uint8Array,
  Uint8ClampedArray,
  Uint16Array,
  Uint32Array,
  Int8Array,
  Int16Array,
  Int32Array,
};
const kinds: Record<string, new () => Material> = {
  MeshLambertMaterial,
  MeshBasicMaterial,
  MeshStandardMaterial,
  MeshPhongMaterial,
  MeshDepthMaterial,
  LineBasicMaterial,
  LineDashedMaterial,
  ShaderMaterial,
};

/** The text of the app's walls, and the key three.js knows them by. The tile's first view draws its
 * walls with that material itself (tile-layer.ts), which reads the rows of palette.ts too: with those
 * and under the same key the near detail's walls take the same program, the slowest of all to
 * compile. */
let walls: { vertex: string; fragment: string; key: string } | undefined;
function wallsText() {
  if (walls) return walls;
  const material = buildingMaterial();
  const { vertexShader, fragmentShader } = ShaderLib.lambert;
  const shader = { uniforms: {}, vertexShader, fragmentShader };
  material.onBeforeCompile(shader as never, undefined as never);
  walls = {
    vertex: shader.vertexShader,
    fragment: shader.fragmentShader,
    key: material.customProgramCacheKey(),
  };
  return walls;
}
/** The near detail's walls have their colours in their vertices: rows that say nothing. */
const noRows = { value: rowTexture() };

export interface Unpacked {
  /** One group a layer. */
  layers: Map<string, Group>;
  /** The style pass's element of each object the scene names one for. */
  elements: Map<Object3D, Element>;
  dispose(): void;
}

/** Once an attribute is on the GPU its copy in memory is let go (tiles.ts does the same). */
function releaseAfterUpload(attribute: BufferAttribute) {
  attribute.onUpload(function (this: BufferAttribute) {
    (this as unknown as { array: unknown }).array = new Float32Array(0);
  });
}

export function unpack(packed: PackedLayer): Unpacked {
  const view = (ref: BufferRef) =>
    new (arrays[ref.type] ?? Float32Array)(packed.buffers[ref.buffer]!, ref.offset, ref.length);
  const attributes = new Map<string, BufferAttribute>();
  const attribute = (a: PackedAttribute) => {
    // One attribute object for one stretch of a buffer: crowns share their trees' places.
    const key = `${a.array.buffer}:${a.array.offset}:${a.array.length}:${a.itemSize}:${a.per ?? ''}`;
    let made = attributes.get(key);
    if (!made) {
      const array = view(a.array) as Float32Array;
      made =
        a.per === undefined
          ? new BufferAttribute(array, a.itemSize, a.normalized)
          : new InstancedBufferAttribute(array, a.itemSize, a.normalized, a.per);
      attributes.set(key, made);
    }
    return made;
  };
  const textures = packed.textures.map((t) => {
    let texture: Texture;
    if (t.kind === 'bitmap') texture = new Texture(t.bitmap);
    else if (t.kind === 'array')
      texture = new DataArrayTexture(view(t.data!) as Uint8Array, t.width, t.height, t.depth);
    else texture = new DataTexture(view(t.data!) as Uint8Array, t.width, t.height);
    Object.assign(texture, t.set);
    // A bitmap is the right way up already.
    if (t.kind === 'bitmap') texture.flipY = false;
    texture.repeat.set(...t.repeat);
    texture.offset.set(...t.offset);
    if (t.mipmaps)
      texture.mipmaps = t.mipmaps.map((level) => ({
        data: view(level.data),
        width: level.width,
        height: level.height,
      })) as never;
    texture.needsUpdate = true;
    return texture;
  });
  const uniformsOf = (values: Record<string, unknown>) => {
    const walk = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(walk);
      if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) {
        const record = value as Record<string, unknown>;
        if (typeof record.$texture === 'number') return textures[record.$texture];
        for (const key of Object.keys(record)) record[key] = walk(record[key]);
      }
      return value;
    };
    return Object.fromEntries(
      Object.entries(values).map(([name, value]) => [name, shared[name] ?? { value: walk(value) }]),
    );
  };
  const materials = packed.materials.map((m: PackedMaterial) => {
    const material = new (kinds[m.type] ?? MeshLambertMaterial)();
    Object.assign(material, m.set);
    for (const [key, hex] of Object.entries(m.colours))
      ((material as never)[key] as Color | undefined)?.setHex(hex);
    for (const [key, id] of Object.entries(m.maps))
      (material as never as Record<string, Texture>)[key] = textures[id]!;
    if (m.defines) material.defines = { ...m.defines };
    material.userData = m.userData;
    if (m.shader) {
      const own = material as ShaderMaterial;
      own.vertexShader = m.shader.vertex;
      own.fragmentShader = m.shader.fragment;
      own.uniforms = uniformsOf(m.shader.uniforms) as never;
    } else if (m.hook) {
      const { vertex, fragment, key } = m.hook;
      const extra = uniformsOf(m.hook.uniforms);
      material.onBeforeCompile = (shader) => {
        shader.vertexShader = vertex;
        shader.fragmentShader = fragment;
        Object.assign(shader.uniforms, extra);
      };
      const app = wallsText();
      const isWalls = app.vertex === vertex && app.fragment === fragment;
      const own = isWalls ? app.key : `globe-${key}`;
      material.customProgramCacheKey = () => own;
      if (isWalls) paintedWalls(material, noRows);
    }
    return material;
  });
  const geometries = packed.geometries.map((g) => {
    const geometry =
      g.instanceCount === undefined ? new BufferGeometry() : new InstancedBufferGeometry();
    for (const [name, a] of Object.entries(g.attributes)) geometry.setAttribute(name, attribute(a));
    if (g.index) geometry.setIndex(attribute(g.index));
    if (g.instanceCount !== undefined)
      (geometry as InstancedBufferGeometry).instanceCount = g.instanceCount;
    for (const group of g.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
    // Its bounds now: the arrays go once they are uploaded.
    if (geometry.getAttribute('position')) {
      geometry.computeBoundingSphere();
      geometry.computeBoundingBox();
    }
    return geometry;
  });

  const layers = new Map<string, Group>();
  const elements = new Map<Object3D, Element>();
  const matrix = new Matrix4();
  for (const o of packed.objects) {
    const geometry = geometries[o.geometry]!,
      material = materials[o.material]!;
    let object: Mesh | InstancedMesh | Line;
    if (o.kind === 'instanced') {
      const instanced = new InstancedMesh(geometry, material, 0);
      instanced.instanceMatrix = new InstancedBufferAttribute(
        view(o.instanceMatrix!) as Float32Array,
        16,
      );
      if (o.instanceColor) {
        instanced.instanceColor = new InstancedBufferAttribute(
          view(o.instanceColor) as Float32Array,
          o.colourSize ?? 3,
        );
      }
      instanced.count = o.count!;
      if (geometry.boundingSphere) {
        instanced.computeBoundingSphere();
        instanced.computeBoundingBox();
      }
      releaseAfterUpload(instanced.instanceMatrix);
      if (instanced.instanceColor) releaseAfterUpload(instanced.instanceColor);
      object = instanced;
    } else if (o.kind === 'mesh') object = new Mesh(geometry, material);
    else if (o.kind === 'segments') object = new LineSegments(geometry, material);
    else if (o.kind === 'loop') object = new LineLoop(geometry, material);
    else object = new Line(geometry, material);
    object.name = o.name;
    matrix.fromArray(o.matrix).decompose(object.position, object.quaternion, object.scale);
    object.renderOrder = o.renderOrder;
    object.castShadow = o.cast;
    object.receiveShadow = o.receive;
    object.frustumCulled = o.culled;
    if (o.depth !== undefined) object.customDepthMaterial = materials[o.depth]!;
    if (o.element) elements.set(object, o.element as Element);
    if (o.ids)
      setIds(object, {
        unit: o.ids.unit,
        refs: packed.refs,
        ranges: view(o.ids.ranges) as Uint32Array,
      });
    let group = layers.get(o.layer);
    if (!group) {
      group = new Group();
      group.name = o.layer;
      layers.set(o.layer, group);
    }
    group.add(object);
  }
  for (const made of attributes.values()) releaseAfterUpload(made);
  // The message's hold on the buffers goes too: each lives as long as the attributes on it.
  packed.buffers.length = 0;
  return {
    layers,
    elements,
    dispose() {
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      for (const texture of textures) texture.dispose();
    },
  };
}
