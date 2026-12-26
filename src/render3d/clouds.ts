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
  WebGLRenderTarget,
  ZeroFactor,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import { hexToLinear, mix32, type DrawnMapStyle, type SceneLight } from '../render/lighting';
import { fairWeather, skyUniforms, type CloudLayer, type Weather } from './effects';
import { looks } from './style-looks';
import { diffuseFraction, weatherBalance } from './weather';

// TASK-511's cloud layer, drawn as volumes (docs/findings/2026-12-10-clouds).
// - The layer lies at its genus's height (weather.ts), whatever the camera's: the camera can look
//   up at it, climb into it and look down on it over the city.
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
// - Shape: a low-frequency coverage field over the ground, thresholded at its (1 − cover)
//   quantile so the share of sky covered is the layer's oktas. Cumulus: the noise survives where
//   the field is deep, more of it lower down, so each cloud is a dome on a flat base, taller where
//   the field is deeper; Worley noise (round cells, inverted) erodes the edges into billows, the
//   cauliflower of a cumulus. Stratocumulus and nimbostratus fill the layer, their bases lumpy and
//   their depth thinner over the field's troughs (the lighter breaks of a deck).
// - Light, per sample: the sun through the cloud toward it (three samples of the field along the
//   sun, Beer-Lambert, plus a weaker, longer octave for light scattered many times, as Wrenninge's
//   octaves), with a forward Henyey-Greenstein lobe (the silver lining) and, seen away from the
//   sun, darker thin edges (the "powder" of Schneider's Nubis); the sky's light falling off with
//   the cloud above (tops bright, bases gray; a deck's base by its depth above, through the
//   two-stream diffuse transmittance 1 / (1 + 0.75 (1 − g) τ)); and, in the model city at night,
//   the city's light on the bases.
// - Far clouds take the distance haze (Koschmieder, as effects.ts), thinning upward with a scale
//   height of 1,200 m (a city's mixed layer), so a deck's lumps still read near the horizon; they
//   stop where it leaves 1% of their contrast; with the haze off, at 30 km.

const size = 64;
/** The noise texture's layer the coverage field reads, at its texel centers. */
const coverageSlice = 24;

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
    for (let z = 0; z < size; z++)
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const fx = (x + 0.5) / cell,
            fy = (y + 0.5) / cell,
            fz = (z + 0.5) / cell;
          const x0 = Math.floor(fx),
            y0 = Math.floor(fy),
            z0 = Math.floor(fz);
          const tx = fade(fx - x0),
            ty = fade(fy - y0),
            tz = fade(fz - z0);
          const at = (i: number, j: number, k: number) =>
            lattice[wrap(x0 + i) + wrap(y0 + j) * period + wrap(z0 + k) * period ** 2]!;
          const plane = (k: number) =>
            lerp(lerp(at(0, 0, k), at(1, 0, k), tx), lerp(at(0, 1, k), at(1, 1, k), tx), ty);
          const texel = x + y * size + z * size * size;
          value[texel]! += weight * lerp(plane(0), plane(1), tz);
          let nearest = 9;
          for (let k = -1; k <= 1; k++)
            for (let j = -1; j <= 1; j++)
              for (let i = -1; i <= 1; i++) {
                const c = wrap(x0 + i) + wrap(y0 + j) * period + wrap(z0 + k) * period ** 2;
                const dx = x0 + i + points[c * 3]! - fx,
                  dy = y0 + j + points[c * 3 + 1]! - fy,
                  dz = z0 + k + points[c * 3 + 2]! - fz;
                nearest = Math.min(nearest, dx * dx + dy * dy + dz * dz);
              }
          worley[texel]! += weight * Math.max(0, 1 - Math.sqrt(nearest));
        }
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
  // The coverage slice's values, sorted: the threshold for a cover is their (1 − cover) quantile.
  const slice = Array.from(
    { length: size * size },
    (_, i) => data[(coverageSlice * size * size + i) * 2]!,
  );
  slice.sort((a, b) => a - b);
  return { texture, slice };
}
let noise: ReturnType<typeof noiseTexture> | undefined;
/** `noiseTexture`, made once and shared by the clouds and the plumes (plumes.ts). */
export const sharedNoise = () => (noise ??= noiseTexture());

/** The coverage field's range, 0 to 1 of the texture's values, mapped to no cloud and the thickest:
 * cumulus from the (1 − cover) quantile, so the layer covers its oktas; a deck over the field's
 * middle 80%, thin over the troughs and thick over the crests. */
