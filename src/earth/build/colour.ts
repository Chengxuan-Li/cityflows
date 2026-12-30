import { latticeUnit, unit } from '../../geo/seed';

/** Colours as the Model city's building shader (src/render3d/style-looks.ts `modelBuilding`) finds
 * them, for a page whose materials take a colour a vertex. sRGB in and out, `0xrrggbb`; mixed and
 * dimmed in linear light, as there. */
const linear = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const encode = (c: number) =>
  Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.min(1, c) ** (1 / 2.4) - 0.055));

export const hexOf = (r: number, g: number, b: number) =>
  (encode(r) << 16) | (encode(g) << 8) | encode(b);

export const dimmed = (hex: number, by: number) =>
  hexOf(linear[hex >> 16]! * by, linear[(hex >> 8) & 255]! * by, linear[hex & 255]! * by);

export const between = (a: number, b: number, t: number) => {
  const mix = (shift: number) => {
    const from = linear[(a >> shift) & 255]!;
    return from + (linear[(b >> shift) & 255]! - from) * t;
  };
  return hexOf(mix(16), mix(8), mix(0));
};

/** Sixteen steps from one colour to another: a town's panes ask for them by the hundred thousand. */
export function ramp(a: number, b: number) {
  const steps = Array.from({ length: 16 }, (_, i) => between(a, b, i / 15));
  return (t: number) => steps[Math.max(0, Math.min(15, Math.round(t * 15)))]!;
}

/** What the shader draws from sines, 0 to 1 (`cfHash2`) and 0 to 10 (`sh`, of a building's window
 * seed), is drawn here from the app's integer hashes (TASK-593): as evenly, but not the same for one
 * building. No sum in float64 follows a sine hash that a GPU reckons in float32. */
export const hash2 = (x: number, y: number) => latticeUnit(x, y);
export const shadeOf = (seed: number) => unit(seed) * 10;

/** A facade as `facade.x` carries it: its kind (context.ts `facadeKinds`) and its variant. */
export function kindOf(x: number) {
  const kind = Math.floor(x + 0.01);
  return { kind, variant: (x - kind) / 0.9 };
}

/** The walls of an office or a church. */
export function kindColour(kind: number, variant: number) {
  const u = hash2(variant * 17, 2.3);
  if (kind === 1)
    return u < 0.6 ? between(0xc4ab84, 0xd2bf9c, u / 0.6) : u < 0.82 ? 0xcbc6bb : 0xe2ddd1;
  if (kind === 2) return u < 0.6 ? 0x3d434a : 0x9aa1a8;
  if (kind === 3) return u < 0.45 ? 0xd6cdbb : u < 0.75 ? 0xbab5ab : 0xc9ad88;
  return u < 0.45 ? 0xa4553b : u < 0.78 ? 0x925038 : 0xb06644;
}
/** The roof of a church. */
export const churchRoof = (variant: number) =>
  hash2(variant * 17, 2.3) < 0.55 ? 0x6d9583 : 0x4a4f57;

/** The colour that a wall's style packs (facade-style.ts `packStyleX`). */
export function unpacked(x: number) {
  const c = x % 65536;
  const [r, g, b] = [Math.floor(c / 2048), Math.floor(c / 32) % 64, c % 32];
  return (
    (Math.round((r * 255) / 31) << 16) |
    (Math.round((g * 255) / 63) << 8) |
    Math.round((b * 255) / 31)
  );
}
