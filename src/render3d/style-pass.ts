import {
  ConstantAlphaFactor,
  ACESFilmicToneMapping,
  AdditiveBlending,
  AgXToneMapping,
  Color,
  CustomBlending,
  DataTexture,
  DepthStencilFormat,
  DepthTexture,
  HalfFloatType,
  Matrix4,
  Mesh,
  NearestFilter,
  NeutralToneMapping,
  NoBlending,
  NormalBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  Scene,
  ShaderChunk,
  LessEqualDepth,
  ShaderMaterial,
  SrcAlphaFactor,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  ZeroFactor,
  type BufferGeometry,
  type DirectionalLight,
  type Material,
  type MeshLambertMaterial,
  type Object3D,
  type PerspectiveCamera,
  type Texture,
  UnsignedInt248Type,
  type WebGLRenderer,
} from 'three';
import { nightDepth, type DrawnMapStyle, type SceneLight } from '../render/lighting';
import { buildingUses } from '../render/overlays';
import {
  filmicGrain,
  filmicLook,
  FrameEffects,
  passReady,
  skyGlsl,
  skyUniforms,
  type EffectsFrame,
} from './effects';
import { smoothFacadeNormals } from './facade-normals';
import { grassUniforms } from './grass';
import type { UseMap } from './overlays';
import type { LightGrid } from './light-grid';
import { reflectionLayer, styleReflectionLayer } from './reflection';
import {
  element,
  fragmentTail,
  head,
  looks,
  waterHead,
  type DrawnStyle,
  type Element,
  type Part,
} from './style-looks';
import { Bloom, frameQuad, Occlusion, type Quad } from './style-frame';
import { themeTexture } from './themes';
import type { SurfaceKind } from './wet-snow';

/** three's shadow lookup with contact hardening, for the styles that ask for it (the model city):
 * a search over a wide disk finds how far the blockers are from the surface, by testing the shadow
 * map at two depths nearer the light, and the filter widens with that distance. A shadow is sharp
 * where a wall meets the ground and blurs out under a tree's crown, as the reference renders' do.
 * Twelve taps more than three's five, none where no blocker is in reach. */