export function coverageRange(slice: readonly number[], layer: CloudLayer): [number, number] {
  const q = (p: number) => slice[Math.min(slice.length - 1, Math.floor(p * slice.length))]! / 255;
  return layer.genus === 'cumulus' ? [q(1 - layer.cover), q(0.995)] : [q(0.1), q(0.9)];
}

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

// Where the ray enters and leaves the layer's slab, m along it (t1 <= t0: it misses).
const slabGlsl = `
uniform float cloudBase, cloudTop;
vec2 slab(vec3 ro, vec3 rd) {
  float ry = abs(rd.y) < 1e-6 ? 1e-6 : rd.y;
  float ta = (cloudBase - ro.y) / ry, tb = (cloudTop - ro.y) / ry;
  return vec2(max(min(ta, tb), 0.0), max(ta, tb));
}`;

/** The layer's density before the billows (`bodyAt`), as the march takes it: it reads the uniforms
 * cloudGenus, cloudBase and cloudTop. TASK-582's tiled clouds march the same body. */
export const cloudBodyGlsl = `// How thick a deck is, 0 to 1: the field's cells, and the lumps within them.
float deckAt(float c, float s) { return mix(c, s, 0.6); }
// The layer's density before the billows, from the coverage c, the height h (0 base, 1 top) and the
// shape noise s (0 to 1, 0.5 its mean).
float bodyAt(float c, float h, float s) {
  if (cloudGenus < 0.5) {
    // Cumulus: a flat base; the noise survives where c times the height's allowance passes it, so
    // a deeper field makes a taller dome and its crown breaks into turrets.
    float allow = smoothstep(0.0, 0.14, h) * (1.0 - h * h * (1.4 - 0.4 * h));
    return clamp((c * allow * 1.35 - (1.0 - s) * 0.55) * 3.5, 0.0, 1.0);
  }
  // A deck: its base rises up to 120 m over the shape's troughs; its top falls over the field's
  // troughs, by up to half its depth, so the deck thins there (and lets more light through) but
  // never breaks. Its density ramps up over 60 m from the base, a firm underside, and over a
  // third of its depth (80 to 300 m) from the top, which the billows break into lumps.
  float depth = cloudTop - cloudBase, y = h * depth;
  float base = 120.0 * (1.0 - s);
  float top = depth * (1.0 - 0.5 * (1.0 - deckAt(c, s)));
  float ramp = min((y - base) / 60.0, (top - y) / clamp(0.3 * depth, 80.0, 300.0));
  return clamp(ramp, 0.0, 1.0) * (0.5 + 0.5 * deckAt(c, s));
}
`;

