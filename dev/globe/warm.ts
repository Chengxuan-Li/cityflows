// Prototype (not for main): shader programs compiled ahead of the tiles that draw with them. A
// kind of material is compiled once, in the background, from a sample that holds nothing of a tile;
// a tile joins the scene when its programs are ready, or after 2 s with stand-ins in the same
// colours, and takes its own materials back once they are. Learnt from the Frankfurt tiles
// (origin/claude/a2-round2): `warmUp`, `standIn` and `ownDepth` in src/tiled/view3d.ts, `prepare`
// in src/tiled/look.ts.
import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Line,
  LineBasicMaterial,
  LineSegments,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshLambertMaterial,
  NoBlending,
  NormalBlending,
  Points,
  RGBADepthPacking,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  type Object3D,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { hashText } from '../../src/geo/seed';
import { blendBands, buildingMaterial, groundMaterial } from '../../src/render3d/context';
import { crownTwins, leafy } from '../../src/render3d/crowns';
import { thinPaint } from '../../src/render3d/markings';
import { element as elementIds, type Element } from '../../src/render3d/style-looks';
import { elementOf, type StylePass } from '../../src/render3d/style-pass';
import { Packer } from './pack';
import type { TileLayers } from './tile-layer';
import { unpack } from './unpack';

/** The longest a tile waits for its programs before it joins with stand-ins, ms. */
export const WAIT_MS = 2000;

// The registry: no three.js, no renderer.

/** One program that one object of a tile is drawn with. */
export interface Part {
  /** Names the program: parts with the same key are drawn by the same one. */
  key: string;
  /** Compiles the kind; resolves when the GPU has it. */
  compile(): Promise<unknown>;
  /** Draws the object without the program. */
  standIn(): void;
  /** Draws it with the program again. */
  own(): void;
}

/** How a tile may join: with its own materials, with stand-ins for those still compiling, or not at
 * all, since it was dropped meanwhile. */
export type Joined = 'ready' | 'stand-in' | 'dropped';

interface Join {
  /** The parts whose program is still to come. */
  missing: Set<Part>;
  /** The wait is over: the missing parts are drawn by stand-ins. */
  late: boolean;
  drop(): void;
}

export class Registry {
  private readonly kinds = new Map<string, { ready: boolean; done: Promise<void> }>();
  private readonly queue: (() => void)[] = [];
  private asking = false;
  private readonly joins = new Map<object, Join>();

  ready(key: string) {
    return this.kinds.get(key)?.ready ?? false;
  }

  /** Compiles a kind, the first time it is asked for. A kind that fails counts as ready: three.js
   * reports the error as it draws, and no tile waits for ever. */
  ask(key: string, compile: () => Promise<unknown>): Promise<void> {
    const known = this.kinds.get(key);
    if (known) return known.done;
    const kind = { ready: false, done: Promise.resolve() };
    kind.done = new Promise<void>((resolve) => {
      const finish = () => {
        kind.ready = true;
        resolve();
      };
      this.queue.push(() => void new Promise((run) => run(compile())).then(finish, finish));
    });
    this.kinds.set(key, kind);
    this.step();
    return kind.done;
  }

  /** One kind a turn: asking costs the main thread a few milliseconds each, and a frame fits
   * between. */
  private step() {
    if (this.asking || !this.queue.length) return;
    this.asking = true;
    setTimeout(() => {
      this.asking = false;
      this.queue.shift()!();
      this.step();
    });
  }

  /** Resolves when every part's program is ready, or after `WAIT_MS` with stand-ins for those that
   * are not; each of these takes its own material back as its program arrives. */
  whenReady(owner: object, parts: readonly Part[]): Promise<Joined> {
    this.forget(owner);
    const missing = new Set(parts.filter((part) => !this.ready(part.key)));
    if (!missing.size) return Promise.resolve('ready');
    return new Promise((resolve) => {
      const end = (joined: Joined) => {
        clearTimeout(timer);
        this.joins.delete(owner);
        resolve(joined);
      };
      const join: Join = {
        missing,
        late: false,
        drop: () => {
          if (join.late) for (const part of missing) part.own();
          missing.clear();
          end('dropped');
        },
      };
      const timer = setTimeout(() => {
        join.late = true;
        for (const part of missing) part.standIn();
        resolve('stand-in');
      }, WAIT_MS);
      this.joins.set(owner, join);
      for (const part of [...missing])
        void this.ask(part.key, () => part.compile()).then(() => {
          if (!missing.delete(part)) return;
          if (join.late) part.own();
          if (!missing.size) end('ready');
        });
    });
  }

