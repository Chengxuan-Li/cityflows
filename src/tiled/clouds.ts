import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  NeutralToneMapping,
  type ToneMapping,
  BufferAttribute,
  BufferGeometry,
  Color,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  RedFormat,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type DepthTexture,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import {
  nightDepth,
  type SceneLight,
  type VisualSettings,
  type WeatherPreset,
} from '../render/lighting';
import { cloudBodyGlsl, cloudColors, sharedNoise } from '../render3d/clouds';
import { passReady, type CloudLayer, type Weather } from '../render3d/effects';
import { weatherBalance } from '../render3d/weather';
import type { StylePass } from '../render3d/style-pass';
import { looks } from '../render3d/style-looks';

// TASK-582: the tiled view's clouds, from the street to the region.
// - One cloud field over the region: gradient noise in six octaves (25.6 km to 800 m), domain
//   warped, baked once on the GPU into a 2048² texture over 204.8 km (100 m a texel), read twice:
//   as it is, and turned and stretched 2.7 times (the envelope), which drifts a little slower, so the
//   field does not repeat within the camera's reach and the clouds grow and fade as the two parts
//   slide. `fieldValue` is the same noise in TypeScript (the thresholds, the tests).
// - The layer by weather (`tiledLayer`): the city's genus, cover, base and depth (weather.ts), with
//   a few fair-weather cumulus on a clear day and a low stratus deck over fog.
// - One march after the drawn scene, at half resolution, from the frame's depth (style-pass.ts
//   `skyClouds`, as the plumes): within NEAR_M of the camera the city's volumetric march (its body,
//   billows and three light samples toward the sun); from there to NEAR_END_M it cross-fades to the
//   far layer, the same field and body in at most FAR_STEPS longer steps with two light samples. The
//   frame pass composites it with the frame's height fog at the clouds' own distance.
// - Their shadows (style-pass.ts `cloudShade`): every lit material of the drawn style takes the
//   cloud's transmittance where the sun's ray through it crosses the layer (`cfCloudShade`).

/** The field's texture: texels a side, and the ground it covers, m (its period). */
export const FIELD_TEXELS = 2048;
export const FIELD_PERIOD_M = 204_800;
/** The field's octaves: lattice cells over the period, and weights. */
const OCTAVES = [
  [8, 0.35],
  [16, 0.5],
  [32, 0.7],
  [64, 1],
  [128, 0.6],
  [256, 0.35],
] as const;
const OCTAVE_SUM = OCTAVES.reduce((s, [, w]) => s + w, 0);
/** The domain warp: lattice cells of its noise, and its reach in the texture's units (0.6 of a
 * 64-cell octave's cell, about 1.9 km). */
const WARP_CELLS = 32;
const WARP = 0.6 / 64;
/** The envelope: the field stretched five times along the wind and 1.8 times across it, so the
 * cumulus gather in streets along the wind (rolls a few kilometres apart), and weighted. The wind is
 * the presets' prevailing west-south-west (weather.ts: 250 degrees for every preset), toward 70. */
const ENVELOPE = {
  along: [0.9397, -0.342],
  scaleAlong: 0.2,
  scaleAcross: 0.55,
  weight: 0.45,
} as const;
/** The envelope's place in the texture for (ex, ez), the world over the period. */
const envelopeUv = (ex: number, ez: number): [number, number] => {
  const [wx, wz] = ENVELOPE.along;
  return [
    (wx * ex + wz * ez) * ENVELOPE.scaleAlong + ENVELOPE_OFFSET[0],
    (-wz * ex + wx * ez) * ENVELOPE.scaleAcross + ENVELOPE_OFFSET[1],
  ];
};
/** Where the world's origin lies in the field and in the envelope (texture units). */
const FIELD_OFFSET = [0.37, 0.61] as const;
const ENVELOPE_OFFSET = [0.53, 0.19] as const;
/** The near march's reach: full detail within NEAR_M, the far layer from NEAR_END_M, m. */
export const NEAR_M = 5000;
export const NEAR_END_M = 8000;
const FAR_STEPS = 14;
/** The layer's wind over the weather's surface wind (weather.ts: at roof height). */
const WIND_ALOFT = 2;
/** The envelope's drift over the field's, and across it. */
const ENVELOPE_DRIFT = 0.7,
  ENVELOPE_ACROSS = 0.15;
/** A cumulus' shadow: the sunlight left under its thick part. */
const SHADE_TRANSMIT = 0.18;
/** The layer's normalised field over which a cumulus' shadow deepens: the cloud's body needs some
 * depth of field before the shape noise leaves it any (clouds.ts `bodyAt`), so its shadow does too. */
const SHADE_EDGE = [0.08, 0.4] as const;
/** The field's lod the shadows read: about 280 m, the soft edge of a cumulus' shadow. */
const SHADE_LOD = 1.5;
/** The skylight's colour on a cloud's shaded side, over its level: a cool grey. */
const COOL = [0.93, 0.98, 1.08] as const;
/** The moonlight's colour over its level (style-looks.ts modelShade's night). */
const MOON = [0.62, 0.82, 1.1] as const;
/** The moonlight on a cloud over the city's (`cloudColors`): the model city's night is lit far above
 * the physical, and a cloud at the physical level read as a dark hole over the moonlit land. */
const NIGHT_MOON_GAIN = 6;
/** The clouds' sunlight over the city's (`cloudColors`): a cloud's top is the brightest thing in
 * the view, brighter than any roof. */
const CLOUD_SUN = 1.3;
/** A deck's tint over a cumulus' colours, in its skylight and its sunlight: blue-grey. */
const DECK_SKY = new Vector3(0.88, 0.95, 1.08),
  DECK_SUN = new Vector3(0.95, 0.98, 1.03);
const filmic: readonly ToneMapping[] = [AgXToneMapping, ACESFilmicToneMapping, NeutralToneMapping];

/** The layer the tiled view draws: the city's (weather.ts), and for a deck the share of the field
 * below which it breaks (0: unbroken). */
export interface TiledCloudLayer extends CloudLayer {
  breaks: number;
  /** The share of its opacity a deck keeps seen from far above (`viewClearing`). */
  veil: number;
}

