/** Colours mixed and dimmed in linear light, as the shaders do it. sRGB in and out, `0xrrggbb`. */
export const linear = Float64Array.from({ length: 256 }, (_, i) => {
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

/** The mean of colours, each with its share. */
export function mean(...parts: readonly (readonly [colour: number, share: number])[]) {
  const total = parts.reduce((sum, [, share]) => sum + share, 0);
  const of = (shift: number) =>
    parts.reduce((sum, [colour, share]) => sum + linear[(colour >> shift) & 255]! * share, 0) /
    total;
  return hexOf(of(16), of(8), of(0));
}
