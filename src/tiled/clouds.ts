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
  RGBAFormat,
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
import {
  cloudBodyGlsl,
  cloudColors,
  cloudFibresGlsl,
  genera,
  layerDrift,
  sharedNoise,
} from '../render3d/clouds';
import { fairWeather, passReady, type CloudLayer, type Weather } from '../render3d/effects';
import { weatherBalance } from '../render3d/weather';
import type { StylePass } from '../render3d/style-pass';
import { looks } from '../render3d/style-looks';

// TASK-582: the tiled view's clouds, from the street to the region; TASK-744: with the city's
// layers aloft, their winds, cells that grow and decay, and cumulus that tower.
// - One cloud field over the region: gradient noise in six octaves (25.6 km to 800 m), domain
//   warped, baked once on the GPU into a 2048² texture over 204.8 km (100 m a texel), four
//   independent fields in its four channels. Each layer reads it in its own frame (the low layer as
//   it is, one aloft turned and at its genus's cells), drifted by the wind at its height (the city's
//   `layerDrift`), and mixes the four fields by weights that turn over the genus's lifetime
//   (`phaseWeights`): where the mix falls a cell thins and goes, where it rises one grows, while the
//   share of the sky covered holds. The low layer adds the field read stretched along its wind (the
//   envelope, cloud streets), which also gives its tallness. `fieldValue` is the same noise in
//   TypeScript (the thresholds, the tests). The field repeats only at 204.8 km, and the envelope
//   and the layers aloft at other periods, so no layer repeats within the camera's reach.
// - The layers by weather (`tiledLayers`): the city's low layer (weather.ts), with a few
//   fair-weather cumulus on a clear day and a low stratus deck over fog, and its layers aloft
//   (altocumulus, cirrus).
// - One march after the drawn scene, at half resolution, from the frame's depth (style-pass.ts
//   `skyClouds`, as the plumes), through the layers in the order the ray meets them. The low layer:
//   within NEAR_M of the camera the city's volumetric march (its body, billows and four light
//   samples toward the sun); from there to NEAR_END_M it cross-fades to the far layer, the same
//   field and body in at most FAR_STEPS longer steps with two light samples. A cumulus column rises
//   through a share of the layer its tallness sets, from a humilis's dome to a tower's steep sides
//   and rounded head. The layers aloft: the city's altocumulus and cirrus, in a few steps, each
//   shading those below it from the sun. The frame pass composites the march with the frame's
//   height fog at the clouds' own distance.
// - Their shadows (style-pass.ts `cloudShade`): every lit material of the drawn style takes the
//   low layer's transmittance where the sun's ray through it crosses the layer (`cfCloudShade`).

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
/** The seeds' stride between the texture's channels (channel 0 is TASK-582's field). */
const CHANNEL_SEEDS = 16;
/** The envelope: the field stretched five times along the low layer's wind and 1.8 times across
 * it, so the cumulus gather in streets along the wind (rolls a few kilometres apart), and weighted;
 * it renews three times slower than the layer. */
const ENVELOPE = { scaleAlong: 0.2, scaleAcross: 0.55, weight: 0.45, life: 3 } as const;
/** Where the world's origin lies in the field and in the envelope (texture units). */
const FIELD_OFFSET = [0.37, 0.61] as const;
const ENVELOPE_OFFSET = [0.53, 0.19] as const;
/** The near march's reach: full detail within NEAR_M, the far layer from NEAR_END_M, m. */
export const NEAR_M = 5000;
export const NEAR_END_M = 8000;
const FAR_STEPS = 14;
/** The most layers: the low one and two aloft (weather.ts). */
const LAYERS = 3;
/** The envelope's drift over the layer's, and across it. */
const ENVELOPE_DRIFT = 0.7,
  ENVELOPE_ACROSS = 0.15;
/** The deepest a cumulus grows without the tallness, m: humilis to mediocris (TASK-582's layer). A
 * deeper layer's cumulus reach it at the least tallness and the whole layer at the most. */
const HUMILIS_M = 700;
/** The cumulus's cells, m (render3d genera): a layer aloft reads the field at its genus's cells
 * over these. */
const CUMULUS_CELL = genera.cumulus.cell;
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

type Vec4 = [number, number, number, number];

/** A layer the tiled view draws: the city's (weather.ts), and for a deck the share of the field
 * below which it breaks (0: unbroken). */
export interface TiledCloudLayer extends CloudLayer {
  breaks: number;
  /** The share of its opacity a deck keeps seen from far above (`viewClearing`). */
  veil: number;
  /** A cumulus layer's share only its towers reach (0: none, every column a humilis's dome). */
  towers: number;
}

const towersOf = (layer: CloudLayer) =>
  layer.genus === 'cumulus' ? Math.max(0, 1 - HUMILIS_M / layer.thicknessM) : 0;

/** The tiled view's low layer for a weather preset, or none. */
export function tiledLayer(preset: WeatherPreset, weather: Weather): TiledCloudLayer | null {
  // A clear day's few fair-weather cumulus (humilis): a tenth of the sky, flat, a high base.
  if (preset === 'clear')
    return {
      genus: 'cumulus',
      cover: 0.1,
      baseM: 1_300,
      thicknessM: 400,
      breaks: 0,
      veil: 1,
      towers: 0,
    };
  // Fog: cloud on the ground, drawn by the haze; seen from above, its top is a low stratus deck
  // (a radiation fog is some 100 to 300 m deep) with a few breaks where it lifts. From far above
  // it gives way to the haze, which is the fog seen from there (the frame's fog begins at the
  // subject, so the deck nearer than it ended in an arc).
  if (preset === 'fog')
    return {
      genus: 'stratocumulus',
      cover: 1,
      baseM: 100,
      thicknessM: 300,
      breaks: 0.15,
      veil: 0,
      towers: 0,
    };
  const layer = weather.clouds;
  if (!layer) return null;
  // Stratocumulus often shows breaks (perlucidus); nimbostratus is unbroken.
  // Seen from far above, a nimbostratus keeps 0.3 of its opacity, a deck with breaks 0.55.
  const towers = towersOf(layer);
  return layer.genus === 'stratocumulus'
    ? { ...layer, breaks: 0.12, veil: 0.55, towers }
    : { ...layer, breaks: 0, veil: layer.genus === 'cumulus' ? 1 : 0.3, towers };
}

/** The tiled view's layers for a weather preset, lowest first: its low layer (`tiledLayer`) and
 * the city's layers aloft over it (none over the clear day's cumulus or the fog). */