/** The tiled view's layer for a weather preset, or none. */
export function tiledLayer(preset: WeatherPreset, weather: Weather): TiledCloudLayer | null {
  // A clear day's few fair-weather cumulus (humilis): a tenth of the sky, flat, a high base.
  if (preset === 'clear')
    return { genus: 'cumulus', cover: 0.1, baseM: 1_300, thicknessM: 400, breaks: 0, veil: 1 };
  // Fog: cloud on the ground, drawn by the haze; seen from above, its top is a low stratus deck
  // (a radiation fog is some 100 to 300 m deep) with a few breaks where it lifts. From far above
  // it gives way to the haze, which is the fog seen from there (the frame's fog begins at the
  // subject, so the deck nearer than it ended in an arc).
  if (preset === 'fog')
    return { genus: 'stratocumulus', cover: 1, baseM: 100, thicknessM: 300, breaks: 0.15, veil: 0 };
  const layer = weather.clouds;
  if (!layer) return null;
  // Stratocumulus often shows breaks (perlucidus); nimbostratus is unbroken.
  // Seen from far above, a nimbostratus keeps 0.3 of its opacity, a deck with breaks 0.55.
  return layer.genus === 'stratocumulus'
    ? { ...layer, breaks: 0.12, veil: 0.55 }
    : { ...layer, breaks: 0, veil: layer.genus === 'cumulus' ? 1 : 0.3 };
}

const lowbias = (h: number) => {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
};
const hash = (x: number, y: number, seed: number) =>
  lowbias(Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(seed, 0xcb1ab31f));
const wrap = (v: number, n: number) => ((v % n) + n) % n;
/** Gradient noise at (u, v) (the texture's units) on a lattice of n cells over the period, about
 * -0.7 to 0.7. */
function gnoise(u: number, v: number, n: number, seed: number) {
  const x = u * n,
    y = v * n;
  const ix = Math.floor(x),
    iy = Math.floor(y);
  const fx = x - ix,
    fy = y - iy;
  const corner = (i: number, j: number) => {
    const a = hash(wrap(ix + i, n), wrap(iy + j, n), seed) * ((2 * Math.PI) / 2 ** 32);
    return Math.cos(a) * (fx - i) + Math.sin(a) * (fy - j);
  };
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const ux = fade(fx),
    uy = fade(fy);
  const a = corner(0, 0) + (corner(1, 0) - corner(0, 0)) * ux;
  const b = corner(0, 1) + (corner(1, 1) - corner(0, 1)) * ux;
  return a + (b - a) * uy;
}
/** The baked field at (u, v), the texture's units (period 1). */
export function fieldValue(u: number, v: number) {
  const wu = u + gnoise(u, v, WARP_CELLS, 101) * WARP,
    wv = v + gnoise(u, v, WARP_CELLS, 102) * WARP;
  let sum = 0;
  OCTAVES.forEach(([n, w], k) => (sum += w * gnoise(wu, wv, n, k + 1)));
  return sum / OCTAVE_SUM;
}
const fieldGlsl = `
uint fieldHash(uint x, uint y, uint seed) {
  uint h = x * 0x8da6b343u ^ y * 0xd8163841u ^ seed * 0xcb1ab31fu;
  h ^= h >> 16u; h *= 0x7feb352du; h ^= h >> 15u; h *= 0x846ca68bu; h ^= h >> 16u;
  return h;
}
float fieldCorner(vec2 i, vec2 o, vec2 f, float n, uint seed) {
  vec2 c = mod(i + o, n);
  float a = float(fieldHash(uint(c.x), uint(c.y), seed)) * (6.283185307179586 / 4294967296.0);
  return dot(vec2(cos(a), sin(a)), f - o);
}
float gnoise(vec2 p, float n, uint seed) {
  vec2 x = p * n, i = floor(x), f = x - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = mix(fieldCorner(i, vec2(0.0), f, n, seed), fieldCorner(i, vec2(1.0, 0.0), f, n, seed), u.x);
  float b = mix(fieldCorner(i, vec2(0.0, 1.0), f, n, seed), fieldCorner(i, vec2(1.0), f, n, seed), u.x);
  return mix(a, b, u.y);
}
float fieldValue(vec2 p) {
  vec2 q = p + vec2(gnoise(p, ${WARP_CELLS.toFixed(1)}, 101u), gnoise(p, ${WARP_CELLS.toFixed(1)}, 102u)) * ${WARP.toFixed(8)};
  return (${OCTAVES.map(([n, w], k) => `${w.toFixed(2)} * gnoise(q, ${n.toFixed(1)}, ${k + 1}u)`).join(' + ')}) / ${OCTAVE_SUM.toFixed(2)};
}`;

/** The field at the world's (x, z), m, with the field drifted by `drift` (m: the field's x, z,
 * then the envelope's): the baked field plus its envelope. */
