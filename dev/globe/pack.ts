// Prototype (not for main): three.js objects built in a worker, as plain data the main thread
// can draw (unpack.ts). Buffers travel once each, by transfer. A material's shader hook cannot
// travel: it is run here on three's own shader text, and the text it leaves is sent instead.
// `shortNormals` and `indexed` make a tile's own view smaller (layout.ts).
import {
  Material,
  ShaderLib,
  UniformsUtils,
  type BufferAttribute,
  type BufferGeometry,
  type InstancedBufferAttribute,
  type InstancedMesh,
  type Mesh,
  type Object3D,
  type ShaderMaterial,
  type Texture,
} from 'three';
import type { SourceRange } from '../../src/render3d/context';
import { RefList, tableOf, type IdTable } from './ids';
import type { Packed } from './job-build';
import { repeats } from './repeats';

type Shorts = Int16Array<ArrayBuffer>;
/** Tries a normal at so many lengths. */
const LENGTHS = 128;

/** Writes a direction to `out` as whole numbers for a normalised Int16 attribute. Its length says
 * nothing, since every shader makes it one: of some lengths the one is taken whose whole numbers lie
 * nearest to the direction. That matters on a slope, where a roof's courses are laid out along the
 * normal, from an origin that may be far away. */
function shortNormal(x: number, y: number, z: number, out: Shorts, at: number) {
  const slopes = Math.abs(y) > 1e-3 && Math.abs(y) < 0.9999;
  let least = Infinity,
    best = 32767;
  // A town has some 40,000 slopes, hardly two of them the same to the bit: plain arithmetic.
  for (let i = 0; slopes && i < LENGTHS; i++) {
    const by = 32767 - 61 * i;
    const a = Math.round(x * by),
      b = Math.round(y * by),
      c = Math.round(z * by);
    const length = Math.sqrt(a * a + b * b + c * c);
    const p = a / length - x,
      q = b / length - y,
      r = c / length - z;
    const off = p * p + q * q + r * r;
    if (off >= least) continue;
    least = off;
    best = by;
  }
  out[at] = Math.round(x * best);
  out[at + 1] = Math.round(y * best);
  out[at + 2] = Math.round(z * best);
}

/** Normals in 16 bits a number, four to a vertex: the fourth is `fourth` of the vertex, -1 to 1. A
 * direction that comes again is worked out once. */
export function shortNormals(normals: Float32Array, fourth?: (vertex: number) => number) {
  const count = normals.length / 3,
    out = new Int16Array(count * 4);
  const { codes, distinct } = repeats(
    new Int32Array(normals.buffer, normals.byteOffset, normals.length),
    3,
  );
  const known = new Float32Array(distinct.buffer, distinct.byteOffset, distinct.length),
    short = new Int16Array((known.length / 3) * 4);
  for (let i = 0; i < known.length / 3; i++)
    shortNormal(known[i * 3]!, known[i * 3 + 1]!, known[i * 3 + 2]!, short, i * 4);
  let seen = 0;
  for (let i = 0; i < count; i++) {
    const from = (codes[i] ? seen - codes[i]! : seen++) * 4;
    out[i * 4] = short[from]!;
    out[i * 4 + 1] = short[from + 1]!;
    out[i * 4 + 2] = short[from + 2]!;
    if (fourth) out[i * 4 + 3] = Math.round(fourth(i) * 32767);
  }
  return out;
}

/** The same triangles in the same order with an index, and each vertex once that has the same
 * numbers as another of its object. Two objects share none, so that a table's ranges stay whole.
 * `hidden`: vertices of triangles that are left out, not 0. */
