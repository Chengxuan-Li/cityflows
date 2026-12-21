import { Color, DataTexture, FloatType, NearestFilter, RGBAFormat } from 'three';
import { landCoverKeys, landCoverTypes, patterns } from '../render/land-cover';

/**
 * Land cover on the 3D ground (docs/findings/2026-12-12-land-cover): the context ground's
 * `surfaceIndex` is `COVER_SURFACE` plus the kind's place in `landCoverKeys`, and `coverAxis` its
 * area's long axis. A grassy kind's ground is the place's grass (grass.ts) in the kind's colour. `coverGlsl` draws the texture from a small table of the kinds:
 * each kind's accent, pattern, period and strength, and its model city colour. Every pattern is
 * computed from the ground position; its fine detail fades out where a pixel spans more than a
 * fraction of its period, to the pattern's mean, so the ground does not shimmer far off.
 */
export const COVER_SURFACE = 16;

const TEXELS = 4;
let table: DataTexture | undefined;
/** Four texels a kind, a row each: the accent and the pattern's number; the model city's colour
 * and the strength; the period, its grass (0 none, 1 lawn, 2 meadow), its tramlines' spacing and
 * its snow's sign; its weather (wet albedo, sheen, puddles, snow cover). Linear colours. */
function coverTable() {
  if (table) return table;
  const data = new Float32Array(TEXELS * 4 * landCoverKeys.length);
  const linear = (hex: number) => new Color(hex);
  landCoverKeys.forEach((key, row) => {
    const type = landCoverTypes[key]!;
    const accent = linear(type.accent),
      model = linear(type.model);
    data.set(
      [
        accent.r,
        accent.g,
        accent.b,
        patterns.indexOf(type.pattern),
        model.r,
        model.g,
        model.b,
        type.contrast,
        type.periodM,
        type.grass === 'meadow' ? 2 : type.grass === 'lawn' ? 1 : 0,
        type.tramM ?? 0,
        type.weather.snowSign,
        type.weather.wetDark,
        type.weather.sheen,
        type.weather.puddles,
        type.weather.snow,
      ],
      row * TEXELS * 4,
    );
  });
  table = new DataTexture(data, TEXELS, landCoverKeys.length, RGBAFormat, FloatType);
  table.magFilter = table.minFilter = NearestFilter;
  table.needsUpdate = true;
  return table;
}

/** The table's uniform, for `Object.assign(shader.uniforms, coverUniforms())`. */
export const coverUniforms = () => ({ landCoverTable: { value: coverTable() } });

const p = (name: (typeof patterns)[number]) => patterns.indexOf(name).toFixed(1);

/** `cfCover(c, surface, xz, axis)`: the ground colour `c` of a land cover surface at `xz` (metres)
 * with its pattern; `cfCoverGround(c, ...)` the same over the place's grass for a grassy kind;
 * `cfCoverModel(surface)`, its model city colour. Needs grass.ts's `grassGlsl` before it. */