export function cloudFieldAt(x: number, z: number, drift: readonly number[] = [0, 0, 0, 0]) {
  const px = (x - drift[0]!) / FIELD_PERIOD_M,
    pz = (z - drift[1]!) / FIELD_PERIOD_M;
  const ex = (x - drift[2]!) / FIELD_PERIOD_M,
    ez = (z - drift[3]!) / FIELD_PERIOD_M;
  return (
    fieldValue(px + FIELD_OFFSET[0], pz + FIELD_OFFSET[1]) +
    ENVELOPE.weight * fieldValue(...envelopeUv(ex, ez))
  );
}
/** The same in GLSL, from the baked texture: the field and the cover the layer reads from it. */
const coverGlsl = `
uniform sampler2D cloudField;
// The field's drift, m (x, z), then the envelope's.
uniform vec4 cloudDrift;
// The field's values for no cloud and the thickest (the layer's thresholds).
uniform vec2 cloudRange;
// The field and its envelope's places in the texture.
vec4 cloudFieldUv(vec2 xz) {
  vec2 p = (xz - cloudDrift.xy) / ${FIELD_PERIOD_M.toFixed(1)} + vec2(${FIELD_OFFSET.join(', ')});
  vec2 e = (xz - cloudDrift.zw) / ${FIELD_PERIOD_M.toFixed(1)};
  e = vec2(dot(e, vec2(${ENVELOPE.along.join(', ')})) * ${ENVELOPE.scaleAlong},
    dot(e, vec2(${-ENVELOPE.along[1]}, ${ENVELOPE.along[0]})) * ${ENVELOPE.scaleAcross})
    + vec2(${ENVELOPE_OFFSET.join(', ')});
  return vec4(p, e);
}
float cloudEnvelope(vec2 e, float lod) {
  return ${ENVELOPE.weight} * textureLod(cloudField, e, max(lod - ${Math.log2(1 / ENVELOPE.scaleAcross).toFixed(3)}, 0.0)).r;
}
float cloudFieldAt(vec2 xz, float lod) {
  vec4 uv = cloudFieldUv(xz);
  return textureLod(cloudField, uv.xy, lod).r + cloudEnvelope(uv.zw, lod);
}
// The cubic B-spline's weights for the fraction v (Sigg and Hadwiger 2005).
vec4 cloudCubic(float v) {
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
  vec4 s = n * n * n;
  float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x;
  return vec4(x, y, z, 6.0 - x - y - z) / 6.0;
}
// The field as a cubic B-spline over its texels, in four filtered fetches: a cloud's outline is
// smooth where the texels are a few pixels wide; bilinear, thresholded, drew it in blocks along
// the texture's axes. Up close only (out to lod 1.5, blended into the filtered field from 0.5).
float cloudFieldFine(vec2 xz, float lod) {
  vec4 uv = cloudFieldUv(xz);
  float lin = lod > 0.5 ? textureLod(cloudField, uv.xy, lod).r : 0.0;
  float cubic = 0.0;
  if (lod < 1.5) {
    vec2 p = uv.xy * ${FIELD_TEXELS.toFixed(1)} - 0.5, f = fract(p);
    p -= f;
    vec4 xc = cloudCubic(f.x), yc = cloudCubic(f.y);
    vec4 c = p.xxyy + vec2(-0.5, 1.5).xyxy;
    vec4 s = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
    vec4 o = (c + vec4(xc.yw, yc.yw) / s) / ${FIELD_TEXELS.toFixed(1)};
    float a = textureLod(cloudField, o.xz, 0.0).r, b = textureLod(cloudField, o.yz, 0.0).r;
    float d = textureLod(cloudField, o.xw, 0.0).r, e = textureLod(cloudField, o.yw, 0.0).r;
    float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
    cubic = mix(mix(e, d, sx), mix(b, a, sx), sy);
  }
  return mix(cubic, lin, smoothstep(0.5, 1.5, lod)) + cloudEnvelope(uv.zw, lod);
}
float cloudCover(float f) { return clamp((f - cloudRange.x) / (cloudRange.y - cloudRange.x), 0.0, 1.0); }
float cloudCoverAt(vec2 xz, float lod) { return cloudCover(cloudFieldAt(xz, lod)); }`;

let quantiles: Float64Array | undefined;
/** The combined field's values at 4,096 places over the period, sorted: its quantiles. */
export function fieldQuantiles() {
  if (quantiles) return quantiles;
  const n = 64,
    values = new Float64Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      // A jittered grid over one period of the field.
      const jx = hash(i, j, 7) / 2 ** 32,
        jz = hash(i, j, 8) / 2 ** 32;
      values[j * n + i] = cloudFieldAt(
        ((i + jx) / n) * FIELD_PERIOD_M,
        ((j + jz) / n) * FIELD_PERIOD_M,
      );
    }
  return (quantiles = values.sort());
}
const quantile = (p: number) => {
  const q = fieldQuantiles();
  return q[Math.min(q.length - 1, Math.max(0, Math.floor(p * q.length)))]!;
};

/** The layer's thresholds on the field: no cloud and the thickest (the city's `coverageRange`:
 * cumulus from the (1 − cover) quantile, so the layer covers its share of the sky; a deck over
 * the field's middle 80%), and the field below which a deck breaks. */
export function layerRange(layer: TiledCloudLayer) {
  const range: [number, number] =
    layer.genus === 'cumulus'
      ? [quantile(1 - layer.cover), quantile(0.995)]
      : [quantile(0.1), quantile(0.9)];
  return { range, breakAt: layer.breaks > 0 ? quantile(layer.breaks) : -1e9 };
}

/** The wind that carries the layer, m/s (x east, z south): twice the weather's surface wind, from
 * its direction. */