export function indexed(
  { attributes, ids }: Packed,
  hidden?: Uint8Array,
): Pick<Packed, 'attributes' | 'index' | 'ids'> {
  const lists = Object.values(attributes).map(({ array, itemSize }) => {
    const numbers = array as Uint16Array<ArrayBuffer>;
    const words = (itemSize * numbers.BYTES_PER_ELEMENT) / 4;
    // Bits as they are; what fills no whole word is small whole numbers.
    return Number.isInteger(words)
      ? {
          list: new Int32Array(
            numbers.buffer,
            numbers.byteOffset,
            numbers.length * (words / itemSize),
          ),
          size: words,
        }
      : { list: numbers, size: itemSize };
  });
  const all = lists[0]!.list.length / lists[0]!.size,
    stride = lists.reduce((sum, { size }) => sum + size, 1);
  // The corners of the triangles that stay, and the ranges they are in.
  const corners = new Uint32Array(all),
    vertices = new Int32Array(all * stride),
    ranges = ids!.ranges.slice();
  let count = 0;
  for (let r = 0; r < ranges.length; r += 3) {
    const start = ranges[r + 1]!,
      end = start + ranges[r + 2]!;
    ranges[r + 1] = count;
    for (let i = start; i < end; i++) {
      if (hidden?.[i]) continue;
      let at = count * stride;
      vertices[at++] = r;
      for (const { list, size } of lists)
        for (let k = 0; k < size; k++) vertices[at++] = list[i * size + k]!;
      corners[count++] = i;
    }
    ranges[r + 2] = count - ranges[r + 1]!;
  }
  const { codes, distinct } = repeats(vertices.subarray(0, count * stride), stride);
  const kept = distinct.length / stride;
  // The highest number of 16 bits is no vertex: WebGL takes it for the end of a strip.
  const index = kept > 0xffff ? new Uint32Array(count) : new Uint16Array(count),
    firsts = new Uint32Array(kept);
  let seen = 0;
  for (let r = 0, i = 0; r < ranges.length; r += 3) {
    ranges[r + 1] = seen;
    for (const end = i + ranges[r + 2]!; i < end; i++)
      if (codes[i]) index[i] = seen - codes[i]!;
      else {
        firsts[seen] = corners[i]!;
        index[i] = seen++;
      }
    ranges[r + 2] = seen - ranges[r + 1]!;
  }
  return {
    attributes: Object.fromEntries(
      Object.entries(attributes).map(([name, a]) => {
        const from = a.array as Float32Array;
        const array = new (from.constructor as Float32ArrayConstructor)(kept * a.itemSize);
        firsts.forEach((first, i) => {
          for (let k = 0; k < a.itemSize; k++)
            array[i * a.itemSize + k] = from[first * a.itemSize + k]!;
        });
        return [name, { ...a, array }];
      }),
    ),
    index,
    ids: { ...ids!, ranges },
  };
}

export interface BufferRef {
  buffer: number;
  /** The typed array's constructor name. */
  type: string;
  offset: number;
  length: number;
}

export interface PackedAttribute {
  array: BufferRef;
  itemSize: number;
  normalized: boolean;
  /** Instances an entry serves, for an instanced attribute. */
  per?: number;
}

export interface PackedGeometry {
  attributes: Record<string, PackedAttribute>;
  index?: PackedAttribute;
  instanceCount?: number;
  groups: { start: number; count: number; materialIndex?: number }[];
}

export interface PackedTexture {
  kind: 'data' | 'array' | 'bitmap';
  data?: BufferRef;
  bitmap?: ImageBitmap;
  width: number;
  height: number;
  depth?: number;
  mipmaps?: { data: BufferRef; width: number; height: number }[];
  /** The texture's own settings (format, type, wrap, filters and the like). */
  set: Record<string, unknown>;
  repeat: [number, number];
  offset: [number, number];
}

export interface PackedMaterial {
  type: string;
  set: Record<string, unknown>;
  colours: Record<string, number>;
  maps: Record<string, number>;
  defines?: Record<string, unknown>;
  userData: Record<string, unknown>;
  /** A lit material's shader after its hook, and the uniforms the hook added. */
  hook?: { vertex: string; fragment: string; uniforms: Record<string, unknown>; key: string };
  /** A shader material's own text and uniforms. */
  shader?: { vertex: string; fragment: string; uniforms: Record<string, unknown> };
}

export interface PackedObject {
  /** The layer of the tile it belongs to (streets, trees, water and so on). */
  layer: string;
  kind: 'mesh' | 'instanced' | 'segments' | 'loop' | 'line';
  name: string;
  geometry: number;
  material: number;
  depth?: number;
  /** Its place under the layer's root. */
  matrix: number[];
  count?: number;
  instanceMatrix?: BufferRef;
  instanceColor?: BufferRef;
  colourSize?: number;
  renderOrder: number;
  cast: boolean;
  receive: boolean;
  culled: boolean;
  /** The style pass's element, where the scene names one for it. */
  element?: string;
  /** The objects it was made from: an `IdTable` (ids.ts) whose refs are the layer's `refs`. */
  ids?: { unit: IdTable['unit']; ranges: BufferRef };
}

export interface LayerSize {
  objects: number;
  triangles: number;
  /** Bytes of the buffers the layer brought (a buffer two layers share counts for the first). */
  bytes: number;
  /** Objects left out: a kind this file does not carry. */
  skipped: number;
}

export interface PackedLayer {
  objects: PackedObject[];
  geometries: PackedGeometry[];
  materials: PackedMaterial[];
  textures: PackedTexture[];
  buffers: ArrayBuffer[];
  sizes: Record<string, LayerSize>;
  /** The source refs the objects' `ids` number, each once. */
  refs: string[];
}