  /** Ends a wait: the owner is dropped. Its stand-ins go, so that it lets go of its own materials. */
  forget(owner: object) {
    this.joins.get(owner)?.drop();
  }

  report() {
    let ready = 0,
      standIns = 0;
    for (const kind of this.kinds.values()) if (kind.ready) ready++;
    for (const join of this.joins.values()) if (join.late) standIns += join.missing.size;
    return {
      /** Kinds asked for, and those of them whose program is ready. */
      kinds: this.kinds.size,
      ready,
      /** Tiles whose programs are not all ready, and the parts of them drawn by a stand-in. */
      waiting: this.joins.size,
      standIns,
    };
  }
}

// What makes a program.

/** The properties of the app's material types that this file reads. */
type AnyMaterial = Material &
  Partial<
    Pick<MeshLambertMaterial, 'color' | 'map' | 'emissiveMap' | 'alphaMap' | 'flatShading' | 'fog'>
  >;
type Drawn = Object3D & {
  geometry: BufferGeometry;
  material: AnyMaterial;
  instanceColor?: InstancedBufferAttribute | null;
};

const drawable = (object: Object3D): object is Drawn => {
  const o = object as Object3D & { isMesh?: true; isLine?: true; isPoints?: true };
  const material = (object as Drawn).material as Material | undefined;
  return Boolean((o.isMesh || o.isLine || o.isPoints) && material && !Array.isArray(material));
};
const isInstanced = (object: Object3D) => Boolean((object as InstancedMesh).isInstancedMesh);
const isLit = (material: Material) => material.type === 'MeshLambertMaterial';

const short = (text: string) => (text.length > 40 ? hashText(text).toString(36) : text);

/**
 * Names the program an object is drawn with: two objects with the same key are drawn by one program.
 * It holds what three.js (WebGLPrograms.js `getProgramCacheKey`) and the style pass (style-pass.ts
 * `make`) tell materials apart by, as far as the globe's objects differ in it. The rest (lights,
 * shadows, tone curve, colour space, fog) is the scene's, the same for every object of a frame.
 * Colours, textures, opacity and other uniforms are not in it. `element` is what the style pass
 * draws the object as; without one the material draws as it is.
 */
export function programKey(object: Object3D, material: Material, element?: Element): string {
  const { geometry, instanceColor } = object as Drawn;
  const m = material as AnyMaterial;
  const own = material as ShaderMaterial;
  const instanced = isInstanced(object);
  const colour = geometry.getAttribute('color');
  const normals = Boolean(geometry.getAttribute('normal'));
  // Lines, shader materials and most transparent materials keep their own shader in a drawn style.
  const styled =
    element &&
    (object as Mesh).isMesh &&
    (isLit(m) || m.type === 'MeshBasicMaterial') &&
    (!m.transparent || element === 'surroundings');
  const flags: Record<string, unknown> = {
    instanced,
    tinted: instanced && instanceColor,
    morph: Object.keys(geometry.morphAttributes).length,
    normals,
    colour: m.vertexColors,
    'colour-alpha': m.vertexColors && colour?.itemSize === 4,
    map: m.map,
    'emissive-map': m.emissiveMap,
    'alpha-map': m.alphaMap,
    both: m.side === DoubleSide,
    back: m.side === BackSide,
    // A transparent material seen from both sides is drawn in two passes, each a program.
    'two-pass': m.transparent && m.side === DoubleSide && !m.forceSinglePass,
    blended: m.transparent || m.blending !== NormalBlending || m.alphaToCoverage,
    coverage: m.alphaToCoverage,
    cutout: m.alphaTest > 0,
    hash: m.alphaHash,
    flat: m.flatShading,
    premultiplied: m.premultipliedAlpha,
    dithered: m.dithering,
    'no-fog': m.fog === false,
    'no-tone': !m.toneMapped,
    'depth-packing': (material as MeshDepthMaterial).depthPacking === RGBADepthPacking,
    overlay: styled && m.userData.overlay,
    'thin-paint': styled && m.userData.thinPaint,
  };
  return [
    own.isShaderMaterial
      ? `shader:${short(own.vertexShader + own.fragmentShader)}`
      : m.type.replace('Material', ''),
    ...(styled ? [element] : []),
    ...(styled && m.userData.surfaceKind ? [`weather:${m.userData.surfaceKind as string}`] : []),
    ...Object.keys(flags).filter((name) => flags[name]),
    ...Object.entries(m.defines ?? {}).map(([name, value]) => `${name}=${String(value)}`),
    ...(m.onBeforeCompile === Material.prototype.onBeforeCompile
      ? []
      : [short(m.customProgramCacheKey())]),
  ].join(' ');
}

