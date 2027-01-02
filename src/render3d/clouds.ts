import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  Data3DTexture,
  Group,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  OneMinusSrcAlphaFactor,
  OneFactor,
  RepeatWrapping,
  RGFormat,
  Scene,
  ShaderMaterial,
  SrcAlphaFactor,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  ZeroFactor,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import { hexToLinear, mix32, type DrawnMapStyle, type SceneLight } from '../render/lighting';
import { fairWeather, skyUniforms, type CloudLayer, type Weather } from './effects';
import { cloudFieldGlsl, fieldLevels, fieldQuantile } from './cloud-field';
import { looks } from './style-looks';
import { cloudLayers, cloudyLayer, diffuseFraction, weatherBalance, windAt } from './weather';

// TASK-511's cloud layers, drawn as volumes (docs/findings/2026-12-10-clouds).
// - Each layer lies at its genus's height (weather.ts), whatever the camera's: the camera can look
//   up at it, climb into it and look down on it over the city. A weather has a low layer and up to
//   two aloft; the march goes through them in the order the ray meets them (up: lowest first,
//   down: highest first), and each layer shades the ones below it from the sun.
// - Two passes, each a triangle over the whole screen. The march follows each pixel's ray through
//   the layer's slab at half the screen's width and height, without the scene's depth, into a
//   target of four numbers a pixel: the sunlight and the skylight the cloud sends toward the eye,
//   the share of it the haze leaves, and the cloud's opacity. The composite draws into the scene at
//   the depth where the ray enters the slab, so buildings in front of the layer hide it and the
//   layer hides what lies beyond it, and turns those numbers into the style's colors. A quarter of
//   the pixels pays for the light march.
// - A camera in the layer clears the cloud round it: the density fades out within a few hundred
//   meters of the camera, so the view is not a wall of white, and it does so at every height, so
//   nothing pops as the camera crosses the base or the top.
// - Where the clouds stand: a weather map round the camera (cloud-field.ts's procedural noise,
//   which does not repeat), made again as the time or the camera moves, with each layer's
//   coverage, thresholded at its (1 − cover) quantile so the share of sky covered is the layer's
//   oktas, and the low layer's tallness. Cumulus: the noise survives where the coverage is deep,
//   up to the column's top, which the tallness sets (most low, some towering through the layer),
//   so each cloud is a dome or a tower on a flat base; Worley noise (round cells, inverted, at
//   two scales near the camera) erodes the edges into billows, the cauliflower of a cumulus.
//   Altocumulus: the same, thin, its patches broken into cloudlets. Stratocumulus and
//   nimbostratus fill the layer, their bases lumpy and their depth thinner over the field's
//   troughs (the lighter breaks of a deck). Cirrus: filaments along the wind aloft, optically
//   thin. The shape noise is a tiled texture read twice, turned and at tiles that do not divide.
// - Light, per sample: the sun through the cloud toward it (three samples of the field along the
//   sun, four in cumulus, Beer-Lambert, plus a weaker, longer octave for light scattered many
//   times, as Wrenninge's octaves), with a forward Henyey-Greenstein lobe (the silver lining) and, seen away from the
//   sun, darker thin edges (the "powder" of Schneider's Nubis); the sky's light falling off with
//   the cloud above (tops bright, bases gray; a deck's base by its depth above, through the
//   two-stream diffuse transmittance 1 / (1 + 0.75 (1 − g) τ)); and, in the model city at night,
//   the city's light on the bases.
// - Motion: each layer drifts with the wind at its height (`windAt`: stronger and veered aloft, so
//   the layers slide past one another), its weather field changes over the genus's lifetime, so
//   cells grow, build and decay where they stand, and a heaped cloud's noise rises through it with
//   its updraft, so the turrets boil.
// - Far clouds take the distance haze (Koschmieder, as effects.ts), thinning upward with a scale
//   height of 1,200 m (a city's mixed layer), so a deck's lumps still read near the horizon; they
//   stop where it leaves 1% of their contrast; with the haze off, at 30 km.

const size = 64;
/** The most layers a weather has: the weather map has a channel for each, and one for the low
 * layer's tallness. */
const maxLayers = 3;
/** The weather map's texels a side. */
const weatherSize = 512;
/** The distance, m, the weather map gives half its width to (its texels 78 m near the camera, 160
 * m at 20 km, 630 m at 60 km). */
const weatherReach = 20_000;

/** Two tileable noises in a 64³ texture, 0 to 1: value noise (red) and inverted Worley noise
 * (green), each three octaves with periods of 4, 8 and 16 cells over the tile. */
export function noiseTexture() {
  const octaves = [4, 8, 16].map((period, i) => ({ period, weight: 0.5 ** i, seed: i + 1 }));
  const total = octaves.reduce((sum, o) => sum + o.weight, 0);
  const random = (i: number, seed: number) => mix32(i * 2654435761 + seed * 0x9e3779b9) / 2 ** 32;
  const fade = (t: number) => t * t * (3 - 2 * t);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const value = new Float32Array(size ** 3),
    worley = new Float32Array(size ** 3);
  for (const { period, weight, seed } of octaves) {
    const cell = size / period;
    const lattice = Float32Array.from({ length: period ** 3 }, (_, i) => random(i, seed));
    // One feature point a cell, at a random place in it.
    const points = Float32Array.from({ length: period ** 3 * 3 }, (_, i) => random(i, seed + 7));
    const wrap = (i: number) => (i + period) % period;
    const index = (x: number, y: number, z: number) =>
      wrap(x) + wrap(y) * period + wrap(z) * period ** 2;
    const at = Float64Array.from({ length: cell }, (_, i) => (i + 0.5) / cell);
    const ease = at.map(fade);
    const near = new Float64Array(27 * 3);
    // The default look makes this texture before its first picture, so it goes cell by cell: the
    // texels of a cell share its eight lattice values and the feature points of the 27 cells round
    // it. A function of its own, which the browser compiles after the first few cells (together a
    // quarter of the time of one loop over the texels).
    const fill = (x0: number, y0: number, z0: number) => {
      const corner = (i: number, j: number, k: number) => lattice[index(x0 + i, y0 + j, z0 + k)]!;
      const c000 = corner(0, 0, 0),
        c100 = corner(1, 0, 0),
        c010 = corner(0, 1, 0),
        c110 = corner(1, 1, 0),
        c001 = corner(0, 0, 1),
        c101 = corner(1, 0, 1),
        c011 = corner(0, 1, 1),
        c111 = corner(1, 1, 1);
      let n = 0;
      for (let k = -1; k <= 1; k++)
        for (let j = -1; j <= 1; j++)
          for (let i = -1; i <= 1; i++) {
            const c = index(x0 + i, y0 + j, z0 + k) * 3;
            near[n++] = i + points[c]!;
            near[n++] = j + points[c + 1]!;
            near[n++] = k + points[c + 2]!;
          }
      for (let z = 0; z < cell; z++)
        for (let y = 0; y < cell; y++) {
          const row = x0 * cell + (y0 * cell + y) * size + (z0 * cell + z) * size * size;
          for (let x = 0; x < cell; x++) {
            const tx = ease[x]!,
              ty = ease[y]!;
            const low = lerp(lerp(c000, c100, tx), lerp(c010, c110, tx), ty),
              high = lerp(lerp(c001, c101, tx), lerp(c011, c111, tx), ty);
            value[row + x]! += weight * lerp(low, high, ease[z]!);
            let nearest = 9;
            for (let p = 0; p < near.length; p += 3) {
              const dx = near[p]! - at[x]!,
                dy = near[p + 1]! - at[y]!,
                dz = near[p + 2]! - at[z]!;
              nearest = Math.min(nearest, dx * dx + dy * dy + dz * dz);
            }
            worley[row + x]! += weight * Math.max(0, 1 - Math.sqrt(nearest));
          }
        }
    };
    for (let z = 0; z < period; z++)
      for (let y = 0; y < period; y++) for (let x = 0; x < period; x++) fill(x, y, z);
  }
  const data = new Uint8Array(size ** 3 * 2);
  for (let i = 0; i < size ** 3; i++) {
    data[i * 2] = Math.round((value[i]! / total) * 255);
    data[i * 2 + 1] = Math.round((worley[i]! / total) * 255);
  }
  const texture = new Data3DTexture(data, size, size, size);
  texture.format = RGFormat;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}
