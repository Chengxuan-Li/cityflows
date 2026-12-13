import { Color, Vector3 } from 'three';
import type { ClimateZone, Season } from '../render/lighting';

// Procedural grass for the 3D view's lawns and meadows (docs/decisions/2026-12-09-model-city-style.md):
// one shader function, shared by Standard's ground and the model city's surroundings. The colours
// come from the place's climate zone and the season, so a lawn in Seville in July is straw and one
// in Lübeck is green; the pattern is world-anchored noise: mown patches, dry patches, clover clumps
// and a blade grain that fades out where a pixel spans more than a few blades.

/** The grass of a climate zone in a season: its green, its dry straw, its dark clumps, and how
 * much of it is dry (0 to 1). Linear colours. */
export interface GrassPalette {
  lush: Color;
  dry: Color;
  dark: Color;
  dryness: number;
}

const zones: Record<ClimateZone, { lush: number; dry: number; dark: number; dryness: number }> = {
  temperate: { lush: 0x5f9a35, dry: 0x8c9650, dark: 0x3f6f27, dryness: 0.12 },
  boreal: { lush: 0x5b8b3d, dry: 0x858556, dark: 0x3c6330, dryness: 0.12 },
  mediterranean: { lush: 0x739b40, dry: 0x9e9254, dark: 0x4d6e2c, dryness: 0.35 },
  arid: { lush: 0x84994a, dry: 0xa8955c, dark: 0x5f6e34, dryness: 0.65 },
  tropical: { lush: 0x4f9030, dry: 0x76903a, dark: 0x356a22, dryness: 0.1 },
};

/** The season's turn on a zone's grass: more straw in a dry summer, dull olive in winter, fresh
 * in spring. */
export function grassPalette(zone: ClimateZone, season: Season): GrassPalette {
  const z = zones[zone];
  const lush = new Color(z.lush),
    dry = new Color(z.dry),
    dark = new Color(z.dark);
  let dryness = z.dryness;
  if (season === 'spring') {
    lush.offsetHSL(0.01, 0.06, 0.03);
    dryness *= 0.5;
  } else if (season === 'summer') {
    // Watered city parks keep some green through a dry summer.
    if (zone === 'mediterranean' || zone === 'arid') dryness = Math.min(0.8, dryness + 0.15);
    else dryness += 0.06;
  } else if (season === 'autumn') {
    lush.offsetHSL(-0.015, -0.05, -0.02);
    dryness += 0.12;
  } else if (zone === 'temperate' || zone === 'boreal') {
    // Winter: the lawn goes dull and olive.
    lush.lerp(new Color(0x6d7c47), 0.55);
    dark.lerp(new Color(0x4d5a35), 0.5);
    dryness += 0.15;
  } else if (zone === 'mediterranean') dryness = Math.max(0.05, dryness - 0.25);
  return { lush, dry, dark, dryness: Math.min(1, dryness) };
}

/** The shader's grass colours, shared by every material that draws grass. */
export const grassUniforms = {
  grassLush: { value: new Vector3() },
  grassDry: { value: new Vector3() },
  grassDark: { value: new Vector3() },
  grassDryness: { value: 0 },
};

export function setGrass(palette: GrassPalette) {
  const u = grassUniforms;
  for (const [uniform, colour] of [
    [u.grassLush, palette.lush],
    [u.grassDry, palette.dry],
    [u.grassDark, palette.dark],
  ] as const)
    uniform.value.set(colour.r, colour.g, colour.b);
  u.grassDryness.value = palette.dryness;
}
setGrass(grassPalette('temperate', 'summer'));

const glslVec = (c: Color) => `vec3(${c.r.toFixed(5)}, ${c.g.toFixed(5)}, ${c.b.toFixed(5)})`;

/** `grassColour(p, meadow)`: the grass's linear colour at world position `p` (metres, x and the
 * world's z); `meadow` 1 for long grass, which is coarser and carries flowers. `grassTinted(own,
 * p, meadow)`: the same shading in a kind's own colour. */
export const grassGlsl = /* glsl */ `
#ifndef CF_GRASS
#define CF_GRASS
uniform vec3 grassLush, grassDry, grassDark;
uniform float grassDryness;
float gHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float gNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x),
             mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 grassColour(vec2 p, float meadow) {
  // How many metres a pixel spans: fine detail fades out before it can shimmer.
  float fw = length(fwidth(p));
  float patches = gNoise(p / 37.0) * 0.6 + gNoise(p / 11.0) * 0.4;
  float dryField = gNoise(p / 23.0 + 7.3) * 0.7 + gNoise(p / 5.3 + 1.7) * 0.3;
  float dry = smoothstep(0.75 - grassDryness * 0.7, 1.0 - grassDryness * 0.45, dryField);
  vec3 c = mix(grassLush, grassDry, dry);
  c *= 0.84 + 0.3 * patches;
  // Clover and darker clumps, a few metres across.
  float clump = smoothstep(0.7, 0.82, gNoise(p / 2.6 + 3.1));
  c = mix(c, grassDark, clump * (0.3 + 0.15 * meadow) * (1.0 - smoothstep(0.4, 1.6, fw)));
  // Blades: a grain at two scales, coarser in a meadow.
  float scale = mix(3.2, 1.8, meadow);
  float blades = gNoise(p * scale) * 0.55 + gNoise(p * scale * 3.3) * 0.45;
  c *= mix(1.0, 0.86 + 0.28 * blades, 1.0 - smoothstep(0.12, 0.7, fw));
  // A meadow's flowers: sparse specks of white and yellow.
  float speck = step(0.985, gHash(floor(p * 2.5))) * meadow * (1.0 - smoothstep(0.08, 0.3, fw));
  c = mix(c, gHash(floor(p * 2.5) + 0.5) > 0.5 ? vec3(0.9, 0.88, 0.8) : vec3(0.85, 0.72, 0.18), speck);
  return c;
}
// The grass in a kind's own colour \`own\` (land cover, 2026-12-12): the place's grass gives the
// shading, as its change from a temperate summer's lush green (brightness at four fifths, the hue's
// shift, dry patches yellower and a winter's olive, at a third), and \`own\` gives the colour, so a mown lawn,
// a pasture and rough grassland stay apart and none turns lime.
vec3 grassTinted(vec3 own, vec2 p, float meadow) {
  const vec3 w = vec3(0.2126, 0.7152, 0.0722);
  const vec3 ref = ${glslVec(new Color(zones.temperate.lush))};
  vec3 g = grassColour(p, meadow);
  float y = max(dot(g, w), 1e-4);
  vec3 hue = clamp((g / y) / (ref / dot(ref, w)), 0.75, 1.35);
  return own * mix(1.0, y / dot(ref, w), 0.8) * mix(vec3(1.0), hue, 0.3);
}
#endif`;