// Samples and stand-ins.

const blank = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
blank.needsUpdate = true;

/** A material with the same program that holds none of the original's textures. It is never let go
 * of: three.js deletes a program with the last material that uses it, and the next tile would
 * compile it again. */
function keeperOf(material: Material): Material {
  const own = material as ShaderMaterial;
  const plain: Record<string, unknown> = {};
  for (const name of ['map', 'emissiveMap', 'alphaMap'])
    if ((material as never)[name]) plain[name] = blank;
  if (own.isShaderMaterial)
    plain.uniforms = Object.fromEntries(
      Object.keys(own.uniforms).map((name) => [name, { value: null }]),
    );
  // The original with those replaced, for `copy` to read.
  const source = Object.assign(Object.create(material) as Material, plain);
  const keeper = new (material.constructor as new () => Material)().copy(source);
  if (material.defines) keeper.defines = { ...material.defines };
  if (material.onBeforeCompile === Material.prototype.onBeforeCompile) return keeper;
  const key = material.customProgramCacheKey();
  keeper.customProgramCacheKey = () => key;
  // The hook runs once, on uniforms of its own: what stays is the text it wrote.
  let hook: Material | undefined = material;
  let text = { vertexShader: '', fragmentShader: '' };
  keeper.onBeforeCompile = (shader, renderer) => {
    if (hook) {
      const run = { ...shader, uniforms: { ...shader.uniforms } };
      hook.onBeforeCompile(run, renderer);
      text = { vertexShader: run.vertexShader, fragmentShader: run.fragmentShader };
      hook = undefined;
    }
    Object.assign(shader, text);
  };
  return keeper;
}

/** An object like `object` as far as programs go, with nothing in it: never drawn. */
function sampleOf(object: Drawn, material: Material): Object3D {
  const geometry = new BufferGeometry();
  for (const [name, { itemSize }] of Object.entries(object.geometry.attributes))
    geometry.setAttribute(name, new BufferAttribute(new Float32Array(3 * itemSize), itemSize));
  const line = object as { isLineSegments?: true; isLine?: true; isPoints?: true };
  if (line.isLineSegments) return new LineSegments(geometry, material);
  if (line.isLine) return new Line(geometry, material);
  if (line.isPoints) return new Points(geometry, material);
  if (!isInstanced(object)) return new Mesh(geometry, material);
  const sample = new InstancedMesh(geometry, material, 1);
  const size = object.instanceColor?.itemSize;
  if (size) sample.instanceColor = new InstancedBufferAttribute(new Float32Array(size), size);
  return sample;
}

