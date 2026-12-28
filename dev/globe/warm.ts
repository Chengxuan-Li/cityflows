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
  Vector4,
  type Object3D,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { hashText } from '../../src/geo/seed';
import { mapPalettes } from '../../src/render/style';
import { blendBands, buildingMaterial, groundMaterial } from '../../src/render3d/context';
import { crownTwins, leafy } from '../../src/render3d/crowns';
import { styleBits } from '../../src/render3d/facade-style';
import { paneRgb565 } from './palette';
import { grassUniforms } from '../../src/render3d/grass';
import { COVER_SURFACE, coverUniforms } from '../../src/render3d/land-cover';
import { thinPaint } from '../../src/render3d/markings';
import { element as elementIds, looks, vec, type Element } from '../../src/render3d/style-looks';
import { buildWires } from '../../src/render3d/power-wires';
import { elementOf, type StylePass } from '../../src/render3d/style-pass';
import { buildWaterworks } from '../../src/render3d/waterworks';
import type { ContextFeature } from '../../src/schema';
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
  /** The program that `standIn` draws with, where it needs one. */
  standInKey?: string;
}

/** How a tile may join: with its own materials, with stand-ins for those still compiling or that could
 * not be compiled, or not at all, since it was dropped meanwhile. */
export type Joined = 'ready' | 'stand-in' | 'dropped';

interface Join {
  /** The parts whose program is still to come. */
  missing: Set<Part>;
  /** Those whose program could not be compiled: their stand-ins draw them for good. */
  broken: Set<Part>;
  /** The wait is over: the missing parts are drawn by stand-ins. */
  late: boolean;
  drop(): void;
}

export class Registry {
  private readonly kinds = new Map<
    string,
    { ready: boolean; broken: boolean; done: Promise<void> }
  >();
  private readonly queue: (() => void)[] = [];
  private asking = false;
  private readonly joins = new Map<object, Join>();
  private failed = 0;
  private coldStandIns = 0;
  private readonly notAhead: string[] = [];

  ready(key: string) {
    return this.kinds.get(key)?.ready ?? false;
  }