/** The objects of a layer of which a corner, or an instance's place, is NaN or infinite: each by its
 * layer, its number and its name. Read before the buffers are handed over. */
export function nowhereIn({ objects, geometries, buffers }: PackedLayer) {
  const bad = (ref: BufferRef | undefined, what: string) => {
    if (ref?.type !== 'Float32Array') return [];
    const values = new Float32Array(buffers[ref.buffer]!, ref.offset, ref.length);
    let n = 0;
    for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) n++;
    return n ? [`${n} of ${values.length} numbers of its ${what}`] : [];
  };
  return objects.flatMap(({ layer, name, geometry, instanceMatrix }, i) =>
    [
      ...bad(geometries[geometry]!.attributes.position?.array, 'positions'),
      ...bad(instanceMatrix, 'places'),
    ].map((what) => `${layer}, object ${i} "${name}": ${what}`),
  );
}

const copied = [
  'name',
  'opacity',
  'transparent',
  'side',
  'vertexColors',
  'depthWrite',
  'depthTest',
  'depthFunc',
  'colorWrite',
  'alphaTest',
  'alphaHash',
  'alphaToCoverage',
  'polygonOffset',
  'polygonOffsetFactor',
  'polygonOffsetUnits',
  'blending',
  'blendSrc',
  'blendDst',
  'blendEquation',
  'premultipliedAlpha',
  'flatShading',
  'wireframe',
  'fog',
  'toneMapped',
  'forceSinglePass',
  'stencilWrite',
  'stencilFunc',
  'stencilRef',
  'stencilFuncMask',
  'stencilWriteMask',
  'stencilFail',
  'stencilZFail',
  'stencilZPass',
  'dithering',
  'emissiveIntensity',
  'roughness',
  'metalness',
  'shininess',
  'reflectivity',
  'linewidth',
  'dashSize',
  'gapSize',
  'scale',
  'depthPacking',
  'lights',
  'clipping',
] as const;
const textureSettings = [
  'format',
  'type',
  'internalFormat',
  'wrapS',
  'wrapT',
  'magFilter',
  'minFilter',
  'colorSpace',
  'generateMipmaps',
  'flipY',
  'anisotropy',
  'unpackAlignment',
  'premultiplyAlpha',
] as const;
const libs: Record<string, keyof typeof ShaderLib> = {
  MeshLambertMaterial: 'lambert',
  MeshBasicMaterial: 'basic',
  MeshStandardMaterial: 'physical',
  MeshPhongMaterial: 'phong',
  MeshDepthMaterial: 'depth',
};

const hash = (text: string) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
};

/** Buffers smaller than this are copied, not handed over: a generator may keep one for its next
 * call (a tree kit's shape, a texture), and a buffer handed over is gone here. */
const KEEP_BELOW = 512 * 1024;

/** Collects a tile's drawable objects, layer by layer, for one message. */
export class Packer {
  private buffers = new Map<ArrayBufferLike, number>();
  private geometries = new Map<BufferGeometry, number>();
  private materials = new Map<Material, number>();
  private textures = new Map<Texture, number>();
  private kept = new Set<number>();
  private size: LayerSize = { objects: 0, triangles: 0, bytes: 0, skipped: 0 };
  private refs = new RefList();
  readonly layer: PackedLayer = {
    objects: [],
    geometries: [],
    materials: [],
    textures: [],
    buffers: [],
    sizes: {},
    refs: this.refs.list,
  };