const standInVertex = `
attribute vec4 color;
uniform float cfTinted;
varying vec3 vColour;
varying vec3 vFacing;
varying vec2 vAt;
void main() {
  vec4 at = vec4(position, 1.0);
  vec3 facing = normal;
  #ifdef USE_INSTANCING
    mat3 turn = mat3(instanceMatrix);
    facing = turn * (facing / vec3(dot(turn[0], turn[0]), dot(turn[1], turn[1]), dot(turn[2], turn[2])));
    at = instanceMatrix * at;
  #endif
  vColour = mix(vec3(1.0), color.rgb, cfTinted);
  #ifdef USE_INSTANCING_COLOR
    vColour *= instanceColor;
  #endif
  vFacing = normalMatrix * facing;
  vAt = uv;
  gl_Position = projectionMatrix * modelViewMatrix * at;
}`;
const standInFragment = `
#include <common>
#include <lights_pars_begin>
uniform vec3 cfColour;
uniform sampler2D cfMap;
uniform float cfLit;
uniform float cfAlpha;
varying vec3 vColour;
varying vec3 vFacing;
varying vec2 vAt;
void main() {
  vec3 light = vec3(PI);
  if (cfLit > 0.5) {
    vec3 n = normalize(vFacing) * (gl_FrontFacing ? 1.0 : -1.0);
    light = ambientLightColor;
    #if NUM_HEMI_LIGHTS > 0
      light += getHemisphereLightIrradiance(hemisphereLights[0], n);
    #endif
    #if NUM_DIR_LIGHTS > 0
      light += directionalLights[0].color * max(dot(n, directionalLights[0].direction), 0.0);
    #endif
  }
  gl_FragColor = vec4(cfColour * vColour * texture2D(cfMap, vAt).rgb * light * RECIPROCAL_PI, cfAlpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const white = new Color(0xffffff);

/** The app's walls and roofs (context.ts `buildingMaterial`), whose window grid and facades take
 * seconds to compile where the rest of a tile takes a fraction of one. */
const isWalls = (material: Material) =>
  (material.userData as { lights?: { windowShare?: unknown } }).lights?.windowShare !== undefined;

/** The walls without their window grid: the same shader and colours with the windows' varying held
 * constant, so that the compiler drops what hangs on it (view3d.ts `quickBuildings`). */
function quickWalls(walls: Material): Material {
  const quick = walls.clone();
  const key = walls.customProgramCacheKey();
  quick.onBeforeCompile = (shader, renderer) => {
    walls.onBeforeCompile(shader, renderer);
    const windows = 'varying vec3 vWindowInfo;\n';
    shader.fragmentShader = shader.fragmentShader.replace(
      windows,
      `${windows}#define vWindowInfo vec3(0.0)\n`,
    );
  };
  quick.customProgramCacheKey = () => `${key} quick`;
  return quick;
}

/** Walls get their quick likeness. Anything else, a material that draws `source`'s colour and map
 * under the scene's sun and sky, without shadows or patterns: its few programs are short. In a drawn style it carries the element in its alpha, as the
 * style's own materials do, and the style pass leaves it as it is. */
function standInOf(source: AnyMaterial, object: Drawn, element?: Element): Material {
  if (isWalls(source)) return quickWalls(source);
  const covers = !source.transparent || element === 'surroundings';
  const material = new ShaderMaterial({
    uniforms: {
      ...UniformsUtils.clone(UniformsLib.lights),
      cfColour: { value: source.color ?? white },
      // Read at each draw: a tile's painted ground may arrive while the stand-in shows.
      cfMap: {
        get value(): Texture {
          return source.map ?? blank;
        },
      },
      cfTinted: { value: source.vertexColors && object.geometry.getAttribute('color') ? 1 : 0 },
      cfLit: { value: isLit(source) && object.geometry.getAttribute('normal') ? 1 : 0 },
      cfAlpha: { value: covers ? (element ? elementIds[element] / 16 : 1) : source.opacity },
    },
  });
  // The depth, stencil and offset settings that put it where the material was.
  Material.prototype.copy.call(material, source);
  return Object.assign(material, {
    vertexShader: standInVertex,
    fragmentShader: standInFragment,
    lights: true,
    // One program for all, whatever the material's own switches.
    side: DoubleSide,
    forceSinglePass: true,
    vertexColors: false,
    alphaTest: 0,
    alphaHash: false,
    alphaToCoverage: false,
    premultipliedAlpha: false,
    dithering: false,
    toneMapped: true,
    blending: source.transparent ? (covers ? NoBlending : source.blending) : NormalBlending,
    userData: {},
  });
}

/** The side a caster's depth is drawn from (three's WebGLShadowMap.js). */
const shadowSide = (material: Material) =>
  material.shadowSide ??
  (material.side === DoubleSide ? DoubleSide : material.side === BackSide ? FrontSide : BackSide);

/** An object whose programs are wanted ahead, and what the style pass draws it as. */
export interface Sample {
  object: Object3D;
  element?: Element;
}

/** What the registry needs of the page. */
export interface Stage {
  /** What each object is drawn as (`Tiles.parts`). */
  parts: Map<Object3D, Element>;
  /** Whether the style pass draws the scene, or three.js alone. */
  styled(): boolean;
  /** Compiles an object's programs in the background as the scene would draw it. */
  prepare(object: Object3D): Promise<unknown>;
  /** The programs the renderer holds now. */
  programs(): number;
}

/** The programs of one page. Make one after the view, and hand it to the tiles. */
export class Warm {
  private readonly registry = new Registry();
  /** What the objects that a stand-in draws are otherwise drawn with, and as. */
  private readonly replaced = new Map<Object3D, { material: AnyMaterial; element?: Element }>();
  /** Shadow materials for the casters without their own, by what their program depends on. */
  private readonly depths = new Map<string, MeshDepthMaterial>();