  /** Compiles a kind, the first time it is asked for. Of a kind that fails nothing more is awaited, so
   * that no tile waits for ever. What threw here would throw again in every frame that draws it, so
   * its stand-in stays (`whenReady`). That is logged here and counted in the report. (An error in the
   * shader's own text does not end here: three.js reports it and goes on.) */
  ask(key: string, compile: () => Promise<unknown>): Promise<void> {
    const known = this.kinds.get(key);
    if (known) return known.done;
    const kind = { ready: false, broken: false, done: Promise.resolve() };
    kind.done = new Promise<void>((resolve) => {
      const finish = () => {
        kind.ready = true;
        resolve();
      };
      const fail = (error: unknown) => {
        this.failed++;
        kind.broken = true;
        console.error(`globe: not compiled ahead: ${key}`, error);
        finish();
      };
      this.queue.push(() => void new Promise((run) => run(compile())).then(finish, fail));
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

  /** Resolves when every part's program is ready, or after `waitMs` with stand-ins for those that
   * are not; each of these takes its own material back as its program arrives. */
  whenReady(owner: object, parts: readonly Part[], waitMs = WAIT_MS): Promise<Joined> {
    this.forget(owner);
    const missing = new Set(
      parts.filter(({ key }) => !this.ready(key) || this.kinds.get(key)!.broken),
    );
    if (!missing.size) return Promise.resolve('ready');
    return new Promise((resolve) => {
      const broken = new Set<Part>();
      const end = (joined: Joined) => {
        clearTimeout(timer);
        if (joined === 'dropped' || !broken.size) this.joins.delete(owner);
        resolve(joined);
      };
      const join: Join = {
        missing,
        broken,
        late: false,
        drop: () => {
          if (join.late) for (const part of missing) part.own();
          for (const part of broken) part.own();
          missing.clear();
          broken.clear();
          end('dropped');
        },
      };
      const timer = setTimeout(() => {
        join.late = true;
        if ([...missing].some(({ standInKey }) => standInKey && !this.ready(standInKey)))
          this.coldStandIns++;
        for (const part of missing) part.standIn();
        resolve('stand-in');
      }, waitMs);
      this.joins.set(owner, join);
      for (const part of [...missing]) {
        if (!this.kinds.has(part.key)) this.notAhead.push(part.key);
        void this.ask(part.key, () => part.compile()).then(() => {
          if (!missing.delete(part)) return;
          if (this.kinds.get(part.key)!.broken) {
            if (!join.late) part.standIn();
            broken.add(part);
          } else if (join.late) part.own();
          if (!missing.size) end(broken.size ? 'stand-in' : 'ready');
        });
      }
    });
  }

  /** Ends a wait: the owner is dropped. Its stand-ins go, so that it lets go of its own materials. */
  forget(owner: object) {
    this.joins.get(owner)?.drop();
  }

  report() {
    let ready = 0,
      waiting = 0,
      standIns = 0;
    for (const kind of this.kinds.values()) if (kind.ready) ready++;
    for (const { missing, late } of this.joins.values()) {
      if (missing.size) waiting++;
      if (late) standIns += missing.size;
    }
    return {
      /** Kinds asked for, and those of them whose program is ready. */
      kinds: this.kinds.size,
      ready,
      /** Those that threw as they were asked for: stand-ins draw what has them. */
      failed: this.failed,
      /** Tiles whose programs are not all ready, and the parts of them drawn by a stand-in till then. */
      waiting,
      standIns,
      /** Joins with a stand-in whose own program was not ready: the frame waited for it. */
      coldStandIns: this.coldStandIns,
      /** Kinds that nobody asked for before a tile wanted to join with them: the lists of kinds
       * below lack them. */
      notAhead: [...this.notAhead],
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
 *
 * Not in it, since the globe has one case of each: which UV set a map reads (`Texture.channel`; all
 * read the first), and `userData.coverBands`. That one does change the program: the style pass gives
 * such a material its own blending, and three then compiles it as not opaque. Only the ground of the
 * near detail has it, whose own shader sets its key apart already.
 * Meshes with morph targets are not supported: nothing here tells them from those without.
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

// The ground is not drawn in its own colours in the Model look but in the look's, by the kind of
// surface: `groundIn` says which of the grounds a material is.
const model = looks.model.palette;
const ownColours = 0,
  nearGround = 1,
  paintedGround = 2,
  place = 3;
function groundIn(source: Material, element?: Element) {
  if (element === 'surroundings') return nearGround;
  if (element === 'place') return place;
  // tile-layer.ts `groundMaterial`.
  return element && source.customProgramCacheKey() === 'globe-ground' ? paintedGround : ownColours;
}

/** The Model look's lawn without its patches (style-looks.ts `modelLawn`). */
function lawnColour() {
  const { x, y, z } = grassUniforms.grassLush.value;
  const light = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const grass = new Color(model.grass);
  const level = light(grass.r, grass.g, grass.b);
  const scale = level / Math.max(light(x, y, z), 1e-3);
  return new Color(level, level, level).lerp(new Color(x * scale, y * scale, z * scale), 0.78);
}

const standInVertex = `
attribute vec4 color;
attribute float surfaceIndex;
uniform vec3 cfColour, cfLawn;
uniform sampler2D landCoverTable;
uniform float cfTinted, cfGround;
varying float vHomes;
varying vec2 vWorld;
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
  vColour *= cfColour;
  vHomes = 0.0;
  vWorld = (modelMatrix * at).xz;
  if (cfGround == ${place.toFixed(1)}) vColour = mix(${vec(model.ground)}, vColour, 0.55);
  if (cfGround == ${nearGround.toFixed(1)}) {
    // As style-looks.ts has it (\`surroundings\` of the Model look): grass by its surface or its
    // colour, land cover in its kind's colour, and water; the rest is bare ground.
    float green = smoothstep(0.02, 0.06, vColour.g - max(vColour.r, vColour.b));
    float blue = smoothstep(0.02, 0.07, vColour.b - vColour.r) * (1.0 - green);
    green = max(green, step(0.5, surfaceIndex) * step(surfaceIndex, 2.5));
    vColour = mix(mix(${vec(model.ground)}, cfLawn, green), ${vec(model.water)}, blue);
    vHomes = step(4.5, surfaceIndex) * step(surfaceIndex, 5.5);
    if (surfaceIndex > ${(COVER_SURFACE - 0.5).toFixed(1)})
      vColour = texelFetch(landCoverTable, ivec2(1, int(surfaceIndex - ${(COVER_SURFACE - 0.5).toFixed(1)})), 0).rgb;
  }
  vFacing = normalMatrix * facing;
  vAt = uv;
  gl_Position = projectionMatrix * modelViewMatrix * at;
}`;
const standInFragment = `
#include <common>
#include <lights_pars_begin>
uniform sampler2D cfMap;
uniform float cfLit, cfAlpha, cfGround;
uniform vec3 cfLawn;
uniform sampler2D cfDensity;
uniform vec4 cfDensityRect;
varying float vHomes;
varying vec2 vWorld;
varying vec3 vColour;
varying vec3 vFacing;
varying vec2 vAt;
void main() {
  vec3 c = vColour * texture2D(cfMap, vAt).rgb;
  if (vHomes > 0.5 && cfDensityRect.z > 0.0) {
    // Residential land: lawn where it is open (style-looks.ts \`openGround\`, \`cfBuilt\`).
    vec2 cell = (vWorld - cfDensityRect.xy) * cfDensityRect.zw;
    float built = cell == clamp(cell, 0.0, 1.0) ? texture2D(cfDensity, cell).r : 0.0;
    c = mix(c, cfLawn, 1.0 - smoothstep(0.45, 0.62, built));
  }
  if (cfGround == ${paintedGround.toFixed(1)}) {
    // As tile-layer.ts has it (\`groundGrade\`), without its grain.
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float green = smoothstep(0.02, 0.08, c.g - max(c.r, c.b));
    float blue = smoothstep(0.03, 0.10, c.b - c.r) * (1.0 - green) * (1.0 - smoothstep(0.72, 0.84, lum));
    vec3 plain = c * mix(mix(0.42, 0.57, smoothstep(0.6, 0.75, lum)), 1.0, smoothstep(0.86, 0.92, lum));
    vec3 lawn = ${vec(model.grass)} * pow(lum / 0.67, 1.6) * 0.82;
    c = mix(mix(plain, lawn, green), ${vec(model.water)}, blue);
  }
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
  gl_FragColor = vec4(c * light * RECIPROCAL_PI, cfAlpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const white = new Color(0xffffff);

/** The app's walls and roofs (context.ts `buildingMaterial`), whose window grid and facades take
 * seconds to compile where the rest of a tile takes a fraction of one. */
const isWalls = (material: Material) =>
  (material.userData as { lights?: { windowShare?: unknown } }).lights?.windowShare !== undefined;

// A glass wall is all window grid in the Model look: its panes, not its wall, give its colour. The
// quick walls draw it as a rendered wall in the panes' mean colour, a little lighter since a pane
// shines by itself: curtain walls (`vFacade.x` 2) and walls with a glass finish (7, in `vStyle.y`;
// facade-style.ts), where they have windows.
const quickWindows = `
#ifdef CF_DRAWN
bool cfGlazed() {
  return vWindowInfo.z > 0.0
    && (floor(vFacade.x + 0.01) == 2.0 || mod(floor(vStyle.y / 2.0), 8.0) == 7.0);
}
// How high up the wall it is drawn as: above the street's shade. A retail box and a new hall have a
// band of colour along the top (\`modelBigBox\`, \`modelIndustrialWall\`): theirs is their cladding's
// height, under the band and over the box's entrance.
float cfWallHeight() {
  bool box = mod(floor(vStyle.y / ${styleBits.bigBox.toFixed(1)}), 2.0) > 0.5;
  bool hall = mod(floor(vStyle.y / ${styleBits.industrial.toFixed(1)}), 2.0) > 0.5
    && mod(floor(vStyle.y / ${styleBits.age.toFixed(1)}), 4.0) == 3.0;
  if (vFacade.y <= 0.0 || !(box || hall)) return 9.1;
  return min(4.5, vFacade.y - clamp(0.2 * vFacade.y, 1.0, 1.8) - 0.35);
}
#define vFacade (cfGlazed() ? vec4(0.0, vFacade.yzw) : vFacade)
#define vStyle (cfGlazed() ? vec2(${paneRgb565.toFixed(1)}, 4.0) : vStyle)
// No windows; a point off the joints of the wall patterns.
#define vWindowInfo vec3(0.63, cfWallHeight(), 0.0)
#else
#define vWindowInfo vec3(0.0)
#endif
`;

/** The walls without their window grid: the same shader and colours with the windows' varying held
 * constant, so that the compiler drops what hangs on it (view3d.ts `quickBuildings`). */
function quickWalls(walls: Material): Material {
  const quick = walls.clone();
  const key = walls.customProgramCacheKey();
  quick.onBeforeCompile = (shader, renderer) => {
    walls.onBeforeCompile(shader, renderer);
    const windows = 'varying vec3 vWindowInfo;\n';
    shader.fragmentShader = shader.fragmentShader.replace(windows, `${windows}${quickWindows}`);
  };
  quick.customProgramCacheKey = () => `${key} quick`;
  return quick;
}

/** Walls get their quick likeness. Anything else, a material that draws `source`'s colour and map
 * under the scene's sun and sky, without shadows or patterns: its few programs are short. In a drawn style it carries the element in its alpha, as the
 * style's own materials do, and the style pass leaves it as it is. */
function standInOf(
  source: AnyMaterial,
  object: Drawn,
  element?: Element,
  density: Stage['density'] = () => undefined,
): Material {
  if (isWalls(source)) return quickWalls(source);
  const covers = !source.transparent || element === 'surroundings';
  const material = new ShaderMaterial({
    uniforms: {
      ...UniformsUtils.clone(UniformsLib.lights),
      ...coverUniforms(),
      cfGround: { value: groundIn(source, element) },
      cfLawn: { value: lawnColour() },
      cfDensity: {
        get value(): Texture {
          return density()?.texture ?? blank;
        },
      },
      cfDensityRect: {
        get value() {
          return new Vector4(...(density()?.rect ?? [0, 0, 0, 0]));
        },
      },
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
    // What geometry without these attributes reads.
    defaultAttributeValues: { ...material.defaultAttributeValues, surfaceIndex: [0] },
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

/** What three's shadow pass draws a caster with: its own depth material or a plain one, with the side
 * and the map of the material it is drawn with. A caster whose material is cut out by its alpha gets
 * three's own copy, which compiles as it is first drawn. */
function depthOf(object: Drawn, material: AnyMaterial): Material | undefined {
  const side = shadowSide(material);
  const given = (object as Mesh).customDepthMaterial;
  if (given)
    return Object.assign(Object.create(given) as Material, { side, map: material.map ?? null });
  if (material.alphaToCoverage || material.alphaTest > 0) return undefined;
  return new MeshDepthMaterial({ side, map: material.map ? blank : null });
}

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
  /** Whether the browser can tell when a program is ready. Where it cannot, three.js takes every
   * program for ready at once, and the first frame that draws with one waits for it. */
  parallel?(): boolean;
  /** How built up the ground is (`Tiles.density`), for the lawns of residential land while a
   * stand-in draws it; without it they are drawn as paving. */
  density?(): { texture: Texture; rect: [number, number, number, number] } | undefined;
}

/** Changes to objects that last while anyone wants them: two groups may wait on one object. */
class Changes {
  private readonly made = new Map<Object3D, { owners: number; undo(): void }>();

  has(object: Object3D) {
    return this.made.has(object);
  }

  /** `make` changes the object, the first time, and returns what undoes it. */
  begin(object: Object3D, make: () => () => void) {
    const change = this.made.get(object);
    if (change) change.owners++;
    else this.made.set(object, { owners: 1, undo: make() });
  }

  end(object: Object3D) {
    const change = this.made.get(object);
    if (!change || --change.owners) return;
    this.made.delete(object);
    change.undo();
  }
}

/** The programs of one page. Make one after the view, and hand it to the tiles. */
export class Warm {
  private readonly registry = new Registry();
  /** What the objects that a stand-in draws are otherwise drawn with, and as. */
  private readonly replaced = new Map<Object3D, { material: AnyMaterial; element?: Element }>();
  /** The objects not drawn with their own surface for now, and the casters that cast nothing. */
  private readonly swapped = new Changes();
  private readonly held = new Changes();
  /** Shadow materials for the casters without their own, by what their program depends on. */
  private readonly depths = new Map<string, Material>();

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
      this.askStandIn(object, this.elementOf(object, element));
    const parts = drawn.flatMap(({ object, element }) => this.partsOf(object, element));
    await Promise.all(parts.map((part) => this.registry.ask(part.key, () => part.compile())));
  }

  /** Resolves when `object`, with all under it, may join the scene (`Joined`). Its objects are in
   * `stage.parts` by then. The caller adds it, unless it was dropped. `waitMs`: how long it may wait
   * before stand-ins draw it. */
  whenReady(object: Object3D, waitMs = WAIT_MS): Promise<Joined> {
    this.forget(object);
    const parts: Part[] = [];
    object.traverse((o) => {
      if (!drawable(o)) return;
      const own = this.partsOf(o);
      const surface = own[0]!;
      if (!this.registry.ready(surface.key))
        surface.standInKey = this.askStandIn(o, this.elementOf(o));
      this.shareDepth(o);
      parts.push(...own);
    });
    return this.registry.whenReady(object, parts, waitMs);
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
    return {
      ...this.registry.report(),
      programs: this.stage.programs(),
      /** False: what is said to be ready was only asked for (`Stage.parallel`). */
      parallel: this.stage.parallel?.() ?? true,
    };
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
    const casts = (object as Mesh).isMesh && (object.castShadow || this.held.has(object));
    const depth = casts && depthOf(object, material);
    if (depth)
      parts.push({
        key: this.key(`shadow ${programKey(object, depth)}`),
        compile: () => this.compile(sampleOf(object, keeperOf(depth))),
        standIn: () => this.hold(object),
        own: () => {
          this.held.end(object);
          this.changed();
        },
      });
    return parts;
  }

  /** Keeps a caster from casting until each `hold` has its `release`. */
  private hold(object: Object3D) {
    if (!object.castShadow && !this.held.has(object)) return;
    this.held.begin(object, () => {
      object.castShadow = false;
      return () => (object.castShadow = true);
    });
  }

  private surface(object: Drawn, material: AnyMaterial, element?: Element) {
    // Instances placed by a shader of their own cannot be drawn by another: not drawn till then.
    const own = material as Material as ShaderMaterial;
    const instances = object.geometry as { isInstancedBufferGeometry?: true };
    if (own.isShaderMaterial || instances.isInstancedBufferGeometry) {
      return {
        standIn: () =>
          this.swapped.begin(object, () => {
            const { mask } = object.layers;
            object.layers.disableAll();
            return () => (object.layers.mask = mask);
          }),
        own: () => {
          this.swapped.end(object);
          this.changed();
        },
      };
    }
    return {
      // No shadow meanwhile: three draws it from the side and the map of the material in place, and a
      // stand-in's would be another program than the one compiled.
      standIn: () => {
        this.swapped.begin(object, () => {
          this.replaced.set(object, { material, element });
          object.material = standInOf(material, object, element, this.stage.density);
          return () => {
            this.replaced.delete(object);
            object.material.dispose();
            object.material = material;
          };
        });
        this.hold(object);
      },
      own: () => {
        this.swapped.end(object);
        this.held.end(object);
        this.changed();
      },
    };
  }

  /** Gives a caster without a shadow material of its own one of a few shared here: three's single
   * one for all changes its program with the kind of mesh drawn, and compiles by what came first. */
  private shareDepth(object: Drawn) {
    const mesh = object as Mesh;
    if (!mesh.isMesh || !mesh.castShadow || mesh.customDepthMaterial) return;
    const depth = depthOf(object, this.materialOf(object) as AnyMaterial);
    if (!depth) return;
    const name = programKey(object, depth);
    const shared = this.depths.get(name) ?? depth;
    this.depths.set(name, shared);
    mesh.customDepthMaterial = shared;
  }

  /** Asks for the program of an object's stand-in, and names it; none where it has no stand-in. */
  private askStandIn(object: Drawn, element?: Element): string | undefined {
    const material = this.materialOf(object) as AnyMaterial;
    if ((material as Material as ShaderMaterial).isShaderMaterial) return undefined;
    const standIn = standInOf(material, object, element, this.stage.density);
    const key = this.key(`stand-in ${programKey(object, standIn, element)}`);
    void this.registry.ask(key, () => this.compile(sampleOf(object, keeperOf(standIn)), element));
    return key;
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
  renderer: Pick<WebGLRenderer, 'info' | 'extensions'>;
  scene: Scene;
  styles: Pick<StylePass, 'prepare'>;
  parts: Map<Object3D, Element>;
  /** Whether the style pass draws (`View.style` is `model`). */
  styled(): boolean;
  density?: Stage['density'];
}): Stage {
  const { renderer, scene, styles, parts, styled, density } = view;
  return {
    parts,
    styled,
    density,
    prepare: (object) =>
      styles.prepare(object, scene, styled() ? 'model' : 'standard', { roots: parts }),
    programs: () => renderer.info.programs?.length ?? 0,
    parallel: () => renderer.extensions.has('KHR_parallel_shader_compile'),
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
        normals: new Int16Array(12),
        uvs: new Uint16Array(6),
        indices: new Uint16Array(3),
      },
      buildings: { attributes: { position: three(3), normal: three(3), color: three(3) } },
    },
    { x: 0, z: 0, scale: 1 },
  );
  // The ground is drawn with its picture.
  (layer.ground!.material as MeshLambertMaterial).map = blank;
  layers.plant(layer, new Float32Array([0, 0, 0, 5, 0]));
  return layer.group.children.map((object) => ({ object, element: parts.get(object) }));
}

/** The plain kinds of the near detail, by what they are drawn as: `both` sides, vertex `colour`,
 * `instanced`, `tinted` instances, a `map`, a shadow (`cast`) and so on. The common
 * ones of Freiburg, Zurich and Boston, and the cliffs of Burkheim, read off with `programKey`. */
const nearKinds: readonly [Element, ...string[]][] = [
  ['rail', 'both colour', 'both colour map', 'instanced', 'basic both colour bare', 'line bare'],
  ['deck', 'both cast', 'both colour cast', 'instanced cast', 'basic both bare', 'colour4 blended'],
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
    'colour rock cast',
    'colour rock scree',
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
      if (has.has('scree')) material.defines!.CF_SCREE = '';
      if (has.has('blended')) material.transparent = true;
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
  // A weir, whose part under the water has a shader of its own.
  const weir: ContextFeature = {
    kind: 'line',
    class: 'weir',
    line: [
      { x: 0, y: 0 },
      { x: 0, y: 30 },
    ],
  };
  const works = buildWaterworks([weir], () => 0, mapPalettes.light);
  if (works) add(works.group, 'deck');
  // The wires of a power line, by a shader of their own.
  add(buildWires([]).mesh, 'furniture');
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