export const coverGlsl = `
#define CF_COVER
uniform sampler2D landCoverTable;
// The last cover drawn: its pattern's value (0 to 1, high in furrows, between rows, in pools, on
// clumps) and its tramlines' wheel tracks, for the weather (\`coverWeatherGlsl\`).
float cfCoverT = 0.0, cfCoverTrack = 0.0;
vec4 cfCoverTexel(float surface, int k) {
  return texelFetch(landCoverTable, ivec2(k, int(surface - ${COVER_SURFACE.toFixed(1)} + 0.5)), 0);
}
float cfCoverHash(vec2 q) { return fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453); }
float cfCoverNoise(vec2 q) {
  vec2 i = floor(q), f = fract(q), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(cfCoverHash(i), cfCoverHash(i + vec2(1.0, 0.0)), u.x),
             mix(cfCoverHash(i + vec2(0.0, 1.0)), cfCoverHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// A band's coverage at xz (cover-edges.ts): \`e\` 1 to 2 across a soft band, 3 to 4 across a mown
// edge, under 0.5 none. Soft: a ragged line through the band's middle, its 1.6 m and 5 m noise each
// giving way to the plain line before it would be finer than a few pixels; mown: a clean line, 0.4 m
// out, antialiased.
float cfCoverFade(float e, vec2 xz) {
  if (e < 0.5) return 1.0;
  float fw = length(fwidth(xz));
  if (e > 2.5) {
    float m = (e - 3.0) * 0.8, aa = 0.5 * fw + 0.02;
    return 1.0 - smoothstep(0.4 - aa, 0.4 + aa, m);
  }
  // Whole at the area's edge and gone at the band's, so neither edge shows as a line.
  float t = clamp(e - 1.0, 0.0, 1.0);
  float d = t + 4.0 * t * (1.0 - t) * (
    (cfCoverNoise(xz / 1.6 + 5.3) - 0.5) * 0.9 * (1.0 - smoothstep(0.25, 0.8, fw))
    + (cfCoverNoise(xz / 5.0 + 1.7) - 0.5) * 0.8 * (1.0 - smoothstep(0.8, 2.5, fw)));
  return 1.0 - smoothstep(0.0, 1.0, d);
}
// The drawn styles do not blend (their alpha names the element): whether a band's fragment is
// dropped, by a stipple of 0.35 m noise against its coverage, which gives way to the plain line at
// half coverage before its specks would come under about 2 px (a moving camera would make them
// shimmer).
bool cfCoverDrop(float e, vec2 xz) {
  if (e < 0.5) return false;
  float a = cfCoverFade(e, xz);
  float k = e < 2.5 ? 1.0 - smoothstep(0.06, 0.17, length(fwidth(xz))) : 0.0;
  return a < mix(0.5, smoothstep(0.2, 0.8, cfCoverNoise(xz / 0.35 + 7.7)), k);
}
vec3 cfCoverModel(float surface) { return cfCoverTexel(surface, 1).rgb; }
// 0 no grass, 1 a lawn, 2 a meadow: the kind's ground is the place's grass in its colour.
float cfCoverGrass(float surface) { return cfCoverTexel(surface, 2).g; }
vec3 cfCover(vec3 c, float surface, vec2 xz, float axis) {
  vec4 a = cfCoverTexel(surface, 0), m = cfCoverTexel(surface, 1);
  vec4 r = cfCoverTexel(surface, 2);
  float pattern = a.a, period = r.r, tram = r.b, strength = m.a;
  // Ground solar carries where its rows start in steps of 0.1 m, 4 each, on its axis
  // (render/land-cover.ts's \`coverAxisAttribute\`, exact in a float32); every other kind has none.
  float steps = floor(axis * 0.25);
  axis -= 4.0 * steps;
  float fw = max(length(fwidth(xz)), 1e-4);
  // Fine detail (the period's scale) and finer still (a third of it), each fading to its mean.
  float detail = 1.0 - smoothstep(0.2 * period, 0.6 * period, fw);
  float fine = 1.0 - smoothstep(0.07 * period, 0.2 * period, fw);
  // Along and across the area's long axis.
  vec2 q = vec2(cos(axis) * xz.x + sin(axis) * xz.y, -sin(axis) * xz.x + cos(axis) * xz.y);
  // Every area a shade of its own, and broad patches across it, so no two fields are alike.
  c *= 0.95 + 0.1 * fract(sin(axis * 917.13) * 437.58);
  c *= 0.93 + 0.14 * (cfCoverNoise(xz / 41.0) * 0.6 + cfCoverNoise(xz / 13.0 + 3.1) * 0.4);
  float t = 0.0, panels = 0.0;
  if (abs(pattern - ${p('rows')}) < 0.5) {
    // Planted rows with soil between: the accent is the soil.
    float s = smoothstep(0.25, 0.75, 0.5 + 0.5 * cos(6.2832 * q.y / period));
    t = mix(0.5, s, detail);
  } else if (abs(pattern - ${p('furrows')}) < 0.5) {
    // Furrows: a narrow dark line each period, and drill rows within them fading first.
    float s = pow(0.5 + 0.5 * cos(6.2832 * q.y / period), 5.0);
    t = mix(0.25, s, detail) + 0.15 * (cfCoverNoise(q * vec2(0.08, 1.5)) - 0.5) * detail;
  } else if (abs(pattern - ${p('stripes')}) < 0.5) {
    // Mown stripes: light and dark bands, their edges smoothed to the pixel.
    float w = fw / period;
    t = smoothstep(-w, w, sin(3.14159 * q.y / period));
    t = mix(0.5, t, 1.0 - smoothstep(0.5 * period, 2.0 * period, fw));
  } else if (abs(pattern - ${p('mottle')}) < 0.5 || abs(pattern - ${p('litter')}) < 0.5) {
    float n = cfCoverNoise(xz / period) * 0.65
      + mix(0.175, cfCoverNoise(xz / (period * 0.37) + 5.2) * 0.35, fine);
    t = smoothstep(0.36, 0.8, n);
  } else if (abs(pattern - ${p('heather')}) < 0.5) {
    // Clumps of the accent, gathered in broader patches.
    float clumps = cfCoverNoise(xz / (period * 9.0) + 1.7);
    float clump = smoothstep(0.5, 0.68, cfCoverNoise(xz / period));
    t = mix(0.35, clump, detail) * (0.4 + 0.9 * clumps);
  } else if (abs(pattern - ${p('wet')}) < 0.5) {
    // Pools of standing water where the noise is high, and a sheen at their edges.
    float n = cfCoverNoise(xz / period) * 0.7
      + mix(0.15, cfCoverNoise(xz / (period * 0.3) - 2.3) * 0.3, fine);
    t = smoothstep(0.55, 0.68, n) * 0.8;
    c *= 1.0 + 0.08 * smoothstep(0.48, 0.56, n) * (1.0 - t);
  } else if (abs(pattern - ${p('grain')}) < 0.5) {
    float n = cfCoverNoise(xz / (period * 0.25)) * 0.5 + cfCoverNoise(xz / period + 7.7) * 0.5;
    t = mix(0.5, n, fine);
  } else if (abs(pattern - ${p('panels')}) < 0.5) {
    // Ground solar: rows of panel tables a period apart, each 0.40 of it deep (a 4 m table at 25°
    // on a 9 m pitch), a 0.6 m gap every 20.6 m along (render/solar.ts sets its tables on them);
    // where finer than a few pixels, an even share of panel larger than their 40% of the ground,
    // as tilted panels seen from afar hide most of the grass between them.
    float w = fw / period, f = fract((q.y - 0.1 * steps) / period);
    float band = smoothstep(0.0, w, f) * (1.0 - smoothstep(0.40 - w, 0.40, f));
    float g = fract(q.x / 20.6) * 20.6;
    band *= mix(1.0, smoothstep(0.0, fw, g - 0.6), fine);
    t = mix(0.7, band, 1.0 - smoothstep(0.25 * period, 0.6 * period, fw));
    panels = 1.0;
  }
  // Where the rows are finer than a pixel, the drilling's broad banding and the tramlines keep
  // showing the field's direction: bands 6 m across, and the tracks, pixel-smoothed; each
  // fading out before it could shimmer.
  if (abs(pattern - ${p('furrows')}) < 0.5 || abs(pattern - ${p('rows')}) < 0.5) {
    float band = 0.5 + 0.5 * cos(6.2832 * q.y / 6.0);
    t = mix(t, max(t, band * 0.45), 1.0 - smoothstep(1.2, 3.6, fw));
  }
  cfCoverTrack = 0.0;
  if (tram > 0.5) {
    float d = abs(fract(q.y / tram + 0.5) - 0.5) * tram;
    // Two wheel tracks 1 m either side of each tramline's centre, 0.4 m wide.
    float track = 1.0 - smoothstep(0.2, 0.2 + fw, abs(d - 1.0));
    cfCoverTrack = track * (1.0 - smoothstep(1.0, 4.0, fw));
    t = max(t, cfCoverTrack);
  }
  cfCoverT = clamp(t, 0.0, 1.0);
  // The panels' accent is their own colour, not a tint (navy times meadow green would be black).
  return mix(c, panels > 0.5 ? a.rgb : c * a.rgb, cfCoverT * strength);
}
vec3 cfCoverGround(vec3 own, float surface, vec2 xz, float axis) {
  float grass = cfCoverGrass(surface);
  return cfCover(grass > 0.5 ? grassTinted(own, xz, step(1.5, grass)) : own, surface, xz, axis);
}
`;