  /** `changed` is called when a stand-in gives way: the view draws again. */
  constructor(
    readonly stage: Stage,
    private readonly changed: () => void = () => {},
  ) {}

  /** Compiles the kinds of `samples` in the background, their stand-ins first. */
  async ahead(samples: readonly Sample[]): Promise<void> {
    const drawn = samples.filter((sample): sample is Sample & { object: Drawn } =>
      drawable(sample.object),
    );
    for (const { object, element } of drawn)
      void this.askStandIn(object, this.elementOf(object, element));
    const parts = drawn.flatMap(({ object, element }) => this.partsOf(object, element));
    await Promise.all(parts.map((part) => this.registry.ask(part.key, () => part.compile())));
  }

  /** Resolves when `object`, with all under it, may join the scene (`Joined`). Its objects are in
   * `stage.parts` by then. The caller adds it, unless it was dropped. */
  whenReady(object: Object3D): Promise<Joined> {
    this.forget(object);
    const parts: Part[] = [];
    object.traverse((o) => {
      if (!drawable(o)) return;
      const own = this.partsOf(o);
      if (own.some((part) => !this.registry.ready(part.key)))
        void this.askStandIn(o, this.elementOf(o));
      parts.push(...own);
    });
    return this.registry.whenReady(object, parts);
  }

  /** Before `object` is let go of, or changed as a whole: its wait ends and its own materials are
   * back in place. */
  forget(object: Object3D) {
    this.registry.forget(object);
  }

  /** An object's own material, also while a stand-in draws it. */
  materialOf(object: Object3D): Material {
    return this.replaced.get(object)?.material ?? (object as Drawn).material;
  }

  /** How many programs `object`, with all under it, is drawn with, its shadows included. */
  programsOf(object: Object3D): number {
    const keys = new Set<string>();
    object.traverse((o) => {
      if (drawable(o)) for (const part of this.partsOf(o)) keys.add(part.key);
    });
    return keys.size;
  }

  report() {
    return { ...this.registry.report(), programs: this.stage.programs() };
  }

  /** What the style pass draws `object` as; nothing where it does not draw. */
  private elementOf(object: Drawn, named?: Element): Element | undefined {
    if (!this.stage.styled()) return undefined;
    const known = named ?? this.replaced.get(object)?.element;
    return known ?? elementOf(object, 'model', { roots: this.stage.parts });
  }

  /** Another look draws with other programs. */
  private key(name: string) {
    return `${this.stage.styled() ? 'model' : 'plain'}: ${name}`;
  }

  /** The programs of one object: its surface's and, where it casts one, its shadow's. */
  private partsOf(object: Drawn, named?: Element): Part[] {
    const material = this.materialOf(object) as AnyMaterial;
    const element = this.elementOf(object, named);
    const parts: Part[] = [
      {
        key: this.key(programKey(object, material, element)),
        compile: () => this.compile(sampleOf(object, keeperOf(material)), element),
        ...this.surface(object, material, element),
      },
    ];
    // An object that waits with a stand-in casts no shadow, but will.
    const depth = object.castShadow && (object as Mesh).isMesh && this.depthOf(object, material);
    if (depth)
      parts.push({
        key: this.key(`shadow ${programKey(object, depth)}`),
        compile: () => this.compile(sampleOf(object, keeperOf(depth))),
        standIn: () => (object.castShadow = false),
        own: () => {
          object.castShadow = true;
          this.changed();
        },
      });
    return parts;
  }

  private surface(object: Drawn, material: AnyMaterial, element?: Element) {
    // Instances placed by a shader of their own cannot be drawn by another: not drawn till then.
    const own = material as Material as ShaderMaterial;
    const instances = object.geometry as { isInstancedBufferGeometry?: true };
    if (own.isShaderMaterial || instances.isInstancedBufferGeometry) {
      const { mask } = object.layers;
      return {
        standIn: () => object.layers.disableAll(),
        own: () => {
          object.layers.mask = mask;
          this.changed();
        },
      };
    }
    return {
      standIn: () => {
        this.replaced.set(object, { material, element });
        object.material = standInOf(material, object, element);
      },
      own: () => {
        if (!this.replaced.delete(object)) return;
        object.material.dispose();
        object.material = material;
        this.changed();
      },
    };
  }