export function windOf(weather: Weather): [number, number] {
  const toward = ((weather.windFromDeg + 180) * Math.PI) / 180;
  const speed = WIND_ALOFT * weather.windMs;
  return [Math.sin(toward) * speed, -Math.cos(toward) * speed];
}
/** How far the wind has carried the field and its envelope after `timeS`, m: [x, z, x, z]. */
export function driftOf(weather: Weather, timeS: number): [number, number, number, number] {
  const [wx, wz] = windOf(weather);
  return [
    wx * timeS,
    wz * timeS,
    (wx * ENVELOPE_DRIFT - wz * ENVELOPE_ACROSS) * timeS,
    (wz * ENVELOPE_DRIFT + wx * ENVELOPE_ACROSS) * timeS,
  ];
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** What the clouds leave clear for a camera at the height `y`, `distance` from what it looks at:
 * the radius round the camera within which they clear (from three quarters of it out), which in
 * the layer reaches past the subject (the city's `clearRadius` stops short of it: a tiled camera
 * in a deck saw only white) and shrinks by three times the camera's height over or under the
 * layer, so the layer comes back as the camera leaves it (the cumulus under a camera above them
 * stay); and the share of a deck's opacity left when seen from above, falling to the layer's
 * `veil` 4 km over its top, so the region shows through a rainy or overcast deck as through a
 * veil, its breaks and lumps still read. */
export function viewClearing(distance: number, y: number, layer: TiledCloudLayer) {
  const top = layer.baseM + layer.thicknessM;
  const off = Math.max(0, y - top, layer.baseM - y);
  const clear = Math.max(1, Math.min(15_000, Math.max(400, 1.2 * distance)) - 3 * off);
  const veil = 1 - (1 - layer.veil) * smoothstep(0, 4000, y - top);
  return { clear, veil };
}

/** The far layer's share at `t` m along a ray, 0 to 1 (the near march's is the rest). */
export const farWeight = (t: number) => smoothstep(NEAR_M, NEAR_END_M, t);

/** How much of the sun a point keeps under a cumulus whose field reads `cover` (0 to 1, the
 * layer's normalised field) at `strength` (0: no shadows), times the sunlit `gain`. */
export function shadeOf(cover: number, strength: number, gain: number) {
  const under = smoothstep(SHADE_EDGE[0], SHADE_EDGE[1], cover);
  return 1 + ((1 - under * (1 - SHADE_TRANSMIT)) * gain - 1) * strength;
}
/** The sunlit ground's gain where the weather's light already counts the clouds' shadows: the
 * mean of the shadows taken back, so the mean light stays the light model's (at most 2). */
export function shadeGain(layer: TiledCloudLayer, preset: WeatherPreset) {
  if (preset === 'clear' || layer.genus !== 'cumulus') return 1;
  const { range } = layerRange(layer);
  const q = fieldQuantiles();
  let sum = 0;
  for (const f of q) sum += shadeOf((f - range[0]) / (range[1] - range[0]), 1, 1);
  return Math.min(2, q.length / sum);
}
/** A deck's breaks (TASK-582 follow-up): where the weather's light has almost no sun left, the
 * ground seen through a break is in the sun, the rest in the deck's shadow. Under the deck the
 * light is the light model's; in a break the sun comes back to half a clear day's (at most 15
 * times the model's). The sunlight in a break over that under the deck, or 1 without breaks. */
export function deckBreakGain(layer: TiledCloudLayer, weather: Weather) {
  if (layer.genus === 'cumulus' || layer.breaks <= 0) return 1;
  return Math.min(15, 0.5 / Math.max(weatherBalance(weather).direct, 1e-3));
}

const shadeGlsl = `${coverGlsl}
// The sun's direction (its height at least 0.08) and the shadows' strength; the layer's base and
// top, m, the sunlight left under a cloud, and the sunlit gain; for a deck (x 1), the field below
// which it breaks (y).
uniform vec4 cloudShadeSun, cloudShadeLayer, cloudShadeDeck;
float cfCloudShade(vec3 wp) {
  if (cloudShadeSun.w <= 0.0) return 1.0;
  float mid = mix(cloudShadeLayer.x, cloudShadeLayer.y, 0.3);
  vec2 xz = wp.xz + cloudShadeSun.xz * (max(mid - wp.y, 0.0) / cloudShadeSun.y);
  float under = cloudShadeDeck.x > 0.5
    ? smoothstep(cloudShadeDeck.y, cloudShadeDeck.y + 0.03, cloudFieldAt(xz, ${SHADE_LOD.toFixed(1)}))
    : smoothstep(${SHADE_EDGE[0]}, ${SHADE_EDGE[1]}, cloudCoverAt(xz, ${SHADE_LOD.toFixed(1)}));
  return 1.0 + ((1.0 - under * (1.0 - cloudShadeLayer.z)) * cloudShadeLayer.w - 1.0) * cloudShadeSun.w;
}
`;

const vertexShader = `
uniform mat4 cloudInverse;
varying vec3 vRay;
void main() {
  vec4 far = cloudInverse * vec4(position.xy, 1.0, 1.0);
  vRay = far.xyz / far.w - cameraPosition;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`;

const fieldShader = `
precision highp float;
precision highp int;
${fieldGlsl}
void main() {
  gl_FragColor = vec4(fieldValue(gl_FragCoord.xy / ${FIELD_TEXELS.toFixed(1)}), 0.0, 0.0, 1.0);
}`;

const marchShader = `
precision highp sampler3D;
uniform sampler3D cloudNoise;
uniform sampler2D cloudDepth;
uniform vec2 cloudTarget, cloudClear;
uniform mat4 cloudProjectionInverse;
uniform float cloudBase, cloudTop, cloudGenus, cloudAmbient, cloudGlowShare, cloudBreak;
uniform float cloudMaxT, cloudPixel, cloudTime, cloudVeil;
uniform vec3 cloudSunDir;
varying vec3 vRay;
${coverGlsl}
${cloudBodyGlsl}
// A cumulus as it looks (the city's body made round cotton balls): a flat base at the layer's
// condensation level, a top that rises with the field's depth (the bigger cells tower) and breaks
// into turrets by the shape noise, an outline ragged by it. The bulges (cauliflower) and the frayed
// base come with the billows up close (bump, -0.5 to 0.5).
float cumulusTop(float c, float s) { return clamp(pow(c, 0.7) * (0.25 + 1.1 * s), 0.0, 1.0); }
// soft, 0 to 1: far off, where the steps are long, the base and the top soften so they do not band.
float cumulusAt(float c, float h, float s, float bump, float soft) {
  float top = cumulusTop(c, s) * (1.0 + 0.5 * bump * smoothstep(0.1, 0.6, h));
  // The shape noise's cells split a deep stretch of the field into a cluster of clouds of all sizes.
  float edge = c * (0.3 + 1.4 * s) - 0.25 + 0.2 * bump;
  return smoothstep(0.0, 0.07 + 0.15 * soft, h) * smoothstep(0.0, 0.1 + 0.3 * soft, top - h)
    * smoothstep(0.0, 0.07 + 0.13 * soft, edge);
}
float bodyOf(float c, float h, float s) {
  return cloudGenus < 0.5 ? cumulusAt(c, h, s, 0.0, 0.0) : bodyAt(c, h, s);
}
// As the city's march (clouds.ts): the extinction at full density, per metre, and the noises' tiles.
const float sigma = 0.035;
const float shapeTile = 3200.0, detailTile = 1800.0;
vec2 slab(vec3 ro, vec3 rd) {
  float ry = abs(rd.y) < 1e-6 ? 1e-6 : rd.y;
  float ta = (cloudBase - ro.y) / ry, tb = (cloudTop - ro.y) / ry;
  return vec2(max(min(ta, tb), 0.0), max(ta, tb));
}
// The scene's surface along this pixel's ray, m from the camera (none: the sky).
float surfaceDistance() {
  vec2 uv = gl_FragCoord.xy / cloudTarget;
  float z = texture2D(cloudDepth, uv).x;
  if (z >= 0.9999999) return 1e9;
  vec4 view = cloudProjectionInverse * vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
  return length(view.xyz / view.w);
}
// The shape noise, 0 to 1 (0.5 its mean): two samples of the 3.2 km tile, the second turned and
// smaller, so a deck seen from above shows no tiling.
float shapeAt(vec3 q, float lod) {
  vec2 a = textureLod(cloudNoise, q / shapeTile, lod).rg;
  vec3 r = vec3(0.8 * q.x - 0.6 * q.z, q.y, 0.6 * q.x + 0.8 * q.z) / (shapeTile * 0.77) + vec3(0.37, 0.11, 0.73);
  vec2 b = textureLod(cloudNoise, r, lod).rg;
  float n = 0.5 * (mix(a.r, a.g, 0.6) + mix(b.r, b.g, 0.6));
  return clamp((n - 0.33) / 0.32, 0.0, 1.0);
}
void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vRay);
  vec2 span = slab(ro, rd);
  float t0 = max(span.x, cloudClear.x);
  float t1 = min(min(span.y, cloudMaxT), surfaceDistance());
  if (t1 <= t0) discard;
  float depthM = cloudTop - cloudBase;
  bool cumulus = cloudGenus < 0.5;
  // Near: the city's steps (growing with the distance, at least 16 through the slab), at most 36;
  // far: the rest of the slab in at most FAR_STEPS steps.
  float minStep = cumulus ? 40.0 : 30.0;
  float nearEnd = min(t1, ${NEAR_END_M.toFixed(1)});
  float nearSpan = max(nearEnd - t0, 0.0);
  float maxStep = max(minStep, nearSpan / 16.0), leastStep = nearSpan / 36.0;
  float farStep = max((t1 - max(t0, ${NEAR_END_M.toFixed(1)})) / ${FAR_STEPS.toFixed(1)}, minStep);
  // Far, a step that meets cloud steps back and goes on in fifths until it has left the cloud
  // (six fine steps without any), so a cloud's edge is not dithered over a whole long step.
  float fine = 0.0;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float t = t0 + jitter * (t0 < ${NEAR_END_M.toFixed(1)} ? max(clamp(t0 * 0.02, minStep, maxStep), leastStep) : farStep);
  float cosSun = dot(rd, cloudSunDir);
  float phase = 0.7 + 0.5 * 0.51 / pow(1.49 - 1.4 * cosSun, 1.5);
  float phaseMany = 0.8 + 0.2 * 0.91 / pow(1.09 - 0.6 * cosSun, 1.5);
  vec3 toSun = normalize(vec3(cloudSunDir.x, max(cloudSunDir.y, 0.05), cloudSunDir.z));
  float transmittance = 1.0;
  vec3 sum = vec3(0.0);
  // A deck's thickest top met along the ray: seen from far above its crests keep their opacity
  // and its troughs thin to the veil, so the deck's lumps read over the land.
  float crest = 0.0;
  for (int i = 0; i < STEPS; i++) {
    if (t >= t1 || transmittance < 0.02) break;
    bool far = t >= ${NEAR_END_M.toFixed(1)};
    float dt = far ? (fine > 0.0 ? max(farStep * 0.2, minStep) : farStep)
      : max(clamp(t * 0.02, minStep, maxStep), leastStep);
    vec3 p = ro + rd * t;
    // The field's lod: a half-resolution pixel's footprint over its 100 m texels.
    float lodField = log2(max(1.0, t * cloudPixel / 100.0));
    float f = cloudFieldFine(p.xz, lodField);
    float c = cloudCover(f);
    float broken = cumulus ? 1.0 : smoothstep(cloudBreak, cloudBreak + 0.012, f);
    if ((cumulus && c <= 0.0) || broken <= 0.0) {
      fine = max(fine - 1.0, 0.0);
      t += dt * (far ? 1.0 : 1.6);
      continue;
    }
    float h = (p.y - cloudBase) / depthM;
    // The shape and the billows ride with the field, and boil slowly.
    vec3 q = vec3(p.x - cloudDrift.x, p.y - cloudTime * 0.4, p.z - cloudDrift.y);
    float lod = log2(max(1.0, t * cloudPixel * 64.0 / shapeTile));
    float s = shapeAt(q, lod);
    // Cumulus: tested with room for the bulges the billows may add.
    float soft = smoothstep(${NEAR_M.toFixed(1)}, 3.0 * ${NEAR_END_M.toFixed(1)}, t);
    float d = cumulus ? cumulusAt(c, h, s, 0.5, soft) : bodyAt(c, h, s) * broken;
    if (d <= 0.0) { fine = max(fine - 1.0, 0.0); t += dt; continue; }
    if (far && fine <= 0.0 && farStep > minStep * 1.25) {
      fine = 6.0;
      t = max(t - 0.8 * dt, t0);
      continue;
    }
    if (far) fine = 6.0;
    float near = 1.0 - smoothstep(100.0, 180.0, dt);
    if (cumulus) {
      float bump = 0.0, fray = 1.0;
      if (near > 0.0) {
        float lodD = log2(max(1.0, t * cloudPixel * 64.0 / detailTile));
        vec2 bn = textureLod(cloudNoise, q / detailTile + vec3(0.0, 0.3, 0.0), lodD).gr;
        float billow = clamp((bn.x - 0.29) / 0.4, 0.0, 1.0);
        bump = (billow - 0.5) * near;
        // The base frays into wisps (the value noise, finer), the lowest tenth most.
        float wisp = clamp((bn.y - 0.3) / 0.4, 0.0, 1.0);
        fray = mix(1.0, smoothstep(0.2, 0.7, wisp), near * (1.0 - smoothstep(0.0, 0.12, h)) * 0.7);
      }
      d = cumulusAt(c, h, s, bump, soft) * fray;
    } else if (near > 0.0 && d < 0.95) {
      float lodD = log2(max(1.0, t * cloudPixel * 64.0 / detailTile));
      float billow = textureLod(cloudNoise, q / detailTile + vec3(0.0, 0.3, 0.0), lodD).g;
      billow = clamp((billow - 0.29) / 0.4, 0.0, 1.0);
      billow = mix(1.0 - billow, billow, smoothstep(0.05, 0.3, h));
      d = clamp(d - (1.0 - billow) * 0.6 * near * (1.0 - d), 0.0, 1.0);
    }
    d *= smoothstep(cloudClear.x, cloudClear.y, t) * (1.0 - smoothstep(cloudMaxT * 0.7, cloudMaxT, t));
    if (d <= 0.001) { fine = max(fine - 1.0, 0.0); t += dt; continue; }
    // The sun through the cloud toward it: near, the city's three samples (50, 150 and 350 m);
    // far, two (120 and 450 m) of the field alone; between, both.
    float farShare = smoothstep(${NEAR_M.toFixed(1)}, ${NEAR_END_M.toFixed(1)}, t);
    float underTop = cumulus ? 0.0 : (1.0 - 0.5 * (1.0 - deckAt(c, s)) - h) * depthM;
    float tau = 0.0;
    if (underTop > 400.0) tau = 500.0 * (0.5 + 0.5 * deckAt(c, s));
    else {
      if (farShare < 1.0) {
        float tauNear = 0.0;
        for (int k = 0; k < 3; k++) {
          float along = k == 0 ? 50.0 : k == 1 ? 150.0 : 350.0;
          float len = k == 0 ? 100.0 : k == 1 ? 100.0 : 300.0;
          vec3 l = p + toSun * along;
          float hl = (l.y - cloudBase) / depthM;
          if (hl > 1.0) break;
          vec2 sl = textureLod(cloudNoise, (q + toSun * along) / shapeTile, lod + 1.0).rg;
          float sk = clamp((mix(sl.r, sl.g, 0.6) - 0.29) / 0.4, 0.0, 1.0);
          tauNear += bodyOf(cloudCoverAt(l.xz, lodField), hl, sk) * len;
        }
        tau += tauNear * (1.0 - farShare);
      }
      if (farShare > 0.0) {
        // The field's lumps, without the shape's: two samples, 120 and 450 m toward the sun.
        float tauFar = 0.0;
        for (int k = 0; k < 2; k++) {
          float along = k == 0 ? 120.0 : 450.0;
          vec3 l = p + toSun * along;
          float hl = (l.y - cloudBase) / depthM;
          if (hl > 1.0) break;
          tauFar += bodyOf(cloudCoverAt(l.xz, lodField), hl, s) * (k == 0 ? 240.0 : 450.0);
        }
        tau += tauFar * farShare;
      }
    }
    // A cumulus shades itself more than the city's: a grey underside under a bright sunlit top.
    tau = (tau + d * 20.0) * sigma * (cumulus ? 0.5 : 0.33);
    float powder = mix(1.0, 1.0 - exp(-d * 4.0), 0.5 - 0.5 * cosSun);
    float sun = (exp(-tau) * phase + (cumulus ? 0.3 : 0.5) * exp(-0.2 * tau) * phaseMany) * powder;
    float sky;
    if (cumulus) {
      float above = max(0.0, cumulusTop(c, s) - h) * depthM;
      sky = 0.2 + 0.8 * exp(-above / 300.0) + 0.05 * exp(-h * depthM / 80.0);
    } else {
      float k = deckAt(c, s);
      float above = max(0.0, 1.0 - 0.5 * (1.0 - k) - h) * depthM * (0.5 + 0.5 * k);
      sky = pow(min(cloudAmbient / (1.0 + 0.1125 * sigma * above), 1.3), 2.5);
      float belowTop = (1.0 - 0.5 * (1.0 - k) - h) * depthM;
      sky = mix(sky, 0.5, 1.0 - smoothstep(0.0, 300.0, belowTop));
      // The deck's top in relief: its troughs see less sky than its crests.
      sky *= mix(0.7, 1.08, k);
      crest = max(crest, k);
    }
    // The city's light at night lights the bases (the city's march, but with a tenth of its floor:
    // seen from above, a cloud's top took the sodium glow over the moonlit land).
    sky = mix(sky, 0.025 + 1.2 * exp(-h * depthM / 150.0), cloudGlowShare);
    float a = 1.0 - exp(-sigma * d * dt);
    sum += transmittance * a * vec3(sun, sky, t / 1000.0);
    transmittance *= 1.0 - a;
    t += dt;
  }
  float veil = cloudVeil + (1.0 - cloudVeil) * 0.75 * smoothstep(0.5, 0.9, crest);
  float alpha = (1.0 - transmittance) * veil;
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(sum * veil, alpha);
}`;

function screenTriangle() {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  );
  return geometry;
}