const marchShader = `
precision highp sampler3D;
uniform sampler3D cloudNoise;
uniform float cloudGenus, cloudThin, cloudAmbient, cloudGlowShare;
uniform vec2 cloudRange, cloudClear;
uniform float cloudMaxT, cloudScale, cloudPixel, hazeStart, hazeVisibility;
uniform vec2 cloudDrift;
uniform vec3 cloudSunDir;
varying vec3 vRay;
${slabGlsl}
// Extinction in the cloud, per meter at full density: a cumulus core is opaque within some 100 m,
// its edges thin.
const float sigma = 0.035;
// The noises' tiles, m: the shape's cells some 200 to 800 m across, the billows' 110 to 450 m.
const float shapeTile = 3200.0, detailTile = 1800.0;

// The haze's mean density along a path between the heights a and b, over its density at the
// ground: the air's haze thins upward with a scale height of HAZE_HEIGHT.
float hazeDensity(float a, float b) {
  a = max(a, 0.0) / HAZE_HEIGHT; b = max(b, 0.0) / HAZE_HEIGHT;
  return abs(b - a) < 1e-3 ? exp(-a) : (exp(-a) - exp(-b)) / (b - a);
}
// The field is moved off its deepest trough, which lay under the world's origin, the middle of the
// cities' first views: a typical stretch of it, clouds and gaps, lies there instead.
float coverageAt(vec2 xz) {
  float n = textureLod(cloudNoise, vec3((xz + vec2(-4000.0, 3000.0)) / cloudScale, COVERAGE_SLICE), 0.0).r;
  return clamp((n - cloudRange.x) / (cloudRange.y - cloudRange.x), 0.0, 1.0);
}
${cloudBodyGlsl}
void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vRay);
  vec2 span = slab(ro, rd);
  // The cloud round the camera is cleared, so the march starts past it.
  float t0 = max(span.x, cloudClear.x);
  float t1 = min(span.y, cloudMaxT);
  if (t1 <= t0) discard;
  float depthM = cloudTop - cloudBase;
  bool cumulus = cloudGenus < 0.5;
  // Steps grow with the distance, as a pixel's footprint does (fine near, coarse far), but take at
  // least 16 through the slab, which a camera above the layer looks straight through.
  float minStep = cumulus ? 40.0 : 30.0;
  float maxStep = max(minStep, (t1 - t0) / 16.0);
  // Interleaved gradient noise (Jimenez 2014): each pixel starts at its own fraction of a step, so
  // the steps do not band.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float t = t0 + jitter * clamp(t0 * 0.02, minStep, maxStep);
  float cosSun = dot(rd, cloudSunDir);
  // Henyey-Greenstein, g = 0.7, over a flat part: the silver lining toward the sun; the light
  // scattered many times, flatter.
  float phase = 0.7 + 0.5 * 0.51 / pow(1.49 - 1.4 * cosSun, 1.5);
  float phaseMany = 0.8 + 0.2 * 0.91 / pow(1.09 - 0.6 * cosSun, 1.5);
  // The sun's light samples, meters along it: within the cloud, the next cloud, the one beyond.
  vec3 toSun = normalize(vec3(cloudSunDir.x, max(cloudSunDir.y, 0.05), cloudSunDir.z));
  float transmittance = 1.0;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    if (t >= t1 || transmittance < 0.02) break;
    float dt = clamp(t * 0.02, minStep, maxStep);
    vec3 p = ro + rd * t;
    vec2 xz = p.xz - cloudDrift;
    float c = coverageAt(xz);
    if (cumulus && c <= 0.0) {
      // Clear air between the cumulus: a longer step.
      t += dt * 1.6;
      continue;
    }
    float h = (p.y - cloudBase) / depthM;
    vec3 q = vec3(xz.x, p.y, xz.y);
    float lod = log2(max(1.0, t * cloudPixel * 64.0 / shapeTile));
    vec2 sn = textureLod(cloudNoise, q / shapeTile, lod).rg;
    // The noises' middle 90% (0.29 to 0.69) stretched to 0 to 1.
    float s = clamp((mix(sn.r, sn.g, 0.6) - 0.29) / 0.4, 0.0, 1.0);
    float d = bodyAt(c, h, s);
    if (d <= 0.0) { t += dt; continue; }
    // The billows: inverted Worley cells eat the edges, the thin parts most; with steps longer than
    // their cells they would shimmer, so they fade out (5 to 9 km away, looking along the layer).
    float near = 1.0 - smoothstep(100.0, 180.0, dt);
    if (near > 0.0 && d < 0.95) {
      float lodD = log2(max(1.0, t * cloudPixel * 64.0 / detailTile));
      float billow = textureLod(cloudNoise, q / detailTile + vec3(0.0, 0.3, 0.0), lodD).g;
      billow = clamp((billow - 0.29) / 0.4, 0.0, 1.0);
      // Billowy above, wispy at the base.
      billow = mix(1.0 - billow, billow, smoothstep(0.05, 0.3, h));
      d = clamp(d - (1.0 - billow) * 0.6 * near * (1.0 - d), 0.0, 1.0);
    }
    d *= smoothstep(cloudClear.x, cloudClear.y, t) * (1.0 - smoothstep(cloudMaxT * 0.7, cloudMaxT, t));
    float x = hazeVisibility > 0.0
      ? max(0.0, t - hazeStart) / hazeVisibility * hazeDensity(ro.y, p.y) : 0.0;
    // Over a drawn style's own sky the farthest clouds also thin out, so they meet it without an
    // edge.
    d *= 1.0 - cloudThin * smoothstep(0.45, 1.085, x);
    if (d <= 0.001) { t += dt; continue; }
    // The sun through the cloud toward it: three samples of the field and its lumps (no billows),
    // 50, 150 and 350 m along the sun, so the turrets shade one another.
    float tau = 0.0;
    // Deeper than 400 m in a deck all three fall in the cloud's body: its density, without the
    // fetches (a camera in a deck marches through it everywhere).
    float underTop = cumulus ? 0.0 : (1.0 - 0.5 * (1.0 - deckAt(c, s)) - h) * depthM;
    if (underTop > 400.0) tau = 500.0 * (0.5 + 0.5 * deckAt(c, s));
    else for (int k = 0; k < 3; k++) {
      float along = k == 0 ? 50.0 : k == 1 ? 150.0 : 350.0;
      float len = k == 0 ? 100.0 : k == 1 ? 100.0 : 300.0;
      vec3 l = q + toSun * along;
      float hl = (l.y - cloudBase) / depthM;
      if (hl > 1.0) break;
      vec2 sl = textureLod(cloudNoise, l / shapeTile, lod + 1.0).rg;
      float sk = clamp((mix(sl.r, sl.g, 0.6) - 0.29) / 0.4, 0.0, 1.0);
      tau += bodyAt(coverageAt(l.xz), hl, sk) * len;
    }
    // Light scattered many times goes much further than the extinction alone allows: the march
    // toward the sun takes a third of it.
    tau = (tau + d * 20.0) * sigma * 0.33;
    // Seen away from the sun, thin edges are darker than the body (powder): little of the light
    // has scattered toward the eye there yet.
    float powder = mix(1.0, 1.0 - exp(-d * 4.0), 0.5 - 0.5 * cosSun);
    float sun = (exp(-tau) * phase + 0.5 * exp(-0.2 * tau) * phaseMany) * powder;
    // The sky's light from above, as much as the cloud above leaves.
    float sky;
    if (cumulus) {
      float above = max(0.0, min(1.0, c * 1.1) - h) * depthM;
      sky = 0.3 + 0.7 * exp(-above / 350.0) + 0.15 * exp(-h * depthM / 80.0);
    } else {
      float k = deckAt(c, s);
      float above = max(0.0, 1.0 - 0.5 * (1.0 - k) - h) * depthM * (0.5 + 0.5 * k);
      // Squared and a half for contrast where the base is seen from below. Toward the top the
      // light is the sun's, scattered (above), and the sky's is the clear sky's over the deck: about
      // half the overcast's below it.
      sky = pow(min(cloudAmbient / (1.0 + 0.1125 * sigma * above), 1.3), 2.5);
      float belowTop = (1.0 - 0.5 * (1.0 - k) - h) * depthM;
      sky = mix(sky, 0.5, 1.0 - smoothstep(0.0, 300.0, belowTop));
    }
    // The city's light on the bases at night: the share of the ambient it is.
    sky = mix(sky, 0.25 + exp(-h * depthM / 150.0), cloudGlowShare);
    float a = 1.0 - exp(-sigma * d * dt);
    float clear = hazeVisibility > 0.0 ? exp(-3.912 * x * x) : 1.0;
    sum += transmittance * a * vec3(sun, sky, clear);
    transmittance *= 1.0 - a;
    t += dt;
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
  // The depth where the ray enters the layer (in it, just ahead of the camera): what the scene
  // drew nearer hides the cloud, what lies beyond is behind it.
  vec3 rd = normalize(vRay);
  vec2 span = slab(cameraPosition, rd);
  if (span.y <= span.x) discard;
  vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + rd * max(span.x, 1.0), 1.0);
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
    const cover = weather.clouds?.cover ?? 0;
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

/** The weather's cloud layer round the camera. */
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
  private layer: CloudLayer | null = null;
  private light?: SceneLight;
  private weather?: Weather;
  private style: DrawnMapStyle = 'standard';

  constructor() {
    this.march = new ShaderMaterial({
      uniforms: {
        cloudNoise: { value: null },
        cloudBase: { value: 0 },
        cloudTop: { value: 1 },
        cloudGenus: { value: 0 },
        cloudThin: { value: 0 },
        cloudAmbient: { value: 1 },
        cloudGlowShare: { value: 0 },
        cloudRange: { value: new Vector2(0.5, 1) },
        cloudInverse: { value: this.inverse },
        cloudClear: { value: new Vector2() },
        cloudMaxT: { value: 1 },
        // The coverage field's tile: cumulus cells some 1 to 2 km across.
        cloudScale: { value: 12_000 },
        cloudPixel: { value: 0.002 },
        cloudDrift: { value: new Vector2() },
        cloudSunDir: { value: new Vector3(0, 1, 0) },
        hazeStart: { value: 0 },
        hazeVisibility: { value: 0 },
      },
      defines: {
        STEPS: 48,
        HAZE_HEIGHT: hazeHeight.toFixed(1),
        COVERAGE_SLICE: ((coverageSlice + 0.5) / size).toFixed(6),
      },
      vertexShader,
      fragmentShader: marchShader,
      depthTest: false,
      depthWrite: false,
    });
    this.composite = new ShaderMaterial({
      uniforms: {
        cloudFrame: { value: this.target.texture },
        cloudInverse: this.march.uniforms.cloudInverse!,
        cloudBase: this.march.uniforms.cloudBase!,
        cloudTop: this.march.uniforms.cloudTop!,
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
    const geometry = screenTriangle();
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

  /** The layer to draw (null: none), lit by `light`. */
  setWeather(weather: Weather, light: SceneLight) {
    this.layer = weather.clouds;
    this.light = light;
    this.weather = weather;
    if (!this.layer) return;
    const layer = this.layer;
    const u = this.march.uniforms;
    u.cloudBase!.value = layer.baseM;
    u.cloudTop!.value = layer.baseM + layer.thicknessM;
    u.cloudGenus!.value = layer.genus === 'cumulus' ? 0 : 1;
    // A deck's base is as bright as the sky below it (the light that came through it is the sky's):
    // its skylight is relative to the deck's mean, the two-stream transmittance through two thirds
    // of its depth.
    u.cloudAmbient!.value = 1 + 0.1125 * 0.035 * layer.thicknessM * 0.66 * 0.75;
    (u.cloudSunDir!.value as Vector3).set(...light.sun).normalize();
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

  /** Sets the layer up for this frame; returns whether it draws (`draw` marches it). */
  update(
    renderer: WebGLRenderer,
    camera: PerspectiveCamera,
    weather: Weather,
    frame: CloudFrame,
    on: boolean,
  ) {
    const layer = this.layer;
    this.group.visible = on && !!layer;
    if (!this.group.visible || !layer) return false;
    const noise = sharedNoise();
    const u = this.march.uniforms;
    u.cloudNoise!.value = noise.texture;
    (u.cloudRange!.value as Vector2).set(...coverageRange(noise.slice, layer));
    const y = camera.position.y;
    const base = layer.baseM,
      top = layer.baseM + layer.thicknessM;
    const off = Math.max(0, y - top, base - y);
    const clear = clearRadius(frame.focus, y, layer);
    (u.cloudClear!.value as Vector2).set(clear / 3, clear);
    // The haze leaves 1% of the contrast at start + V·√(ln 100 / 3.912), over its mean density
    // along a path to the layer, where it is thickest; and the layer stops at 30 km, or, seen from
    // high above, three times the camera's height over it.
    const far = Math.max(30_000, 3 * off);
    const maxT =
      frame.haze > 0
        ? Math.min(
            far,
            frame.focus + (1.085 * frame.haze) / hazeDensity(y, Math.min(Math.max(y, base), top)),
          )
        : far;
    u.cloudMaxT!.value = maxT;
    u.hazeStart!.value = frame.focus;
    u.hazeVisibility!.value = frame.haze;
    // The wind carries the layer: toward the direction opposite the one it blows from.
    const toward = ((weather.windFromDeg + 180) * Math.PI) / 180;
    (u.cloudDrift!.value as Vector2).set(
      Math.sin(toward) * weather.windMs * frame.timeS,
      -Math.cos(toward) * weather.windMs * frame.timeS,
    );
    // The march, at half the drawing buffer's width and height.
    renderer.getDrawingBufferSize(this.size);
    const width = Math.ceil(this.size.x / 2),
      height = Math.ceil(this.size.y / 2);
    if (this.target.width !== width || this.target.height !== height)
      this.target.setSize(width, height);
    u.cloudPixel!.value = 2 / (camera.projectionMatrix.elements[5]! * height);
    return true;
  }

  /** The march's frame (its alpha the clouds' opacity) and the layer's base and top, m, while the
   * layer draws: a drawn style keeps the clouds out of its outlines and air (style-pass.ts). */
  get cover() {
    if (!this.group.visible || !this.layer) return null;
    const { baseM, thicknessM } = this.layer;
    return { texture: this.target.texture, base: baseM, top: baseM + thicknessM };
  }

  /** Marches the layer into its half-resolution target, for the composite to read; the caller
   * runs it just before the scene's draw (inside its GPU timer), after `update`. */
  draw(renderer: WebGLRenderer, camera: PerspectiveCamera) {
    if (!this.group.visible) return;
    camera.updateMatrixWorld();
    this.inverse.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    const previous = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColor);
    const clearAlpha = renderer.getClearAlpha();
    try {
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
  }
}