  /** The material a caster's shadow is drawn with, set as three's shadow pass sets it. One without
   * its own gets one of a few shared here: three's single one for all changes its program with the
   * kind of mesh drawn, and compiles by what came first. A caster whose material is cut out by its
   * alpha keeps three's own copy, which compiles as it is first drawn. */
  private depthOf(object: Drawn, material: AnyMaterial): Material | undefined {
    const side = shadowSide(material);
    const given = (object as Mesh).customDepthMaterial as MeshDepthMaterial | undefined;
    if (given) {
      given.side = side;
      given.map = material.map ?? null;
      return given;
    }
    if (material.alphaToCoverage || material.alphaTest > 0) return undefined;
    const map = material.map ? blank : null;
    const made = new MeshDepthMaterial({ side, map });
    const name = programKey(object, made);
    const depth = this.depths.get(name) ?? made;
    this.depths.set(name, depth);
    (object as Mesh).customDepthMaterial = depth;
    return depth;
  }

  private askStandIn(object: Drawn, element?: Element) {
    const material = this.materialOf(object) as AnyMaterial;
    if ((material as Material as ShaderMaterial).isShaderMaterial) return;
    const standIn = standInOf(material, object, element);
    return this.registry.ask(this.key(`stand-in ${programKey(object, standIn, element)}`), () =>
      this.compile(sampleOf(object, keeperOf(standIn)), element),
    );
  }

  private compile(sample: Object3D, element?: Element): Promise<unknown> {
    const { parts } = this.stage;
    // The pass reads the element as it is asked, not later.
    if (element) parts.set(sample, element);
    try {
      return this.stage.prepare(sample);
    } finally {
      parts.delete(sample);
    }
  }
}

/** The stage of a view: its renderer, and the style pass that draws its scene. */
export function stageOf(view: {
  renderer: Pick<WebGLRenderer, 'info'>;
  scene: Scene;
  styles: Pick<StylePass, 'prepare'>;
  parts: Map<Object3D, Element>;
  /** Whether the style pass draws (`View.style` is `model`). */
  styled(): boolean;
}): Stage {
  const { renderer, scene, styles, parts, styled } = view;
  return {
    parts,
    styled,
    prepare: (object) =>
      styles.prepare(object, scene, styled() ? 'model' : 'standard', { roots: parts }),
    programs: () => renderer.info.programs?.length ?? 0,
  };
}

// The kinds known ahead. A kind missing here costs no more than a wait: it is compiled when the
// first tile that has it asks to join.

/** Three points with the attributes that programs differ by. */
function shape(colourSize: number, normals: boolean) {
  const geometry = new BufferGeometry();
  const sizes = { position: 3, uv: 2, ...(normals && { normal: 3 }) };
  for (const [name, size] of Object.entries(sizes))
    geometry.setAttribute(name, new BufferAttribute(new Float32Array(3 * size), size));
  if (colourSize)
    geometry.setAttribute(
      'color',
      new BufferAttribute(new Float32Array(3 * colourSize), colourSize),
    );
  return geometry;
}

/** The kinds of a tile's own view, from the class that draws it: its ground, walls and trees. */
export function tileSamples(
  layersFor: (parts: Map<Object3D, Element>) => Pick<TileLayers, 'make' | 'plant'>,
): Sample[] {
  const parts = new Map<Object3D, Element>();
  const layers = layersFor(parts);
  const three = (itemSize: number) => ({
    array: new Float32Array(3 * itemSize),
    itemSize,
    normalized: false,
  });
  const layer = layers.make(
    {
      ground: {
        positions: new Float32Array(9),
        normals: new Float32Array(9),
        uvs: new Float32Array(6),
        indices: new Uint16Array(3),
      },
      buildings: { attributes: { position: three(3), normal: three(3), color: three(3) } },
    },
    { x: 0, z: 0, scale: 1 },
    false,
    '',
  );
  // The ground is drawn with its picture.
  (layer.ground!.material as MeshLambertMaterial).map = blank;
  layers.plant(layer, new Float32Array([0, 0, 0, 5, 0]));
  return layer.group.children.map((object) => ({ object, element: parts.get(object) }));
}

/** The plain kinds of the near detail, by what they are drawn as: `both` sides, vertex `colour`,
 * `instanced`, `tinted` instances, a `map`, a shadow (`cast`) and so on. The common
 * ones of Freiburg, Zurich and Boston, read off with `programKey`; cliffs and waterworks are not in. */