/** The clouds' clock: the traffic's simulated time, s, eased between its snapshots (they come a
 * few times a second; the clouds' shadows would step on the street). */
export function cloudClock() {
  let at = 0,
    sim: number | null = null,
    rate = 0,
    shown = 0,
    wall = 0;
  return (timeS: number, nowMs: number) => {
    if (sim === null) {
      sim = shown = timeS;
      at = wall = nowMs;
      return shown;
    }
    if (timeS !== sim) {
      const seconds = (nowMs - at) / 1000;
      if (seconds > 0) rate += ((timeS - sim) / seconds - rate) * 0.3;
      sim = timeS;
      at = nowMs;
    }
    const step = Math.max(0, (nowMs - wall) / 1000);
    wall = nowMs;
    // Ahead at the measured rate, pulled toward the latest snapshot; a jump (a restart, a seek) is
    // taken at once.
    shown += rate * step;
    shown += (timeS - shown) * Math.min(1, step * 2);
    if (Math.abs(timeS - shown) > 60) shown = timeS;
    return shown;
  };
}

/** The tiled view's clouds in `styles` (the drawn style's pass), seen by `camera`. */
export function createTiledClouds(
  renderer: WebGLRenderer,
  camera: PerspectiveCamera,
  styles: StylePass,
) {
  const field = new WebGLRenderTarget(FIELD_TEXELS, FIELD_TEXELS, {
    type: HalfFloatType,
    format: RedFormat,
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
    wrapS: RepeatWrapping,
    wrapT: RepeatWrapping,
  });
  let baked = false;
  /** Shared by the march and the shadows: the same field, drift and thresholds. */
  const cover = {
    cloudField: { value: field.texture },
    cloudDrift: { value: new Vector4() },
    cloudRange: { value: new Vector2(0, 1) },
  };
  const shade = {
    ...cover,
    cloudShadeSun: { value: new Vector4(0, 1, 0, 0) },
    cloudShadeLayer: { value: new Vector4(1000, 1700, SHADE_TRANSMIT, 1) },
    cloudShadeDeck: { value: new Vector4() },
  };
  styles.cloudShade = { glsl: shadeGlsl, uniforms: shade };

  const inverse = new Matrix4();
  const target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    depthBuffer: false,
    magFilter: LinearFilter,
    minFilter: LinearFilter,
  });
  const march = new ShaderMaterial({
    uniforms: {
      ...cover,
      cloudNoise: { value: null },
      cloudDepth: { value: null },
      cloudTarget: { value: new Vector2(1, 1) },
      cloudProjectionInverse: { value: new Matrix4() },
      cloudInverse: { value: inverse },
      cloudBase: { value: 0 },
      cloudTop: { value: 1 },
      cloudGenus: { value: 0 },
      cloudAmbient: { value: 1 },
      cloudGlowShare: { value: 0 },
      cloudBreak: { value: -1e9 },
      cloudClear: { value: new Vector2() },
      cloudVeil: { value: 1 },
      cloudMaxT: { value: 1 },
      cloudPixel: { value: 0.002 },
      cloudTime: { value: 0 },
      cloudSunDir: { value: new Vector3(0, 1, 0) },
    },
    defines: { STEPS: 56 },
    vertexShader,
    fragmentShader: marchShader,
    depthTest: false,
    depthWrite: false,
  });
  const triangle = screenTriangle();
  const marchMesh = new Mesh(triangle, march);
  marchMesh.frustumCulled = false;
  const marchScene = new Scene().add(marchMesh);
  const bake = new Mesh(
    triangle,
    new ShaderMaterial({
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: fieldShader,
      depthTest: false,
      depthWrite: false,
    }),
  );
  bake.frustumCulled = false;
  const bakeScene = new Scene().add(bake);

  let layer: TiledCloudLayer | null = null;
  let on = false;
  let weather: Weather | undefined;
  let light: SceneLight | undefined;
  let fogHeight = 600,
    visibility = 10_000;
  const clock = cloudClock();
  let timeS = 0;
  /** TASK-581: the layer's opacity over a weather switch, and its shadows' strength at full. */
  let opacity = 1,
    shadowStrength = 0;
  const sun = new Vector3(),
    sky = new Vector3();
  const clearColor = new Color();
  const size = new Vector2();
  const corner = new Vector3();

  function bakeField() {
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(field);
      // TASK-735: once its program is linked (it starts here; the first frames go without).
      if (!passReady(renderer, bakeScene, camera, bake.material)) return;
      renderer.render(bakeScene, camera);
      baked = true;
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  /** Whether any ray of the view can meet the layer: none from under it with the whole view below
   * the horizon, nor from over it with the whole view above. */
  function slabInView() {
    if (!layer) return false;
    const y = camera.position.y,
      top = layer.baseM + layer.thicknessM;
    if (y >= layer.baseM && y <= top) return true;
    let up = -Infinity,
      down = Infinity;
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      corner.set(sx, sy, 1).unproject(camera).sub(camera.position).normalize();
      up = Math.max(up, corner.y);
      down = Math.min(down, corner.y);
    }
    return y < layer.baseM ? up > 0 : down < 0;
  }

  /** The march into the half-resolution target, from the frame's depth (style-pass.ts
   * `skyClouds`), or null where the layer is off or out of view. */
  styles.skyClouds = (depth: DepthTexture) => {
    if (!on || !layer || !light || !weather || !slabInView()) return null;
    const u = march.uniforms;
    u.cloudNoise!.value = sharedNoise().texture;
    u.cloudDepth!.value = depth;
    renderer.getDrawingBufferSize(size);
    const width = Math.ceil(size.x / 2),
      height = Math.ceil(size.y / 2);
    if (target.width !== width || target.height !== height) target.setSize(width, height);
    (u.cloudTarget!.value as Vector2).set(width, height);
    (u.cloudProjectionInverse!.value as Matrix4).copy(camera.projectionMatrixInverse);
    camera.updateMatrixWorld();
    inverse.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    u.cloudPixel!.value = 2 / (camera.projectionMatrix.elements[5]! * height);
    const c = cloudColors(styles.style, light, weather);
    // A cloud is white in the day's sun (the style's warm light kept a quarter, as the plumes keep
    // a fifth), its shade the sky's cool grey; the low sun's colour is kept whole, and the city's
    // light on the bases at night.
    const up = light.sun[1] / (Math.hypot(...light.sun) || 1);
    const keep = 0.25 + 0.75 * (1 - smoothstep(0.08, 0.35, up));
    const level = (v: readonly number[]) => 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
    const sunLevel = level(c.sun),
      skyLevel = level(c.sky);
    const skyKeep = Math.max(keep, c.glowShare);
    // The model city lights in high dynamic range under a filmic curve, its sun 2.8 times a white
    // surface's colour and its shade 0.42 (style-looks.ts modelShade; 1.12 and 0.95 without): the
    // clouds take the same weights over the low range's, or they read darker than the ground.
    const hdr =
      styles.style !== 'standard' &&
      !!looks[styles.style].frame.effects &&
      filmic.includes(renderer.toneMapping);
    // At night (lighting.ts nightDepth) the sun's place is the moon's: the model city lights by it
    // in a cool blue (style-looks.ts modelShade's night), and so do the clouds.
    const dark = nightDepth(light);
    const sunGain = CLOUD_SUN * (hdr ? 2.8 / 1.12 : 1) * (1 - dark) + NIGHT_MOON_GAIN * dark,
      skyGain = hdr ? 1.15 : 1;
    sun.set(
      ...([0, 1, 2].map((k) => {
        const day = sunLevel + (c.sun[k]! - sunLevel) * keep;
        return (day + (sunLevel * MOON[k]! - day) * dark) * sunGain;
      }) as [number, number, number]),
    );
    sky.set(
      ...([0, 1, 2].map(
        (k) => (skyLevel * COOL[k]! * (1 - skyKeep) + c.sky[k]! * skyKeep) * skyGain,
      ) as [number, number, number]),
    );
    // A deck is a cool blue-grey, not a cumulus' white.
    if (layer.genus !== 'cumulus') {
      sky.multiply(DECK_SKY);
      sun.multiply(DECK_SUN);
    }
    u.cloudGlowShare!.value = c.glowShare;
    const previous = renderer.getRenderTarget();
    renderer.getClearColor(clearColor);
    const clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    try {
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      renderer.autoClear = false;
      renderer.render(marchScene, camera);
    } finally {
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(previous);
      renderer.setClearColor(clearColor, clearAlpha);
    }
    return { texture: target.texture, sun, sky };
  };

  return {
    /** The viewer's weather, its light and the Look's cloud layer (look.ts). */
    setWeather(visual: VisualSettings, next: Weather, lit: SceneLight) {
      weather = next;
      light = lit;
      layer = tiledLayer(visual.weather, next);
      on = visual.clouds && !!layer;
      fogHeight = visual.fogHeight;
      visibility = next.visibilityM * visual.fogDistance;
      const u = march.uniforms;
      if (layer) {
        const { range, breakAt } = layerRange(layer);
        cover.cloudRange.value.set(...range);
        u.cloudBreak!.value = breakAt;
        u.cloudBase!.value = layer.baseM;
        u.cloudTop!.value = layer.baseM + layer.thicknessM;
        u.cloudGenus!.value = layer.genus === 'cumulus' ? 0 : 1;
        u.cloudAmbient!.value = 1 + 0.1125 * 0.035 * layer.thicknessM * 0.66 * 0.75;
        const deckGain = deckBreakGain(layer, next);
        const deck = layer.genus !== 'cumulus';
        shade.cloudShadeLayer.value.set(
          layer.baseM,
          layer.baseM + layer.thicknessM,
          deck ? 1 / deckGain : SHADE_TRANSMIT,
          deck ? deckGain : shadeGain(layer, visual.weather),
        );
        shade.cloudShadeDeck.value.set(deck ? 1 : 0, breakAt, 0, 0);
      }
      (u.cloudSunDir!.value as Vector3).set(...lit.sun).normalize();
      const [sx, sy, sz] = lit.sun;
      const length = Math.hypot(sx, sy, sz) || 1;
      const up = sy / length;
      // A cumulus' shadow, or a deck's breaks in the sun; an unbroken deck leaves no sun.
      shadowStrength =
        on && (layer!.genus === 'cumulus' || layer!.breaks > 0) ? smoothstep(0.03, 0.15, up) : 0;
      shade.cloudShadeSun.value.set(
        sx / length,
        Math.max(0.08, up),
        sz / length,
        shadowStrength * opacity,
      );
    },
    /** TASK-581: the layer's opacity, 0 to 1 (a weather switch fades it out and in). */
    set opacity(value: number) {
      opacity = value;
    },
    /** The traffic's simulated time, s, each frame: the wind carries the field with it. */
    time(simS: number) {
      timeS = clock(simS, performance.now());
    },
    /** Before drawing: the camera's target and its distance to it. */
    frame(_target: Vector3, distance: number) {
      if (!on || !layer || !weather) return;
      if (!baked) bakeField();
      const drift = driftOf(weather, timeS);
      cover.cloudDrift.value.set(...drift);
      const u = march.uniforms;
      u.cloudTime!.value = timeS;
      const { clear, veil } = viewClearing(distance, camera.position.y, layer);
      (u.cloudClear!.value as Vector2).set(0.75 * clear, clear);
      u.cloudVeil!.value = veil * opacity;
      shade.cloudShadeSun.value.w = shadowStrength * opacity;
      // The march stops where the frame's fog leaves 1% of the clouds' contrast (the fog's mean
      // density up to the layer, its scale height `fogHeight` over the ground), or at 200 km, or
      // three times the distance to the subject from farther out (the region seen from 150 km).
      const y = camera.position.y,
        h = Math.min(Math.max(y, layer.baseM), layer.baseM + layer.thicknessM);
      const a = Math.max(0, y) / fogHeight,
        b = h / fogHeight;
      const mean = Math.abs(b - a) < 1e-3 ? Math.exp(-a) : (Math.exp(-a) - Math.exp(-b)) / (b - a);
      u.cloudMaxT!.value = Math.min(
        Math.max(200_000, 3 * distance),
        distance + (1.085 * visibility) / Math.max(mean, 1e-3),
      );
    },
    /** The cloud field for what falls under it (TASK-582: the weather's rain and snow): its texture
     * and uniforms (`cloudField`, `cloudDrift`, `cloudRange`), the GLSL that reads them
     * (`cloudCoverAt(xz, lod)`: 0 clear to 1 the thickest), the layer, and the wind, m/s. */
    get field() {
      return {
        uniforms: cover,
        glsl: coverGlsl,
        layer: on ? layer : null,
        wind: weather ? windOf(weather) : ([0, 0] as [number, number]),
      };
    },
    dispose() {
      styles.skyClouds = null;
      field.dispose();
      target.dispose();
      march.dispose();
      (bake.material as ShaderMaterial).dispose();
      triangle.dispose();
    },
  };
}
export type TiledClouds = ReturnType<typeof createTiledClouds>;
