import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  RGBAFormat,
  UnsignedByteType,
} from 'three';

/** The model city's ripples (docs/decisions/2026-12-09-model-city-style.md), baked once into a
 * texture that tiles: a small spectrum of wind ripples, the sum of `waves` cosines whose wave
 * vectors are whole numbers of cycles across the tile, so it repeats without a seam. Along the
 * texture's u is downwind. Each wave's direction is drawn round the wind with a cos² spread (and a
 * little across it, as ripples on a river cross), its height falling with its wavenumber as a
 * short-wave spectrum does (k^-`falloff`), its phase at random. `cycles` bounds the wavenumbers:
 * the longest wave is a third of the tile, the shortest a twenty-sixth. Red and green: the slope
 * along u and along v over ±`slope`; blue: the height, for the crests. */
export const waterRipples = {
  texels: 256,
  waves: 72,
  cycles: [3, 26] as const,
  falloff: 1.25,
  across: 0.12,
  slope: 3,
  seed: 0x5eed,
};

export interface RippleWave {
  /** Cycles across the tile along u and v. */
  m: number;
  n: number;
  amplitude: number;
  phase: number;
}

/** A small seeded generator (mulberry32), so the ripples are the same on every load. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The spectrum's waves. */
export function rippleWaves(): RippleWave[] {
  const { waves, cycles, falloff, across, seed } = waterRipples;
  const next = random(seed);
  const out: RippleWave[] = [];
  const seen = new Set<string>();
  while (out.length < waves) {
    // Wavenumbers spread evenly in log, so each octave has its share of waves.
    const k = cycles[0] * (cycles[1] / cycles[0]) ** next();
    // The direction round the wind: cos² of the angle, and a share across it.
    let theta: number;
    if (next() < across) theta = (next() - 0.5) * Math.PI;
    else {
      do theta = (next() - 0.5) * Math.PI;
      while (next() > Math.cos(theta) ** 2);
    }
    const m = Math.round(k * Math.cos(theta)),
      n = Math.round(k * Math.sin(theta));
    const key = `${m},${n}`;
    if ((m === 0 && n === 0) || seen.has(key)) continue;
    seen.add(key);
    const cyclesAcross = Math.hypot(m, n);
    // Rayleigh-distributed heights round the spectrum's, as a random sea's.
    const rayleigh = Math.sqrt(-2 * Math.log(1 - 0.999 * next()));
    out.push({ m, n, amplitude: rayleigh * cyclesAcross ** -falloff, phase: next() * 2 * Math.PI });
  }
  return out;
}

/** The ripples' height and its slopes (per tile, along u and v) at (u, v) in tiles. */
export function rippleAt(spectrum: RippleWave[], u: number, v: number) {
  let height = 0,
    du = 0,
    dv = 0;
  for (const { m, n, amplitude, phase } of spectrum) {
    const a = 2 * Math.PI * (m * u + n * v) + phase;
    height += amplitude * Math.cos(a);
    const s = -amplitude * 2 * Math.PI * Math.sin(a);
    du += s * m;
    dv += s * n;
  }
  return { height, du, dv };
}

function bakeRipples() {
  const { texels, slope } = waterRipples;
  const spectrum = rippleWaves();
  const heights = new Float32Array(texels * texels),
    slopes = new Float32Array(texels * texels * 2);
  let sum2 = 0,
    top = 0;
  for (let j = 0; j < texels; j++)
    for (let i = 0; i < texels; i++) {
      const { height, du, dv } = rippleAt(spectrum, i / texels, j / texels);
      const k = j * texels + i;
      heights[k] = height;
      slopes[2 * k] = du;
      slopes[2 * k + 1] = dv;
      sum2 += du * du + dv * dv;
      top = Math.max(top, Math.abs(height));
    }
  // The slopes in units of their root mean square, so the shader's amplitude is the ripples'
  // rms slope whatever the spectrum.
  const rms = Math.sqrt(sum2 / (texels * texels));
  const bytes = new Uint8Array(texels * texels * 4);
  const byte = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255);
  for (let k = 0; k < texels * texels; k++) {
    bytes[4 * k] = byte(0.5 + slopes[2 * k]! / rms / (2 * slope));
    bytes[4 * k + 1] = byte(0.5 + slopes[2 * k + 1]! / rms / (2 * slope));
    bytes[4 * k + 2] = byte(0.5 + heights[k]! / (2 * top));
    bytes[4 * k + 3] = 255;
  }
  return bytes;
}

let baked: Uint8Array<ArrayBuffer> | null = null;
/** The baked texels, RGBA bytes (once). */
export function rippleBytes() {
  baked ??= bakeRipples();
  return baked;
}
/** Takes the bytes that `rippleBytes` gave in a worker, to spare this thread the baking. */
export function keepRippleBytes(bytes: Uint8Array<ArrayBuffer>) {
  baked ??= bytes;
}

/** The ripples' texture: tiling, mipmapped, so far water averages its ripples to a mirror. */
export function rippleTexture() {
  const { texels } = waterRipples;
  const texture = new DataTexture(rippleBytes(), texels, texels, RGBAFormat, UnsignedByteType);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

const f = (x: number) => x.toFixed(4);
/** `waterRippleSlope(q, tileM, pixel)`: the ripples' slope (rise per metre, along the wind and
 * across it) at q (m, in the wind's frame) on a tile `tileM` across, for a pixel `pixel` m
 * across, in units of the ripples' rms slope; the mip level set here, as `waterNoiseAt`'s. And
 * `waterRippleHeight`, the crest height from -1 to 1. */
export const rippleGlsl = `
const float RIPPLE_TEXELS = ${f(waterRipples.texels)}, RIPPLE_SLOPE = ${f(waterRipples.slope)};
vec4 waterRippleAt( vec2 q, float tileM, float pixel ) {
  float lod = log2( max( pixel / tileM * RIPPLE_TEXELS, 1.0 ) );
  return textureLod( waterRippleMap, q / tileM, lod );
}
vec2 waterRippleSlope( vec4 texel ) {
  return ( texel.rg * 2.0 - 1.0 ) * RIPPLE_SLOPE;
}`;