const nearKinds: readonly [Element, ...string[]][] = [
  ['rail', 'both colour', 'both colour map', 'instanced', 'basic both colour bare', 'line bare'],
  ['deck', 'both cast', 'both colour cast', 'instanced cast', 'basic both bare'],
  ['road', 'both', 'both map'],
  ['walk', 'both', ''],
  ['marking', 'both', 'both colour', 'colour4 hash'],
  ['place', 'both colour'],
  ['airside', 'both colour'],
  ['surroundings', 'both colour'],
  ['other', 'both colour', 'instanced tinted cast', 'instanced tinted map cast'],
  [
    'furniture',
    'instanced cast',
    'instanced colour cast',
    'instanced tinted cast',
    'instanced tinted rock cast',
    'instanced basic both map cutout',
    'line colour bare',
  ],
  ['tree', 'instanced tinted colour cast', 'instanced tinted colour both cast'],
];

/** The kinds of the near detail, made by the app's own functions and sent through the worker's
 * packing (pack.ts, unpack.ts), so that their programs are those of the detail that arrives. */
export function nearSamples(): Sample[] {
  const packer = new Packer();
  const add = (object: Object3D, element: Element) =>
    packer.add('near', object, undefined, element);
  const put = (element: Element, material: Material, traits = '', depth?: Material) => {
    const has = new Set(traits.split(' '));
    const geometry = shape(has.has('colour4') ? 4 : has.has('colour') ? 3 : 0, !has.has('bare'));
    let object: Mesh | LineSegments = new Mesh(geometry, material);
    if (has.has('line')) object = new LineSegments(geometry, material);
    else if (has.has('instanced')) {
      const instanced = new InstancedMesh(geometry, material, 1);
      if (has.has('tinted')) instanced.setColorAt(0, white);
      object = instanced;
    }
    object.castShadow = has.has('cast');
    if (depth) object.customDepthMaterial = depth;
    add(object, element);
  };
  for (const [element, ...kinds] of nearKinds)
    for (const traits of kinds) {
      const has = new Set(traits.split(' '));
      const material = has.has('line')
        ? new LineBasicMaterial()
        : has.has('basic')
          ? new MeshBasicMaterial()
          : new MeshLambertMaterial();
      material.vertexColors = has.has('colour') || has.has('colour4');
      if (has.has('both')) material.side = DoubleSide;
      if (has.has('map')) (material as MeshLambertMaterial).map = blank;
      if (has.has('hash')) material.alphaHash = true;
      if (has.has('rock')) material.defines = { CF_ROCK: '' };
      if (has.has('cutout')) Object.assign(material, { transparent: true, alphaTest: 0.1 });
      put(element, material, traits);
    }

  // Those with a shader of the app's.
  const lambert = (set: ConstructorParameters<typeof MeshLambertMaterial>[0] = {}) =>
    new MeshLambertMaterial(set);
  const walls = buildingMaterial();
  walls.side = DoubleSide;
  put('building', walls, 'colour cast');
  const paint = lambert({ vertexColors: true, side: DoubleSide });
  thinPaint(paint);
  put('marking', paint, 'colour');
  // The ground of detail.ts: opaque, its land cover blended in.
  const ground = groundMaterial();
  ground.forceSinglePass = true;
  blendBands(ground);
  ground.transparent = false;
  put('surroundings', ground, 'colour');
  put('tree', leafy(lambert(), false, false), 'instanced tinted cast');
  put(
    'tree',
    leafy(lambert({ vertexColors: true }), false, true),
    'instanced tinted colour cast',
    leafy(new MeshDepthMaterial({ depthPacking: RGBADepthPacking }), false, true, true),
  );
  // Round and conical trees, in leaf and bare.
  for (const bare of [false, true]) {
    const trees = new Group();
    for (const kit of ['round', 'cone']) {
      const tree = new InstancedMesh(shape(3, true), lambert({ vertexColors: true }), 1);
      tree.name = `tree-${kit}`;
      tree.setColorAt(0, white);
      tree.castShadow = true;
      trees.add(tree);
    }
    crownTwins(trees, bare).show(true);
    add(trees, 'tree');
  }
  const { layers, elements } = unpack(packer.done().layer);
  return layers.get('near')!.children.map((object) => ({ object, element: elements.get(object) }));
}