export function tiledLayers(preset: WeatherPreset, weather: Weather): TiledCloudLayer[] {
  const low = tiledLayer(preset, weather);
  const aloft =
    preset === 'clear' || preset === 'fog'
      ? []
      : weather.aloft.map((layer) => ({ ...layer, breaks: 0, veil: 1, towers: 0 }));
  return [...(low ? [low] : []), ...aloft].slice(0, LAYERS);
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
/** The baked field's channel `k` at (u, v), the texture's units (period 1). */
export function fieldValue(u: number, v: number, k = 0) {
  const s = k * CHANNEL_SEEDS;
  const wu = u + gnoise(u, v, WARP_CELLS, 101 + s) * WARP,
    wv = v + gnoise(u, v, WARP_CELLS, 102 + s) * WARP;
  let sum = 0;
  OCTAVES.forEach(([n, w], o) => (sum += w * gnoise(wu, wv, n, s + o + 1)));
  return sum / OCTAVE_SUM;
}
const fieldValues = (u: number, v: number): Vec4 => [
  fieldValue(u, v, 0),
  fieldValue(u, v, 1),
  fieldValue(u, v, 2),
  fieldValue(u, v, 3),
];
const dot4 = (a: readonly number[], b: readonly number[]) =>
  a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!;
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
float fieldValue(vec2 p, uint s) {
  vec2 q = p + vec2(gnoise(p, ${WARP_CELLS.toFixed(1)}, 101u + s), gnoise(p, ${WARP_CELLS.toFixed(1)}, 102u + s)) * ${WARP.toFixed(8)};
  return (${OCTAVES.map(([n, w], k) => `${w.toFixed(2)} * gnoise(q, ${n.toFixed(1)}, s + ${k + 1}u)`).join(' + ')}) / ${OCTAVE_SUM.toFixed(2)};
}`;

/** The four fields' weights at `tau` lifetimes, from a layer's own start `seed`: two pairs, each
 * turned through its plane, the second 1.37 times as fast, so the mix does not come back. The
 * weights have unit length and the fields are independent, so the mix spreads as one field does
 * and the layer's thresholds hold; a lifetime later it is unrelated to what it was. */
export function phaseWeights(tau: number, seed: number): Vec4 {
  const a = (Math.PI / 2) * tau + 2.1 * seed,
    b = (Math.PI / 2) * 1.37 * tau + 3.7 * seed + 1;
  const k = Math.SQRT1_2;
  return [Math.cos(a) * k, Math.sin(a) * k, Math.cos(b) * k, Math.sin(b) * k];
}
/** One pair's weights at `tau` (pair 0: channels 0 and 1; pair 1: 2 and 3), turned through its
 * plane: the envelope reads the first, the tallness the second. */
export function pairWeights(tau: number, seed: number, pair: 0 | 1): Vec4 {
  const a = (Math.PI / 2) * tau + 2.9 * seed + pair;
  return pair === 0 ? [Math.cos(a), Math.sin(a), 0, 0] : [0, 0, Math.cos(a), Math.sin(a)];
}

/** How a layer reads the field at a moment: its drift, m (x, z); the texture's units a metre (the
 * genus's cells over the cumulus's) and its turn (cos, sin); its place in the texture; the four
 * fields' weights. The low layer also reads the envelope, along its wind, and the tallness. */
export interface FieldRead {
  drift: [number, number];
  /** The wind's heading at the layer, radians from +x toward +z. */
  heading: number;
  scale: number;
  turn: [number, number];
  offset: [number, number];
  weights: Vec4;
  envelope: {
    drift: [number, number];
    /** The wind's heading (x, z), the streets' axis. */
    along: [number, number];
    weights: Vec4;
    tall: Vec4;
  } | null;
}

/** Layer `index`'s (0 the low one) reading of the field in `weather` after `timeS`. */
export function fieldRead(
  weather: Weather,
  layer: CloudLayer,
  index: number,
  timeS: number,
): FieldRead {
  const drift = layerDrift(weather, layer, timeS);
  const tau = timeS / genera[layer.genus].lifeS;
  const weights = phaseWeights(tau, index);
  if (index > 0) {
    const angle = 0.9 * index;
    return {
      drift: [drift.x, drift.y],
      heading: drift.heading,
      scale: CUMULUS_CELL / (genera[layer.genus].cell * FIELD_PERIOD_M),
      turn: [Math.cos(angle), Math.sin(angle)],
      offset: [(0.37 + 0.29 * index) % 1, (0.61 + 0.43 * index) % 1],
      weights,
      envelope: null,
    };
  }
  return {
    drift: [drift.x, drift.y],
    heading: drift.heading,
    scale: 1 / FIELD_PERIOD_M,
    turn: [1, 0],
    offset: [FIELD_OFFSET[0], FIELD_OFFSET[1]],
    weights,
    envelope: {
      drift: [
        drift.x * ENVELOPE_DRIFT - drift.y * ENVELOPE_ACROSS,
        drift.y * ENVELOPE_DRIFT + drift.x * ENVELOPE_ACROSS,
      ],
      along: [Math.cos(drift.heading), Math.sin(drift.heading)],
      weights: pairWeights(tau / ENVELOPE.life, 0, 0),
      tall: pairWeights(tau, 0, 1),
    },
  };
}

/** The place in the texture of the world's (x, z) for `read`: the field's, then the envelope's. */
function readUv(x: number, z: number, read: FieldRead) {
  const px = x - read.drift[0],
    pz = z - read.drift[1];
  const [c, s] = read.turn;
  const field = [
    (c * px - s * pz) * read.scale + read.offset[0],
    (s * px + c * pz) * read.scale + read.offset[1],
  ] as const;
  const env = read.envelope;
  if (!env) return { field, envelope: null };
  const ex = (x - env.drift[0]) / FIELD_PERIOD_M,
    ez = (z - env.drift[1]) / FIELD_PERIOD_M;
  const [ax, az] = env.along;
  return {
    field,
    envelope: [
      (ax * ex + az * ez) * ENVELOPE.scaleAlong + ENVELOPE_OFFSET[0],
      (-az * ex + ax * ez) * ENVELOPE.scaleAcross + ENVELOPE_OFFSET[1],
    ] as const,
  };
}

/** The low layer's reading at time 0 in the presets' prevailing wind (the tests' default). */
const restRead = () => fieldRead(fairWeather, fairLayer, 0, 0);
const fairLayer: CloudLayer = { genus: 'cumulus', cover: 0.4, baseM: 1_000, thicknessM: 700 };

/** The field a layer reads at the world's (x, z), m: the four fields mixed, plus the low layer's
 * envelope. */
export function cloudFieldAt(x: number, z: number, read: FieldRead = restRead()) {
  const uv = readUv(x, z, read);
  const f = dot4(fieldValues(...uv.field), read.weights);
  return uv.envelope
    ? f + ENVELOPE.weight * dot4(fieldValues(...uv.envelope), read.envelope!.weights)
    : f;
}
/** The low layer's tallness at (x, z), 0 (humilis) to 1 (the layer's top), for `read`. */
export function tallnessAt(x: number, z: number, read: FieldRead) {
  const uv = readUv(x, z, read);
  const [lo, hi] = tallRange();
  const v = dot4(fieldValues(...uv.envelope!), read.envelope!.tall);
  return Math.min(1, Math.max(0, (v - lo) / (hi - lo))) ** 1.5;
}

/** The same in GLSL, from the baked texture: the low layer's field and cover, for the march, the
 * shadows and what falls under the layer. */
const coverGlsl = `
uniform sampler2D cloudField;
// The low layer's drift, m (x, z), then its envelope's; its envelope's axis (x, z).
uniform vec4 cloudDrift;
uniform vec2 cloudStreet;
// The four fields' weights for the low layer, its envelope and its tallness.
uniform vec4 cloudPhase, cloudEnvPhase, cloudTallPhase;
// The field's values for no cloud and the thickest (the layer's thresholds), then the tallness's.
uniform vec4 cloudRange;
// The field and its envelope's places in the texture.
vec4 cloudFieldUv(vec2 xz) {
  vec2 p = (xz - cloudDrift.xy) / ${FIELD_PERIOD_M.toFixed(1)} + vec2(${FIELD_OFFSET.join(', ')});
  vec2 e = (xz - cloudDrift.zw) / ${FIELD_PERIOD_M.toFixed(1)};
  e = vec2(dot(e, cloudStreet) * ${ENVELOPE.scaleAlong},
    dot(e, vec2(-cloudStreet.y, cloudStreet.x)) * ${ENVELOPE.scaleAcross})
    + vec2(${ENVELOPE_OFFSET.join(', ')});
  return vec4(p, e);
}
// The envelope's texel at e, and the tallness from it, 0 to 1.
vec4 cloudEnvelopeAt(vec2 e, float lod) {
  return textureLod(cloudField, e, max(lod - ${Math.log2(1 / ENVELOPE.scaleAcross).toFixed(3)}, 0.0));
}
float cloudTallOf(vec4 env) {
  return pow(clamp((dot(env, cloudTallPhase) - cloudRange.z) / (cloudRange.w - cloudRange.z), 0.0, 1.0), 1.5);
}
float cloudFieldAt(vec2 xz, float lod, out float tall) {
  vec4 uv = cloudFieldUv(xz);
  vec4 env = cloudEnvelopeAt(uv.zw, lod);
  tall = cloudTallOf(env);
  return dot(textureLod(cloudField, uv.xy, lod), cloudPhase) + ${ENVELOPE.weight} * dot(env, cloudEnvPhase);
}
float cloudFieldAt(vec2 xz, float lod) {
  float tall;
  return cloudFieldAt(xz, lod, tall);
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
float cloudFieldFine(vec2 xz, float lod, out float tall) {
  vec4 uv = cloudFieldUv(xz);
  float lin = lod > 0.5 ? dot(textureLod(cloudField, uv.xy, lod), cloudPhase) : 0.0;
  float cubic = 0.0;
  if (lod < 1.5) {
    vec2 p = uv.xy * ${FIELD_TEXELS.toFixed(1)} - 0.5, f = fract(p);
    p -= f;
    vec4 xc = cloudCubic(f.x), yc = cloudCubic(f.y);
    vec4 c = p.xxyy + vec2(-0.5, 1.5).xyxy;
    vec4 s = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
    vec4 o = (c + vec4(xc.yw, yc.yw) / s) / ${FIELD_TEXELS.toFixed(1)};
    float a = dot(textureLod(cloudField, o.xz, 0.0), cloudPhase);
    float b = dot(textureLod(cloudField, o.yz, 0.0), cloudPhase);
    float d = dot(textureLod(cloudField, o.xw, 0.0), cloudPhase);
    float e = dot(textureLod(cloudField, o.yw, 0.0), cloudPhase);
    float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
    cubic = mix(mix(e, d, sx), mix(b, a, sx), sy);
  }
  vec4 env = cloudEnvelopeAt(uv.zw, lod);
  tall = cloudTallOf(env);
  return mix(cubic, lin, smoothstep(0.5, 1.5, lod)) + ${ENVELOPE.weight} * dot(env, cloudEnvPhase);
}
float cloudCover(float f) { return clamp((f - cloudRange.x) / (cloudRange.y - cloudRange.x), 0.0, 1.0); }
float cloudCoverAt(vec2 xz, float lod) { return cloudCover(cloudFieldAt(xz, lod)); }`;

type Levels = 'low' | 'aloft' | 'tall';
const levelSets = new Map<Levels, Float64Array>();
/** The field's values at 4,096 places over the period, each at eight moments of its life, sorted:
 * its quantiles, as the low layer reads it (the mix and its envelope), as a layer aloft does (the
 * mix alone), and as the tallness does (one pair). */
export function fieldQuantiles(kind: Levels = 'low') {
  const known = levelSets.get(kind);
  if (known) return known;
  const n = 64,
    moments = 8;
  const read = restRead();
  const low: number[] = [],
    aloft: number[] = [],
    tall: number[] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      // A jittered grid over one period of the field.
      const jx = hash(i, j, 7) / 2 ** 32,
        jz = hash(i, j, 8) / 2 ** 32;
      const uv = readUv(((i + jx) / n) * FIELD_PERIOD_M, ((j + jz) / n) * FIELD_PERIOD_M, read);
      const f = fieldValues(...uv.field),
        e = fieldValues(...uv.envelope!);
      for (let m = 0; m < moments; m++) {
        const tau = m * 0.53;
        const mix = dot4(f, phaseWeights(tau, 0));
        aloft.push(mix);
        low.push(mix + ENVELOPE.weight * dot4(e, pairWeights(tau / ENVELOPE.life, 0, 0)));
        tall.push(dot4(e, pairWeights(tau, 0, 1)));
      }
    }
  levelSets.set('low', Float64Array.from(low).sort());
  levelSets.set('aloft', Float64Array.from(aloft).sort());
  levelSets.set('tall', Float64Array.from(tall).sort());
  return levelSets.get(kind)!;
}
const quantile = (p: number, kind: Levels = 'low') => {
  const q = fieldQuantiles(kind);
  return q[Math.min(q.length - 1, Math.max(0, Math.floor(p * q.length)))]!;
};

/** A layer's thresholds on the field: no cloud and the thickest (the city's `coverageRange`: heaped
 * and fibrous layers from the (1 − cover) quantile, so the layer covers its share of the sky; a deck
 * over the field's middle 80%), and the field below which a deck breaks. `index` 0 is the low
 * layer, which reads the envelope too. */
export function layerRange(layer: TiledCloudLayer, index = 0) {
  const kind = index === 0 ? 'low' : 'aloft';
  const q = (p: number) => quantile(p, kind);
  const range: [number, number] =
    genera[layer.genus].shape === 1 ? [q(0.1), q(0.9)] : [q(1 - layer.cover), q(0.995)];
  return { range, breakAt: layer.breaks > 0 ? q(layer.breaks) : -1e9 };
}

/** The tallness's range (the city's `tallnessRange`): the lower 45% of the low layer's stretches
 * stay humilis, the rest rise to their tallest at the 97% quantile; taken to the 1.5th power, so
 * few grow tall. */
export function tallRange(): [number, number] {
  return [quantile(0.45, 'tall'), quantile(0.97, 'tall')];
}

/** The wind that carries the layer, m/s (x east, z south): the wind at its middle (the city's
 * `windAt`, stronger and veered with height). */
export function windOf(weather: Weather, layer: CloudLayer): [number, number] {
  const { x, y } = layerDrift(weather, layer, 1);
  return [x, y];
}
/** How far the wind has carried the low layer's field and its envelope after `timeS`, m:
 * [x, z, x, z]. */
export function driftOf(
  weather: Weather,
  layer: CloudLayer,
  timeS: number,
): [number, number, number, number] {
  const read = fieldRead(weather, layer, 0, timeS);
  return [...read.drift, ...read.envelope!.drift];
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
  const key = `${preset}/${layer.cover}`;
  let gain = gains.get(key);
  if (gain === undefined) {
    const { range } = layerRange(layer);
    const q = fieldQuantiles();
    let sum = 0;
    for (const f of q) sum += shadeOf((f - range[0]) / (range[1] - range[0]), 1, 1);
    gains.set(key, (gain = Math.min(2, q.length / sum)));
  }
  return gain;
}
/** `shadeGain` by preset and cover (the light's ease sets the weather every frame). */
const gains = new Map<string, number>();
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
// which it breaks (y); a cumulus layer's share only its towers reach (z).
uniform vec4 cloudShadeSun, cloudShadeLayer, cloudShadeDeck;
float cfCloudShade(vec3 wp) {
  if (cloudShadeSun.w <= 0.0) return 1.0;
  float depth = cloudShadeLayer.y - cloudShadeLayer.x, towers = cloudShadeDeck.z;
  // Where the sun's ray crosses a humilis's middle, and, under a taller column, its own middle too:
  // a tower's shadow reaches on from its foot's.
  float mid = cloudShadeLayer.x + 0.3 * depth * (1.0 - towers);
  vec2 xz = wp.xz + cloudShadeSun.xz * (max(mid - wp.y, 0.0) / cloudShadeSun.y);
  float tall;
  float f = cloudFieldAt(xz, ${SHADE_LOD.toFixed(1)}, tall);
  float under;
  if (cloudShadeDeck.x > 0.5) under = smoothstep(cloudShadeDeck.y, cloudShadeDeck.y + 0.03, f);
  else {
    under = smoothstep(${SHADE_EDGE[0]}, ${SHADE_EDGE[1]}, cloudCover(f));
    if (towers > 0.0 && tall > 0.0) {
      float high = cloudShadeLayer.x + 0.3 * depth * (1.0 - towers + towers * tall);
      vec2 up = wp.xz + cloudShadeSun.xz * (max(high - wp.y, 0.0) / cloudShadeSun.y);
      under = max(under, smoothstep(${SHADE_EDGE[0]}, ${SHADE_EDGE[1]}, cloudCoverAt(up, ${SHADE_LOD.toFixed(1)})));
    }
  }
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
  vec2 p = gl_FragCoord.xy / ${FIELD_TEXELS.toFixed(1)};
  gl_FragColor = vec4(fieldValue(p, 0u), fieldValue(p, ${CHANNEL_SEEDS}u), fieldValue(p, ${2 * CHANNEL_SEEDS}u),
    fieldValue(p, ${3 * CHANNEL_SEEDS}u));
}`;

const marchShader = `
precision highp sampler3D;
uniform sampler3D cloudNoise;
uniform sampler2D cloudDepth;
uniform vec2 cloudTarget;
uniform mat4 cloudProjectionInverse;
uniform int cloudCount;
// Per layer (0 the low one, then those aloft, lowest first): its base and top, m, its shortest
// step and its most steps.
uniform vec4 cloudSlabs[LAYERS];
// Per layer: the shape (0 heaped, 1 a deck, 2 fibrous), the extinction at full density, per m, a
// deck's skylight over its mean, the shape's grain.
uniform vec4 cloudKinds[LAYERS];
// Per layer: its drift, m (x, z), the updraft's rise, m, and the wind's heading, radians from +x
// toward +z.
uniform vec4 cloudMotion[LAYERS];
// Per layer: the clearing round the camera (from, to), m, the farthest the march goes, m, and the
// share of its opacity left seen from far above (the veil).
uniform vec4 cloudViews[LAYERS];
// Per layer aloft: its reading of the field (the texture's units a metre, its turn's cos and sin,
// the share of the city's light its base takes at night), its place in the texture and its range
// (no cloud, the thickest), and the four fields' weights.
uniform vec4 cloudReads[LAYERS], cloudPlaces[LAYERS], cloudPhases[LAYERS];
// The low layer: a deck's break (the field below which it breaks), a cumulus layer's share only its
// towers reach; all layers' opacity over a weather switch.
uniform float cloudBreak, cloudTowers, cloudOpacity;
uniform float cloudGlowShare, cloudPixel;
uniform vec3 cloudSunDir;
varying vec3 vRay;
${coverGlsl}
${cloudBodyGlsl}
${cloudFibresGlsl}
// As the city's march (clouds.ts): the noises' tiles for a grain of 1, m.
const float shapeTile = 3200.0, detailTile = 1800.0;
vec2 slab(vec3 ro, vec3 rd, float base, float top) {
  float ry = abs(rd.y) < 1e-6 ? 1e-6 : rd.y;
  float ta = (base - ro.y) / ry, tb = (top - ro.y) / ry;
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
// The shape noise, 0 to 1 (0.5 its mean): two samples of a tile, the second turned and smaller, so
// a deck seen from above shows no tiling.
float shapeAt(vec3 q, float tile, float lod) {
  vec2 a = textureLod(cloudNoise, q / tile, lod).rg;
  vec3 r = vec3(0.8 * q.x - 0.6 * q.z, q.y, 0.6 * q.x + 0.8 * q.z) / (tile * 0.77) + vec3(0.37, 0.11, 0.73);
  vec2 b = textureLod(cloudNoise, r, lod).rg;
  float n = 0.5 * (mix(a.r, a.g, 0.6) + mix(b.r, b.g, 0.6));
  return clamp((n - 0.33) / 0.32, 0.0, 1.0);
}
// Layer i's (aloft) cover at xz, 0 to 1, at the mip level of a footprint of width m.
float aloftCover(int i, vec2 xz, float width) {
  vec4 r = cloudReads[i], place = cloudPlaces[i];
  vec2 p = xz - cloudMotion[i].xy;
  vec2 uv = vec2(r.y * p.x - r.z * p.y, r.z * p.x + r.y * p.y) * r.x + place.xy;
  float lod = log2(max(1.0, width * r.x * ${FIELD_TEXELS.toFixed(1)}));
  float f = dot(textureLod(cloudField, uv, lod), cloudPhases[i]);
  return clamp((f - place.z) / (place.w - place.z), 0.0, 1.0);
}
// The share of the sun's light the layers above layer i leave at p: each one's cover where the
// sun's ray crosses its middle, through its depth at a third of its extinction (the city's
// shadeAbove).
float shadeAbove(int i, vec3 p, vec3 toSun) {
  float tau = 0.0;
  for (int j = 1; j < LAYERS; j++) {
    if (j <= i) continue;
    if (j >= cloudCount) break;
    vec4 sl = cloudSlabs[j], kind = cloudKinds[j];
    vec3 q = p + toSun * ((0.5 * (sl.x + sl.y) - p.y) / toSun.y);
    float c = aloftCover(j, q.xz, 400.0);
    float mean = kind.x > 0.5 && kind.x < 1.5 ? 0.5 + 0.5 * c : 0.5 * c;
    tau += kind.y * (sl.y - sl.x) * mean;
  }
  return exp(-0.33 * tau);
}

// The low layer's depth, m, and whether it is heaped (set by its march).
float lowDepth = 1.0;
bool lowHeaped = true;
// A cumulus's column: its depth as a share of the layer (a humilis's, up to the whole layer for the
// tallest, by the tallness T) and its top in the column's units (a dome from the coverage c and
// the shape noise s, or a tower's steep sides rising to its deepest field), 0 to 1.
vec2 cumulusColumn(float c, float s, float T) {
  float dome = clamp(pow(c, 0.7) * (0.25 + 1.1 * s), 0.0, 1.0);
  float tower = smoothstep(0.0, 0.2, c) * (0.45 + 0.55 * smoothstep(0.15, 0.75, c))
    * clamp(0.75 + 0.35 * s, 0.0, 1.0);
  return vec2(1.0 - cloudTowers + cloudTowers * T, mix(dome, tower, T));
}
// A cumulus as it looks (the city's body made round cotton balls): a flat base at the layer's
// condensation level, a top that rises with the field's depth (the bigger cells tower) and breaks
// into turrets by the shape noise, an outline ragged by it; with the tallness, a column that rises
// through the layer, its head rounded. The bulges (cauliflower) and the frayed base come with the
// billows up close (bump, -0.5 to 0.5). soft, 0 to 1: far off, where the steps are long, the base
// and the top soften so they do not band.
float cumulusAt(float c, float T, float h, float s, float bump, float soft) {
  vec2 col = cumulusColumn(c, s, T);
  float y = h / col.x;
  float top = col.y * (1.0 + 0.5 * bump * smoothstep(0.1, 0.6, y));
  // The shape noise's cells split a deep stretch of the field into a cluster of clouds of all sizes.
  float head = clamp(y / max(top, 1e-3), 0.0, 1.0);
  float edge = c * (0.3 + 1.4 * s) - 0.25 + 0.2 * bump - 0.5 * T * head * head;
  return smoothstep(0.0, 0.07 + 0.15 * soft, h / (1.0 - cloudTowers))
    * smoothstep(0.0, 0.1 + 0.3 * soft, top - y) * smoothstep(0.0, 0.07 + 0.13 * soft, edge);
}
float bodyOf(float c, float T, float h, float s) {
  return lowHeaped ? cumulusAt(c, T, h, s, 0.0, 0.0) : bodyAt(false, lowDepth, c, T, h, s);
}

// The low layer along the ray, to t at most: its sunlight, skylight and distance in km, each times
// the opacity, and its opacity; crest, a deck's thickest top met (seen from far above its crests
// keep their opacity and its troughs thin to the veil, so the deck's lumps read over the land).
vec4 lowLayer(vec3 ro, vec3 rd, float surface, float jitter, float cosSun, float phase,
    float phaseMany, vec3 toSun, out float crest) {
  crest = 0.0;
  vec4 sl = cloudSlabs[0], kind = cloudKinds[0], view = cloudViews[0];
  float cloudBase = sl.x, cloudTop = sl.y, sigma = kind.y;
  vec2 span = slab(ro, rd, cloudBase, cloudTop);
  float t0 = max(span.x, view.x);
  float t1 = min(min(span.y, view.z), surface);
  if (t1 <= t0) return vec4(0.0);
  float depthM = cloudTop - cloudBase;
  bool cumulus = kind.x < 0.5;
  lowDepth = depthM;
  lowHeaped = cumulus;
  // Near: the city's steps (growing with the distance, at least 16 through the slab, 32 through a
  // layer with towers), at most 36; far: the rest of the slab in at most FAR_STEPS steps.
  float minStep = cumulus ? 40.0 : 30.0;
  float nearEnd = min(t1, ${NEAR_END_M.toFixed(1)});
  float nearSpan = max(nearEnd - t0, 0.0);
  float maxStep = max(minStep, nearSpan / (cloudTowers > 0.0 ? 32.0 : 16.0)), leastStep = nearSpan / 36.0;
  float farStep = max((t1 - max(t0, ${NEAR_END_M.toFixed(1)})) / ${FAR_STEPS.toFixed(1)}, minStep);
  // Far, a step that meets cloud steps back and goes on in fifths until it has left the cloud
  // (six fine steps without any), so a cloud's edge is not dithered over a whole long step.
  float fine = 0.0;
  float t = t0 + jitter * (t0 < ${NEAR_END_M.toFixed(1)} ? max(clamp(t0 * 0.02, minStep, maxStep), leastStep) : farStep);
  float transmittance = 1.0;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    if (t >= t1 || transmittance < 0.02) break;
    bool far = t >= ${NEAR_END_M.toFixed(1)};
    float dt = far ? (fine > 0.0 ? max(farStep * 0.2, minStep) : farStep)
      : max(clamp(t * 0.02, minStep, maxStep), leastStep);
    vec3 p = ro + rd * t;
    // The field's lod: a half-resolution pixel's footprint over its 100 m texels, or as coarse as
    // a third of a far step (a ray along the layer, whose far steps are kilometres long): the cover
    // blurs there rather than break into streaks where a step meets a cloud or misses it.
    float reach = max(t * cloudPixel, far ? 0.33 * dt : 0.0);
    float lodField = log2(max(1.0, reach / 100.0));
    float tall;
    float f = cloudFieldFine(p.xz, lodField, tall);
    float c = cloudCover(f);
    // Only a layer with towers grows them; a deck's top rises with the tallness (the city's deckTop).
    float T = cumulus && cloudTowers <= 0.0 ? 0.0 : tall;
    float h = (p.y - cloudBase) / depthM;
    float broken = cumulus ? 1.0 : smoothstep(cloudBreak, cloudBreak + 0.012, f);
    // Clear air between the clouds, or over the tallest a column here may reach.
    if ((cumulus && (c <= 0.0 || h > 1.3 * (1.0 - cloudTowers + cloudTowers * T))) || broken <= 0.0) {
      fine = max(fine - 1.0, 0.0);
      t += dt * (far ? 1.0 : 1.6);
      continue;
    }
    // The shape and the billows ride with the field, and the updraft lifts them through a cumulus.
    vec3 q = vec3(p.x - cloudDrift.x, p.y - cloudMotion[0].z, p.z - cloudDrift.y);
    float lod = log2(max(1.0, reach * 64.0 / shapeTile));
    float s = shapeAt(q, shapeTile, lod);
    // Cumulus: tested with room for the bulges the billows may add.
    float soft = smoothstep(${NEAR_M.toFixed(1)}, 3.0 * ${NEAR_END_M.toFixed(1)}, t);
    float d = cumulus ? cumulusAt(c, T, h, s, 0.5, soft) : bodyAt(false, depthM, c, T, h, s) * broken;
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
        vec2 bn = textureLod(cloudNoise, (q - vec3(0.0, cloudMotion[0].z, 0.0)) / detailTile + vec3(0.0, 0.3, 0.0), lodD).gr;
        float billow = clamp((bn.x - 0.29) / 0.4, 0.0, 1.0);
        bump = (billow - 0.5) * near;
        // The base frays into wisps (the value noise, finer), the lowest tenth most.
        float wisp = clamp((bn.y - 0.3) / 0.4, 0.0, 1.0);
        fray = mix(1.0, smoothstep(0.2, 0.7, wisp), near * (1.0 - smoothstep(0.0, 0.12 * (1.0 - cloudTowers), h)) * 0.7);
      }
      d = cumulusAt(c, T, h, s, bump, soft) * fray;
    } else if (near > 0.0 && d < 0.95) {
      float lodD = log2(max(1.0, t * cloudPixel * 64.0 / detailTile));
      float billow = textureLod(cloudNoise, q / detailTile + vec3(0.0, 0.3, 0.0), lodD).g;
      billow = clamp((billow - 0.29) / 0.4, 0.0, 1.0);
      billow = mix(1.0 - billow, billow, smoothstep(0.05, 0.3, h));
      d = clamp(d - (1.0 - billow) * 0.6 * near * (1.0 - d), 0.0, 1.0);
    }
    d *= smoothstep(view.x, view.y, t) * (1.0 - smoothstep(view.z * 0.7, view.z, t));
    if (d <= 0.001) { fine = max(fine - 1.0, 0.0); t += dt; continue; }
    // The sun through the cloud toward it: near, the city's samples (50, 150 and 350 m, and in a
    // cumulus 800 m, so a tower shades the cloud beside and below it); far, two (120 and 450 m) of
    // the field alone; between, both. The tallness changes slowly: the sample's is taken along.
    float farShare = smoothstep(${NEAR_M.toFixed(1)}, ${NEAR_END_M.toFixed(1)}, t);
    float underTop = cumulus ? 0.0 : (deckTop(deckAt(c, s), T) - h) * depthM;
    float tau = 0.0;
    if (underTop > 400.0) tau = 500.0 * (0.5 + 0.5 * deckAt(c, s));
    else {
      if (farShare < 1.0) {
        float tauNear = 0.0;
        for (int k = 0; k < 4; k++) {
          if (k == 3 && !cumulus) break;
          float along = k == 0 ? 50.0 : k == 1 ? 150.0 : k == 2 ? 350.0 : 800.0;
          float len = k == 2 ? 300.0 : k == 3 ? 500.0 : 100.0;
          vec3 l = p + toSun * along;
          float hl = (l.y - cloudBase) / depthM;
          if (hl > 1.0) break;
          vec2 sl2 = textureLod(cloudNoise, (q + toSun * along) / shapeTile, lod + 1.0).rg;
          float sk = clamp((mix(sl2.r, sl2.g, 0.6) - 0.29) / 0.4, 0.0, 1.0);
          tauNear += bodyOf(cloudCoverAt(l.xz, lodField), T, hl, sk) * len;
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
          tauFar += bodyOf(cloudCoverAt(l.xz, lodField), T, hl, s) * (k == 0 ? 240.0 : 450.0);
        }
        tau += tauFar * farShare;
      }
    }
    // A cumulus shades itself more than the city's: a grey underside under a bright sunlit top.
    tau = (tau + d * 20.0) * sigma * (cumulus ? 0.5 : 0.33);
    float powder = mix(1.0, 1.0 - exp(-d * 4.0), 0.5 - 0.5 * cosSun);
    float sun = (exp(-tau) * phase + (cumulus ? 0.3 : 0.5) * exp(-0.2 * tau) * phaseMany) * powder
      * shadeAbove(0, p, toSun);
    float sky;
    if (cumulus) {
      // The sky's light from above, as much as the column over the point leaves: under a tower
      // little, so its base is dark (over a tower's height, the city's gentler fall).
      vec2 col = cumulusColumn(c, s, T);
      float above = max(0.0, col.x * col.y - h) * depthM;
      float fall = mix(300.0, 450.0, T);
      sky = mix(0.2, 0.25, T) + mix(0.8, 0.75, T) * exp(-above / fall) + 0.05 * exp(-h * depthM / 80.0);
    } else {
      float k = deckAt(c, s), top = deckTop(k, T);
      float above = max(0.0, top - h) * depthM * (0.5 + 0.5 * k);
      sky = pow(min(kind.z / (1.0 + 0.1125 * sigma * above), 1.3), 2.5);
      float belowTop = (top - h) * depthM;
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
  return vec4(sum, 1.0 - transmittance);
}

// Layer i aloft along the ray (the city's march through it): altocumulus heaped at its grain, cirrus
// filaments along its wind.
vec4 aloftLayer(int i, vec3 ro, vec3 rd, float surface, float jitter, float cosSun, float phase,
    float phaseMany, float phaseIce, vec3 toSun) {
  vec4 sl = cloudSlabs[i], kind = cloudKinds[i], motion = cloudMotion[i], view = cloudViews[i];
  vec2 span = slab(ro, rd, sl.x, sl.y);
  float t0 = max(span.x, view.x);
  float t1 = min(min(span.y, view.z), surface);
  if (t1 <= t0) return vec4(0.0);
  float base = sl.x, depthM = sl.y - sl.x, sigma = kind.y, grain = kind.w;
  bool fibrous = kind.x > 1.5;
  float shapeT = shapeTile * grain, detailT = detailTile * grain;
  float angle = 0.9 * float(i);
  mat2 turn = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
  float minStep = sl.z, maxStep = max(minStep, (t1 - t0) / 16.0);
  float t = t0 + jitter * clamp(t0 * 0.02, minStep, maxStep);
  int steps = int(sl.w);
  float transmittance = 1.0;
  vec3 sum = vec3(0.0);
  for (int n = 0; n < ALOFT_STEPS; n++) {
    if (n >= steps || t >= t1 || transmittance < 0.02) break;
    float dt = clamp(t * 0.02, minStep, maxStep);
    vec3 p = ro + rd * t;
    float width = t * cloudPixel;
    float c = aloftCover(i, p.xz, width);
    float h = (p.y - base) / depthM;
    if (c <= 0.0) { t += dt * 1.6; continue; }
    vec2 xz = p.xz - motion.xy;
    vec2 r = turn * xz;
    vec3 q = vec3(r.x, p.y - motion.z, r.y);
    float d;
    float lod = log2(max(1.0, max(width, 0.5 * dt) * 64.0 / shapeT));
    if (fibrous) {
      d = c * fibresAt(xz, p.y, motion.w, log2(max(1.0, width * 64.0 / 830.0)))
        * smoothstep(0.0, 0.3, h) * (1.0 - smoothstep(0.6, 1.0, h));
    } else {
      sharpness = 3.5 * clamp(150.0 / dt, 0.4, 1.0);
      d = bodyAt(true, depthM, c, 1.0, h, shapeAt(q, shapeT, lod));
      // The billows, fading out where the steps grow longer than their cells.
      float near = 1.0 - smoothstep(100.0, 180.0, dt / grain);
      if (d > 0.0 && near > 0.0 && d < 0.95) {
        float lodD = log2(max(1.0, width * 64.0 / detailT));
        float billow = textureLod(cloudNoise, (q - vec3(0.0, motion.z, 0.0)) / detailT + vec3(0.0, 0.3, 0.0), lodD).g;
        billow = clamp((billow - 0.29) / 0.4, 0.0, 1.0);
        billow = mix(1.0 - billow, billow, smoothstep(0.05, 0.3, h));
        d = clamp(d - (1.0 - billow) * 0.6 * near * (1.0 - d), 0.0, 1.0);
      }
    }
    d *= smoothstep(view.x, view.y, t) * (1.0 - smoothstep(view.z * 0.7, view.z, t));
    if (d <= 0.001) { t += dt; continue; }
    float above = shadeAbove(i, p, toSun);
    float sun, sky;
    if (fibrous) {
      // Thin ice: the sun's light scattered once, the sky's from all round.
      sun = phaseIce * above;
      sky = 1.0;
    } else {
      // The sun through the patch toward it: 50, 150 and 350 m (times the grain).
      float tau = 0.0;
      for (int m = 0; m < 3; m++) {
        float along = (m == 0 ? 50.0 : m == 1 ? 150.0 : 350.0) * grain;
        float len = (m == 2 ? 300.0 : 100.0) * grain;
        vec3 l = p + toSun * along;
        float hl = (l.y - base) / depthM;
        if (hl > 1.0) break;
        vec2 lr = turn * (l.xz - motion.xy);
        float sk = shapeAt(vec3(lr.x, l.y - motion.z, lr.y), shapeT, lod + 1.0);
        tau += bodyAt(true, depthM, aloftCover(i, l.xz, width), 1.0, hl, sk) * len;
      }
      tau = (tau + d * 20.0) * sigma * 0.33;
      float powder = mix(1.0, 1.0 - exp(-d * 4.0), 0.5 - 0.5 * cosSun);
      sun = (exp(-tau) * phase + 0.5 * exp(-0.2 * tau) * phaseMany) * powder * above;
      float over = max(0.0, columnTop(c, 1.0) - h) * depthM;
      sky = 0.25 + 0.75 * exp(-over / 450.0) + 0.15 * exp(-h * depthM / 80.0);
    }
    // The city's light on the bases at night, falling off with the square of the layer's height.
    sky = mix(sky, 0.025 + 1.2 * exp(-h * depthM / 150.0), cloudGlowShare * cloudReads[i].w);
    float a = 1.0 - exp(-sigma * d * dt);
    sum += transmittance * a * vec3(sun, sky, t / 1000.0);
    transmittance *= 1.0 - a;
    t += dt;
  }
  return vec4(sum, 1.0 - transmittance);
}

void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vRay);
  float surface = surfaceDistance();
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float cosSun = dot(rd, cloudSunDir);
  float phase = 0.7 + 0.5 * 0.51 / pow(1.49 - 1.4 * cosSun, 1.5);
  float phaseMany = 0.8 + 0.2 * 0.91 / pow(1.09 - 0.6 * cosSun, 1.5);
  float phaseIce = 0.6 + 0.4 * 0.36 / pow(1.64 - 1.6 * cosSun, 1.5);
  vec3 toSun = normalize(vec3(cloudSunDir.x, max(cloudSunDir.y, 0.05), cloudSunDir.z));
  float transmittance = 1.0;
  vec3 sum = vec3(0.0);
  // The layers in the order the ray meets them: a ray up meets the lowest first, one down the
  // highest; each its own veil seen from far above.
  bool up = rd.y >= 0.0;
  for (int k = 0; k < LAYERS; k++) {
    if (k >= cloudCount || transmittance < 0.02) break;
    int i = up ? k : cloudCount - 1 - k;
    vec4 got;
    float veil = cloudViews[i].w;
    if (i == 0) {
      float crest;
      got = lowLayer(ro, rd, surface, jitter, cosSun, phase, phaseMany, toSun, crest);
      veil += (1.0 - veil) * 0.75 * smoothstep(0.5, 0.9, crest);
    } else got = aloftLayer(i, ro, rd, surface, jitter, cosSun, phase, phaseMany, phaseIce, toSun);
    veil *= cloudOpacity;
    sum += transmittance * got.rgb * veil;
    transmittance *= 1.0 - got.a * veil;
  }
  float alpha = 1.0 - transmittance;
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(sum, alpha);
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

const vectors = () => Array.from({ length: LAYERS }, () => new Vector4());

/** The tiled view's clouds in `styles` (the drawn style's pass), seen by `camera`. */
export function createTiledClouds(
  renderer: WebGLRenderer,
  camera: PerspectiveCamera,
  styles: StylePass,
) {
  const field = new WebGLRenderTarget(FIELD_TEXELS, FIELD_TEXELS, {
    type: HalfFloatType,
    format: RGBAFormat,
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
    wrapS: RepeatWrapping,
    wrapT: RepeatWrapping,
  });
  let baked = false;
  /** The low layer's reading, shared by the march, the shadows and what falls under it. */
  const cover = {
    cloudField: { value: field.texture },
    cloudDrift: { value: new Vector4() },
    cloudStreet: { value: new Vector2(1, 0) },
    cloudPhase: { value: new Vector4(1, 0, 0, 0) },
    cloudEnvPhase: { value: new Vector4(1, 0, 0, 0) },
    cloudTallPhase: { value: new Vector4(0, 0, 1, 0) },
    // Until the thresholds are set (`ranges`): cover everywhere, for what falls under the layer.
    cloudRange: { value: new Vector4(-10, -9, 0, 1) },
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
  const slabs = vectors(),
    kinds = vectors(),
    motion = vectors(),
    views = vectors(),
    reads = vectors(),
    places = vectors(),
    phases = vectors();
  const march = new ShaderMaterial({
    uniforms: {
      ...cover,
      cloudNoise: { value: null },
      cloudDepth: { value: null },
      cloudTarget: { value: new Vector2(1, 1) },
      cloudProjectionInverse: { value: new Matrix4() },
      cloudInverse: { value: inverse },
      cloudCount: { value: 0 },
      cloudSlabs: { value: slabs },
      cloudKinds: { value: kinds },
      cloudMotion: { value: motion },
      cloudViews: { value: views },
      cloudReads: { value: reads },
      cloudPlaces: { value: places },
      cloudPhases: { value: phases },
      cloudBreak: { value: -1e9 },
      cloudTowers: { value: 0 },
      cloudOpacity: { value: 1 },
      cloudGlowShare: { value: 0 },
      cloudPixel: { value: 0.002 },
      cloudSunDir: { value: new Vector3(0, 1, 0) },
    },
    defines: { STEPS: 56, ALOFT_STEPS: 24, LAYERS },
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

  let layers: TiledCloudLayer[] = [];
  let on = false;
  let weather: Weather | undefined;
  let light: SceneLight | undefined;
  let fogHeight = 600,
    visibility = 10_000;
  const clock = cloudClock();
  let timeS = 0;
  /** TASK-581: the layers' opacity over a weather switch, and the shadows' strength at full. */
  let opacity = 1,
    shadowStrength = 0;
  /** When the march's program was first linked, ms (null: not yet): the clouds fade in from it. */
  let linkedMs: number | null = null;
  /** Whether the clouds may start loading: the field's bake, the march's program (compiled in the
   * background, `passReady`) and the thresholds (some 0.2 s of the main thread). The owner's rule
   * (TASK-744): the clouds load after the geometry, so the view calls `allow` once its first
   * buildings draw and its own tiles are all shown (view3d.ts); they fade in when ready. */
  let mayCompile = false;
  /** Whether the layers' thresholds are set (`ranges`), and the settings they wait for. */
  let ranged = false,
    pendingRanges: VisualSettings | null = null;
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

  /** Whether any ray of the view can meet a layer: none from under them all with the whole view
   * below the horizon, nor from over them all with the whole view above. */
  function slabInView() {
    if (!layers.length) return false;
    const y = camera.position.y;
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
    return layers.some((layer) => {
      if (y >= layer.baseM && y <= layer.baseM + layer.thicknessM) return true;
      return y < layer.baseM ? up > 0 : down < 0;
    });
  }

  /** The march into the half-resolution target, from the frame's depth (style-pass.ts
   * `skyClouds`), or null where the layers are off or out of view. */
  styles.skyClouds = (depth: DepthTexture) => {
    const low = layers[0];
    if (!on || !low || !light || !weather || !baked || !ranged || !slabInView()) return null;
    const u = march.uniforms;
    u.cloudNoise!.value = sharedNoise();
    u.cloudDepth!.value = depth;
    renderer.getDrawingBufferSize(size);
    const width = Math.ceil(size.x / 2),
      height = Math.ceil(size.y / 2);
    if (target.width !== width || target.height !== height) target.setSize(width, height);
    // TASK-735's rule: the march draws once its program is linked (it starts here; the driver links
    // it on its own threads). Drawn unlinked, its link held the main thread for 2 s under ANGLE's
    // Direct3D 11 at the page's first frame. Until then the frame goes without clouds; they fade in
    // over 0.8 s.
    const previousTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    const ready = passReady(renderer, marchScene, camera, march);
    renderer.setRenderTarget(previousTarget);
    if (!ready) return null;
    const now = performance.now();
    linkedMs ??= now;
    u.cloudOpacity!.value = opacity * smoothstep(0, 800, now - linkedMs);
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
    if (low.genus !== 'cumulus') {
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

  /** The layers' thresholds on the field, their slabs and kinds, and the shadows' layer, for the
   * Look's settings `visual` (setWeather). */
  function ranges() {
    const visual = pendingRanges;
    const low = layers[0];
    if (!visual || !weather) return;
    pendingRanges = null;
    const u = march.uniforms;
    if (low) {
      const [tallLo, tallHi] = tallRange();
      layers.forEach((layer, i) => {
        const genus = genera[layer.genus];
        const { range, breakAt } = layerRange(layer, i);
        const fibrous = genus.shape === 2;
        // The city's steps: 40 m in a heaped layer and 30 m in a deck (or an eighth of a thin
        // layer); a sixth of a cirrus layer, which is smooth.
        const minStep = fibrous
          ? layer.thicknessM / 6
          : Math.min(genus.shape === 1 ? 30 : 40, layer.thicknessM / 8);
        slabs[i]!.set(layer.baseM, layer.baseM + layer.thicknessM, minStep, genus.steps);
        const ambient = 1 + 0.1125 * genus.sigma * layer.thicknessM * 0.66 * 0.75;
        kinds[i]!.set(genus.shape, genus.sigma, ambient, genus.grain);
        if (i === 0) {
          cover.cloudRange.value.set(...range, tallLo, tallHi);
          u.cloudBreak!.value = breakAt;
        } else {
          places[i]!.z = range[0];
          places[i]!.w = range[1];
          // The city's light on a base falls off with the square of its height over the low
          // layer's.
          reads[i]!.w = (low.baseM / layer.baseM) ** 2;
        }
      });
      u.cloudTowers!.value = low.towers;
      const deckGain = deckBreakGain(low, weather!);
      const deck = low.genus !== 'cumulus';
      shade.cloudShadeLayer.value.set(
        low.baseM,
        low.baseM + low.thicknessM,
        deck ? 1 / deckGain : SHADE_TRANSMIT,
        deck ? deckGain : shadeGain(low, visual.weather),
      );
      shade.cloudShadeDeck.value.set(deck ? 1 : 0, u.cloudBreak!.value as number, low.towers, 0);
      move();
    }
    ranged = true;
  }

  /** The layers' readings of the field at the clock's time: their drift, their life. */
  function move() {
    if (!weather) return;
    layers.forEach((layer, i) => {
      const read = fieldRead(weather!, layer, i, timeS);
      motion[i]!.set(...read.drift, genera[layer.genus].riseMs * timeS, read.heading);
      if (i === 0) {
        const env = read.envelope!;
        cover.cloudDrift.value.set(...read.drift, ...env.drift);
        cover.cloudStreet.value.set(...env.along);
        cover.cloudPhase.value.set(...read.weights);
        cover.cloudEnvPhase.value.set(...env.weights);
        cover.cloudTallPhase.value.set(...env.tall);
      } else {
        phases[i]!.set(...read.weights);
        reads[i]!.set(read.scale, read.turn[0], read.turn[1], reads[i]!.w);
        places[i]!.x = read.offset[0];
        places[i]!.y = read.offset[1];
      }
    });
  }

  return {
    /** The viewer's weather, its light and the Look's cloud layers (look.ts). */
    setWeather(visual: VisualSettings, next: Weather, lit: SceneLight) {
      weather = next;
      light = lit;
      layers = tiledLayers(visual.weather, next);
      const low = layers[0];
      on = visual.clouds && !!low;
      fogHeight = visual.fogHeight;
      visibility = next.visibilityM * visual.fogDistance;
      march.uniforms.cloudCount!.value = layers.length;
      // The thresholds need the field's quantiles (some 0.2 s of the main thread the first time):
      // not before the page's first frame (`ranges`).
      ranged = false;
      pendingRanges = visual;
      if (mayCompile) ranges();
      (march.uniforms.cloudSunDir!.value as Vector3).set(...lit.sun).normalize();
      const [sx, sy, sz] = lit.sun;
      const length = Math.hypot(sx, sy, sz) || 1;
      const up = sy / length;
      // A cumulus' shadow, or a deck's breaks in the sun; an unbroken deck leaves no sun.
      shadowStrength =
        on && (low!.genus === 'cumulus' || low!.breaks > 0) ? smoothstep(0.03, 0.15, up) : 0;
      shade.cloudShadeSun.value.set(
        sx / length,
        Math.max(0.08, up),
        sz / length,
        ranged ? shadowStrength * opacity : 0,
      );
    },
    /** The view's geometry is in: the clouds may load (`mayCompile`). */
    allow() {
      mayCompile = true;
    },
    /** TASK-581: the layers' opacity, 0 to 1 (a weather switch fades them out and in). */
    set opacity(value: number) {
      opacity = value;
    },
    /** The traffic's simulated time, s, each frame: the wind carries the layers with it, and their
     * cells grow and decay. */
    time(simS: number) {
      timeS = clock(simS, performance.now());
    },
    /** Before drawing: the camera's target and its distance to it. */
    frame(_target: Vector3, distance: number) {
      if (!on || !layers.length || !weather) return;
      if (mayCompile && !ranged) ranges();
      if (!baked && mayCompile) bakeField();
      move();
      shade.cloudShadeSun.value.w = ranged ? shadowStrength * opacity : 0;
      const y = camera.position.y;
      layers.forEach((layer, i) => {
        const { clear, veil } = viewClearing(distance, y, layer);
        // The march stops where the frame's fog leaves 1% of the clouds' contrast (the fog's mean
        // density up to the layer, its scale height `fogHeight` over the ground), or at 200 km, or
        // three times the distance to the subject from farther out (the region seen from 150 km).
        const h = Math.min(Math.max(y, layer.baseM), layer.baseM + layer.thicknessM);
        const a = Math.max(0, y) / fogHeight,
          b = h / fogHeight;
        const mean =
          Math.abs(b - a) < 1e-3 ? Math.exp(-a) : (Math.exp(-a) - Math.exp(-b)) / (b - a);
        const maxT = Math.min(
          Math.max(200_000, 3 * distance),
          distance + (1.085 * visibility) / Math.max(mean, 1e-3),
        );
        views[i]!.set(0.75 * clear, clear, maxT, veil);
      });
    },
    /** The cloud field for what falls under it (TASK-582: the weather's rain and snow): its texture
     * and uniforms, the GLSL that reads them (`cloudCoverAt(xz, lod)`: the low layer, 0 clear to 1
     * the thickest), the low layer, and its wind, m/s. */
    get field() {
      const low = layers[0] ?? null;
      return {
        uniforms: cover,
        glsl: coverGlsl,
        layer: on ? low : null,
        wind: weather && low ? windOf(weather, low) : ([0, 0] as [number, number]),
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