/** The weather on land cover (TASK-516's wet-snow.ts, inside its CF_WEATHER code, after its
 * declarations): `cfCoverRain(c, surface, xz)` soaks the colour by the kind's table (darker and
 * more saturated, its sheen as \`cfwWet\`) and stands water in its lows (a field's tramlines and
 * furrows, a wetland's pools; \`cfwPuddle\`); `cfCoverSnow(surface, xz)` the share of it a snow
 * covers, as wet-snow.ts's \`snowable\`: furrows fill before ridges, heather and reeds poke
 * through, a forest floor's snow lies in patches. Both read the last \`cfCover\`'s pattern. */
export const coverWeatherGlsl = `
vec3 cfCoverRain(vec3 c, float surface, vec2 xz) {
  if (surfWet <= 0.0 && surfPuddle <= 0.0) return c;
  vec4 w = cfCoverTexel(surface, 3);
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // Soil richer as it darkens, grass hardly (its saturation would turn it lime).
  vec3 rich = clamp(vec3(y) + (c - vec3(y)) * (1.0 + 0.8 * (1.0 - w.r)), 0.0, 1.0);
  c = mix(c, rich * w.r, surfWet);
  cfwWet = max(cfwWet, surfWet * w.g);
  if (w.b > 0.0 && surfPuddle > 0.0) {
    float fw = length(fwidth(xz));
    // Water lies where the pattern is low ground (its value high) and the noise lets it.
    float lie = 0.65 * max(cfCoverTrack, cfCoverT) + 0.5 * cfCoverNoise(xz / 3.0 + 9.1);
    float line = mix(1.3, 0.72, surfPuddle * w.b);
    float aa = 0.5 * fw + 0.03;
    float pool = smoothstep(line - aa, line + aa, lie) * (1.0 - smoothstep(1.5, 5.0, fw));
    c *= mix(1.0, 0.35, pool);
    cfwPuddle = max(cfwPuddle, pool);
  }
  return c;
}
float cfCoverSnow(float surface, vec2 xz) {
  float lo = cfCoverTexel(surface, 3).a, sgn = cfCoverTexel(surface, 2).a;
  if (lo > 0.999) return 1.0;
  float k = sgn > 0.5 ? cfCoverT : sgn < -0.5 ? 1.0 - cfCoverT : 0.0;
  if (abs(sgn) < 0.5) {
    // Patches, fading to their mean where a pixel spans a metre or more.
    float fw = length(fwidth(xz));
    k = mix(0.5, smoothstep(0.35, 0.65, cfCoverNoise(xz / 5.0 + 2.7)), 1.0 - smoothstep(1.0, 3.0, fw));
  }
  return mix(lo, 1.0, k);
}
`;