let noise: ReturnType<typeof noiseTexture> | undefined;
/** `noiseTexture`, made once and shared by the clouds and the plumes (plumes.ts). */
export const sharedNoise = () => (noise ??= noiseTexture());

/** How each genus is drawn:
 * - `shape`: 0 heaped (domes and towers on flat bases), 1 a deck, 2 fibrous;
 * - `sigma`: the extinction at full density, per m: a cumulus core is opaque within some 100 m;
 *   cirrus, ice, has an optical depth of about 1 through a kilometre;
 * - `cell` and `octaves`: the weather field's cell, m, and its octaves (cloud-field.ts): cumulus
 *   some 1 to 2 km across, altocumulus patches a little larger (the shape noise breaks them into
 *   cloudlets), decks' thicker and thinner stretches, cirrus patches several kilometres;
 * - `grain`: the shape's and the billows' tiles over the cumulus's: 0.3 makes altocumulus
 *   cloudlets some 60 to 250 m across;
 * - `lifeS`: the time over which the field renews itself: a fair-weather cumulus lives some 10 to
 *   30 minutes, altocumulus cloudlets a little longer, decks and cirrus hours;
 * - `riseMs`: the updraft carrying the noise up through the cloud;
 * - `steps`: the march's most steps through the layer. */
export const genera: Record<
  CloudLayer['genus'],
  {
    shape: number;
    sigma: number;
    cell: number;
    octaves: number;
    grain: number;
    lifeS: number;
    riseMs: number;
    steps: number;
  }
> = {
  cumulus: {
    shape: 0,
    sigma: 0.035,
    cell: 2_600,
    octaves: 4,
    grain: 1,
    lifeS: 1_200,
    riseMs: 1.5,
    steps: 64,
  },
  altocumulus: {
    shape: 0,
    sigma: 0.035,
    cell: 3_000,
    octaves: 3,
    grain: 0.3,
    lifeS: 1_800,
    riseMs: 0.3,
    steps: 24,
  },
  stratocumulus: {
    shape: 1,
    sigma: 0.035,
    cell: 3_000,
    octaves: 4,
    grain: 1,
    lifeS: 3_600,
    riseMs: 0.3,
    steps: 48,
  },
  nimbostratus: {
    shape: 1,
    sigma: 0.035,
    cell: 3_000,
    octaves: 4,
    grain: 1,
    lifeS: 3_600,
    riseMs: 0.3,
    steps: 48,
  },
  cirrus: {
    shape: 2,
    sigma: 0.0015,
    cell: 6_000,
    octaves: 3,
    grain: 1,
    lifeS: 3_600,
    riseMs: 0,
    steps: 12,
  },
};

/** The low layer's tallness field, renewed with the layer's own: cells some 4 to 8 km across,
 * wider than a cloud, so the clouds of a stretch share their height (a field of humilis here, a
 * cluster of congestus there) and a tower's top is level, not a hill. */
export const tallness = { cell: 8_000, octaves: 3, seed: 91 };
/** Layer `index`'s seed for its weather field, so no two layers share one. */
export const fieldSeed = (index: number) => 1 + 10 * index;

/** The weather field's range for a layer, the values mapped to no cloud and the thickest: heaped
 * and fibrous layers from the (1 − cover) quantile, so the layer covers its oktas; a deck over the
 * field's middle 80%, thin over the troughs and thick over the crests. */
export function coverageRange(layer: CloudLayer, index: number): [number, number] {
  const { shape, octaves } = genera[layer.genus];
  const levels = fieldLevels(fieldSeed(index), octaves);
  const q = (p: number) => fieldQuantile(levels, p);
  return shape === 1 ? [q(0.1), q(0.9)] : [q(1 - layer.cover), q(0.995)];
}

/** The tallness field's range: the lower 45% of the low layer's cells stay at the least height
 * (humilis), the rest rise to their tallest at the 97% quantile (congestus); the march takes the
 * 1.5th power, so few grow tall. */
export function tallnessRange(): [number, number] {
  const levels = fieldLevels(tallness.seed, tallness.octaves);
  return [fieldQuantile(levels, 0.45), fieldQuantile(levels, 0.97)];
}

/** A heaped column's top, as a share of its layer, from the coverage c and the tallness T (0 to
 * 1): a fifth of the layer for the lowest, the whole layer for the tallest, falling only near the
 * cell's edge, so a tower stands on a broad foot with steep sides. */
export const columnTop = (c: number, T: number) => {
  const edge = Math.min(Math.max(c / 0.2, 0), 1);
  return (0.18 + 0.82 * T) * edge * edge * (3 - 2 * edge);
};

/** One triangle over the whole screen, in clip space. */
function screenTriangle() {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  );
  return geometry;
}

const vertexShader = `
uniform mat4 cloudInverse;
varying vec3 vRay;
void main() {
  // Each pixel's ray, from the camera to the far plane: with a perspective camera the far point is
  // linear across the screen, so the triangle interpolates it exactly.
  vec4 far = cloudInverse * vec4(position.xy, 1.0, 1.0);
  vRay = far.xyz / far.w - cameraPosition;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`;