const pcf =
  /shadow = \(\s*texture\( shadowMap, vec3\( shadowCoord\.xy \+ vogelDiskSample\( 0, 5[\s\S]*?\) \* 0\.2;/;
export const contactShadowChunk = pcf.test(ShaderChunk.shadowmap_pars_fragment)
  ? ShaderChunk.shadowmap_pars_fragment.replace(
      pcf,
      `#ifdef USE_REVERSED_DEPTH_BUFFER
        float toLight = 1.0;
      #else
        float toLight = -1.0;
      #endif
      float o0 = 0.0, o1 = 0.0, o2 = 0.0;
      vec2 searchR = shadowRadius * 4.0 * texelSize;
      for (int i = 0; i < 4; i++) {
        vec2 uv = shadowCoord.xy + vogelDiskSample(i, 4, phi + 1.3) * searchR;
        o0 += 1.0 - texture(shadowMap, vec3(uv, shadowCoord.z));
        o1 += 1.0 - texture(shadowMap, vec3(uv, shadowCoord.z + toLight * styleShadowDepth * 1.5));
        o2 += 1.0 - texture(shadowMap, vec3(uv, shadowCoord.z + toLight * styleShadowDepth * 6.0));
      }
      if (o0 < 0.01) {
        shadow = 1.0;
      } else {
        // The blockers' distance, roughly, in metres: 0 to 6.
        float far = (o1 * 1.5 + o2 * 4.5) / o0;
        radius *= clamp(0.45 + far * 0.6, 0.45, 4.0);
        shadow = (
          texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 0, 5, phi ) * radius, shadowCoord.z ) ) +
          texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 1, 5, phi ) * radius, shadowCoord.z ) ) +
          texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 2, 5, phi ) * radius, shadowCoord.z ) ) +
          texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 3, 5, phi ) * radius, shadowCoord.z ) ) +
          texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 4, 5, phi ) * radius, shadowCoord.z ) )
        ) * 0.2;
      }`,
    )
  : undefined;

// The drawn styles' draw (docs/decisions/2026-12-08-map-styles.md). Like the debug views
// (debug-passes.ts), each drawn material gets a variant per style that keeps its vertex stage
// and replaces its colour; the variants are swapped in for the style's draw and put back after,
// so Standard keeps its own programs. The scene draws into a target with depth, then a frame pass
// draws outlines from depth, normals and the element each variant writes to alpha, haze, the glow
// round lit things after dark, and the print grade.
// TASK-510: a drawn style's frame takes the focal blur (effects.ts) on its way to the screen.
// Standard draws into a target of its own when the blur is on, without multisampling (TASK-517).
// Labels then draw over the finished frame, sharp.

/** What the scene's parts are drawn as; `station` and `lot` follow the style. */
export interface StyleParts {
  roots: ReadonlyMap<Object3D, Element | 'station' | 'lot'>;
  /** Owner, 2026-12-19: the buildings' parts outside their element (rooftop props, balconies,
   * doors) the building use overlay colours too. */
  tinted?: ReadonlySet<Object3D>;
  /** The airside ground, vertex-coloured like the markings: a geometry for each kind. */
  airside?: readonly BufferGeometry[];
}

/** No building use map: one empty cell. */
const noUses = new DataTexture(new Uint8Array(1), 1, 1, RedFormat, UnsignedByteType);
noUses.needsUpdate = true;

const KERB = 0xc9c9bb;
/** The app's plain-coloured meshes (render/style.ts), by their colour. */
const byColour = new Map<number, Element>([
  [0xacb0b3, 'road'],
  [0xfffcf3, 'marking'],
  [0xf9f7ef, 'marking'],
  [0xe5e4de, 'walk'],
  [0x899b99, 'deck'],
  [0x95a29c, 'deck'],
  [0x9aa39f, 'deck'],
  [0x56625f, 'deck'],
]);

/** The element `o` is drawn as in `style`: by the part it belongs to, else by its colour. */
/**
 * The blend of the ground's land cover bands (cover-edges.ts) in a drawn style, whose alpha names
 * the element: its fragments write alpha 1 and its bands their coverage (style-looks.ts). The
 * colour blends by that alpha; the alpha by the constant, the element, so a fragment of alpha 1
 * writes the element and its colour as unblended, and a band over it, `a * element + (1 - a) *
 * element`, keeps it.
 */
export const coverBlend = (alpha: number) => ({
  blending: CustomBlending,
  blendSrc: SrcAlphaFactor,
  blendDst: OneMinusSrcAlphaFactor,
  blendSrcAlpha: ConstantAlphaFactor,
  blendDstAlpha: OneMinusSrcAlphaFactor,
  blendAlpha: alpha,
});

export function elementOf(o: Object3D, style: DrawnStyle, parts: StyleParts): Element {
  const m = (o as Mesh).material as MeshLambertMaterial;
  if (m.color?.getHex() === KERB) return 'walk';
  for (let q: Object3D | null = o; q; q = q.parent) {
    const e = parts.roots.get(q);
    if (e) return e === 'station' ? looks[style].stations : e === 'lot' ? looks[style].lots : e;
  }
  if (m.vertexColors) return parts.airside?.includes((o as Mesh).geometry) ? 'airside' : 'marking';
  return byColour.get(m.color?.getHex()) ?? 'other';
}

/** Whether `o` is under one of the parts the building use overlay colours with the buildings. */
function tintedBy(o: Object3D, parts: StyleParts) {
  if (!parts.tinted?.size) return false;
  for (let q: Object3D | null = o; q; q = q.parent) if (parts.tinted.has(q)) return true;
  return false;
}

/** Whether `a` and `b` have the same keys in the same order (TASK-523, street: as their joined
 * keys compared, without making the lists each frame for every drawn mesh). */
function sameKeys(a: object, b: object) {
  let keys = keyLists.get(b);
  if (!keys) keyLists.set(b, (keys = Object.keys(b)));
  // A list made before `b` changed: made again.
  else if (keys.length !== countKeys(b)) keyLists.set(b, (keys = Object.keys(b)));
  let i = 0;
  for (const key in a) {
    if (!Object.hasOwn(a, key)) continue;
    if (key !== keys[i++]) return false;
  }
  return i === keys.length;
}
const keyLists = new WeakMap<object, string[]>();
function countKeys(o: object) {
  let n = 0;
  for (const key in o) if (Object.hasOwn(o, key)) n++;
  return n;
}

type Synced = Material & {
  color?: Color;
  emissive?: Color;
  emissiveIntensity?: number;
  map?: unknown;
  emissiveMap?: unknown;
  defines?: Record<string, string>;
};
/** A material's blend state. */
interface Blend {
  blending: Material['blending'];
  blendSrc: Material['blendSrc'];
  blendDst: Material['blendDst'];
  blendSrcAlpha: Material['blendSrcAlpha'];
  blendDstAlpha: Material['blendDstAlpha'];
}

// The drawn styles' sky, drawn with the scene where nothing else is (at the far plane), so the
// weather's clouds and rain blend over it: TASK-510's CIE pattern toward each pixel's direction, or
// the style's horizon to zenith, with the city's light on the air at night, brightest at the horizon.
const skyVertex =
  'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }';
const skyFragment = `
uniform mat4 projectionInverse, cameraWorld;
uniform float cieSky, skyDusk;
${skyGlsl}
uniform vec3 horizon, zenith, skyGlow, nightSky;
varying vec2 vUv;
void main() {
  vec4 farView = projectionInverse * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 dir = normalize((cameraWorld * vec4(farView.xyz / farView.w, 0.0)).xyz);
  // The model city's dusk: TASK-510's sky, warm at the horizon and round the sun, gives way above
  // to the dusk's blue.
  vec3 rgb = cieSky > 0.5
    ? mix(skyColour(dir), zenith, skyDusk * smoothstep(0.0, 0.3, max(dir.y, 0.0)))
    : mix(horizon, zenith, smoothstep(0.35, 1.0, vUv.y));
  rgb += nightSky * (1.0 - 0.5 * max(dir.y, 0.0)) + skyGlow * exp(-abs(dir.y) * 7.0);
  gl_FragColor = vec4(rgb, 1.0);
}`;

const postVertex =
  'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const postFragment = `
uniform sampler2D tColour, tDepth, tAo, tBloom;
uniform float aoOn, bloomOn, bloomStrength, warm, filmic, filmicNight;
uniform mat4 projectionInverse, cameraWorld;
uniform float cieSky;
${skyGlsl}
uniform vec2 resolution;
uniform vec3 horizon, zenith, ink;
uniform float outline, px, night, pixelAngle, drawn, glowFloor, haze, hazeNear;
uniform vec3 hazeColour;
// How much of the air takes the haze colour over the sky's (thick air at night, lit by the city).
uniform float fogLit;
// The model city's fog: the visibility (m), the scale height (m) and the height it is measured from.
uniform float fogOn, fogVisibility, fogHeight, fogBase;
// The model city's night air (light-grid.ts): the light grid, the lamps' and windows' levels, the
// air's scattering coefficient per metre at the ground (0: none), and the city's glow in the sky.
uniform sampler2D tLights;
uniform vec4 lightsRect;
uniform vec2 cityLight;
uniform float scatter;
uniform vec3 skyGlow;
uniform vec3 nightSky;
// The weather's clouds (clouds.ts): their opacity, at half resolution, and the layer's base, top
// and whether it is drawn.
uniform sampler2D tClouds;
// The plumes (plumes.ts): their half-resolution march, whether it drew, and their colours.
uniform sampler2D tPlumes;
uniform float plumesOn;
uniform vec3 plumeSun, plumeSky;
uniform vec3 cloudSlab;
varying vec2 vUv;
// Where a ray from o along the unit d, len long, is below the height h: from x to y (none if y <= x).
vec2 below(vec3 o, vec3 d, float len, float h) {
  if (o.y > h) return d.y < -1e-4 ? vec2((h - o.y) / d.y, len) : vec2(len, 0.0);
  return vec2(0.0, d.y > 1e-4 ? min(len, (h - o.y) / d.y) : len);
}
// The height fog's mean density times t along a straight ray from the height yc to yq, exactly.
float airDepth(float yc, float yq, float t) {
  float a = max(0.0, yc - fogBase) / fogHeight, b = max(0.0, yq - fogBase) / fogHeight;
  return t * (abs(b - a) < 1e-3 ? exp(-a) : (exp(-a) - exp(-b)) / (b - a));
}
vec3 viewAt(vec2 uv) {
  vec4 v = projectionInverse * vec4(uv * 2.0 - 1.0, texture2D(tDepth, uv).x * 2.0 - 1.0, 1.0);
  return v.xyz / v.w;
}
vec3 normalAt(vec2 uv, vec3 p, vec2 o) {
  return normalize(cross(viewAt(uv + vec2(o.x, 0.0)) - p, viewAt(uv + vec2(0.0, o.y)) - p));
}
float idAt(vec2 uv) { return floor(texture2D(tColour, uv).a * 16.0 + 0.5); }
// One half-resolution plume texel (its texel coordinates t) and its bilinear weight b, left out
// where its vapour lies behind this pixel's surface (scene, m): the edge of a building in front.
void plumeTap(vec2 t, vec2 size, float b, float scene, inout vec4 sum, inout float weight) {
  vec4 p = texture2D(tPlumes, (t + 0.5) / size);
  if (p.a > 0.003 && p.b / p.a * 1000.0 > scene * 1.01 + 1.0) return;
  sum += p * b;
  weight += b;
}
// The plumes at uv, upsampled to the frame by depth: the four nearest texels, as bilinear, but
// none from behind the surface.
vec4 plumesAt(vec2 uv, float scene) {
  vec2 size = vec2(textureSize(tPlumes, 0));
  vec2 f = uv * size - 0.5, i = floor(f), w = f - i;
  vec4 sum = vec4(0.0);
  float weight = 0.0;
  plumeTap(i, size, (1.0 - w.x) * (1.0 - w.y), scene, sum, weight);
  plumeTap(i + vec2(1.0, 0.0), size, w.x * (1.0 - w.y), scene, sum, weight);
  plumeTap(i + vec2(0.0, 1.0), size, (1.0 - w.x) * w.y, scene, sum, weight);
  plumeTap(i + vec2(1.0, 1.0), size, w.x * w.y, scene, sum, weight);
  return weight > 1e-4 ? sum / weight : vec4(0.0);
}
#ifdef CF_SKY_CLOUDS
// TASK-582: the tiled view's clouds (tiled/clouds.ts), marched as the plumes are: their
// half-resolution march (sunlight, skylight, distance in km, all times the opacity; the opacity),
// whether it drew, and their colours.
uniform sampler2D tSkyClouds;
uniform float skyCloudsOn;
uniform vec3 skyCloudSun, skyCloudSky;
void skyCloudTap(vec2 t, vec2 size, float b, float scene, inout vec4 sum, inout float weight) {
  vec4 p = texture2D(tSkyClouds, (t + 0.5) / size);
  if (p.a > 0.003 && p.b / p.a * 1000.0 > scene * 1.01 + 1.0) return;
  sum += p * b;
  weight += b;
}
// The clouds at uv: the filtered half-resolution march where it all lies in front of this pixel's
// surface (the sky, the region under the clouds); else upsampled by depth as the plumes
// (plumesAt), so a building's edge does not take the cloud behind it.
vec4 skyCloudsAt(vec2 uv, float scene) {
  vec4 c = texture2D(tSkyClouds, uv);
  if (c.a <= 0.003 || c.b / c.a * 1000.0 <= scene * 1.01 + 1.0) return c;
  vec2 size = vec2(textureSize(tSkyClouds, 0));
  vec2 f = uv * size - 0.5, i = floor(f), w = f - i;
  vec4 sum = vec4(0.0);
  float weight = 0.0;
  skyCloudTap(i, size, (1.0 - w.x) * (1.0 - w.y), scene, sum, weight);
  skyCloudTap(i + vec2(1.0, 0.0), size, w.x * (1.0 - w.y), scene, sum, weight);
  skyCloudTap(i + vec2(0.0, 1.0), size, (1.0 - w.x) * w.y, scene, sum, weight);
  skyCloudTap(i + vec2(1.0, 1.0), size, w.x * w.y, scene, sum, weight);
  return weight > 1e-4 ? sum / weight : vec4(0.0);
}
#endif
// The heavy things: buildings, bridge decks, vehicles and aircraft.
float heavy(float id) { return id == 8.0 || id == 7.0 || id == 10.0 || id == 12.0 ? 1.0 : 0.0; }
// The soft things: ground, greens, footways and place tints.
float softly(float id) { return id == 2.0 || id == 3.0 || id == 5.0 || id == 15.0 ? 1.0 : 0.0; }
void main() {
  vec4 c = texture2D(tColour, vUv);
  vec3 rgb = c.rgb;
  float depth = texture2D(tDepth, vUv).x;
  bool sky = depth >= 0.9999999;
  // TASK-510's sky for the styles that take it: the CIE pattern toward this pixel's direction.
  vec4 farView = projectionInverse * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 dir = normalize((cameraWorld * vec4(farView.xyz / farView.w, 0.0)).xyz);
  // The sky is already in the picture (skyFragment), under the clouds and the rain.
  if (aoOn > 0.0 && !sky) {
    // The half-resolution occlusion, blurred over four bilinear taps as it is read.
    vec2 t = 1.5 / resolution;
    float ao = 0.25 * (texture2D(tAo, vUv + vec2(-t.x, -t.y)).r + texture2D(tAo, vUv + vec2(t.x, -t.y)).r
      + texture2D(tAo, vUv + vec2(-t.x, t.y)).r + texture2D(tAo, vUv + vec2(t.x, t.y)).r);
    // A little cool, as the sky is what an occluded corner still sees.
    rgb *= mix(vec3(1.0), vec3(ao, ao * 0.985 + 0.015, ao * 0.96 + 0.04), aoOn * (0.9 - 0.4 * night));
  }
  if (outline > 0.0) {
    vec2 one = 1.0 / resolution;
    vec3 p = viewAt(vUv);
    float w0 = 1.0 / p.z, metres = -p.z, id = idAt(vUv);
    float footprint = metres * pixelAngle * px;
    vec3 n = normalAt(vUv, p, one);
    float grazing = 1.0 - abs(dot(n, normalize(p)));
    float e = 0.0;
    float far = smoothstep(0.02, 0.12, footprint) * smoothstep(0.94, 0.985, grazing);
    // Rings of one, two and three device pixels: fine, medium and heavy lines.
    for (int ring = 1; ring <= 3; ring++) {
      float r = float(ring) * px * 0.5;
      float idEdge = 0.0, lap = 0.0, crease = 0.0, weight = 0.0, soft = 1.0, tree = 0.0, mark = 0.0, wet = 1.0;
      vec2 grad = vec2(0.0);
      for (int i = 0; i < 2; i++) {
        vec2 o = (i == 0 ? vec2(one.x, 0.0) : vec2(0.0, one.y)) * r;
        vec3 a = viewAt(vUv + o), b = viewAt(vUv - o);
        float ia = idAt(vUv + o), ib = idAt(vUv - o);
        float d = max(step(0.5, abs(ia - id)), step(0.5, abs(ib - id)));
        idEdge = max(idEdge, d);
        if (i == 0) grad.x = d; else grad.y = d;
        weight = max(weight, max(heavy(id), max(heavy(ia), heavy(ib))));
        tree = max(tree, max(step(8.5, id) * step(id, 9.5), max(step(8.5, ia) * step(ia, 9.5), step(8.5, ib) * step(ib, 9.5))));
        mark = max(mark, max(step(5.5, id) * step(id, 6.5), max(step(5.5, ia) * step(ia, 6.5), step(5.5, ib) * step(ib, 6.5))));
        soft = min(soft, softly(id) * max(softly(ia) * softly(ib), 0.0));
        wet = min(wet, step(15.5, id) * step(15.5, ia) * step(15.5, ib));
        lap = max(lap, abs(1.0 / a.z + 1.0 / b.z - 2.0 * w0) / abs(w0) * metres);
        if (ring == 1) crease = max(crease, 1.0 - min(dot(n, normalAt(vUv + o, a, one)), dot(n, normalAt(vUv - o, b, one))));
      }
      mark *= 1.0 - drawn;
      // The reflective water's waves are no edges.
      float silhouette = smoothstep(0.5, 1.2, lap / (0.35 + footprint * 1.5)) * (1.0 - wet);
      if (ring == 1) {
        float flat_ = idEdge * mix(0.85, 0.65 * (1.0 - smoothstep(0.05, 0.14, footprint)), mark);
        if (drawn > 0.5 && soft > 0.5) {
          // Boundaries between soft surfaces are dashed, anchored to the ground.
          vec3 wp = (cameraWorld * vec4(p, 1.0)).xyz;
          vec2 dir = grad.x > grad.y ? vec2(0.0, 1.0) : vec2(1.0, 0.0);
          vec2 t = (cameraWorld * vec4(dir.x, dir.y, 0.0, 0.0)).xz;
          t = abs(t.x) > abs(t.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
          float period = exp2(floor(log2(max(footprint, 1e-4) * 14.0)) + 1.0);
          flat_ *= step(0.42, fract(dot(wp.xz, t) / period));
        }
        e = max(e, flat_);
        e = max(e, silhouette * mix(1.0, 0.6, tree) * (1.0 - mark * (1.0 - weight)));
        // Creases on hard things only: a crown's facets are not edges.
        e = max(e, smoothstep(0.25, 0.6, crease) * step(6.5, id) * step(id, 15.5) * (1.0 - step(8.5, id) * step(id, 9.5)) * (1.0 - smoothstep(0.5, 1.6, footprint)) * 0.7);
      } else if (ring == 2) {
        // Road edges and the outlines of heavy things.
        float road = step(3.5, id) * step(id, 4.5);
        e = max(e, idEdge * max(weight, drawn * road * (1.0 - mark) * 0.9) * (1.0 - tree));
        e = max(e, silhouette * weight);
      } else if (drawn > 0.5) {
        e = max(e, silhouette * weight * idEdge * (1.0 - smoothstep(0.25, 0.9, footprint)));
      }
    }
    e *= mix(1.0, 0.5, smoothstep(0.3, 2.0, footprint));
    e *= 1.0 - 0.85 * far;
    if (sky) e = max(0.0, e - 0.3);
    rgb = mix(rgb, ink, clamp(e, 0.0, 1.0) * outline);
  }
  if (haze > 0.0 && !sky) {
    vec3 p = viewAt(vUv);
    // With TASK-510's sky the air takes the sky's colour at the horizon behind it, sun glow and all.
    vec3 air = (cieSky > 0.5 ? mix(skyColour(normalize(vec3(dir.x, 0.0, dir.z) + vec3(0.0, 1e-3, 0.0))), hazeColour, fogLit) : hazeColour) + nightSky + skyGlow;
    if (fogOn > 0.5) {
      // Height fog: Standard's haze (effects.ts, Koschmieder's law squared over the air past the
      // subject) with an air density exp(-h / H) over the subject's ground, integrated along the
      // ray from where the haze starts to the surface. The effective distance is the ray's length
      // there times the density's mean over it, exactly for a straight ray.
      float len = length(p), t0 = min(hazeNear, len);
      float yc = cameraWorld[3].y, yp = (cameraWorld * vec4(p, 1.0)).y;
      float a = max(0.0, mix(yc, yp, t0 / max(len, 1e-3)) - fogBase) / fogHeight;
      float b = max(0.0, yp - fogBase) / fogHeight;
      float meanDensity = abs(b - a) < 1e-3 ? exp(-a) : (exp(-a) - exp(-b)) / (b - a);
      float x = (len - t0) * meanDensity / fogVisibility;
      rgb = mix(air, rgb, exp(-3.912 * x * x));
    } else {
      // A model city seen through evening air: far things lift toward the haze colour.
      rgb = mix(rgb, air, (1.0 - exp(-max(0.0, -p.z - hazeNear) / haze)) * 0.35);
    }
  }
  if (scatter > 0.0) {
    // Lamp light scattered by the air toward the eye (the model city at night), marched along the
    // view ray through the light grid with a jitter per pixel. Two marches: six steps where the ray
    // is below the lamp heads, through a column of light under each lamp that narrows toward its
    // head (the pool's profile raised to a higher power with height); four steps, closer together
    // near the eye, through the 60 m of air over the ground, a dome of light over every lit street
    // and block that thins upward. Each step adds what it scatters (the coefficient times the
    // height fog's density) times what still reaches the eye.
    vec3 cam = cameraWorld[3].xyz;
    vec3 ray = (sky ? cam + dir * 4000.0 : (cameraWorld * vec4(viewAt(vUv), 1.0)).xyz) - cam;
    float len = length(ray);
    vec3 rd = ray / max(len, 1e-3);
    // Past the model's edge the sky's rays stop at the ground, not under the city.
    if (sky && rd.y < -1e-4) len = min(len, max(0.0, (fogBase - cam.y) / rd.y));
    float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float lamps = 0.0, glow = 0.0;
    vec2 span = below(cam, rd, len, fogBase + 11.0);
    float dt = (span.y - span.x) / 6.0;
    // Long steps cannot find a lamp's column: they take the street's mean light instead.
    float coarse = smoothstep(4.0, 24.0, dt);
    for (int i = 0; i < 6; i++) {
      if (dt <= 0.0) break;
      float t = span.x + (float(i) + jitter) * dt;
      vec3 q = cam + rd * t;
      float above = max(q.y - fogBase, 0.0);
      vec3 l = texture2D(tLights, (q.xz - lightsRect.xy) * lightsRect.zw).rgb;
      float column = mix(pow(l.r, mix(1.0, 4.0, min(above / 9.0, 1.0))), l.g * 0.2, coarse);
      lamps += column * (1.0 - smoothstep(6.0, 11.0, above)) * exp(-above / fogHeight - scatter * airDepth(cam.y, q.y, t)) * dt;
    }
    span = below(cam, rd, len, fogBase + 60.0);
    for (int i = 0; i < 4; i++) {
      if (span.y <= span.x) break;
      float f0 = (float(i) + jitter) / 4.0, f1 = (float(i) + 1.0 + jitter) / 4.0;
      float t = span.x + (span.y - span.x) * f0 * f0;
      vec3 q = cam + rd * t;
      float above = max(q.y - fogBase, 0.0);
      vec3 l = texture2D(tLights, (q.xz - lightsRect.xy) * lightsRect.zw).rgb;
      glow += (l.g * cityLight.x * 0.3 + l.b * cityLight.y * 0.4) * exp(-above / 25.0)
        * exp(-above / fogHeight - scatter * airDepth(cam.y, q.y, t)) * (span.y - span.x) * (f1 * f1 - f0 * f0);
    }
    rgb += scatter * (lamps * cityLight.x * 6.0 + glow * 0.4) * vec3(1.0, 0.66, 0.38);
  }
  if (cloudSlab.z > 0.5 && !sky) {
    // A cloud in front of the surface keeps the color it was drawn in: the outlines, occlusion and
    // air above belong to the surface behind it.
    vec3 cam = cameraWorld[3].xyz;
    float ry = abs(dir.y) < 1e-6 ? 1e-6 : dir.y;
    float ta = (cloudSlab.x - cam.y) / ry, tb = (cloudSlab.y - cam.y) / ry;
    if (max(ta, tb) > max(min(ta, tb), 0.0) && max(min(ta, tb), 0.0) < length(viewAt(vUv)))
      rgb = mix(rgb, c.rgb, texture2D(tClouds, vUv).a);
  }
#ifdef CF_SKY_CLOUDS
  // The clouds over what lies behind them, hazed at their own distance as the plumes are; they go
  // under the plumes, or over them where they are nearer.
  vec4 sc = vec4(0.0);
  vec3 skyCloud = vec3(0.0);
  float skyCloudLen = 0.0;
  if (skyCloudsOn > 0.5) {
    sc = skyCloudsAt(vUv, sky ? 1e9 : length(viewAt(vUv)));
    if (sc.a > 0.003) {
      vec3 m = sc.rgb / sc.a;
      skyCloud = skyCloudSun * m.x + skyCloudSky * m.y;
      float len = m.z * 1000.0;
      skyCloudLen = len;
      vec3 air = (cieSky > 0.5 ? mix(skyColour(normalize(vec3(dir.x, 0.0, dir.z) + vec3(0.0, 1e-3, 0.0))), hazeColour, fogLit) : hazeColour) + nightSky + skyGlow;
      if (haze > 0.0 && fogOn > 0.5) {
        float t0 = min(hazeNear, len);
        float yc = cameraWorld[3].y, yp = yc + dir.y * len;
        float a = max(0.0, mix(yc, yp, t0 / max(len, 1e-3)) - fogBase) / fogHeight;
        float b = max(0.0, yp - fogBase) / fogHeight;
        float meanDensity = abs(b - a) < 1e-3 ? exp(-a) : (exp(-a) - exp(-b)) / (b - a);
        float x = (len - t0) * meanDensity / fogVisibility;
        skyCloud = mix(air, skyCloud, exp(-3.912 * x * x));
      } else if (haze > 0.0) {
        skyCloud = mix(skyCloud, air, (1.0 - exp(-max(0.0, len - hazeNear) / haze)) * 0.35);
      }
    } else sc.a = 0.0;
  }
  vec4 pl0 = plumesOn > 0.5 ? texture2D(tPlumes, vUv) : vec4(0.0);
  bool cloudsOver = pl0.a > 0.003 && pl0.b / pl0.a * 1000.0 > skyCloudLen;
  if (!cloudsOver) rgb = mix(rgb, skyCloud, sc.a);
#endif
  if (plumesOn > 0.5) {
    // The plumes over everything nearer than the surface they march to: the march's sunlight and
    // skylight per unit of opacity in the clouds' colours, and the height fog at their own
    // distance (the haze above).
    vec4 pl = texture2D(tPlumes, vUv);
    if (pl.a > 0.003) pl = plumesAt(vUv, sky ? 1e9 : length(viewAt(vUv)));
    if (pl.a > 0.003) {
      vec3 m = pl.rgb / pl.a;
      vec3 vapour = plumeSun * m.x + plumeSky * m.y;
      if (haze > 0.0 && fogOn > 0.5) {
        float len = m.z * 1000.0, t0 = min(hazeNear, len);
        float yc = cameraWorld[3].y, yp = yc + dir.y * len;
        float a = max(0.0, mix(yc, yp, t0 / max(len, 1e-3)) - fogBase) / fogHeight;
        float b = max(0.0, yp - fogBase) / fogHeight;
        float meanDensity = abs(b - a) < 1e-3 ? exp(-a) : (exp(-a) - exp(-b)) / (b - a);
        float x = (len - t0) * meanDensity / fogVisibility;
        vec3 air = (cieSky > 0.5 ? mix(skyColour(normalize(vec3(dir.x, 0.0, dir.z) + vec3(0.0, 1e-3, 0.0))), hazeColour, fogLit) : hazeColour) + nightSky + skyGlow;
        vapour = mix(air, vapour, exp(-3.912 * x * x));
      }
      rgb = mix(rgb, vapour, pl.a);
    }
  }
#ifdef CF_SKY_CLOUDS
  if (cloudsOver) rgb = mix(rgb, skyCloud, sc.a);
#endif
  if (night > 0.02 && bloomOn < 0.5) {
    // Light spreads a little round lamps and lit windows.
    vec3 glow = vec3(0.0);
    for (int i = 0; i < 24; i++) {
      float a = 2.399963 * float(i), r = sqrt(float(i) + 0.5) * 2.4 * px;
      vec3 g = texture2D(tColour, vUv + vec2(cos(a), sin(a)) * r / resolution).rgb;
      glow += max(g - glowFloor, 0.0) * exp(-float(i) / 9.0);
    }
    rgb += min(glow / 6.0, vec3(0.6)) * night * vec3(1.0, 0.86, 0.66) * 0.75;
  }
  if (bloomOn > 0.5) rgb += texture2D(tBloom, vUv).rgb * bloomStrength;
  if (filmic > 0.5) {
    // A light vignette, before the curve.
    vec2 v = (vUv - 0.5) * vec2(0.9, 1.0);
    rgb *= 1.0 - dot(v, v) * 0.36;
  } else if (warm > 0.5) {
    // Warm: a little more colour, cool shade and warm light, lifted blacks, a gentle curve.
    rgb = min(rgb, vec3(1.0));
    float l = dot(rgb, vec3(0.299, 0.587, 0.114));
    rgb = max(mix(vec3(l), rgb, 1.08), 0.0);
    rgb *= mix(vec3(0.99, 0.99, 1.02), vec3(1.08, 1.0, 0.89), smoothstep(0.08, 0.7, l));
    rgb = min(rgb, vec3(1.0));
    rgb = 0.012 + 0.985 * mix(rgb, rgb * rgb * (3.0 - 2.0 * rgb), 0.28);
  } else if (haze > 0.0) {
    // Print: barely lifted blacks, a firm curve, a little less saturation.
    rgb = mix(vec3(dot(rgb, vec3(0.299, 0.587, 0.114))), rgb, 0.93);
    rgb = 0.008 + 0.985 * mix(rgb, rgb * rgb * (3.0 - 2.0 * rgb), 0.6);
  }
  gl_FragColor = vec4(rgb, 1.0);
  // TASK-510's tone curve, for the styles that take it (the material's toneMapped).
  #include <tonemapping_fragment>
  ${filmicLook}
  #include <colorspace_fragment>
  ${filmicGrain}
}`;

/** The model city's night air, per metre at the ground: 3.912 / V (Koschmieder: V is where a dark
 * object fades to 2%), plus a town's haze of about 4 km even in clear weather; rain or snow half
 * again. Thicker fog, more glow. */
export const nightScatter = (fog: { visibilityM: number; wet: boolean }) =>
  (3.912 / fog.visibilityM + 3.912 / 4000) * (fog.wet ? 1.5 : 1);
const clearScatter = nightScatter({ visibilityM: 8000, wet: false });
/** Fog's (600 m), for the halos' spread: about 0.2 clear, 1 in fog. */
export const fogScatter = nightScatter({ visibilityM: 600, wet: false });

export class StylePass {
  /** Outline weight over the style's own (the capture tool's `ink`). */
  ink = 1;
  /** The visual settings' ambient occlusion and bloom, for the styles that take them. */
  occlusion = false;
  /** The weather's clouds over the frame (clouds.ts). */
  private readonly clouds = {
    tClouds: { value: null as Texture | null },
    cloudSlab: { value: new Vector3() },
  };
  /** The plumes (plumes.ts), marched after the styled scene from the frame's depth: their target
   * and colours, or null when none drew. Set only while a place's plumes are shown. */
  plumes:
    ((depth: DepthTexture) => { texture: Texture; sun: Vector3; sky: Vector3 } | null) | null =
    null;
  private readonly plumeUniforms = {
    tPlumes: { value: null as Texture | null },
    plumesOn: { value: 0 },
    plumeSun: { value: new Vector3() },
    plumeSky: { value: new Vector3() },
  };
  /** TASK-582: the tiled view's cloud shadows on the drawn style's lit materials: GLSL defining
   * `float cfCloudShade(vec3 world)` (what the sunlight at a point is multiplied by) and its
   * uniforms. Set before any variant is made: every lit variant then reads it, under one program
   * key whatever the weather. */
  cloudShade: { glsl: string; uniforms: Record<string, { value: unknown }> } | null = null;
  /** TASK-581: the tiled view's snow and wet surfaces (tiled/weather.ts): GLSL for the head (its
   * uniforms and functions), the uniforms, and each element's code (`Part.surfaceCover`), or null
   * for an element that takes none. Set before any variant is made: every lit variant of an element
   * that takes it reads it from its start, under one program key in every weather. */
  surfaceCover: {
    glsl: string;
    uniforms: Record<string, { value: unknown }>;
    code: (e: Element) => { before: string; after: string } | null;
  } | null = null;
  /** TASK-581: where the model city's height fog starts, m from the eye, or null for near the
   * subject (the city's). From the eye, fog has no edge at the subject's distance. */
  fogNear: number | null = null;
  /** TASK-582: the tiled view's clouds, marched after the styled scene from the frame's depth as
   * the plumes are (their target and colours, or null when none drew), and composited by the frame
   * pass. Set before the first frame (the frame pass's program has them from its start). */
  skyClouds:
    ((depth: DepthTexture) => { texture: Texture; sun: Vector3; sky: Vector3 } | null) | null =
    null;
  private readonly skyCloudUniforms = {
    tSkyClouds: { value: null as Texture | null },
    skyCloudsOn: { value: 0 },
    skyCloudSun: { value: new Vector3() },
    skyCloudSky: { value: new Vector3() },
  };
  /** The clouds' opacity and the layer's base and top, m, or none. */
  setClouds(clouds: { texture: Texture; base: number; top: number } | null) {
    this.clouds.tClouds.value = clouds?.texture ?? null;
    this.clouds.cloudSlab.value.set(clouds?.base ?? 0, clouds?.top ?? 0, clouds ? 1 : 0);
  }
  /** The model city's building colours: saturation as a factor, hue turned in degrees. */
  /** Plan v2 step 6: whether the city draws all white (style-looks.ts `whiteTone`). */
  setAllWhite(on: boolean) {
    this.uniforms.styleWhite.value = on ? 1 : 0;
  }
  /** Plan v2 step 7: the building use overlay's map (overlays.ts), or none while it is off. A new
   * map makes a new texture; the last one is freed. */
  setUseMap(map: UseMap | undefined) {
    const u = this.uniforms;
    u.styleUseOn.value = map ? 1 : 0;
    if (!map || map === this.useMap) return;
    this.useMap = map;
    if (u.styleUseMap.value !== noUses) u.styleUseMap.value.dispose();
    const texture = new DataTexture(map.cells, map.width, map.height, RedFormat, UnsignedByteType);
    texture.magFilter = texture.minFilter = NearestFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    u.styleUseMap.value = texture;
    u.styleUseBox.value.set(
      map.minX,
      map.minZ,
      1 / (map.width * map.cellM),
      1 / (map.height * map.cellM),
    );
    u.styleUseCell.value = map.cellM;
  }
  setBuildingColour(saturation: number, hueDegrees: number) {
    this.uniforms.styleBuildingSat.value = saturation;
    this.uniforms.styleBuildingHue.value = (hueDegrees * Math.PI) / 180;
  }
  /** How built up the ground is (built-density.ts), for the model city's lawns; none: all paved. */
  setDensity(texture: Texture | null, rect: [number, number, number, number]) {
    this.uniforms.styleDensity.value = texture;
    this.uniforms.styleDensityRect.value.set(...rect);
  }
  /** How dark the occlusion draws, 0 to 1. */
  occlusionStrength = 0.45;
  bloom = false;
  /** The shadows' filter radius in texels: 1 crisp, more with the Soft setting. */
  shadowRadius = 1;
  /** TASK-510's sky and haze settings, for the styles that take its effects. */
  sky = true;
  haze = true;
  /** The model city's fog: the visibility, m (the weather's times the viewer's factor), its scale
   * height, m, the cloud cover (0 to 1) and whether rain or snow falls. */
  fog = { visibilityM: 8000, heightM: 600, cover: 0, wet: false };
  /** Where the city's artificial light is (light-grid.ts), for the model city's night. */
  private lights?: LightGrid;
  setLights(grid: LightGrid | undefined) {
    this.lights = grid;
    this.uniforms.styleLights.value = grid?.texture ?? null;
    this.uniforms.styleLightsRect.value.set(...(grid?.rect ?? [0, 0, 0, 0]));
  }
  /** The model city's ambient occlusion and bloom, made when first wanted. */
  private frameFx?: { quad: Quad; occlusion: Occlusion; bloom: Bloom };
  private useMap: UseMap | undefined;
  private wanted: DrawnMapStyle = 'standard';
  private shown: DrawnMapStyle = 'standard';
  private ready: Promise<void> = Promise.resolve();
  /** TASK-735: whether the variants carry the surfaces' cover code (`surfaceCover`), as drawn
   * and as wanted (`setCover`). */
  private coverShown = false;
  private coverWanted = false;
  private readonly uniforms = {
    styleSun: { value: 1 },
    styleNight: { value: 0 },
    styleDark: { value: 0 },
    styleOvercast: { value: 0 },
    styleFog: { value: 0 },
    styleFlip: { value: 0 },
    stylePx: { value: 1 },
    styleLow: { value: 0 },
    /** The sun's height: the sine of its elevation. */
    styleSunUp: { value: 1 },
    ...grassUniforms,
    styleDensity: { value: null as Texture | null },
    styleDensityRect: { value: new Vector4(0, 0, 0, 0) },
    styleBuildingSat: { value: 1 },
    styleBuildingHue: { value: 0 },
    styleWhite: { value: 0 },
    styleUseMap: { value: noUses },
    styleUseBox: { value: new Vector4(0, 0, 0, 0) },
    styleUseCell: { value: 1 },
    styleUseOn: { value: 0 },
    styleUses: {
      value: [0x000000, ...buildingUses.map((u) => u.colour)].map((hex) => {
        const c = new Color(hex);
        return new Vector3(c.r, c.g, c.b);
      }),
    },
    styleSunColour: { value: new Vector3(1, 1, 1) },
    styleSkyFill: { value: new Vector3(1, 1, 1) },
    styleHdr: { value: 0 },
    styleLights: { value: null as Texture | null },
    styleLightsRect: { value: new Vector4(0, 0, 0, 0) },
    /** The lamps' level and the lit windows' (1 at a usual evening's share). */
    styleCityLight: { value: new Vector2(0, 0) },
    styleGround: { value: 0 },
    /** TASK-570: the design themes' table (themes/index.ts). */
    styleThemes: { value: themeTexture() },
    /** A metre in the sun's shadow map depth (its camera's near to far is 0 to 1). */
    styleShadowDepth: { value: 0.001 },
    styleSunView: { value: new Vector3(0, 1, 0) },
    styleCamera: { value: null as unknown },
    styleCoverage: { value: 0 },
    /** The weather's cloud cover, 0 clear to 1 overcast (TASK-511): the water's mirror. */
    styleCloud: { value: 0 },
    /** The frame pass's sky, for the water's reflection: its horizon (also the CIE sky's, in
     * place of the scene's), its zenith, and whether the style takes the CIE sky. */
    styleHorizon: { value: new Vector3() },
    styleZenith: { value: new Vector3() },
    styleCieSky: { value: 0 },
    /** The model city's dusk in its sky, 0 to 1: how far the blue above takes over. */
    styleSkyDusk: { value: 0 },
    skyHorizon: { value: new Vector3() },
  };
  /** The sun's direction in the world, for `styleSunView` in another camera's view. */
  private readonly sunWorld = new Vector3(0, 1, 0);
  /** Per material, its variant in each style (the material itself where it has none). */
  private readonly copies = new Map<Material, Map<string, Material>>();
  private readonly blends = new Map<Material, Blend | null>();
  private frame?: {
    target: WebGLRenderTarget;
    depth: DepthTexture;
    material: ShaderMaterial;
    sky: Mesh<PlaneGeometry, ShaderMaterial>;
    scene: Scene;
    screen: OrthographicCamera;
  };
  /** TASK-517: Standard's frame for the focal blur, without multisampling: its depth texture needs
   * no resolve, and the blur's composite antialiases the pixels in focus. */
  private lens?: { target: WebGLRenderTarget; depth: DepthTexture };
  /** A drawn style's finished frame, before the focal blur. */
  private styled?: WebGLRenderTarget;
  private readonly size = new Vector2();
  private readonly colour = new Color();
  readonly effects: FrameEffects;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly camera: PerspectiveCamera,
  ) {
    this.uniforms.styleCamera.value = camera.matrixWorld;
    this.effects = new FrameEffects(camera);
  }

  /** The style the scene draws in now. */
  get style() {
    return this.shown;
  }
  /** The style chosen, which may still be compiling. */
  get selected() {
    return this.wanted;
  }

  /** The drawn styles' sky, for the clouds to fade into: its horizon (the water's and the CIE
   * sky's), its zenith, and whether it takes the CIE sky. */
  get skyColors(): {
    horizon: { value: Vector3 };
    zenith: { value: Vector3 };
    cie: { value: number };
  } {
    const u = this.uniforms;
    return { horizon: u.skyHorizon, zenith: u.styleZenith, cie: u.styleCieSky };
  }

  /** Draws in `style` once its programs are compiled, in the background (`compileAsync`); the
   * scene draws in the style before until then. Resolves when `style` draws. */
  select(style: DrawnMapStyle, scene: Scene, parts: StyleParts) {
    if (style === this.wanted) return this.ready;
    this.wanted = style;
    if (style === 'standard') {
      this.shown = style;
      return (this.ready = Promise.resolve());
    }
    const compiling = this.compileStyled(scene, scene, style, parts, true, this.coverWanted)!;
    return (this.ready = compiling.then(() => {
      if (this.wanted === style) this.shown = style;
    }));
  }

  /** Resolves once the selected style draws. */
  whenReady() {
    return this.ready;
  }

  /**
   * TASK-735: whether the drawn variants take the surfaces' cover code (TASK-581 `surfaceCover`:
   * snow, wet paving, puddles and what they mirror). It is some 40 % of each lit program's
   * compile under ANGLE's Direct3D 11 (the street's reflection, TASK-716, most of it) and the
   * weather is mostly dry, so it is compiled in only once the weather lays water or snow: the
   * scene's variants with it compile in the background and draw once ready (and without it again
   * once all is dry, those programs kept).
   */
  setCover(on: boolean, scene: Scene, parts: StyleParts) {
    if (on === this.coverWanted) return;
    this.coverWanted = on;
    if (!this.surfaceCover || this.wanted === 'standard') {
      this.coverShown = on;
      return;
    }
    const done = () => {
      if (this.coverWanted === on) this.coverShown = on;
    };
    this.compileStyled(scene, scene, this.wanted, parts, true, on)!.then(done, done);
  }

  /** Compiles `scene`'s programs for Standard's draw into the focal blur's target (TASK-510). */
  compileFrame(scene: Scene) {
    this.into(this.fitLens().target, () => this.renderer.compile(scene, this.camera));
  }

  /** Standard's frame for the focal blur at the drawing buffer's size. */
  private fitLens() {
    if (!this.lens) {
      const depth = new DepthTexture(1, 1);
      const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthTexture: depth });
      this.lens = { target, depth };
    }
    this.renderer.getDrawingBufferSize(this.size);
    const { target } = this.lens;
    if (target.width !== this.size.x || target.height !== this.size.y)
      target.setSize(this.size.x, this.size.y);
    return this.lens;
  }

  /** TASK-529: requests the programs of `scene` and of the selected style's variants, as `draw`
   * draws them into the frame target, compiled in parallel; resolves once the GPU has them, so the
   * first frame of a rebuilt scene does not wait to link them one at a time. */
  compileAsync(scene: Scene, parts: StyleParts): Promise<unknown> {
    const plain = this.renderer.compileAsync(scene, this.camera);
    const style = this.wanted;
    if (style === 'standard') return plain;
    const frame = this.fitFrame();
    const swapped = this.swap(scene, style, parts, false, this.coverWanted);
    let styled: Promise<unknown> = Promise.resolve();
    scene.add(frame.sky);
    try {
      this.into(frame.target, () => (styled = this.renderer.compileAsync(scene, this.camera)));
    } finally {
      scene.remove(frame.sky);
      this.restore(swapped);
    }
    return Promise.all([plain, styled]);
  }

  /** Compiles `object`'s programs for `style` in the background, before it is added to the scene
   * (the crop plants, crops.ts): resolves once the GPU has them. */
  prepare(object: Object3D, scene: Scene, style: DrawnMapStyle, parts: StyleParts) {
    if (style === 'standard') return this.renderer.compileAsync(object, this.camera, scene);
    const wanted = this.compileStyled(object, scene, style, parts, true, this.coverWanted)!;
    // (TASK-735: and as drawn meanwhile, while the cover's variants compile.)
    if (this.coverShown === this.coverWanted) return wanted;
    return Promise.all([wanted, this.compileStyled(object, scene, style, parts, true)]);
  }

  /** Compiles the shown style's variants, after the scene was rebuilt. */
  compile(scene: Scene, parts: StyleParts) {
    if (this.shown === 'standard') return;
    this.compileStyled(scene, scene, this.shown, parts, false);
  }

  /** Compiles `object`'s variants in `style` as the style draws them: into the frame target (whose
   * color space and tone mapping the programs depend on), and its hidden parts too, which a
   * level of detail or a zoom shows later. */
  private compileStyled(
    object: Object3D,
    scene: Scene,
    style: DrawnStyle,
    parts: StyleParts,
    background: boolean,
    cover = this.coverShown,
  ) {
    const swapped = this.swap(object, style, parts, true, cover);
    try {
      let compiling: Promise<unknown> | undefined;
      this.into(this.fitFrame().target, () => {
        if (background) compiling = this.renderer.compileAsync(object, this.camera, scene);
        else this.renderer.compile(object, this.camera, scene);
      });
      return compiling;
    } finally {
      this.restore(swapped);
    }
  }

  private make(o: Mesh, source: Material, style: DrawnStyle, parts: StyleParts, covered: boolean) {
    const e = elementOf(o, style, parts);
    const lambert = source.type === 'MeshLambertMaterial';
    if (!lambert && source.type !== 'MeshBasicMaterial') return source;
    const look = looks[style];
    const part: Part = {
      e,
      lambert,
      coloured: (source as Synced & { vertexColors: boolean }).vertexColors || e === 'surroundings',
      windowed: false,
      overlay: Boolean(source.userData.overlay),
      tinted: tintedBy(o, parts),
      cloudShade: lambert && !!this.cloudShade,
    };
    const cover = lambert && !part.overlay && covered ? this.surfaceCover : null;
    const coverCode = cover?.code(e);
    if (coverCode) part.surfaceCover = coverCode;
    const shade = this.cloudShade;
    const copy = source.clone();
    // TASK-523: thin paint (markings.ts `thinPaint`) fades by coverage in the Standard frame. Here
    // the alpha carries the element: a style that fades it too (the model city) writes the
    // coverage to alpha and keeps the element of the ground under the line, by the source's
    // blending; the others draw it widened only.
    const fade = Boolean(source.userData.thinPaint) && Boolean(look.frame.thinPaintFade);
    if (source.userData.thinPaint && !fade) {
      copy.alphaToCoverage = false;
      copy.blending = NormalBlending;
    }
    const uniforms = this.uniforms;
    copy.onBeforeCompile = (shader, renderer) => {
      source.onBeforeCompile(shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      if (part.cloudShade) Object.assign(shader.uniforms, shade!.uniforms);
      if (part.surfaceCover) Object.assign(shader.uniforms, cover!.uniforms);
      if (look.frame.contactShadows && contactShadowChunk)
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <shadowmap_pars_fragment>',
          contactShadowChunk,
        );
      const windowed = shader.fragmentShader.includes('varying vec3 vWindowInfo');
      if (windowed && look.seeded) {
        // The building's seed, for its finish and its lit-window pattern by day as by night; its
        // facade kind (context.ts `windowInfo`), for the model city's offices and churches; and
        // (TASK-543) its walls' style in their uv (facade-style.ts).
        // TASK-523: a far building's (CF_FAR) without flat varyings, which cost a geometry shader
        // under ANGLE's Direct3D 11: the 24-bit seed in two halves that interpolate exactly enough
        // to round back, the facade value as it is (its kind rounds; far.ts has no other parts),
        // and no wall style.
        shader.vertexShader =
          '#if !defined(LIT_WINDOWS) || defined(CF_FAR)\nattribute float windowSeed;\n#endif\n' +
          // (TASK-521: the churches' night shader declares `facade` itself.)
          '#ifndef CHURCH_LIGHTS\nattribute vec4 facade;\n#endif\n' +
          '#ifdef CF_FAR\nvarying vec3 vFarSeed;\n#else\n' +
          'flat varying float vDioramaSeed;\nflat varying vec4 vFacade;\nflat varying vec2 vStyle;\n#endif\n' +
          shader.vertexShader.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\n#ifdef CF_FAR\n' +
              'vFarSeed = vec3(floor(windowSeed / 4096.0), mod(windowSeed, 4096.0), facade.x);\n' +
              '#else\nvDioramaSeed = windowSeed;\nvFacade = facade;\nvStyle = uv;\n#endif',
          );
        shader.fragmentShader =
          '#ifdef CF_FAR\nvarying vec3 vFarSeed;\n' +
          '#define vDioramaSeed (floor(vFarSeed.x + 0.5) * 4096.0 + floor(vFarSeed.y + 0.5))\n' +
          // A far building's roof (tiled/far-roofs.ts, CF_FAR_ROOFS): the finish and colour of the
          // roof the near tier draws over it, on the faces that are not walls (cfFarN, context.ts).
          '#ifdef CF_FAR_ROOFS\n' +
          '#define vFacade vec4(vFarSeed.z, abs(cfFarN.y) >= 0.12 ? floor(vFarRoof.x + 0.5) : 0.0, ' +
          'floor(vFarRoof.y + 0.5) * 65536.0 + floor(vFarRoof.z + 0.5) * 256.0 + floor(vFarRoof.w + 0.5), 0.0)\n' +
          '#else\n#define vFacade vec4(vFarSeed.z, 0.0, 0.0, 0.0)\n#endif\n' +
          '#define vStyle vec2(0.0)\n' +
          '#else\nflat varying float vDioramaSeed;\nflat varying vec4 vFacade;\nflat varying vec2 vStyle;\n#endif\n' +
          shader.fragmentShader;
      }
      if (windowed && look.smoothFacades)
        shader.vertexShader =
          'attribute vec3 smoothNormal;\n' +
          shader.vertexShader.replace(
            '#include <beginnormal_vertex>',
            'vec3 objectNormal = smoothNormal;\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3(tangent.xyz);\n#endif',
          );
      const at = shader.fragmentShader.lastIndexOf('}');
      // TASK-524: a weathered source's Standard code stays out; the tail colours it (wet-snow.ts).
      shader.fragmentShader =
        '#define CF_DRAWN\n' +
        head +
        (part.cloudShade ? shade!.glsl : '') +
        (part.surfaceCover ? cover!.glsl : '') +
        (e === 'water' ? waterHead : '') +
        shader.fragmentShader.slice(0, at) +
        fragmentTail(style, { ...part, windowed: windowed && !!look.seeded, weather: weatherOf() });
      if (fade) {
        const end = shader.fragmentShader.lastIndexOf('}');
        shader.fragmentShader =
          shader.fragmentShader.slice(0, end) + 'gl_FragColor.a = vPaintCover;\n}';
      }
    };
    const original = source.customProgramCacheKey();
    // TASK-524: the kind its source weathers as (wet-snow.ts weatherMaterial), once it has one.
    const weatherOf = () => source.userData.surfaceKind as SurfaceKind | undefined;
    copy.customProgramCacheKey = () =>
      `style-${style}-${e}-${part.coloured}${part.overlay ? '-overlay' : ''}${part.tinted ? '-tinted' : ''}${part.cloudShade ? '-cs' : ''}${part.surfaceCover ? '-cw' : ''}${weatherOf() ? `-${weatherOf()}` : ''}:${original}`;
    // The ground's land cover bands blend over the ground under them, the element kept.
    if (source.userData.coverBands) {
      Object.assign(copy, coverBlend(element[e] / 16));
      copy.userData.coverBlend = element[e] / 16;
    } else if (source.transparent) copy.blending = NoBlending;
    return copy;
  }

  /** Transparent materials keep their own shader and blend over the picture, leaving the
   * element under them (null: no blending, nothing to change). Not the surroundings, which are
   * transparent only for their draw order. */
  private blendOf(o: Mesh, source: Material, style: DrawnStyle, parts: StyleParts) {
    if (this.blends.has(source)) return this.blends.get(source)!;
    if (!source.transparent || elementOf(o, style, parts) === 'surroundings') return undefined;
    const { blending, blendSrc, blendDst } = source;
    const blend: Blend | null =
      blending === NoBlending
        ? null
        : {
            blending: CustomBlending,
            blendSrc:
              blending === CustomBlending
                ? blendSrc
                : source.premultipliedAlpha
                  ? OneFactor
                  : SrcAlphaFactor,
            blendDst:
              blending === CustomBlending
                ? blendDst
                : blending === AdditiveBlending
                  ? OneFactor
                  : OneMinusSrcAlphaFactor,
            blendSrcAlpha: ZeroFactor,
            blendDstAlpha: OneFactor,
          };
    this.blends.set(source, blend);
    source.addEventListener('dispose', this.forget);
    return blend;
  }

  /** The variant `o` draws with in `style`, kept in step with its source. */
  private variant(o: Mesh, source: Material, style: DrawnStyle, parts: StyleParts, cover: boolean) {
    let copies = this.copies.get(source);
    if (!copies) {
      this.copies.set(source, (copies = new Map()));
      source.addEventListener('dispose', this.forget);
    }
    const key = cover && this.surfaceCover ? `${style}+cover` : style;
    let copy = copies.get(key);
    if (!copy) copies.set(key, (copy = this.make(o, source, style, parts, cover)));
    if (copy === source) return source;
    // The scene changes its materials (appearance, night, lights on and off); the copies follow.
    const from = source as Synced,
      to = copy as Synced;
    if (from.color && to.color) to.color.copy(from.color);
    if (from.emissive && to.emissive) to.emissive.copy(from.emissive);
    if (from.emissiveIntensity !== undefined) to.emissiveIntensity = from.emissiveIntensity;
    if ('map' in from) to.map = from.map;
    if ('emissiveMap' in from) to.emissiveMap = from.emissiveMap;
    to.opacity = from.opacity;
    to.visible = from.visible;
    to.side = from.side;
    to.polygonOffset = from.polygonOffset;
    to.polygonOffsetFactor = from.polygonOffsetFactor;
    to.polygonOffsetUnits = from.polygonOffsetUnits;
    // TASK-523 (tiles): drawn where the scene's material draws (draw-order.ts `redrawLater`).
    if (source.userData.drawId !== undefined) copy.userData.drawId = source.userData.drawId;
    const defines = from.defines ?? {};
    if (!sameKeys(defines, to.defines ?? {})) {
      to.defines = { ...defines };
      to.needsUpdate = true;
    }
    return copy;
  }

  private readonly forget = ({ target }: { target: Material }) => {
    for (const copy of this.copies.get(target)?.values() ?? []) if (copy !== target) copy.dispose();
    this.copies.delete(target);
    this.blends.delete(target);
    target.removeEventListener('dispose', this.forget);
  };

  /** Puts every drawn mesh's variant in place (with `hidden`, the hidden ones' too); returns what
   * to put back. */
  private swap(
    scene: Object3D,
    style: DrawnStyle,
    parts: StyleParts,
    hidden = false,
    cover = this.coverShown,
  ) {
    const swapped: [Mesh, Material][] = [];
    const blended: [Material, Blend][] = [];
    // A mesh on none of the layers drawn in colour (the camera's, the reflections') is not drawn
    // in its variant: left as it is (the tiled view keeps hundreds so, instance-pool.ts; the shadow
    // map's depth materials read only what a variant shares with its source).
    const drawn = hidden
      ? ~0
      : this.camera.layers.mask | (1 << reflectionLayer) | (1 << styleReflectionLayer);
    const smooth = looks[style].smoothFacades;
    // TASK-738: each source once (its variant synced, its blend set), however many meshes share it:
    // some 1,200 meshes drew from a few hundred materials at the street.
    const met = new Map<Material, Material>();
    scene[hidden ? 'traverse' : 'traverseVisible']((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh || !mesh.material || Array.isArray(mesh.material)) return;
      if (!(mesh.layers.mask & drawn)) return;
      const source = mesh.material;
      let copy = met.get(source);
      if (copy === undefined) {
        const blend = this.blendOf(mesh, source, style, parts);
        if (blend === undefined) copy = this.variant(mesh, source, style, parts, cover);
        else {
          copy = source;
          if (blend) {
            const { blending, blendSrc, blendDst, blendSrcAlpha, blendDstAlpha } = source;
            blended.push([source, { blending, blendSrc, blendDst, blendSrcAlpha, blendDstAlpha }]);
            Object.assign(source, blend);
          }
        }
        met.set(source, copy);
      }
      if (copy === source) return;
      if (smooth && mesh.geometry.getAttribute('windowInfo')) smoothFacadeNormals(mesh.geometry);
      swapped.push([mesh, source]);
      mesh.material = copy;
    });
    return { swapped, blended };
  }

  private restore({ swapped, blended }: ReturnType<StylePass['swap']>) {
    for (const [mesh, material] of swapped) mesh.material = material;
    for (const [material, blend] of blended) Object.assign(material, blend);
  }

  /** Crisp shadows: one texel of filter, and the shadow map fitted to what the lens sees (the
   * scene fits it to the camera's distance, which a long lens makes far larger than the frame).
   * As living-boston fits its sun's map: the map's centre moves away from the camera, toward the
   * far half of a tilted view where most of the visible ground is, and snaps to whole texels in
   * the light's view, and its size to steps of a twelfth of an octave, so shadow edges do not
   * crawl as the camera moves. */
  private sharpen(sun: DirectionalLight) {
    const { camera } = this;
    const shadow = sun.shadow.camera;
    const full = shadow.right;
    const target = sun.target.position;
    this.subject.copy(target);
    const distance = camera.position.distanceTo(target);
    const halfHeight = distance * Math.tan((camera.fov * Math.PI) / 360);
    const pitch = Math.max(0.15, (camera.position.y - target.y) / distance);
    const fitted = Math.min(
      full,
      Math.max(halfHeight * camera.aspect, halfHeight / pitch) * 1.15 + 120,
    );
    const extent = Math.min(full, 2 ** (Math.ceil(Math.log2(fitted) * 12) / 12));
    sun.shadow.radius = this.shadowRadius;
    shadow.left = shadow.bottom = -extent;
    shadow.right = shadow.top = extent;
    shadow.updateProjectionMatrix();
    sun.shadow.normalBias = Math.max(0.03, (1.5 * extent) / sun.shadow.mapSize.x);
    // Forward along the view, more the lower the camera looks.
    const toLight = this.toLight.subVectors(sun.position, target);
    const forward = this.forward.subVectors(target, camera.position).setY(0);
    const level = forward.length();
    const centre = this.centre.copy(target);
    if (level > 1e-6)
      centre.addScaledVector(
        forward,
        (Math.sqrt(1 - Math.min(1, pitch * pitch)) * extent * 0.3) / level,
      );
    // Snap in the light's view, as the shadow camera looks along it.
    const basis = this.basis.lookAt(toLight, this.origin, shadow.up);
    const texel = (2 * extent) / sun.shadow.mapSize.x;
    this.axisX.setFromMatrixColumn(basis, 0);
    this.axisY.setFromMatrixColumn(basis, 1);
    const x = centre.dot(this.axisX),
      y = centre.dot(this.axisY);
    centre
      .addScaledVector(this.axisX, Math.round(x / texel) * texel - x)
      .addScaledVector(this.axisY, Math.round(y / texel) * texel - y);
    target.copy(centre);
    sun.position.copy(centre).add(toLight);
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
  }
  private readonly subject = new Vector3();
  private readonly toLight = new Vector3();
  private readonly forward = new Vector3();
  private readonly centre = new Vector3();
  private readonly origin = new Vector3();
  private readonly axisX = new Vector3();
  private readonly axisY = new Vector3();
  private readonly basis = new Matrix4();

  private makeFrame() {
    // With a stencil, as the canvas has: the ground skips the lowered water and the open cuttings
    // and trenches by it (water.ts, tunnels.ts).
    const depth = new DepthTexture(1, 1, UnsignedInt248Type);
    depth.format = DepthStencilFormat;
    const target = new WebGLRenderTarget(1, 1, {
      type: HalfFloatType,
      depthTexture: depth,
      stencilBuffer: true,
      // The stencil is needed only while the scene draws; resolving it is slow on Direct3D (three#27799).
      resolveStencilBuffer: false,
      samples: this.renderer.getPixelRatio() >= 2 ? 0 : 4,
    });
    const material = new ShaderMaterial({
      uniforms: {
        tColour: { value: target.texture },
        tDepth: { value: depth },
        projectionInverse: { value: this.camera.projectionMatrixInverse },
        resolution: { value: new Vector2() },
        horizon: { value: new Color() },
        zenith: { value: new Color() },
        ink: { value: new Color() },
        outline: { value: 0 },
        haze: { value: 0 },
        hazeNear: { value: 0 },
        hazeColour: { value: new Color() },
        fogLit: { value: 0 },
        fogOn: { value: 0 },
        fogVisibility: { value: 8000 },
        fogHeight: { value: 600 },
        fogBase: { value: 0 },
        tLights: { value: null },
        lightsRect: { value: new Vector4() },
        cityLight: { value: new Vector2() },
        scatter: { value: 0 },
        skyGlow: { value: new Vector3() },
        nightSky: { value: new Vector3() },
        ...this.clouds,
        ...this.plumeUniforms,
        ...(this.skyClouds ? this.skyCloudUniforms : {}),
        px: { value: 1 },
        drawn: { value: 0 },
        cameraWorld: { value: this.camera.matrixWorld },
        night: { value: 0 },
        glowFloor: { value: 0.32 },
        pixelAngle: { value: 1 },
        tAo: { value: null },
        tBloom: { value: null },
        aoOn: { value: 0 },
        bloomOn: { value: 0 },
        bloomStrength: { value: 0 },
        warm: { value: 0 },
        filmic: { value: 0 },
        filmicNight: { value: 0 },
        cieSky: { value: 0 },
        skyDusk: this.uniforms.styleSkyDusk,
        // The CIE pattern and the sun are the scene's; the horizon is the style's own colour, so the
        // sky stays the style's at every time of day whatever the theme's background.
        ...skyUniforms,
        skyHorizon: this.uniforms.skyHorizon,
      },
      vertexShader: postVertex,
      fragmentShader: postFragment,
      defines: this.skyClouds ? { CF_SKY_CLOUDS: '' } : {},
      depthTest: false,
      depthWrite: false,
    });
    const quad = new Mesh(new PlaneGeometry(2, 2), material);
    quad.frustumCulled = false;
    // The sky: opaque, so it draws before every transparent thing; only where the depth is still
    // the far plane's, and keeping the element ids in alpha.
    const sky = new Mesh(
      quad.geometry,
      new ShaderMaterial({
        uniforms: material.uniforms,
        vertexShader: skyVertex,
        fragmentShader: skyFragment,
        depthFunc: LessEqualDepth,
        depthWrite: false,
        blending: CustomBlending,
        blendSrc: OneFactor,
        blendDst: ZeroFactor,
        blendSrcAlpha: ZeroFactor,
        blendDstAlpha: OneFactor,
        toneMapped: false,
      }),
    );
    sky.frustumCulled = false;
    sky.name = 'style-sky';
    return {
      target,
      depth,
      material,
      sky,
      scene: new Scene().add(quad),
      screen: new OrthographicCamera(-1, 1, 1, -1, 0, 1),
    };
  }

  /** TASK-716: the frame target as the last drawn-style frame left it (its colour, the element in
   * alpha, and its depth), or null before the first; the tiled view's wet surfaces mirror the
   * street from it a frame later (tiled/street-reflections.ts). */
  get lastFrame(): { colour: Texture; depth: DepthTexture; width: number; height: number } | null {
    const frame = this.frame;
    if (!frame) return null;
    const { width, height } = frame.target;
    return { colour: frame.target.texture, depth: frame.depth, width, height };
  }

  /** The frame target at the drawing buffer's size. */
  private fitFrame() {
    const frame = (this.frame ??= this.makeFrame());
    this.renderer.getDrawingBufferSize(this.size);
    if (frame.target.width !== this.size.x || frame.target.height !== this.size.y)
      frame.target.setSize(this.size.x, this.size.y);
    return frame;
  }

  /** Draws `scene` as Standard into the frame target, then the effects to the screen and `overlay`
   * (the labels) over them. */
  drawStandard(scene: Scene, effects: EffectsFrame, overlay: Object3D) {
    const { renderer, camera } = this;
    const frame = this.fitLens();
    this.withOverlay(overlay, () => {
      this.into(frame.target, () => renderer.render(scene, camera));
      this.effects.draw(renderer, frame.target.texture, frame.depth, effects, true);
    });
  }

  /** Runs `draw` into `target`, then puts the renderer's target back. */
  private into(target: WebGLRenderTarget, draw: () => void) {
    const previous = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(target);
    try {
      draw();
    } finally {
      this.renderer.setRenderTarget(previous);
    }
  }

  /** Runs `draw` with `overlay` hidden, then draws `overlay` over its frame; the renderer's
   * statistics sum the frame's draws. */
  private withOverlay(overlay: Object3D, draw: () => void) {
    const { renderer } = this;
    const shown = overlay.visible;
    const autoClear = renderer.autoClear;
    renderer.info.autoReset = false;
    renderer.info.reset();
    overlay.visible = false;
    try {
      draw();
      overlay.visible = shown;
      renderer.autoClear = false;
      if (shown) renderer.render(overlay, this.camera);
    } finally {
      overlay.visible = shown;
      renderer.autoClear = autoClear;
      renderer.info.autoReset = true;
    }
  }

  /** Draws `scene` in the shown style, lit by `light` and `sun`; with `blur`, the frame takes the
   * focal blur and `overlay` (the labels) draws over it. */
  draw(
    scene: Scene,
    light: SceneLight,
    sun: DirectionalLight,
    parts: StyleParts,
    blur?: { effects: EffectsFrame; overlay: Object3D },
    reflect?: () => void,
  ) {
    const style = this.shown as DrawnStyle;
    const look = looks[style];
    const { renderer, camera, uniforms } = this;
    const frame = this.fitFrame();
    camera.updateMatrixWorld();
    const [dx, dy, dz] = light.sun;
    const strength = (sun.intensity * (sun.color.r + sun.color.g + sun.color.b)) / 3;
    uniforms.styleSun.value = strength > 0.02 ? Math.PI / strength : 0;
    const night = look.frame.night(light.artificial);
    const flip = look.frame.flip(night);
    uniforms.styleNight.value = night;
    uniforms.styleDark.value = nightDepth(light);
    uniforms.styleOvercast.value = this.overcast() * (1 - uniforms.styleDark.value);
    uniforms.styleFog.value = this.foggy();
    uniforms.styleFlip.value = flip;
    // No cast shadows once the sun is at the horizon: they would run off the shadow map.
    const height = dy / Math.max(1e-6, Math.hypot(dx, dy, dz));
    uniforms.styleLow.value = Math.max(night, 1 - Math.min(1, Math.max(0, (height - 0.04) / 0.06)));
    uniforms.styleSunUp.value = height;
    // The scene's sun and sky, relative to the Day light (sun 0.95, sky 2 of white).
    const filmic =
      !!look.frame.effects &&
      (renderer.toneMapping === AgXToneMapping ||
        renderer.toneMapping === ACESFilmicToneMapping ||
        renderer.toneMapping === NeutralToneMapping);
    // Under cloud (TASK-511) the sun's light the cloud scatters lights the ground as the sky does,
    // but the styles weigh the sky's light less than the sun's (style-looks.ts's modelShade: 0.42
    // against 2.8 in high dynamic range): that share keeps the sun's weight, so an overcast or
    // rainy day is about as bright as the light model says, not a sixth of it.
    const hdr = filmic ? 1 : 0;
    const lift = (1.12 + (2.8 - 1.12) * hdr) / (0.95 + (0.42 - 0.95) * hdr);
    const sunColour = new Color(light.sunColor).multiplyScalar(light.sunIntensity / 0.95);
    const skyColour = new Color(light.sky).multiplyScalar(
      (light.skyIntensity + (light.skyFromSun ?? 0) * (lift - 1)) / 2,
    );
    uniforms.styleSunColour.value.set(sunColour.r, sunColour.g, sunColour.b);
    uniforms.styleSkyFill.value.set(skyColour.r, skyColour.g, skyColour.b);
    uniforms.styleHdr.value = filmic ? 1 : 0;
    uniforms.styleCityLight.value.set(light.lamps, (light.windows / 0.4) * light.windowGlow);
    const shadowCamera = sun.shadow.camera;
    uniforms.styleShadowDepth.value = 1 / Math.max(1, shadowCamera.far - shadowCamera.near);
    uniforms.stylePx.value = renderer.getPixelRatio();
    this.sunWorld.set(dx, dy, dz).normalize();
    uniforms.styleSunView.value.copy(this.sunWorld).transformDirection(camera.matrixWorldInverse);
    this.setSky(look, night);
    // The scene sets the shadow camera every frame, but its filter only when the settings change.
    const radius = sun.shadow.radius;
    this.sharpen(sun);
    uniforms.styleGround.value = this.subject.y;
    const drawFrame = () => {
      // The frame's settings first: the sky draws with the scene from them.
      this.finish(look, frame, filmic);
      this.drawStyled(scene, style, parts, sun, radius, frame, reflect);
      const plumes = this.plumes?.(frame.depth) ?? null;
      const p = this.plumeUniforms;
      p.tPlumes.value = plumes?.texture ?? null;
      p.plumesOn.value = plumes ? 1 : 0;
      if (plumes) {
        p.plumeSun.value.copy(plumes.sun);
        p.plumeSky.value.copy(plumes.sky);
      }
      if (this.skyClouds) {
        const clouds = this.skyClouds(frame.depth);
        const c = this.skyCloudUniforms;
        c.tSkyClouds.value = clouds?.texture ?? null;
        c.skyCloudsOn.value = clouds ? 1 : 0;
        if (clouds) {
          c.skyCloudSun.value.copy(clouds.sun);
          c.skyCloudSky.value.copy(clouds.sky);
        }
      }
      this.frameEffects(look, frame);
      if (!blur) {
        renderer.render(frame.scene, frame.screen);
        return;
      }
      const styled = (this.styled ??= new WebGLRenderTarget(1, 1, { type: HalfFloatType }));
      if (styled.width !== this.size.x || styled.height !== this.size.y)
        styled.setSize(this.size.x, this.size.y);
      this.into(styled, () => renderer.render(frame.scene, frame.screen));
      this.effects.draw(
        renderer,
        styled.texture,
        frame.depth,
        { ...blur.effects, filmic: filmic ? { night: this.filmicNight(night) } : undefined },
        false,
      );
    };
    // TASK-735: not until the frame's own passes are linked (they start compiling here).
    this.finish(look, frame, filmic);
    if (!this.passesReady(frame, blur?.effects)) return;
    if (blur) this.withOverlay(blur.overlay, drawFrame);
    else drawFrame();
  }

  /** TASK-735: whether the frame pass's and the focal blur's programs are linked, each as `draw`
   * draws it (effects.ts `passReady`). */
  private passesReady(frame: NonNullable<StylePass['frame']>, blur: EffectsFrame | undefined) {
    const { renderer } = this;
    if (!blur) return passReady(renderer, frame.scene, frame.screen, frame.material);
    const styled = (this.styled ??= new WebGLRenderTarget(1, 1, { type: HalfFloatType }));
    let ready = true;
    this.into(
      styled,
      () => (ready = passReady(renderer, frame.scene, frame.screen, frame.material)),
    );
    return this.effects.ready(renderer, blur.toneMapped) && ready;
  }

  /** The scene in `style`'s variants, into the frame target. */
  private drawStyled(
    scene: Scene,
    style: DrawnStyle,
    parts: StyleParts,
    sun: DirectionalLight,
    radius: number,
    frame: NonNullable<StylePass['frame']>,
    reflect?: () => void,
  ) {
    const swapped = this.swap(scene, style, parts);
    const held = this.holdUnready(swapped.swapped, scene, frame.target);
    const autoUpdate = scene.matrixWorldAutoUpdate;
    try {
      // The water's reflection, in the style's variants (`reflected`), before the frame samples it.
      const renders = this.renderer.info.render.frame;
      reflect?.();
      scene.add(frame.sky);
      // TASK-523 (street): when the reflection was drawn, its draw brought the scene's matrices
      // up to date, and nothing moves before this one: only the sky's.
      if (this.renderer.info.render.frame !== renders && autoUpdate) {
        frame.sky.updateMatrixWorld();
        scene.matrixWorldAutoUpdate = false;
      }
      this.into(frame.target, () => this.renderer.render(scene, this.camera));
    } finally {
      scene.matrixWorldAutoUpdate = autoUpdate;
      scene.remove(frame.sky);
      for (const mesh of held) mesh.visible = true;
      this.restore(swapped);
      sun.shadow.radius = radius;
    }
  }

  /**
   * TASK-735: hides, this frame, each drawn mesh whose variant's program is not linked yet, and
   * starts the program of one not compiled at all (without waiting: the driver links it on its own
   * threads, KHR_parallel_shader_compile). three would wait for the link at the first draw: the
   * main thread stood still up to 1.7 s at a time as the view loaded (the ground, water, trees,
   * trains and aircraft that join without `prepare`, or whose compile outlasts its cap). They show
   * once their program is ready. Returns the meshes hidden.
   */
  private holdUnready(
    swapped: readonly [Mesh, Material][],
    scene: Scene,
    target: WebGLRenderTarget,
  ) {
    const held: Mesh[] = [];
    const { renderer, camera } = this;
    const programOf = (m: Material) =>
      (renderer.properties.get(m) as { currentProgram?: { isReady(): boolean } }).currentProgram;
    // (Each variant's program once.)
    const ready = new Map<Material, boolean>();
    for (const [mesh] of swapped) {
      const material = mesh.material as Material;
      let on = ready.get(material);
      if (on === undefined) {
        if (!programOf(material)) this.into(target, () => renderer.compile(mesh, camera, scene));
        ready.set(material, (on = programOf(material)?.isReady() !== false));
      }
      if (!on) held.push(mesh);
    }
    for (const mesh of held) mesh.visible = false;
    return held;
  }

  /** Draws `scene` from `camera` (the water's mirrored camera, reflection.ts) in the variants that
   * `draw` swapped in: lit for that camera's view, with coverage in alpha, and with the lights only
   * the drawn styles reflect. */
  reflected(scene: Scene, camera: PerspectiveCamera) {
    const u = this.uniforms;
    const view = u.styleCamera.value;
    const sunView = this.toLight.copy(u.styleSunView.value);
    u.styleCamera.value = camera.matrixWorld;
    u.styleSunView.value.copy(this.sunWorld).transformDirection(camera.matrixWorldInverse);
    u.styleCoverage.value = 1;
    // Coverage in alpha: the ground's whole (its bands are dropped there).
    const grounds = [...this.copies.values()].flatMap((copies) =>
      [...copies.values()].filter((copy) => copy.userData.coverBlend),
    );
    for (const copy of grounds) copy.blendAlpha = 1;
    camera.layers.enable(styleReflectionLayer);
    try {
      this.renderer.render(scene, camera);
    } finally {
      camera.layers.disable(styleReflectionLayer);
      u.styleCamera.value = view;
      u.styleSunView.value.copy(sunView);
      u.styleCoverage.value = 0;
      for (const copy of grounds) copy.blendAlpha = copy.userData.coverBlend;
    }
  }

  /** The style's sky for this frame: the frame pass's horizon and zenith, and the water's. */
  private setSky(look: (typeof looks)[DrawnStyle], night: number) {
    const p = look.palette;
    // The model city's sky turns to night with the scene's sky (styleDark), not as the lamps come
    // on, and is dusk between the two.
    const model = !!look.frame.effects;
    const dark = model ? this.uniforms.styleDark.value : night;
    const horizon = this.colour
      .setHex(p.horizon)
      .lerp(this.nightSky.setHex(look.frame.nightSky), dark);
    const zenith = this.zenith.setHex(p.zenith).lerp(this.nightSky, dark);
    if (model) {
      // Dusk: the horizon turns a warm mauve and the zenith a soft blue, as a painted dusk's air,
      // and both dim. With TASK-510's sky the zenith is the horizon through the clear air's blue,
      // so the horizon carries the dusk: most of the way, or the evening sky stays the day's.
      const dusk = this.dusk(night);
      horizon.lerp(this.duskColour.setHex(0xb98f9c), 0.85 * dusk).multiplyScalar(1 - 0.2 * dusk);
      zenith.lerp(this.duskColour.setHex(0x4a5c9e), 0.9 * dusk);
      this.uniforms.styleSkyDusk.value = dusk;
    } else {
      this.uniforms.styleSkyDusk.value = 0;
      if (look.frame.duskSky) {
        const dusk = 4 * night * (1 - night);
        for (const c of [horizon, zenith])
          c.setRGB(c.r * (1 - 0.28 * dusk), c.g * (1 - 0.06 * dusk), c.b * (1 + 0.3 * dusk));
      }
    }
    // Under cloud the sky greys toward its own brightness: overcast, nearly all of it.
    this.uniforms.styleCloud.value = this.fog.cover;
    const grey = 0.75 * this.fog.cover;
    if (grey > 0)
      for (const c of [horizon, zenith]) {
        const level = 0.9 * (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
        c.setRGB(
          c.r + (level - c.r) * grey,
          c.g + (level - c.g) * grey,
          c.b + (level - c.b) * grey,
        );
      }
    const u = this.uniforms;
    u.styleHorizon.value.set(horizon.r, horizon.g, horizon.b);
    u.skyHorizon.value.copy(u.styleHorizon.value);
    u.styleZenith.value.set(zenith.r, zenith.g, zenith.b);
    u.styleCieSky.value = look.frame.effects && this.sky ? 1 : 0;
  }
  private readonly nightSky = new Color();
  private readonly duskColour = new Color();

  /** How far into dusk the light is, as the model city's shader has it: from the sun 15° up (or
   * the lamps coming on) until the sky darkens into night. */
  private dusk(night: number) {
    const low = 1 - Math.min(1, Math.max(0, this.uniforms.styleSunUp.value / 0.26));
    return Math.max(low * low * (3 - 2 * low), night) * (1 - this.uniforms.styleDark.value);
  }

  /** How grey the weather makes the day, 0 to 1: full under an overcast sky (cover over half,
   * full at whole cover) or in fog and mist (visibility under 3 km, full under 800 m). */
  private overcast() {
    const smooth = (a: number, b: number, x: number) => {
      const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    return Math.max(smooth(0.5, 1, this.fog.cover), this.foggy());
  }

  /** How thick the air is, 0 to 1: from a visibility of 3 km (mist) to 800 m (fog). */
  private foggy() {
    const t = Math.min(1, Math.max(0, (3000 - this.fog.visibilityM) / 2200));
    return t * t * (3 - 2 * t);
  }

  /** The filmic look's night (effects.ts filmicLook): a softer toe and no warm cast at night, and
   * most of that at dusk, whose light is low too, and on a grey day. */
  private filmicNight(night: number) {
    const u = this.uniforms;
    return Math.max(u.styleDark.value, 0.7 * this.dusk(night), 0.75 * u.styleOvercast.value);
  }
  private readonly zenith = new Color();

  /** The frame pass's settings for this frame. */
  private finish(
    look: (typeof looks)[DrawnStyle],
    frame: NonNullable<StylePass['frame']>,
    filmic: boolean,
  ) {
    const { renderer, camera } = this;
    const night = this.uniforms.styleNight.value;
    // The model city's glow and bloom follow the dark (styleDark): at dusk the lamps are on but the
    // daylight still lights the city, and a low glow floor would bloom it all.
    const glow = look.frame.effects ? this.uniforms.styleDark.value : night;
    const flip = this.uniforms.styleFlip.value;
    const u = frame.material.uniforms;
    const p = look.palette;
    const pixelAngle = 2 / (camera.projectionMatrix.elements[5]! * this.size.y);
    // What the camera looks at, before the shadow map's shift (sharpen).
    const subject = camera.position.distanceTo(this.subject);
    // The chain adds five levels back up, so its sum is several times the light that passed.
    u.bloomStrength!.value = 0.05 + 0.1 * glow;
    u.warm!.value = look.frame.grade === 'warm' ? 1 : 0;
    u.filmic!.value = filmic ? 1 : 0;
    u.filmicNight!.value = this.filmicNight(night);
    const takes = !!look.frame.effects;
    u.cieSky!.value = takes && this.sky ? 1 : 0;
    if (frame.material.toneMapped !== takes) {
      frame.material.toneMapped = takes;
      frame.material.needsUpdate = true;
    }
    u.resolution!.value.copy(this.size);
    u.px!.value = renderer.getPixelRatio();
    u.night!.value = glow;
    u.outline!.value = look.frame.outline * this.ink;
    const hazy = look.frame.haze && (!look.frame.effects || this.haze);
    u.haze!.value = hazy ? 1 : 0;
    u.drawn!.value = look.frame.drawn ? 1 : 0;
    u.glowFloor!.value = look.frame.glowFloor(glow);
    u.pixelAngle!.value = pixelAngle;
    const { styleHorizon, styleZenith } = this.uniforms;
    (u.horizon!.value as Color).setRGB(...styleHorizon.value.toArray());
    (u.zenith!.value as Color).setRGB(...styleZenith.value.toArray());
    (u.ink!.value as Color).setHex(p.ink).lerp(this.colour.setHex(p.inkNight), flip);
    // The model city's haze is its sky's horizon, dusk and dark as that is. At night fog glows
    // with the city's light it scatters, so thick air is lighter than the night sky behind it.
    if (takes)
      (u.hazeColour!.value as Color)
        .setRGB(...styleHorizon.value.toArray())
        .lerp(this.colour.setHex(0x7c7884), this.uniforms.styleDark.value * this.foggy());
    else (u.hazeColour!.value as Color).setHex(p.horizon).lerp(this.colour.setHex(0x2a3140), night);
    u.fogOn!.value = takes ? 1 : 0;
    u.fogLit!.value = takes ? this.foggy() * this.uniforms.styleDark.value : 0;
    if (hazy) {
      // Thick air at night starts nearer: a lit fog veils the street under the camera too.
      u.hazeNear!.value =
        this.fogNear ??
        subject * (0.9 - 0.6 * (takes ? this.foggy() * this.uniforms.styleDark.value : 0));
      u.haze!.value = Math.max(150, subject * 1.2);
      u.fogVisibility!.value = this.fog.visibilityM;
      u.fogHeight!.value = this.fog.heightM;
      u.fogBase!.value = this.subject.y;
    }
    this.nightAir(u, takes, takes && hazy && this.uniforms.styleNight.value > 0.02);
  }

  /** The frame's ambient occlusion and bloom, from the drawn scene. */
  private frameEffects(look: (typeof looks)[DrawnStyle], frame: NonNullable<StylePass['frame']>) {
    const { renderer, camera } = this;
    const u = frame.material.uniforms;
    const night = this.uniforms.styleNight.value;
    const pixelAngle = 2 / (camera.projectionMatrix.elements[5]! * this.size.y);
    const subject = camera.position.distanceTo(this.subject);
    const occlusion = this.occlusion && !!look.frame.occlusion,
      bloom = this.bloom && !!look.frame.bloom;
    if (occlusion || bloom) {
      const effects = (this.frameFx ??= {
        quad: frameQuad(),
        occlusion: new Occlusion(),
        bloom: new Bloom(),
      });
      const target = renderer.getRenderTarget();
      try {
        if (occlusion)
          effects.occlusion.draw(
            renderer,
            effects.quad,
            frame.depth,
            camera.projectionMatrixInverse,
            this.size,
            pixelAngle,
            subject,
          );
        // Lamps and lit windows bloom after dark; by day only the brightest highlights.
        if (bloom)
          effects.bloom.draw(
            renderer,
            effects.quad,
            frame.target.texture,
            this.size,
            1.15 - 0.35 * night,
          );
      } finally {
        renderer.setRenderTarget(target);
      }
      u.tAo!.value = effects.occlusion.target.texture;
      u.tBloom!.value = effects.bloom.texture;
    }
    u.aoOn!.value = occlusion ? this.occlusionStrength : 0;
    u.bloomOn!.value = bloom ? 1 : 0;
  }

  /** The model city's night air: lamp light scattered by the fog, and the city's glow in the sky. */
  private nightAir(u: Record<string, { value: unknown }>, model: boolean, on: boolean) {
    const grid = this.lights;
    const night = this.uniforms.styleNight.value;
    // A dark blue night sky rather than black, lighter at the horizon.
    (u.nightSky!.value as Vector3)
      .set(0.008, 0.011, 0.028)
      .multiplyScalar(model ? this.uniforms.styleDark.value : 0);
    const city = this.uniforms.styleCityLight.value;
    const scatter = on && grid ? nightScatter(this.fog) : 0;
    u.scatter!.value = scatter * night;
    u.tLights!.value = grid?.texture ?? null;
    (u.lightsRect!.value as Vector4).set(...(grid?.rect ?? [0, 0, 0, 0]));
    (u.cityLight!.value as Vector2).copy(city);
    const glow = u.skyGlow!.value as Vector3;
    if (!scatter || !grid) {
      glow.set(0, 0, 0);
      return;
    }
    // The light of the city round the camera's target: the grid's street and block means over
    // 1.6 km.
    let sum = 0;
    for (let i = -2; i <= 2; i++)
      for (let j = -2; j <= 2; j++) {
        const [, street, built] = grid.at(this.subject.x + i * 400, this.subject.z + j * 400);
        sum += street * city.x * 0.3 + built * city.y * 0.4;
      }
    // Clouds over a city reflect its light; the air between scatters it.
    const level =
      (sum / 25) * 0.025 * (1 + 1.5 * this.fog.cover) * Math.sqrt(scatter / clearScatter) * night;
    glow.set(level, level * 0.62, level * 0.36);
  }

  dispose() {
    this.uniforms.styleThemes.value.dispose();
    if (this.frameFx) {
      this.frameFx.quad.dispose();
      this.frameFx.occlusion.dispose();
      this.frameFx.bloom.dispose();
    }
    for (const material of [...this.copies.keys(), ...this.blends.keys()])
      this.forget({ target: material });
    this.effects.dispose();
    this.styled?.dispose();
    this.lens?.target.dispose();
    this.lens?.depth.dispose();
    if (!this.frame) return;
    this.frame.target.dispose();
    this.frame.depth.dispose();
    this.frame.material.dispose();
    (this.frame.scene.children[0] as Mesh).geometry.dispose();
  }
}