  private ref(
    array: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number },
    keep = false,
  ): BufferRef {
    let buffer = this.buffers.get(array.buffer);
    if (buffer === undefined) {
      buffer = this.layer.buffers.length;
      this.buffers.set(array.buffer, buffer);
      this.layer.buffers.push(array.buffer as ArrayBuffer);
      this.size.bytes += array.buffer.byteLength;
    }
    if (keep) this.kept.add(buffer);
    return {
      buffer,
      type: (array as object).constructor.name,
      offset: array.byteOffset,
      length: array.length,
    };
  }

  private attribute(attribute: BufferAttribute): PackedAttribute {
    const instanced = attribute as InstancedBufferAttribute;
    return {
      array: this.ref(attribute.array as Float32Array),
      itemSize: attribute.itemSize,
      normalized: attribute.normalized,
      ...(instanced.isInstancedBufferAttribute && { per: instanced.meshPerAttribute }),
    };
  }

  private geometry(geometry: BufferGeometry) {
    let id = this.geometries.get(geometry);
    if (id !== undefined) return id;
    const attributes: PackedGeometry['attributes'] = {};
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      if ((attribute as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute)
        throw new Error('interleaved attribute');
      attributes[name] = this.attribute(attribute as BufferAttribute);
    }
    const instances = (geometry as { instanceCount?: number }).instanceCount;
    id = this.layer.geometries.length;
    this.geometries.set(geometry, id);
    this.layer.geometries.push({
      attributes,
      ...(geometry.index && { index: this.attribute(geometry.index) }),
      ...(instances !== undefined && Number.isFinite(instances) && { instanceCount: instances }),
      groups: geometry.groups.map((group) => ({ ...group })),
    });
    return id;
  }

  private texture(texture: Texture) {
    let id = this.textures.get(texture);
    if (id !== undefined) return id;
    const image = texture.image as {
      data?: Float32Array;
      width: number;
      height: number;
      depth?: number;
      transferToImageBitmap?: () => ImageBitmap;
    };
    const set: Record<string, unknown> = {};
    for (const key of textureSettings) set[key] = (texture as never)[key];
    const packed: PackedTexture = {
      kind: image.data
        ? (texture as { isDataArrayTexture?: boolean }).isDataArrayTexture
          ? 'array'
          : 'data'
        : 'bitmap',
      width: image.width,
      height: image.height,
      ...(image.depth !== undefined && { depth: image.depth }),
      set,
      repeat: [texture.repeat.x, texture.repeat.y],
      offset: [texture.offset.x, texture.offset.y],
    };
    if (image.data) packed.data = this.ref(image.data, true);
    else if (image.transferToImageBitmap) {
      // A canvas the generator drew on: its picture, read without emptying the canvas.
      const copy = new OffscreenCanvas(image.width, image.height);
      const context = copy.getContext('2d')!;
      // three.js turns a canvas for such a texture as it is uploaded, and no bitmap: turned here.
      if (texture.flipY) {
        context.translate(0, image.height);
        context.scale(1, -1);
      }
      context.drawImage(image as unknown as OffscreenCanvas, 0, 0);
      packed.bitmap = copy.transferToImageBitmap();
    } else throw new Error('texture without data');
    const mipmaps = texture.mipmaps as { data: Float32Array; width: number; height: number }[];
    if (mipmaps?.length && mipmaps.every((level) => level.data))
      packed.mipmaps = mipmaps.map((level) => ({
        data: this.ref(level.data, true),
        width: level.width,
        height: level.height,
      }));
    id = this.layer.textures.length;
    this.textures.set(texture, id);
    this.layer.textures.push(packed);
    return id;
  }

  /** Uniform values as plain data; a texture as its number in the layer. */
  private uniforms(uniforms: Record<string, { value: unknown }>, skip?: Set<string>) {
    const walk = (value: unknown): unknown => {
      if (value && (value as Texture).isTexture)
        return { $texture: this.texture(value as Texture) };
      if (Array.isArray(value)) return value.map(walk);
      if (ArrayBuffer.isView(value)) return (value as Float32Array).slice();
      if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) if (typeof v !== 'function') out[k] = walk(v);
        return out;
      }
      return typeof value === 'function' ? undefined : value;
    };
    const out: Record<string, unknown> = {};
    for (const [name, uniform] of Object.entries(uniforms))
      if (!skip?.has(name)) out[name] = walk(uniform?.value);
    return out;
  }

  private material(material: Material) {
    let id = this.materials.get(material);
    if (id !== undefined) return id;
    const set: Record<string, unknown> = {};
    for (const key of copied) {
      const value = (material as never)[key] as unknown;
      if (value !== undefined && typeof value !== 'object') set[key] = value;
    }
    const colours: Record<string, number> = {};
    for (const key of ['color', 'emissive', 'specular']) {
      const colour = (material as never)[key] as { getHex?: () => number } | undefined;
      if (colour?.getHex) colours[key] = colour.getHex();
    }
    const maps: Record<string, number> = {};
    for (const key of ['map', 'emissiveMap', 'alphaMap']) {
      const map = (material as never)[key] as Texture | null | undefined;
      if (map) maps[key] = this.texture(map);
    }
    let userData: Record<string, unknown> = {};
    try {
      userData = JSON.parse(JSON.stringify(material.userData ?? {})) as Record<string, unknown>;
    } catch {
      /* Not plain data: left out. */
    }
    const packed: PackedMaterial = { type: material.type, set, colours, maps, userData };
    if (material.defines && Object.keys(material.defines).length)
      packed.defines = { ...material.defines };
    const own = material as ShaderMaterial;
    if (own.isShaderMaterial)
      packed.shader = {
        vertex: own.vertexShader,
        fragment: own.fragmentShader,
        uniforms: this.uniforms(own.uniforms),
      };
    else if (material.onBeforeCompile !== Material.prototype.onBeforeCompile) {
      const base = ShaderLib[libs[material.type] ?? 'lambert']!;
      const shader = {
        name: material.type,
        uniforms: UniformsUtils.clone(base.uniforms) as Record<string, { value: unknown }>,
        vertexShader: base.vertexShader,
        fragmentShader: base.fragmentShader,
        defines: { ...(material.defines ?? {}) },
      };
      const before = new Set(Object.keys(shader.uniforms));
      material.onBeforeCompile(shader as never, undefined as never);
      packed.hook = {
        vertex: shader.vertexShader,
        fragment: shader.fragmentShader,
        uniforms: this.uniforms(shader.uniforms, before),
        key: hash(shader.vertexShader + shader.fragmentShader),
      };
    }
    id = this.layer.materials.length;
    this.materials.set(material, id);
    this.layer.materials.push(packed);
    return id;
  }

  /** Adds the visible drawables under `root` to a layer. `elements` names the style pass's
   * element of an object and everything under it; the nearest named ancestor wins. An object whose
   * generator says what it was made from (`userData.sources`) keeps that as its `ids`. */
  add(layer: string, root: Object3D, elements?: Map<Object3D, string>, element?: string) {
    this.size = this.layer.sizes[layer] ??= { objects: 0, triangles: 0, bytes: 0, skipped: 0 };
    root.updateMatrixWorld(true);
    const visit = (object: Object3D, inherited: string | undefined) => {
      if (!object.visible) return;
      const named = elements?.get(object) ?? inherited;
      const mesh = object as Mesh & InstancedMesh;
      const line = object as { isLineSegments?: boolean; isLineLoop?: boolean; isLine?: boolean };
      const kind = mesh.isInstancedMesh
        ? 'instanced'
        : mesh.isMesh
          ? 'mesh'
          : line.isLineSegments
            ? 'segments'
            : line.isLineLoop
              ? 'loop'
              : line.isLine
                ? 'line'
                : undefined;
      if (kind && mesh.geometry && !Array.isArray(mesh.material)) {
        const position = mesh.geometry.getAttribute('position');
        if (position?.count && (kind !== 'instanced' || mesh.count > 0))
          try {
            const packed: PackedObject = {
              layer,
              kind,
              name: object.name,
              geometry: this.geometry(mesh.geometry),
              material: this.material(mesh.material),
              matrix: object.matrixWorld.toArray(),
              renderOrder: object.renderOrder,
              cast: object.castShadow,
              receive: object.receiveShadow,
              culled: object.frustumCulled,
              ...(named && { element: named }),
            };
            if (mesh.customDepthMaterial) packed.depth = this.material(mesh.customDepthMaterial);
            const each = (mesh.geometry.index?.count ?? position.count) / 3;
            if (kind === 'instanced') {
              packed.count = mesh.count;
              packed.instanceMatrix = this.ref(mesh.instanceMatrix.array as Float32Array);
              if (mesh.instanceColor) {
                packed.instanceColor = this.ref(mesh.instanceColor.array as Float32Array);
                packed.colourSize = mesh.instanceColor.itemSize;
              }
              this.size.triangles += each * mesh.count;
            } else if (kind === 'mesh') this.size.triangles += each;
            const sources = object.userData.sources as SourceRange[] | undefined;
            if (sources) {
              const { unit, ranges } = tableOf(
                sources,
                kind === 'instanced' ? 'instance' : 'vertex',
                this.refs,
              );
              packed.ids = { unit, ranges: this.ref(ranges) };
            }
            this.size.objects++;
            this.layer.objects.push(packed);
          } catch {
            this.size.skipped++;
          }
      } else if (kind) this.size.skipped++;
      for (const child of object.children) visit(child, named);
    };
    visit(root, element);
    return this;
  }

  /** The tile's layers, and what to hand over with them. */
  done(): { layer: PackedLayer; transfer: Transferable[] } {
    for (const size of Object.values(this.layer.sizes)) size.triangles = Math.round(size.triangles);
    this.layer.buffers = this.layer.buffers.map((buffer, i) =>
      this.kept.has(i) || buffer.byteLength < KEEP_BELOW ? buffer.slice(0) : buffer,
    );
    return {
      layer: this.layer,
      transfer: [
        ...this.layer.buffers,
        ...this.layer.textures.flatMap((texture) => (texture.bitmap ? [texture.bitmap] : [])),
      ],
    };
  }
}