// Each layer's slab: its base and top, m, its march's shortest step and most steps. Where the ray
// enters and leaves a slab, m along it (t1 <= t0: it misses).
const slabGlsl = `
uniform int cloudCount;
uniform vec4 cloudSlabs[LAYERS];
vec2 slab(vec3 ro, vec3 rd, float base, float top) {
  float ry = abs(rd.y) < 1e-6 ? 1e-6 : rd.y;
  float ta = (base - ro.y) / ry, tb = (top - ro.y) / ry;
  return vec2(max(min(ta, tb), 0.0), max(ta, tb));
}`;

// The weather map: the plane round the camera mapped onto a disc, d / (|d| + WEATHER_REACH), so a
// texel is fine near the camera and coarser with distance, as a pixel's footprint grows. Its
// channels: each layer's coverage (red, green, blue: layers 0 to 2, 0 to 1) and the low layer's
// tallness (alpha).
const weatherGlsl = `
uniform sampler2D cloudWeather;
uniform vec2 weatherCentre;
vec4 weatherAt(vec2 xz) {
  vec2 d = xz - weatherCentre;
  return textureLod(cloudWeather, d / (length(d) + WEATHER_REACH) * 0.5 + 0.5, 0.0);
}`;

const weatherVertex = `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const weatherShader = `
uniform vec2 weatherCentre;
uniform int cloudCount;
// Per channel: the layer's drift, m (x, z), its field's cell, m, and the time in its lifetimes.
uniform vec4 weatherMotion[4];
// Per channel: the field's values mapped to 0 and 1, its octaves and its seed.
uniform vec4 weatherRange[4];
varying vec2 vUv;
${cloudFieldGlsl}
void main() {
  vec2 q = vUv * 2.0 - 1.0;
  float r = min(length(q), 0.999);
  vec2 xz = weatherCentre + q * WEATHER_REACH / (1.0 - r);
  vec4 weather = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    if (i < 3 && i >= cloudCount) continue;
    vec4 m = weatherMotion[i], g = weatherRange[i];
    float v = cloudField((xz - m.xy) / m.z, m.w, uint(g.w), int(g.z));
    weather[i] = clamp((v - g.x) / (g.y - g.x), 0.0, 1.0);
  }
  weather.a = pow(weather.a, 1.5);
  gl_FragColor = weather;
}`;

const marchShader = `
precision highp sampler3D;
uniform sampler3D cloudNoise;
// Per layer: the shape (0 heaped, 1 a deck, 2 fibrous), the extinction at full density, per m, a
// deck's skylight over its mean, the shape's grain.
uniform vec4 cloudKinds[LAYERS];
// Per layer: the wind's drift, m, the updraft's rise, m, and the wind's heading, radians from +x
// toward +z.
uniform vec4 cloudMotion[LAYERS];
// Per layer: the clearing round the camera (from, to), m, the farthest the march goes, m, and the
// share of the city's light its base takes at night.
uniform vec4 cloudViews[LAYERS];
uniform float cloudThin, cloudGlowShare;
uniform float cloudPixel, hazeStart, hazeVisibility;
uniform vec3 cloudSunDir;
varying vec3 vRay;
${slabGlsl}
${weatherGlsl}
// The noises' tiles for a grain of 1, m: the shape's cells some 200 to 800 m across, the billows'
// 110 to 450 m, and a finer billow, 40 to 170 m, near the camera.
const float shapeTile = 3200.0, detailTile = 1800.0, fineTile = 670.0;
// The second reading of the shape: turned and 1.41 times finer, so the two tiles never line up.
const mat2 shapeTurn = mat2(0.825, 0.565, -0.565, 0.825);

// The haze's mean density along a path between the heights a and b, over its density at the
// ground: the air's haze thins upward with a scale height of HAZE_HEIGHT.
float hazeDensity(float a, float b) {
  a = max(a, 0.0) / HAZE_HEIGHT; b = max(b, 0.0) / HAZE_HEIGHT;
  return abs(b - a) < 1e-3 ? exp(-a) : (exp(-a) - exp(-b)) / (b - a);
}
// The shape noise at q, 0 to 1 (0.5 its mean): two readings of the tiled noise at tiles that do
// not divide, each a mix of value and Worley noise, their sum's middle 90% stretched to 0 to 1.
float shapeAt(vec3 q, float tile, float lod) {
  vec2 a = textureLod(cloudNoise, q / tile, lod).rg;
  vec3 r = vec3(shapeTurn * q.xz, q.y).xzy * 1.41 / tile + vec3(0.37, 0.11, 0.73);
  vec2 b = textureLod(cloudNoise, r, lod).rg;
  float m = 0.5 * (mix(a.r, a.g, 0.6) + mix(b.r, b.g, 0.6));
  return clamp((m - 0.348) / 0.284, 0.0, 1.0);
}
// A heaped column's top, as a share of its layer (clouds.ts columnTop).
float columnTop(float c, float T) {
  return (0.18 + 0.82 * T) * smoothstep(0.0, 0.2, c);
}
// How thick a deck is, 0 to 1: the field's cells, and the lumps within them.
float deckAt(float c, float s) { return mix(c, s, 0.6); }
// A deck's top, as a share of its layer: it falls over the field's troughs by up to half its
// depth, and the tallness raises turrets over the rest.
float deckTop(float k, float T) { return (1.0 - 0.5 * (1.0 - k)) * (0.75 + 0.25 * T); }
// How sharply a heaped cloud's density rises from its surface: soft where the steps are long, as
// down a tower's side seen from above, so the steps cannot cut its surface into terraces.
float sharpness = 3.5;
// A heaped layer's or a deck's density before the billows, from the coverage c, the tallness T,
// the height h (0 base, 1 top) and the shape noise s, in a layer depth m deep.
float bodyAt(bool heaped, float depth, float c, float T, float h, float s) {
  if (heaped) {
    // A flat base, firm over its lowest 60 m; above it the noise survives where c times the
    // height's allowance passes it. The allowance holds through most of the column and rounds off
    // over its top third: a low cloud is a dome on a flat base, a tall one a tower with steep sides
    // and a rounded head, which the noise breaks into turrets.
    float y = h / max(columnTop(c, T), 1e-3);
    if (y >= 1.0) return 0.0;
    float allow = smoothstep(0.0, 60.0, h * depth) * (1.0 - y * y * y);
    return clamp((c * allow * 1.35 - (1.0 - s) * 0.55) * sharpness, 0.0, 1.0);
  }
  // A deck: its base rises up to 120 m over the shape's troughs. Its density ramps up over 60 m
  // from the base, a firm underside, and over a third of its depth (80 to 300 m) from the top,
  // which the billows break into lumps.
  float y = h * depth;
  float base = 120.0 * (1.0 - s);
  float top = depth * deckTop(deckAt(c, s), T);
  float ramp = min((y - base) / 60.0, (top - y) / clamp(0.3 * depth, 80.0, 300.0));
  return clamp(ramp, 0.0, 1.0) * (0.5 + 0.5 * deckAt(c, s));
}
// Cirrus filaments: the noise stretched some ten times along the wind's heading, so the streaks
// lie along the shear, as fallstreaks do. Two readings whose tiles across the wind (2.3 km and
// 830 m) do not divide, so the filaments do not repeat as a comb; lod is the mip level for the
// finer one.
float fibresAt(vec2 xz, float y, float heading, float lod) {
  vec2 a = vec2(cos(heading), sin(heading));
  float along = dot(xz, a), across = a.x * xz.y - a.y * xz.x;
  float broad = textureLod(cloudNoise, vec3(along / 21000.0, y / 2400.0, across / 2300.0), lod - 1.5).r;
  float fine = textureLod(cloudNoise, vec3(along / 7900.0 + 0.37, y / 1700.0, across / 830.0), lod).g;
  return smoothstep(0.38, 0.6, broad) * smoothstep(0.25, 0.65, fine);
}
// The share of the sun's light the layers above layer i leave at p: each one's coverage where the
// sun's ray crosses its middle, through its depth at a third of its extinction (the light scattered
// many times goes further, as in the march toward the sun below).
float shadeAbove(int i, vec3 p, vec3 toSun) {
  float tau = 0.0;
  for (int j = 1; j < LAYERS; j++) {
    if (j <= i) continue;
    if (j >= cloudCount) break;
    vec4 sl = cloudSlabs[j], kind = cloudKinds[j];
    vec3 q = p + toSun * ((0.5 * (sl.x + sl.y) - p.y) / toSun.y);
    float c = weatherAt(q.xz)[j];
    // A deck's mean density, or a heaped or fibrous layer's where it covers.
    float mean = kind.x > 0.5 && kind.x < 1.5 ? 0.5 + 0.5 * c : 0.5 * c;
    tau += kind.y * (sl.y - sl.x) * mean;
  }
  return exp(-0.33 * tau);
}

