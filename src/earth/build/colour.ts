import { latticeUnit, mix32 } from '../../geo/seed';
import { outlineM2 } from '../../render/building-height';
import { buildingSeed } from '../../render/lighting';
import { facadeKinds, type RoofSource } from '../../render3d/context';
import { styleBits } from '../../render3d/facade-style';
import { finishes } from '../../render3d/roof-finish';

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

/** The mean of colours, each with its share. */
export function mean(...parts: readonly (readonly [colour: number, share: number])[]) {
  const total = parts.reduce((sum, [, share]) => sum + share, 0);
  const of = (shift: number) =>
    parts.reduce((sum, [colour, share]) => sum + linear[(colour >> shift) & 255]! * share, 0) /
    total;
  return hexOf(of(16), of(8), of(0));
}

// What the shader draws of a whole building from sines, `sh` and `fh`, comes from the app's integer
// hash here (TASK-593), and materials.ts puts the same into the shader: a sine's sum in float32 is
// another on each GPU, and none that can be had in TypeScript.
const share24 = (word: number) => (mix32(word) >>> 8) / 2 ** 24;
const float = new Float32Array(1),
  word = new Uint32Array(float.buffer);
/** The shader's `sh`, 0 to 10, of a building's window seed. */
export const shadeOf = (seed: number) => share24(seed) * 10;
/** The shader's `fh`, 0 to 1, of a facade's kind and variant as `facade.x` carries them. */
export function toneOf(x: number) {
  float[0] = x;
  return share24(word[0]!);
}
/** A number for a window or a shop, 0 to 1. */
export const hash2 = (x: number, y: number) => latticeUnit(x, y);

/** A facade as `facade.x` carries it: its kind (context.ts `facadeKinds`) and its variant. */
export function kindOf(x: number) {
  const kind = Math.floor(x + 0.01);
  return { kind, variant: (x - kind) / 0.9 };
}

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

export const has = (code: number, bit: number) => Math.floor(code / bit) % 2 === 1;

/** The shade from which the shader draws a home all of glass. */
const GLASS_FROM = 9.55;
/** Glass among the materials of a style (facade-style.ts `WallMaterial`). */
const GLASS = 7;

/** Whether the shader makes a home's walls all of glass. `bare`: a wall without windows. */
export function isGlass(shade: number, code: number, bare = false) {
  const { material, mappedFinish, apartment, bigBox } = styleBits;
  const styled = Math.floor(code / material) % 8;
  if (styled === GLASS) return true;
  const own = styled && [mappedFinish, apartment, bigBox].some((bit) => has(code, bit));
  return !own && !bare && shade >= GLASS_FROM;
}

/** The least ground and wall height of a building that is drawn all glass where the map does not say
 * so: four storeys on more ground than a house has. The app draws a sheet of glass for about one plain
 * building in twenty, a shed as soon as a tower, and a curtain wall for one office in five from 8 m. */
const GLASS_FRONT = { groundM2: 400, wallM: 12 };

/** What a building piece is drawn by in place of the generator's own, where that made a building all
 * glass that is too small for it: the next seed that does not draw glass, and for a curtain wall
 * (`stone`) windows in stone. */
export function asDrawn({ piece, outline, wallM = 0, kind: x = 0, style }: RoofSource) {
  let seed = buildingSeed(piece);
  const { kind } = kindOf(x),
    code = style?.[1] ?? 0;
  const large = wallM >= GLASS_FRONT.wallM && outlineM2(outline.rings) >= GLASS_FRONT.groundM2;
  if (large || Math.floor(code / styleBits.material) % 8 === GLASS) return { seed, stone: false };
  if (!kind && isGlass(shadeOf(seed), code)) while (shadeOf(seed) >= GLASS_FROM) seed++;
  return { seed, stone: kind === facadeKinds.curtain };
}

/** The finishes of walls without a style, each up to a shade. */
const plainWalls = [
  ...([
    [1.3, 0x9c4a33],
    [2.5, 0xa95a3d],
    [3.4, 0x8b4231],
    [4.3, 0xb76a4c],
    [5.2, 0x7f4734],
  ] as const),
  ...([
    [6.4, 0x5f3c2d],
    [7.6, 0xc6a27a],
    [8.7, 0xe8e1d2],
    [10, 0xaba79f],
  ] as const),
] as const;

/** A wall's own colour: `x` as `facade.x` has it, and the numbers of its style. */
export function wallColour(x: number, shade: number, look: number, code: number, bare = false) {
  const { kind } = kindOf(x);
  if (kind) {
    const u = toneOf(x);
    if (kind === 1)
      return u < 0.6 ? between(0xc4ab84, 0xd2bf9c, u / 0.6) : u < 0.82 ? 0xcbc6bb : 0xe2ddd1;
    if (kind === 2) return u < 0.6 ? 0x3d434a : 0x9aa1a8;
    if (kind === 3) return u < 0.45 ? 0xd6cdbb : u < 0.75 ? 0xbab5ab : 0xc9ad88;
    return u < 0.45 ? 0xa4553b : u < 0.78 ? 0x925038 : 0xb06644;
  }
  const tone = (shade * 3.17) % 1;
  if (isGlass(shade, code, bare)) return dimmed(0x2f3742, 0.94 + 0.12 * tone);
  if (Math.floor(code / styleBits.material) % 8) return dimmed(unpacked(look), 0.96 + 0.08 * tone);
  return dimmed(plainWalls.find(([to]) => shade < to)![1], 0.94 + 0.12 * tone);
}

/** How much darker than its colour a roof's finish is from far off, with the shade of its laps. */
const finishTone: Partial<Record<number, number>> = {
  [finishes.tile]: 0.914,
  [finishes.slate]: 0.936,
  [finishes.concrete]: 0.899,
  [finishes.shingle]: 0.892,
  [finishes.ribbed]: 0.97,
  [finishes.pavers]: 0.97,
  [finishes.deck]: 0.92,
};
export function finishColour(finish: number, colour: number) {
  // Copper is mottled and streaked with a bluer green.
  if (finish !== finishes.copper) return dimmed(colour, finishTone[finish] ?? 1);
  return hexOf(
    linear[colour >> 16]! * 0.91,
    linear[(colour >> 8) & 255]! * 0.955,
    linear[colour & 255]! * 0.968,
  );
}

/** A roof without a finish: `up` as its normal has it, `warm` by how much more red than blue the
 * generator painted it. */
export function roofColour(x: number, shade: number, up: number, warm: number) {
  const { kind } = kindOf(x);
  const [tone, other] = [(shade * 7.31) % 1, (shade * 3.17) % 1];
  if (up > 0.97) {
    if (kind === 2) return 0x6a6d72;
    return !kind && shade >= GLASS_FROM ? 0x41454b : between(0xa9a6a0, 0xc8c4bc, tone);
  }
  if (kind >= 4) return dimmed(toneOf(x) < 0.55 ? 0x6d9583 : 0x4a4f57, 0.96);
  const tiles = other < 0.3 ? 0x6e4536 : between(0x94503a, 0xa9603f, (other - 0.3) / 0.7);
  const t = Math.max(0, Math.min(1, (warm - 0.17) / 0.13));
  return dimmed(between(0x4b4e55, tiles, tone <= 0.62 ? 1 : t * t * (3 - 2 * t)), 0.96);
}