void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vRay);
  // Interleaved gradient noise (Jimenez 2014): each pixel starts at its own fraction of a step, so
  // the steps do not band.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float cosSun = dot(rd, cloudSunDir);
  // Henyey-Greenstein, g = 0.7, over a flat part: the silver lining toward the sun; the light
  // scattered many times, flatter; ice crystals' narrower forward peak (g = 0.8).
  float phase = 0.7 + 0.5 * 0.51 / pow(1.49 - 1.4 * cosSun, 1.5);
  float phaseMany = 0.8 + 0.2 * 0.91 / pow(1.09 - 0.6 * cosSun, 1.5);
  float phaseIce = 0.6 + 0.4 * 0.36 / pow(1.64 - 1.6 * cosSun, 1.5);
  vec3 toSun = normalize(vec3(cloudSunDir.x, max(cloudSunDir.y, 0.05), cloudSunDir.z));
  float transmittance = 1.0;
  vec3 sum = vec3(0.0);
  // The layers in the order the ray meets them: a ray up meets the lowest first, one down the
  // highest; those on the camera's other side it misses.
  bool up = rd.y >= 0.0;
  for (int k = 0; k < LAYERS; k++) {
    if (k >= cloudCount || transmittance < 0.02) break;
    int i = up ? k : cloudCount - 1 - k;
    vec4 sl = cloudSlabs[i], kind = cloudKinds[i], motion = cloudMotion[i], view = cloudViews[i];
    vec2 span = slab(ro, rd, sl.x, sl.y);
    // The cloud round the camera is cleared, so the march starts past it.
    float t0 = max(span.x, view.x);
    float t1 = min(span.y, view.z);
    if (t1 <= t0) continue;
    float base = sl.x, depthM = sl.y - sl.x, sigma = kind.y, grain = kind.w;
    bool heaped = kind.x < 0.5, deck = kind.x > 0.5 && kind.x < 1.5, fibrous = kind.x > 1.5;
    float shapeT = shapeTile * grain, detailT = detailTile * grain, fineT = fineTile * grain;
    float angle = 0.9 * float(i);
    mat2 turn = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
    // Steps grow with the distance, as a pixel's footprint does (fine near, coarse far), but take
    // at least 16 through the slab, which a camera above the layer looks straight through (32
    // through a heaped layer, whose towers fill it).
    float minStep = sl.z;
    float maxStep = max(minStep, (t1 - t0) / (heaped ? 32.0 : 16.0));
    float t = t0 + jitter * clamp(t0 * 0.02, minStep, maxStep);
    int steps = int(sl.w);
    for (int n = 0; n < MAX_STEPS; n++) {
      if (n >= steps || t >= t1 || transmittance < 0.02) break;
      float dt = clamp(t * 0.02, minStep, maxStep);
      sharpness = 3.5 * clamp(150.0 / dt, 0.4, 1.0);
      vec3 p = ro + rd * t;
      vec4 w = weatherAt(p.xz);
      float c = w[i];
      // Only the low layer has a tallness field; the layers aloft are thin.
      float T = i == 0 ? w.a : 1.0;
      float h = (p.y - base) / depthM;
      if (!deck && (c <= 0.0 || (heaped && h >= columnTop(c, T)))) {
        // Clear air between the clouds or over a column's top: a longer step.
        t += dt * 1.6;
        continue;
      }
      vec2 xz = p.xz - motion.xy;
      float width = t * cloudPixel;
      // The noise rises through a heaped cloud with its updraft, so the turrets boil. Each layer
      // reads it turned by its own angle, so the layers' tiles do not line up.
      vec2 r = turn * xz;
      vec3 q = vec3(r.x, p.y - motion.z, r.y);
      float d, s = 0.5, lod;
      if (fibrous) {
        lod = log2(max(1.0, width * 64.0 / 830.0));
        d = c * fibresAt(xz, p.y, motion.w, lod)
          * smoothstep(0.0, 0.3, h) * (1.0 - smoothstep(0.6, 1.0, h));
      } else {
        // Where the steps grow longer than the noise's cells (far along a layer of cloudlets, or
        // down the side of a tower) the samples would band: the noise is read as coarse as a
        // third of a step there (half in cloudlets), so it blurs instead.
        lod = log2(max(1.0, max(width, (grain < 1.0 ? 0.5 : 0.33) * dt) * 64.0 / shapeT));
        s = shapeAt(q, shapeT, lod);
        d = bodyAt(heaped, depthM, c, T, h, s);
        if (d <= 0.0) { t += dt; continue; }
        // The billows: inverted Worley cells eat the edges, the thin parts most, at two scales
        // near the camera (the cauliflower within the cauliflower); with steps longer than their
        // cells they would shimmer, so they fade out (the coarse 5 to 9 km away along a cumulus
        // layer, the fine within 2 to 3 km). They rise twice as fast as the body, so the edges
        // churn.
        float near = 1.0 - smoothstep(100.0, 180.0, dt / grain);
        if (near > 0.0 && d < 0.95) {
          float lodD = log2(max(1.0, width * 64.0 / detailT));
          vec3 qb = q - vec3(0.0, motion.z, 0.0);
          float billow = textureLod(cloudNoise, qb / detailT + vec3(0.0, 0.3, 0.0), lodD).g;
          float fine = 1.0 - smoothstep(40.0, 60.0, dt / grain);
          if (fine > 0.0) {
            float lodF = log2(max(1.0, width * 64.0 / fineT));
            float f = textureLod(cloudNoise, vec3(shapeTurn * qb.xz, qb.y).xzy / fineT + 0.5, lodF).g;
            billow = mix(billow, 0.6 * billow + 0.4 * f, fine);
          }
          billow = clamp((billow - 0.29) / 0.4, 0.0, 1.0);
          // Billowy above, wispy at the base.
          billow = mix(1.0 - billow, billow, smoothstep(0.05, 0.3, h));
          d = clamp(d - (1.0 - billow) * 0.6 * near * (1.0 - d), 0.0, 1.0);
        }
      }
      d *= smoothstep(view.x, view.y, t) * (1.0 - smoothstep(view.z * 0.7, view.z, t));
      float x = hazeVisibility > 0.0
        ? max(0.0, t - hazeStart) / hazeVisibility * hazeDensity(ro.y, p.y) : 0.0;
      // Over a drawn style's own sky the farthest clouds also thin out, so they meet it without
      // an edge.
      d *= 1.0 - cloudThin * smoothstep(0.45, 1.085, x);
      if (d <= 0.001) { t += dt; continue; }
      float above = shadeAbove(i, p, toSun);
      float sun, sky;
      if (fibrous) {
        // Thin ice: the sun's light scattered once, the sky's from all round.
        sun = phaseIce * above;
        sky = 1.0;
      } else {
        // The sun through the cloud toward it: samples of the field and its lumps (no billows),
        // 50, 150 and 350 m along the sun (scaled by the grain), and in a heaped layer also 800
        // m, so a tower shades the cloud beside and below it and the turrets one another.
        float tau = 0.0;
        // Deeper than 400 m in a deck the samples fall in the cloud's body: its density, without
        // the fetches (a camera in a deck marches through it everywhere).
        float underTop = deck ? (deckTop(deckAt(c, s), T) - h) * depthM : 0.0;
        if (underTop > 400.0) tau = 500.0 * (0.5 + 0.5 * deckAt(c, s));
        else for (int m = 0; m < 4; m++) {
          if (m == 3 && !heaped) break;
          float along = (m == 0 ? 50.0 : m == 1 ? 150.0 : m == 2 ? 350.0 : 800.0) * grain;
          float len = (m == 2 ? 300.0 : m == 3 ? 500.0 : 100.0) * grain;
          vec3 l = p + toSun * along;
          float hl = (l.y - base) / depthM;
          if (hl > 1.0) break;
          vec4 wl = weatherAt(l.xz);
          vec2 lxz = l.xz - motion.xy, lr = turn * lxz;
          float sk = shapeAt(vec3(lr.x, l.y - motion.z, lr.y), shapeT, lod + 1.0);
          tau += bodyAt(heaped, depthM, wl[i], i == 0 ? wl.a : 1.0, hl, sk) * len;
        }
        // Light scattered many times goes much further than the extinction alone allows: the
        // march toward the sun takes a third of it.
        tau = (tau + d * 20.0) * sigma * 0.33;
        // Seen away from the sun, thin edges are darker than the body (powder): little of the
        // light has scattered toward the eye there yet.
        float powder = mix(1.0, 1.0 - exp(-d * 4.0), 0.5 - 0.5 * cosSun);
        sun = (exp(-tau) * phase + 0.5 * exp(-0.2 * tau) * phaseMany) * powder * above;
        // The sky's light from above, as much as the cloud above leaves: under a tall column
        // little, so a tower's base is dark.
        if (heaped) {
          float over = max(0.0, columnTop(c, T) - h) * depthM;
          sky = 0.25 + 0.75 * exp(-over / 450.0) + 0.15 * exp(-h * depthM / 80.0);
        } else {
          float k = deckAt(c, s);
          float over = max(0.0, deckTop(k, T) - h) * depthM * (0.5 + 0.5 * k);
          // Squared and a half for contrast where the base is seen from below. Toward the top the
          // light is the sun's, scattered (above), and the sky's is the clear sky's over the deck:
          // about half the overcast's below it.
          sky = pow(min(kind.z / (1.0 + 0.1125 * sigma * over), 1.3), 2.5);
          float belowTop = (deckTop(k, T) - h) * depthM;
          sky = mix(sky, 0.5, 1.0 - smoothstep(0.0, 300.0, belowTop));
        }
      }
      // The city's light on the bases at night: the share of the ambient it is.
      sky = mix(sky, 0.25 + exp(-h * depthM / 150.0), cloudGlowShare * view.w);
      float a = 1.0 - exp(-sigma * d * dt);
      float clear = hazeVisibility > 0.0 ? exp(-3.912 * x * x) : 1.0;
      sum += transmittance * a * vec3(sun, sky, clear);
      transmittance *= 1.0 - a;
      t += dt;
    }
  }
  float alpha = 1.0 - transmittance;
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(sum, alpha);
}`;

const compositeShader = `
uniform sampler2D cloudFrame;
uniform vec2 cloudFrameSize;
uniform vec3 skyHorizon, styleZenith, cloudSun, cloudSky, cloudInk;
uniform float cloudToon, cloudLine, cloudDrawn, styleCieSky;
uniform mat4 projectionMatrix;
varying vec3 vRay;
${slabGlsl}
void main() {
  // The depth where the ray enters the nearest layer (in one, just ahead of the camera): what the
  // scene drew nearer hides the cloud, what lies beyond is behind it.
  vec3 rd = normalize(vRay);
  float entry = 1e20;
  for (int i = 0; i < LAYERS; i++) {
    if (i >= cloudCount) break;
    vec2 span = slab(cameraPosition, rd, cloudSlabs[i].x, cloudSlabs[i].y);
    if (span.y > span.x) entry = min(entry, span.x);
  }
  if (entry > 1e19) discard;
  vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + rd * max(entry, 1.0), 1.0);
  gl_FragDepth = clamp(0.5 + 0.5 * clip.z / clip.w, 0.0, 1.0);
  // The march's half-resolution frame over 2 x 2 of its pixels, which smooths its dither.
  vec2 uv = gl_FragCoord.xy / cloudFrameSize, o = 1.0 / cloudFrameSize;
  vec4 s = 0.25 * (texture2D(cloudFrame, uv - o) + texture2D(cloudFrame, uv + vec2(o.x, -o.y))
    + texture2D(cloudFrame, uv + vec2(-o.x, o.y)) + texture2D(cloudFrame, uv + o));
  float alpha = s.a;
  if (alpha < 0.003) discard;
  // The march's sums, per unit of opacity: the sunlight, the skylight, the haze's share left.
  vec3 m = s.rgb / alpha;
  vec3 color = cloudSun * m.x + cloudSky * m.y;
  // What the haze fades the cloud into: the horizon, or a drawn style's own sky behind it, from
  // its horizon at the screen's lower third to its zenith at the top (style-pass.ts's sky).
  vec3 behind = cloudDrawn > 0.5 && styleCieSky < 0.5
    ? mix(skyHorizon, styleZenith, smoothstep(0.35, 1.0, uv.y)) : skyHorizon;
  if (cloudToon > 0.5) {
    // Cartoon: three flat tones by how lit the cloud is, the shade bluer as the style's, and a
    // crisp edge.
    vec3 full = cloudSun * 0.8 + cloudSky, y = vec3(0.2126, 0.7152, 0.0722);
    float lit = dot(color, y) / max(dot(full, y), 1e-4);
    color = full
      * (lit > 0.7 ? vec3(1.0) : lit > 0.42 ? vec3(0.86, 0.89, 0.96) : vec3(0.68, 0.74, 0.9));
    alpha = smoothstep(0.38, 0.5, alpha);
  }
  if (cloudLine > 0.5) {
    // Line: the cloud is paper, its outline ink.
    float w = max(fwidth(alpha), 1e-3);
    float line = 1.0 - smoothstep(0.6 * w, 1.6 * w, abs(alpha - 0.5));
    color = mix(behind, cloudInk, line * m.z);
    alpha = max(smoothstep(0.5 - w, 0.5, alpha), line * m.z);
  } else {
    color = mix(behind, color, m.z);
  }
  gl_FragColor = vec4(color, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The frame's view of the layer: the simulation's time, the camera's distance to the subject and
 * the haze. */
export interface CloudFrame {
  timeS: number;
  focus: number;
  /** The haze's visibility, m, or 0 with the haze off. */
  haze: number;
}

/** The scale height of the haze, m: the aerosol of a city's mixed layer thins upward. */
const hazeHeight = 1200;
/** The haze's mean density between the heights a and b, m, over its density at the ground. */
export function hazeDensity(a: number, b: number) {
  const x = Math.max(a, 0) / hazeHeight,
    y = Math.max(b, 0) / hazeHeight;
  return Math.abs(y - x) < 1e-3 ? Math.exp(-x) : (Math.exp(-x) - Math.exp(-y)) / (y - x);
}

/** The radius, m, within which the cloud round a camera at the height `y` clears (from a third of
 * it out): in the layer, 0.8 of the camera's distance to the subject (400 m to 4 km), so the
 * subject shows through the cloud the camera is in. Outside, it shrinks by the camera's height
 * above the layer (or below it), so it reaches into the layer less and less and is gone at half
 * that radius off: the layer comes back as the camera leaves it, without a pop at the base or the
 * top. */
export function clearRadius(focus: number, y: number, layer: CloudLayer) {
  const off = Math.max(0, y - layer.baseM - layer.thicknessM, layer.baseM - y);
  return Math.max(1, Math.min(4000, Math.max(400, 0.8 * focus)) - off);
}

const luminance = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

/** The colors the cloud's sunlight and skylight take in a style, linear: Standard's physical light
 * (and the model city's, its night bases lit by the city), the diorama's and low poly's softer and
 * grayer, the cartoon's banded and the line style's ink. */
export function cloudColors(style: DrawnMapStyle, light: SceneLight, weather: Weather) {
  // The map's light is mostly the sky's, so that shadows stay soft; a cloud lit so would be flat.
  // A cloud takes the light a white surface facing up receives (three's Lambert: irradiance / π):
  // - from the sun, above the layer, the clear day's: the light before the weather dimmed it, with
  //   a clear sky's direct share; the cloud between it and the sun takes it away;
  // - from the sky, below the layer, the weather's diffuse light, as the ground has it.
  const sunColor = hexToLinear(light.sunColor),
    skyColor = hexToLinear(light.sky);
  const up = Math.max(0, light.sun[1]);
  const total = [0, 1, 2].map(
    (i) => skyColor[i]! * light.skyIntensity + sunColor[i]! * light.sunIntensity * up,
  );
  const { level } = weatherBalance(weather);
  const direct = 1 - diffuseFraction(fairWeather.clearness);
  // The sun's color, not the sky's: the direct light is the sun's.
  const sunTotal = luminance(total) / Math.max(luminance(sunColor), 1e-6);
  let sun = sunColor.map((c) => (c * sunTotal * direct) / level / Math.max(up, 0.2) / Math.PI);
  let sky = total.map((e) => (e * diffuseFraction(weather.clearness)) / Math.PI);
  let glow = [0, 0, 0];
  if (style === 'model') {
    // Clouds over a lit city reflect its sodium and warm-white light (style-pass.ts's glow).
    const cover = cloudyLayer(weather)?.cover ?? 0;
    glow = [1, 0.62, 0.36].map((c) => c * 0.12 * light.artificial * (0.5 + cover));
  } else if (style === 'diorama' || style === 'lowpoly') {
    // A soft gray: little color, and part of the sun's light moved to the sky's, so the lit and
    // the shaded sides differ less.
    const gray = style === 'diorama' ? 0.8 : 0.4;
    const soften = (c: number[]) => c.map((v) => v + (luminance(c) - v) * gray);
    sky = soften(sky.map((v, i) => v + 0.25 * sun[i]!));
    sun = soften(sun.map((v) => v * 0.5));
  }
  const glowShare = luminance(glow) / Math.max(luminance(glow) + luminance(sky), 1e-6);
  return {
    sun,
    sky: sky.map((v, i) => v + glow[i]!),
    glowShare,
    toon: style === 'cartoon',
    line: style === 'line',
  };
}

/** The weather's cloud layers round the camera. */
export class Clouds {
  readonly group = new Group();
  private readonly march: ShaderMaterial;
  private readonly composite: ShaderMaterial;
  /** The march, drawn into `target`; the composite, in the scene. */
  private readonly marchScene = new Scene();
  private readonly meshes: Mesh<BufferGeometry, ShaderMaterial>[];
  /** Clip space to the world, for each pixel's ray. */
  private readonly inverse = new Matrix4();
  private readonly target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    depthBuffer: false,
    magFilter: LinearFilter,
    minFilter: LinearFilter,
  });
  private readonly size = new Vector2();
  private readonly clearColor = new Color();
  /** The march's per-layer uniforms (the shader's `cloudSlabs` and the rest). */
  private readonly slabs = vectors();
  private readonly kinds = vectors();
  private readonly motion = vectors();
  private readonly views = vectors();
  /** The weather map (`weatherShader`), made round the camera whenever the time or the camera
   * moves, and its pass's per-channel uniforms. */
  private readonly weatherTarget = new WebGLRenderTarget(weatherSize, weatherSize, {
    type: HalfFloatType,
    depthBuffer: false,
    magFilter: LinearFilter,
    minFilter: LinearFilter,
  });
  private readonly weatherMaterial: ShaderMaterial;
  private readonly weatherScene = new Scene();
  private readonly weatherCentre = new Vector2();
  private readonly weatherMotion = Array.from({ length: 4 }, () => new Vector4());
  private readonly weatherRange = Array.from({ length: 4 }, () => new Vector4());
  private weatherKey = '';
  private weatherStale = true;
  private layers: CloudLayer[] = [];
  private light?: SceneLight;
  private weather?: Weather;
  private style: DrawnMapStyle = 'standard';

  constructor() {
    const layerUniforms = {
      cloudCount: { value: 0 },
      cloudSlabs: { value: this.slabs },
    };
    const defines = { LAYERS: maxLayers, WEATHER_REACH: weatherReach.toFixed(1) };
    const weatherUniforms = {
      cloudWeather: { value: this.weatherTarget.texture },
      weatherCentre: { value: this.weatherCentre },
    };
    this.march = new ShaderMaterial({
      uniforms: {
        ...layerUniforms,
        ...weatherUniforms,
        cloudNoise: { value: null },
        cloudKinds: { value: this.kinds },
        cloudMotion: { value: this.motion },
        cloudViews: { value: this.views },
        cloudThin: { value: 0 },
        cloudGlowShare: { value: 0 },
        cloudInverse: { value: this.inverse },
        cloudPixel: { value: 0.002 },
        cloudSunDir: { value: new Vector3(0, 1, 0) },
        hazeStart: { value: 0 },
        hazeVisibility: { value: 0 },
      },
      defines: { ...defines, MAX_STEPS: 48, HAZE_HEIGHT: hazeHeight.toFixed(1) },
      vertexShader,
      fragmentShader: marchShader,
      depthTest: false,
      depthWrite: false,
    });
    this.composite = new ShaderMaterial({
      uniforms: {
        ...layerUniforms,
        cloudFrame: { value: this.target.texture },
        cloudInverse: this.march.uniforms.cloudInverse!,
        cloudFrameSize: { value: this.size },
        skyHorizon: skyUniforms.skyHorizon,
        styleZenith: { value: new Vector3() },
        styleCieSky: { value: 0 },
        cloudDrawn: { value: 0 },
        cloudSun: { value: new Vector3() },
        cloudSky: { value: new Vector3() },
        cloudInk: { value: new Vector3() },
        cloudToon: { value: 0 },
        cloudLine: { value: 0 },
      },
      defines,
      vertexShader,
      fragmentShader: compositeShader,
      transparent: true,
      depthWrite: false,
      // The cloud over the color; the alpha (a drawn style's element ids) as it was.
      blending: CustomBlending,
      blendSrc: SrcAlphaFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: ZeroFactor,
      blendDstAlpha: OneFactor,
    });
    this.weatherMaterial = new ShaderMaterial({
      uniforms: {
        cloudCount: layerUniforms.cloudCount,
        weatherCentre: weatherUniforms.weatherCentre,
        weatherMotion: { value: this.weatherMotion },
        weatherRange: { value: this.weatherRange },
      },
      defines,
      vertexShader: weatherVertex,
      fragmentShader: weatherShader,
      depthTest: false,
      depthWrite: false,
    });
    const geometry = screenTriangle();
    const weatherMesh = new Mesh(geometry, this.weatherMaterial);
    weatherMesh.frustumCulled = false;
    this.weatherScene.add(weatherMesh);
    this.meshes = [this.march, this.composite].map((material) => {
      const mesh = new Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      return mesh;
    });
    const [march, composite] = this.meshes;
    // After the scene's transparent surfaces, before the precipitation and the labels.
    composite!.renderOrder = 900_000;
    composite!.name = 'clouds-layer';
    this.group.add(composite!);
    this.marchScene.add(march!);
    this.group.name = 'clouds';
    this.group.visible = false;
  }

  /** The layers to draw (none: nothing), lit by `light`. */
  setWeather(weather: Weather, light: SceneLight) {
    this.layers = cloudLayers(weather).slice(0, maxLayers);
    this.light = light;
    this.weather = weather;
    this.march.uniforms.cloudCount!.value = this.layers.length;
    if (!this.layers.length) return;
    const lowest = this.layers[0]!.baseM;
    this.layers.forEach((layer, i) => {
      const genus = genera[layer.genus];
      const fibrous = genus.shape === 2;
      // Steps of 40 m in a heaped layer and 30 m in a deck (or an eighth of a thin layer); a
      // sixth of a cirrus layer, which is smooth.
      const minStep = fibrous
        ? layer.thicknessM / 6
        : Math.min(genus.shape === 1 ? 30 : 40, layer.thicknessM / 8);
      this.slabs[i]!.set(layer.baseM, layer.baseM + layer.thicknessM, minStep, genus.steps);
      // A deck's base is as bright as the sky below it (the light that came through it is the
      // sky's): its skylight is relative to the deck's mean, the two-stream transmittance through
      // two thirds of its depth.
      const ambient = 1 + 0.1125 * genus.sigma * layer.thicknessM * 0.66 * 0.75;
      this.kinds[i]!.set(genus.shape, genus.sigma, ambient, genus.grain);
      // The city's light on a base falls off with the square of its height.
      this.views[i]!.w = (lowest / layer.baseM) ** 2;
      this.weatherRange[i]!.set(...coverageRange(layer, i), genus.octaves, fieldSeed(i));
    });
    this.weatherRange[3]!.set(...tallnessRange(), tallness.octaves, tallness.seed);
    this.weatherStale = true;
    (this.march.uniforms.cloudSunDir!.value as Vector3).set(...light.sun).normalize();
    this.color();
  }

  /** The style the clouds are drawn in, and the sky the haze fades them into: Standard's horizon,
   * or a drawn style's own sky (style-pass.ts). */
  setStyle(
    style: DrawnMapStyle,
    sky: { horizon: { value: Vector3 }; zenith: { value: Vector3 }; cie: { value: number } },
  ) {
    const drawn = style !== 'standard';
    const u = this.composite.uniforms;
    u.skyHorizon = drawn ? sky.horizon : skyUniforms.skyHorizon;
    u.styleZenith = sky.zenith;
    // With the CIE sky, its pattern is the scene's and its horizon the style's: the far clouds meet
    // it there.
    u.styleCieSky = sky.cie;
    u.cloudDrawn!.value = drawn ? 1 : 0;
    this.march.uniforms.cloudThin!.value = drawn ? 1 : 0;
    if (style === this.style) return;
    this.style = style;
    this.color();
  }

  private color() {
    if (!this.light || !this.weather) return;
    const c = cloudColors(this.style, this.light, this.weather);
    const u = this.composite.uniforms;
    (u.cloudSun!.value as Vector3).set(c.sun[0]!, c.sun[1]!, c.sun[2]!);
    (u.cloudSky!.value as Vector3).set(c.sky[0]!, c.sky[1]!, c.sky[2]!);
    u.cloudToon!.value = c.toon ? 1 : 0;
    u.cloudLine!.value = c.line ? 1 : 0;
    if (this.style !== 'standard') {
      const p = looks[this.style].palette;
      (u.cloudInk!.value as Vector3).set(...hexToLinear(p.ink));
    }
    this.march.uniforms.cloudGlowShare!.value = c.glowShare;
  }

  /** Sets the layers up for this frame; returns whether they draw (`draw` marches them). */
  update(
    renderer: WebGLRenderer,
    camera: PerspectiveCamera,
    weather: Weather,
    frame: CloudFrame,
    on: boolean,
  ) {
    this.group.visible = on && this.layers.length > 0;
    if (!this.group.visible) return false;
    const u = this.march.uniforms;
    u.cloudNoise!.value = sharedNoise();
    const y = camera.position.y;
    this.layers.forEach((layer, i) => {
      const genus = genera[layer.genus];
      const drift = layerDrift(weather, layer, frame.timeS);
      this.motion[i]!.set(drift.x, drift.y, genus.riseMs * frame.timeS, drift.heading);
      this.weatherMotion[i]!.set(drift.x, drift.y, genus.cell, frame.timeS / genus.lifeS);
      // The tallness field drifts and renews with the low layer.
      if (i === 0)
        this.weatherMotion[3]!.set(drift.x, drift.y, tallness.cell, frame.timeS / genus.lifeS);
      const base = layer.baseM,
        top = layer.baseM + layer.thicknessM;
      const off = Math.max(0, y - top, base - y);
      const clear = clearRadius(frame.focus, y, layer);
      // The haze leaves 1% of the contrast at start + V·√(ln 100 / 3.912), over its mean density
      // along a path to the layer, where it is thickest; and the layer stops at 30 km (a high
      // layer at twelve times its top, so it reaches within a few degrees of the horizon), or,
      // seen from high above, three times the camera's height over it.
      const far = Math.max(30_000, 12 * top, 3 * off);
      const maxT =
        frame.haze > 0
          ? Math.min(
              far,
              frame.focus + (1.085 * frame.haze) / hazeDensity(y, Math.min(Math.max(y, base), top)),
            )
          : far;
      this.views[i]!.set(clear / 3, clear, maxT, this.views[i]!.w);
    });
    // The weather map round the camera, made again when the time changes or the camera moves
    // more than 20 m (a quarter of its finest texel).
    const key = `${frame.timeS}|${Math.round(camera.position.x / 20)}|${Math.round(camera.position.z / 20)}`;
    if (key !== this.weatherKey) {
      this.weatherKey = key;
      this.weatherStale = true;
      this.weatherCentre.set(camera.position.x, camera.position.z);
    }
    u.hazeStart!.value = frame.focus;
    u.hazeVisibility!.value = frame.haze;
    // The march, at half the drawing buffer's width and height.
    renderer.getDrawingBufferSize(this.size);
    const width = Math.ceil(this.size.x / 2),
      height = Math.ceil(this.size.y / 2);
    if (this.target.width !== width || this.target.height !== height)
      this.target.setSize(width, height);
    u.cloudPixel!.value = 2 / (camera.projectionMatrix.elements[5]! * height);
    return true;
  }

  /** The march's frame (its alpha the clouds' opacity) and the layers' lowest base and highest top,
   * m, while they draw: a drawn style keeps the clouds out of its outlines and air
   * (style-pass.ts). */
  get cover() {
    if (!this.group.visible || !this.layers.length) return null;
    const last = this.layers[this.layers.length - 1]!;
    return {
      texture: this.target.texture,
      base: this.layers[0]!.baseM,
      top: last.baseM + last.thicknessM,
    };
  }

  /** Marches the layers into their half-resolution target, for the composite to read; the caller
   * runs it just before the scene's draw (inside its GPU timer), after `update`. */
  draw(renderer: WebGLRenderer, camera: PerspectiveCamera) {
    if (!this.group.visible) return;
    camera.updateMatrixWorld();
    this.inverse.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    const previous = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColor);
    const clearAlpha = renderer.getClearAlpha();
    try {
      if (this.weatherStale) {
        renderer.setRenderTarget(this.weatherTarget);
        renderer.render(this.weatherScene, camera);
        this.weatherStale = false;
      }
      renderer.setRenderTarget(this.target);
      renderer.setClearColor(0x000000, 0);
      // The render clears the target itself when the renderer clears automatically.
      if (!renderer.autoClear) renderer.clear(true, false, false);
      renderer.render(this.marchScene, camera);
    } finally {
      renderer.setRenderTarget(previous);
      renderer.setClearColor(this.clearColor, clearAlpha);
    }
  }

  dispose() {
    this.meshes[0]!.geometry.dispose();
    this.march.dispose();
    this.composite.dispose();
    this.target.dispose();
    this.weatherMaterial.dispose();
    this.weatherTarget.dispose();
  }
}

const vectors = () => Array.from({ length: maxLayers }, () => new Vector4());

/** How far the wind at a layer's middle has carried it by `timeS`, m along x (east) and z (south),
 * and the wind's heading, radians from +x toward +z: the layer moves toward the direction opposite
 * the one the wind blows from. */
export function layerDrift(weather: Weather, layer: CloudLayer, timeS: number) {
  const wind = windAt(weather, layer.baseM + layer.thicknessM / 2);
  const toward = ((wind.fromDeg + 180) * Math.PI) / 180;
  const x = Math.sin(toward),
    z = -Math.cos(toward);
  return { x: x * wind.speedMs * timeS, y: z * wind.speedMs * timeS, heading: Math.atan2(z, x) };
}
