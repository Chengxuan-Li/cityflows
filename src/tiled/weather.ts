import {
  Color,
  InstancedBufferGeometry,
  type Texture,
  Vector4,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
  Vector3,
  type PerspectiveCamera,
  type Scene,
  type WebGLRenderer,
} from 'three';
import {
  hexToLinear,
  lampColors,
  nightDepth,
  type SceneLight,
  type VisualSettings,
  type WeatherPreset,
} from '../render/lighting';
import { skyUniforms, type CieSky, type Weather } from '../render3d/effects';
import { falls, Precipitation } from '../render3d/precipitation';
import type { Element } from '../render3d/style-looks';
import type { StylePass } from '../render3d/style-pass';
import { weatherLight, weatherOf } from '../render3d/weather';
import { tiledLayer, type TiledClouds } from './clouds';
import { EASE_MS } from './light-ease';
import { seasonUniforms } from './season';
import { bankAmount, bankUniforms, kerbBanks } from './snow-banks';
import {
  createStreetReflections,
  streetGlsl,
  streetUniforms,
  type StreetReflections,
} from './street-reflections';
import { wetLamps, type LampMap } from './wet-lamps';

/**
 * TASK-581 (docs/decisions/2026-12-26-tiled-weather.md): the tiled view's weather beyond its light
 * and clouds, driven by the Look settings' weather and the day clock.
 *
 * - Rain and snow round the camera: the city mode's `Precipitation`, falling only under the
 *   clouds' cover, faded in and out over a switch; from high over the cloud base, rain shafts and
 *   snow veils under the deck instead (`Shafts`).
 * - Wet and snowy surfaces: amounts that build up and go over the day clock's time
 *   (`stepCover`), drawn by the seasons' shaders (`cfSnow`, `cfWet`) and, on everything else the
 *   drawn styles light, by `surfaceCoverCode` (style-pass.ts `surfaceCover`). Compiled in from
 *   the start: a weather change sets uniforms only.
 * - The weather's sky, visibility, fog height and cover eased over the light's ease (`EASE_MS`),
 *   and the cloud layer faded out and in (`cloudFade`).
 */

// --- Surfaces --------------------------------------------------------------------------------

/** How much water and snow lie on the surfaces, each 0 to 1: wet paving, the puddles' fill
 * (TASK-595) and the snow. */
export interface Cover {
  wet: number;
  puddles: number;
  snow: number;
}
/** Seconds of the day clock from none to full and back. Paving wets in a few minutes of moderate
 * rain and dries in about an hour after it; puddles fill over half an hour and drain or soak away
 * over two; moderate snow (1 to 2 cm an hour) whitens the ground in about an hour and a half and
 * lies for hours after (a few, under rain). */
export const coverTimes = {
  wetS: 8 * 60,
  dryS: 60 * 60,
  puddlesS: 30 * 60,
  drainS: 2 * 3600,
  snowS: 90 * 60,
  meltS: 6 * 3600,
  rainMeltS: 2 * 3600,
};
/** TASK-595: seconds of wall time from none to full, the fastest the surfaces rise whatever the
 * clock does, so a viewer who picks rain or snow sees them come (at the default x1 the clock's
 * times are minutes to an hour and a half of real time). An "after" weather (water or snow lying,
 * nothing falling: the viewer picked the ground's look) settles over the light's ease. Drying and
 * melting stay on the clock: a switch to a dry sky keeps the ground wet or white a while. */
export const coverWallTimes = {
  wetS: 20,
  puddlesS: 45,
  snowS: 60,
  settleS: EASE_MS / 1000,
};
/** The longest a step of the day clock counts, s: a clock set forward by hours lays what that
 * time would have. */
const MAX_STEP_S = 12 * 3600;

type CoverWeather = Pick<Weather, 'precipitation' | 'snowCover' | 'wetCover'>;

/** Where the surfaces settle under `weather`: rain, or an after rain's water lying (`wetCover`),
 * wets the paving and fills the puddles. */
export const coverTarget = (weather: CoverWeather): Cover => {
  const wet = weather.precipitation === 'rain' ? 1 : (weather.wetCover ?? 0);
  return { wet, puddles: wet, snow: weather.snowCover };
};

/** The surfaces `dtS` seconds of the day clock and `wallS` of wall time on, toward `weather`'s:
 * rising at the faster of `coverTimes`' and `coverWallTimes`' rates, falling at the clock's. */
export function stepCover(cover: Cover, weather: CoverWeather, dtS: number, wallS = 0): Cover {
  const to = coverTarget(weather);
  const t = coverTimes,
    w = coverWallTimes;
  const after = !weather.precipitation;
  const toward = (v: number, target: number, upS: number, wallUpS: number, downS: number) =>
    v < target
      ? Math.min(target, v + Math.max(dtS / upS, wallS / (after ? w.settleS : wallUpS)))
      : Math.max(target, v - dtS / downS);
  return {
    wet: toward(cover.wet, to.wet, t.wetS, w.wetS, t.dryS),
    puddles: toward(cover.puddles, to.puddles, t.puddlesS, w.puddlesS, t.drainS),
    snow: toward(
      cover.snow,
      to.snow,
      t.snowS,
      w.snowS,
      weather.precipitation === 'rain' ? t.rainMeltS : t.meltS,
    ),
  };
}

/** The seconds the day clock moved from `from` to `to` (wrapping at midnight); 0 when it was set
 * back, at most `MAX_STEP_S`. */
export function clockStep(from: number, to: number) {
  let dt = to - from;
  if (dt < -43_200) dt += 86_400;
  return Math.min(MAX_STEP_S, Math.max(0, dt));
}

/** The surface amounts the frame draws: `stepCover` on the day clock and the wall's (settled at
 * the first weather), shown through a short lag of wall time so a clock set forward does not pop. */
export function createCover(lagS = 0.3) {
  let state: Cover | null = null;
  let shown: Cover = { wet: 0, puddles: 0, snow: 0 };
  let clock: number | null = null;
  let wall: number | null = null;
  return {
    /** The weather at the day clock's `timeS` (s) and the wall's `nowMs`; returns the amounts shown. */
    at(weather: Weather, timeS: number, nowMs: number): Cover {
      if (!state || clock === null || wall === null) {
        state = coverTarget(weather);
        shown = { ...state };
      } else
        state = stepCover(
          state,
          weather,
          clockStep(clock, timeS),
          Math.max(0, nowMs - wall) / 1000,
        );
      const k = wall === null ? 1 : 1 - Math.exp(-Math.max(0, nowMs - wall) / 1000 / lagS);
      shown = {
        wet: shown.wet + (state.wet - shown.wet) * k,
        puddles: shown.puddles + (state.puddles - shown.puddles) * k,
        snow: shown.snow + (state.snow - shown.snow) * k,
      };
      clock = timeS;
      wall = nowMs;
      return shown;
    },
    get state() {
      return state;
    },
  };
}

/** The uniforms of the drawn styles' surface cover: snow, wetness and the puddles' fill, 0 to 1;
 * whether rain falls (its rings on the puddles) and a clock for them, s; TASK-595's lamps' map
 * (wet-lamps.ts) over `cfxLampsRect` (x and z of its corner, one over its width, m, and its texels
 * a side; z 0 without one) and the lamps' light. */
export const coverUniforms = {
  cfxSnow: { value: 0 },
  cfxWet: { value: 0 },
  cfxPuddle: { value: 0 },
  cfxRain: { value: 0 },
  cfxTime: { value: 0 },
  cfxLamps: { value: null as Texture | null },
  cfxLampsRect: { value: new Vector4(0, 0, 0, 0) },
  cfxLampLight: { value: new Vector3() },
  cfxCloud: { value: new Vector2() },
  // TASK-716: how much of the ploughed roads' slush shows (1 while snow falls, a trace after), and
  // the street's reflections (street-reflections.ts).
  cfxSlush: { value: 1 },
  ...streetUniforms,
  // Standard's (weather-standard.ts): how dark the night is, the sky's horizon and zenith, the
  // sun's colour and its direction in view space.
  cfxDark: { value: 0 },
  cfxSkyHorizon: { value: new Vector3() },
  cfxSkyZenith: { value: new Vector3() },
  cfxSunColour: { value: new Vector3() },
  cfxSunView: { value: new Vector3(0, 1, 0) },
};

/** Snow on what faces up and wet paving, on a lit variant's `base` (before the style's light) and
 * its reflections on `col` after it (the tail's `sw`, `wp`, `nv`, `shade`, `vViewPosition`). Snow
 * lies patchy as it begins (a 4 m and a 40 m noise, each giving way to its mean where a pixel
 * spans it) and whole by about two thirds of its fall; cleared paving (the roads) stays wet and
 * dark under it, with a little grey slush. Wet paving darkens (light caught in the water film);
 * TASK-595: water stands in the paving's low places (`cfxStanding`), darker again, and mirrors the
 * sky or, low down in a built-up street, its facades (`cfxMirror`), the sun's glint and after dark
 * the street lamps (`cfxLampsAlong`); while rain falls, rings on it. Wet paving without standing
 * water shows a little of the same, broadly. All give way as a pixel spans metres. */
export const coverGlslOf = (clouds: boolean) => `${clouds ? '#define CFX_CLOUDS\n' : ''}
uniform float cfxSnow, cfxWet, cfxPuddle, cfxRain, cfxTime;
uniform sampler2D cfxLamps;
uniform vec4 cfxLampsRect;
uniform vec3 cfxLampLight;
uniform vec2 cfxCloud;
uniform float cfxSlush;
${streetGlsl}
float cfxNoise(vec2 p, float span, float scale) {
  float k = smoothstep(0.25 * scale, scale, span);
  return k >= 1.0 ? 0.5 : mix(cfNoise(p / scale), 0.5, k);
}
// Where water stands on flat paving, 0 to 1: the low places of a broad (11 m) and a finer (3 m)
// relief, times \`scale\`, under a water line that falls as the puddles fill to \`pool\`. Far off,
// where the relief gives way to its mean, none stands.
float cfxStanding(vec2 p, float span, float pool, float scale) {
  float lie = 0.65 * cfxNoise(p + 41.0, span, 11.0 * scale) + 0.35 * cfxNoise(p + 7.0, span, 3.0 * scale);
  float line = mix(1.0, pool, cfxPuddle);
  float aa = 0.006 + 0.03 * span;
  return smoothstep(line - aa, line + aa, lie);
}
vec3 cfxCover(vec3 base, vec3 n, vec3 p, float span, float paved, float dark, float cleared, float holds, float pool, float scale, out float wet, out float pond) {
  // The snow's noise only while snow lies (a uniform branch).
  float lies = 0.0, slushy = 0.0;
  if (cfxSnow > 0.0) {
    float up = smoothstep(holds - 0.2, holds + 0.1, n.y);
    float patchy = 0.6 * cfxNoise(p.xz, span, 4.0) + 0.4 * cfxNoise(p.xz + 91.0, span, 40.0);
    lies = up * smoothstep(0.0, 0.25, cfxSnow * 1.45 - 0.4 * patchy - 0.05) * (1.0 - cleared);
    slushy = cleared * up * smoothstep(0.0, 0.3, cfxSnow);
  }
  wet = paved * max(cfxWet * smoothstep(0.5, 0.9, n.y), slushy) * (1.0 - lies);
  pond = pool > 0.0 && cfxPuddle > 0.0
    ? paved * smoothstep(0.96, 0.99, n.y) * cfxStanding(p.xz, span, pool, scale) * (1.0 - lies) : 0.0;
  // Standing water: most of the light goes into it.
  base *= mix(1.0, dark, max(wet, pond)) * mix(1.0, 0.45, pond);
  if (cfxSnow <= 0.0) return base;
  vec3 snow = vec3(0.84, 0.87, 0.92) * (0.93 + 0.1 * cfxNoise(p.xz + 17.0, span, 1.3));
  // At night under the snow's cloud the city's sodium glow, not the moon's blue, lights it.
  snow *= mix(vec3(1.0), vec3(0.78, 0.66, 0.56), styleDark);
  float slush = slushy * 0.3 * cfxSlush * smoothstep(0.45, 0.75, cfxNoise(p.xz + 5.0, span, 1.7));
  return mix(base, mix(vec3(0.5, 0.52, 0.55), snow, lies / max(lies + slush, 1e-4)), max(lies, slush));
}
// Rain's rings on standing water (wet-snow.ts cfwRipples): in each 0.6 m cell a ring grows from a
// random point 1.2 times a second, in two offset layers; none where a pixel spans decimetres.
vec2 cfxRipples(vec2 p, float span) {
  float fade = 1.0 - smoothstep(0.04, 0.25, span);
  if (fade <= 0.0) return vec2(0.0);
  vec2 slope = vec2(0.0);
  for (int k = 0; k < 2; k++) {
    vec2 q = p / 0.6 + vec2(0.5, 0.25) * float(k);
    vec2 cell = floor(q);
    vec2 d = fract(q) - 0.5 - (vec2(cfHash2(cell + 1.7), cfHash2(cell + 9.2)) - 0.5) * 0.3;
    float phase = fract(cfxTime * 1.2 + cfHash2(cell + 4.1 * float(k + 1)));
    float r = length(d);
    float x = (r - 0.32 * phase) / 0.035;
    slope += d / max(r, 1e-3) * sin(x * 3.14159) * exp(-x * x) * (1.0 - phase);
  }
  return slope * 0.12 * fade;
}
// What water on the ground at p mirrors along r: the style's sky by height (dark after dark), with
// \`clouds\` the clouds' layer where r meets its base (\`cfxCloud\`: its strength and base, m),
// and low down where the ground is built up the street's facades, lit as the surface is (\`lit\`:
// its light over its albedo) by day, dark at night.
vec3 cfxStreetGlow = vec3(0.0);
vec3 cfxMirror(vec3 p, vec3 r, vec3 lit, bool clouds) {
  float h = max(r.y, 0.0);
  vec3 sky = mix(styleHorizon, styleZenith, smoothstep(0.0, 0.6, h));
#ifdef CFX_CLOUDS
  if (clouds && cfxCloud.x > 0.0 && h > 0.04) {
    float c = smoothstep(0.25, 0.75, cloudCoverAt(p.xz + r.xz * (max(cfxCloud.y - p.y, 50.0) / h), 1.0));
    sky = mix(sky, vec3(dot(styleHorizon, vec3(0.3, 0.55, 0.15))) * 1.15, c * cfxCloud.x);
  }
#endif
  sky *= 1.0 - 0.92 * styleDark;
  float walls = cfBuilt(p.xz + normalize(r.xz + 1e-5) * 14.0) * (1.0 - smoothstep(0.08, 0.45, h));
  vec3 facade = mix(lit * vec3(0.4, 0.38, 0.36), vec3(0.035, 0.03, 0.025), styleDark);
  // TASK-716: the street itself where the last frame shows it (street-reflections.ts): sharp in a
  // puddle (\`clouds\`), a glossy blur on wet paving.
  vec4 street = cfxStreet(p, r, clouds ? 0.0 : 0.05);
  // After dark what shines in it (lit windows, lamps, lights) shines on in the wet: its glow over
  // the street's (added where the surface takes it, \`cfxStreetGlow\`).
  cfxStreetGlow = street.a * max(street.rgb - 0.5, 0.0) * styleDark;
  return mix(mix(sky, facade, 0.8 * walls), street.rgb, street.a);
}
// The street lamps mirrored from p along r (wet-lamps.ts: each lamp a small spot at its head's
// height, 8 m, in a mipmapped map): looked up where r reaches that height, blurred across by the
// surface's roughness (an angle, rad) times the distance and along by that over r's height, the
// streak a glossy reflection draws toward the viewer, in four taps along it.
vec3 cfxLampsAlong(vec3 p, vec3 r, float rough) {
  if (r.y < 0.03 || cfxLampsRect.z <= 0.0) return vec3(0.0);
  float d = 8.0 / r.y;
  vec2 dir = normalize(r.xz + 1e-5);
  vec2 q = p.xz + r.xz * d;
  float across = rough * d, along = across / r.y;
  float lod = max(0.0, log2(max(across, along / 3.0) * cfxLampsRect.z * cfxLampsRect.w));
  float sum = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 uv = (q + dir * along * (float(i) - 1.5) / 1.5 - cfxLampsRect.xy) * cfxLampsRect.z;
    if (all(greaterThan(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0))))
      sum += textureLod(cfxLamps, uv, lod).r;
  }
  // A blur spreads a lamp's light over four times the texels a level: a quarter of that given
  // back, so a glossy streak is broader and dimmer than a puddle's image but still shows.
  return cfxLampLight * sum * 0.25 * min(exp2(0.5 * lod), 4.0);
}
`;

/** Each element's rule: whether paving takes water, its albedo wet over dry, whether snow is
 * cleared off it (1 the roads, a half the walks and decks), the upward share of the normal from
 * which snow lies whole, and TASK-595's water line when the puddles are full (0: none; about 0.6
 * stands in a sixth of the flat paving, higher less). Water, vehicles, trees (the seasons' shaders
 * snow them) and aircraft take none. */
type CoverRule = {
  paved: number;
  dark: number;
  cleared: number;
  holds: number;
  pool: number;
  /** The scale of the relief puddles lie in, times a street's (roofs: smaller, fewer). */
  relief?: number;
};
const coverRules: Partial<Record<Element, CoverRule>> = {
  road: { paved: 1, dark: 0.42, cleared: 1, holds: 0.85, pool: 0.6 },
  airside: { paved: 1, dark: 0.5, cleared: 1, holds: 0.85, pool: 0.64 },
  marking: { paved: 1, dark: 0.7, cleared: 1, holds: 0.85, pool: 0.6 },
  walk: { paved: 1, dark: 0.5, cleared: 0.5, holds: 0.85, pool: 0.63 },
  deck: { paved: 1, dark: 0.55, cleared: 0.5, holds: 0.85, pool: 0.66 },
  building: { paved: 1, dark: 0.6, cleared: 0, holds: 0.6, pool: 0.66, relief: 0.4 },
  ground: { paved: 0.4, dark: 0.85, cleared: 0, holds: 0.75, pool: 0 },
  surroundings: { paved: 0.4, dark: 0.85, cleared: 0, holds: 0.75, pool: 0 },
  place: { paved: 0.4, dark: 0.85, cleared: 0, holds: 0.75, pool: 0 },
  rail: { paved: 0.3, dark: 0.85, cleared: 0, holds: 0.75, pool: 0 },
  furniture: { paved: 0.5, dark: 0.85, cleared: 0, holds: 0.7, pool: 0 },
  other: { paved: 0.6, dark: 0.8, cleared: 0, holds: 0.7, pool: 0 },
};

/** The names the cover's code reads and writes: the drawn tail's (`fragmentTail`), or Standard's
 * (weather-standard.ts). */
export interface CoverNames {
  base: string;
  col: string;
  wp: string;
  sw: string;
  shade: string;
  sunColour: string;
  sunView: string;
  night: string;
}
const drawnNames: CoverNames = {
  base: 'base',
  col: 'col',
  wp: 'wp',
  sw: 'sw',
  shade: 'shade',
  sunColour: 'styleSunColour',
  sunView: 'styleSunView',
  night: 'styleNight',
};

/** Element `e`'s rule (`coverRules`), or undefined. */
export const coverRuleOf = (e: Element) => coverRules[e];

/** The drawn tail's code for element `e`, or null. Not on a material that defines CF_SEASON (the
 * seasons' ground draws the same snow itself). `v`: the names it uses (Standard's differ). */
export function surfaceCoverCode(
  e: Element,
  v: CoverNames = drawnNames,
): { before: string; after: string } | null {
  const r = coverRules[e];
  if (!r) return null;
  const f = (x: number) => x.toFixed(2);
  return {
    before: `#ifndef CF_SEASON
    float cfxWetK = 0.0, cfxPondK = 0.0;
    float cfxSpan = length(fwidth(${v.wp}.xz));
    if (cfxSnow > 0.0 || cfxWet > 0.0 || cfxPuddle > 0.0)
      ${v.base} = cfxCover(${v.base}, ${v.sw}, ${v.wp}, cfxSpan, ${f(r.paved)}, ${f(r.dark)}, ${f(r.cleared)}, ${f(r.holds)}, ${f(r.pool)}, ${f(r.relief ?? 1)}, cfxWetK, cfxPondK);
    #endif`,
    after: `#ifndef CF_SEASON
    if (cfxWetK > 0.0 || cfxPondK > 0.0) {
      vec3 cfxV = normalize(cameraPosition - ${v.wp});
      vec3 cfxN = ${v.sw};
      if (cfxPondK > 0.0 && cfxRain > 0.0) {
        vec2 cfxS = cfxRipples(${v.wp}.xz, cfxSpan) * cfxRain;
        cfxN = normalize(mix(${v.sw}, vec3(-cfxS.x, 1.0, -cfxS.y), cfxPondK));
      }
      float cfxF = 0.02 + 0.98 * pow(1.0 - clamp(dot(cfxN, cfxV), 0.0, 1.0), 5.0);
      vec3 cfxR = reflect(-cfxV, cfxN);
      // Puddles mirror far out (giving way from 2 to 14 m a pixel); wet paving's sheen nearer.
      float cfxPond = cfxPondK * (1.0 - smoothstep(2.0, 14.0, cfxSpan));
      float cfxSheen = (1.0 - cfxPondK) * cfxWetK * (1.0 - smoothstep(0.5, 6.0, cfxSpan));
      float cfxK = cfxPond * clamp(1.5 * cfxF, 0.08, 0.8) + cfxSheen * min(cfxF, 0.3) * 0.5;
      // (The clouds' layer only in puddles: on wet paving's faint sheen it does not show.)
      if (cfxK > 0.002)
        ${v.col} = mix(${v.col}, cfxMirror(${v.wp}, cfxR, ${v.col} / max(${v.base}, vec3(0.02)), cfxPond > 0.0), cfxK);
      // The sun's glint: sharp on still water, broad on wet paving.
      vec3 cfxNv = normalize((viewMatrix * vec4(cfxN, 0.0)).xyz);
      float cfxG = max(dot(reflect(normalize(vViewPosition), cfxNv), ${v.sunView}), 0.0);
      ${v.col} += ${v.sunColour} * ${v.shade} * (1.0 - ${v.night}) * (cfxPond * 4.0 * pow(cfxG, 900.0) + cfxSheen * 1.2 * pow(cfxG, 48.0));
      // The street lamps after dark: a sharp image in a puddle, a glossy streak toward the viewer
      // on wet paving.
      if (cfxLampLight.r > 0.0)
        ${v.col} +=
          cfxPond * (0.3 + cfxF) * 1.5 * cfxLampsAlong(${v.wp}, cfxR, 0.012) +
          cfxSheen * 0.6 * cfxLampsAlong(${v.wp}, cfxR, 0.045);
      // TASK-716: the lights the street's reflection met, on: their streaks on wet asphalt.
      ${v.col} += (cfxPond * 0.5 + cfxSheen * 1.5) * cfxStreetGlow;
    }
    #endif`,
  };
}

// --- The weather's light -----------------------------------------------------------------------

/** The light under `weather` in the tiled view: the city's (render3d/weather.ts `weatherLight`),
 * but after dark a cloud hides the moon rather than spreading its light over the sky's. That
 * moves a share of the direct light into the sky's, and the moon's is three times the night sky's:
 * every cloudy night was lit brighter and bluer than a clear one. By the artificial light's share,
 * so it eases through dusk. */
export function tiledWeatherLight(lit: SceneLight, weather: Weather): SceneLight {
  const w = weatherLight(lit, weather);
  const moon = (w.skyFromSun ?? 0) * lit.artificial;
  return moon > 0
    ? { ...w, skyIntensity: w.skyIntensity - moon, skyFromSun: w.skyFromSun! - moon }
    : w;
}

// --- The weather's air, eased ------------------------------------------------------------------

/** The fog's scale height under each weather, m, at the viewer's default height (600 m: the
 * viewer's own setting scales it): a radiation fog lies in the lowest 100 to 300 m, falling snow
 * and rain thin the air under their cloud base; the rest keep the viewer's. */
export const fogHeightOf: Partial<Record<WeatherPreset, number>> = {
  fog: 120,
  snow: 220,
  rain: 350,
};

/** What of the weather eases between two: the sky's pattern and blue, the visibility, the fog's
 * scale height and the cloud cover. */
export interface Air {
  sky: CieSky;
  blue: number;
  visibilityM: number;
  heightM: number;
  cover: number;
}

/** The air under `preset` with the viewer's fog settings. */
export function airOf(
  preset: WeatherPreset,
  visual: Pick<VisualSettings, 'fogDistance' | 'fogHeight'>,
): Air {
  const w = weatherOf[preset];
  return {
    sky: w.sky,
    blue: w.blue,
    visibilityM: w.visibilityM * visual.fogDistance,
    heightM: ((fogHeightOf[preset] ?? 600) * visual.fogHeight) / 600,
    cover: w.clouds?.cover ?? 0,
  };
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Between two airs: the sky's parameters and cover linearly, the visibility and the height in
 * their logarithms (fog thickens by factors). */
export function mixAir(a: Air, b: Air, t: number): Air {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const sky = {} as CieSky;
  for (const k of ['a', 'b', 'c', 'd', 'e'] as const) sky[k] = mix(a.sky[k], b.sky[k], t);
  return {
    sky,
    blue: mix(a.blue, b.blue, t),
    visibilityM: Math.exp(mix(Math.log(a.visibilityM), Math.log(b.visibilityM), t)),
    heightM: Math.exp(mix(Math.log(a.heightM), Math.log(b.heightM), t)),
    cover: mix(a.cover, b.cover, t),
  };
}

/** The air drawn, eased from where it stands to the target over `EASE_MS` (smoothstep), as the
 * light is (light-ease.ts). */
export function createAirEase(easeMs = EASE_MS) {
  let shown: Air | null = null;
  let from: { air: Air; startMs: number } | null = null;
  return {
    jump(nowMs: number) {
      if (shown) from = { air: shown, startMs: nowMs };
    },
    at(target: Air, nowMs: number): Air {
      const k = from ? (nowMs - from.startMs) / easeMs : 1;
      if (!from || k >= 1) {
        from = null;
        return (shown = target);
      }
      return (shown = mixAir(from.air, target, smooth(Math.max(0, k))));
    },
    get easing() {
      return from !== null;
    },
  };
}

/** The cloud layer over a switch: the old one fades out and the new one in, each over half the
 * ease (a deck to a deck fades to 0.3 only: the sky stays grey). `t` from 0 to 1 over the ease;
 * returns which layer shows and its opacity. */
export function cloudFade(t: number, deckToDeck: boolean) {
  if (t >= 1) return { next: true, opacity: 1 };
  const low = deckToDeck ? 0.3 : 0;
  const k = smooth(Math.min(1, Math.abs(2 * Math.max(0, t) - 1)));
  return { next: t >= 0.5, opacity: low + (1 - low) * k };
}

// --- Rain and snow -----------------------------------------------------------------------------

/** The particles round the camera by kind, and the streaks' opacity and their share of the sky's
 * horizon: more and lighter than the city's (`falls`), whose streaks hardly showed over the tiled
 * view's grey rainy light. */
export const tiledFalls = {
  rain: { count: 20_000, opacity: 0.6, horizon: 0.8 },
  snow: { count: falls.snow.count, opacity: falls.snow.opacity, horizon: 0 },
};
/** The particles round the camera a preset brings, by kind. */
export function fallCounts(preset: WeatherPreset): { rain: number; snow: number } {
  const kind = weatherOf[preset].precipitation;
  return {
    rain: kind === 'rain' ? tiledFalls.rain.count : 0,
    snow: kind === 'snow' ? tiledFalls.snow.count : 0,
  };
}

/** Where the particles give way to the shafts: from 1.5 to 3 times the cloud base over the ground
 * under the camera's subject (a camera that far over the base sees the fall from outside it). */
export function nearFall(cameraY: number, groundY: number, baseM: number) {
  const h = cameraY - groundY,
    b = Math.max(100, baseM - groundY);
  const t = Math.min(1, Math.max(0, (h - 1.5 * b) / (1.5 * b)));
  return 1 - smooth(t);
}

/** The city's fall patched for the tiled view: a particle shows only under the clouds' cover (the
 * field's `cloudCoverAt`, while a layer is drawn). */
function tiledFall(field: TiledClouds['field']) {
  const fall = new Precipitation();
  const m = fall.mesh.material;
  Object.assign(m.uniforms, field.uniforms, { fallUnder: { value: 0 } });
  m.vertexShader = m.vertexShader
    .replace('varying vec2 vUv;', `${field.glsl}\nuniform float fallUnder;\nvarying vec2 vUv;`)
    .replace(
      'vFade = 1.0 - smoothstep(0.7, 1.0, far);',
      `vFade = 1.0 - smoothstep(0.7, 1.0, far);
  if (fallUnder > 0.5) vFade *= smoothstep(0.12, 0.4, cloudCoverAt(p.xz, 2.0));`,
    );
  return fall;
}

/** Rain shafts and snow veils seen from far: camera-facing curtains on a world grid round the
 * camera, from below the ground to the cloud base, where the clouds cover, streaked, faded near
 * the camera and far out. */
const SHAFT_GRID = 33;
const SHAFT_STEP_M = 3000;
const shaftVertex = `
uniform vec3 shaftCentre;
uniform vec2 shaftSpan;
varying float vSeed;
uniform float shaftOn, shaftStep, shaftUnder;
varying vec2 vUv;
varying float vAlpha;
FIELD_GLSL
float shaftHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  float n = ${SHAFT_GRID.toFixed(1)};
  vec2 cell = vec2(mod(float(gl_InstanceID), n), floor(float(gl_InstanceID) / n)) - floor(n / 2.0);
  vec2 home = floor(shaftCentre.xz / shaftStep) + cell;
  float h = shaftHash(home), g = shaftHash(home + 7.3);
  vec2 at = (home + vec2(h, g)) * shaftStep;
  float cover = shaftUnder > 0.5 ? smoothstep(0.3, 0.8, cloudCoverAt(at, 3.0)) : 1.0;
  float d = length(at - cameraPosition.xz);
  // About half the cells carry a shaft, each of its own strength: a deck's rain falls in bands.
  float k = shaftHash(home + 3.1);
  vAlpha = shaftOn * cover * step(0.45, k) * (0.3 + 0.7 * k)
    * smoothstep(1500.0, 5000.0, d) * (1.0 - smoothstep(55000.0, 80000.0, d));
  // Facing the camera about the vertical.
  vec2 toward = normalize(cameraPosition.xz - at + vec2(1e-3));
  vec2 side = vec2(-toward.y, toward.x);
  float width = shaftStep * (0.7 + 0.8 * g);
  vec3 p = vec3(at + side * position.x * width, mix(shaftSpan.x, shaftSpan.y, position.y + 0.5));
  p = vec3(p.x, p.z, p.y);
  vUv = vec2(position.x * 2.0, position.y + 0.5);
  vSeed = h * 37.0;
  gl_Position = vAlpha > 0.003 ? projectionMatrix * viewMatrix * vec4(p, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;
const shaftFragment = `
uniform vec3 shaftColour;
uniform float shaftOpacity, shaftStreak;
varying vec2 vUv;
varying float vSeed;
varying float vAlpha;
float shaftNoise(float x) {
  float i = floor(x), f = fract(x);
  float a = fract(sin(i * 12.9898) * 43758.5453), b = fract(sin((i + 1.0) * 12.9898) * 43758.5453);
  return mix(a, b, f * f * (3.0 - 2.0 * f));
}
void main() {
  float across = 1.0 - smoothstep(0.3, 1.0, abs(vUv.x));
  float x = vUv.x + vSeed;
  // Rain falls in streaks; snow in a soft veil.
  float streaks = mix(1.0, 0.45 + 0.9 * shaftNoise(x * 9.0) * shaftNoise(x * 23.0 + 4.0), shaftStreak);
  float y = vUv.y;
  float height = smoothstep(0.0, 0.35, y) * (1.0 - smoothstep(0.85, 1.0, y));
  float alpha = shaftOpacity * vAlpha * across * streaks * height;
  if (alpha < 0.003) discard;
  gl_FragColor = vec4(shaftColour, alpha);
}`;

function createShafts(field: TiledClouds['field']) {
  const quad = new PlaneGeometry(1, 1);
  const geometry = new InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.getAttribute('position'));
  geometry.instanceCount = SHAFT_GRID * SHAFT_GRID;
  const material = new ShaderMaterial({
    uniforms: {
      ...field.uniforms,
      shaftCentre: { value: new Vector3() },
      shaftSpan: { value: new Vector2(0, 1) },
      shaftOn: { value: 0 },
      shaftStep: { value: SHAFT_STEP_M },
      shaftUnder: { value: 0 },
      shaftColour: { value: new Color() },
      shaftOpacity: { value: 0.3 },
      shaftStreak: { value: 1 },
    },
    vertexShader: shaftVertex.replace('FIELD_GLSL', field.glsl),
    fragmentShader: shaftFragment,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'weather shafts';
  mesh.frustumCulled = false;
  mesh.renderOrder = 940_000;
  mesh.visible = false;
  mesh.raycast = () => {};
  return mesh;
}

/** Linear colour `c` scaled. */
const linear = (hex: number, k = 1) =>
  hexToLinear(hex).map((v) => v * k) as [number, number, number];

/** How bright a lamp's image in wet paving is, times the lamps' colour and level (the map's spot
 * is 1 at a lamp; a puddle shows about this times its Fresnel, wet asphalt less). */
const LAMP_GLINT = 1.6;

/** The tiled view's weather in `scene`, drawn in `styles`, under `clouds`; `lamps`, the street
 * lamps' map the wet paving mirrors (wet-lamps.ts). */
export function createTiledWeather(
  scene: Scene,
  camera: PerspectiveCamera,
  styles: StylePass,
  clouds: TiledClouds,
  lamps: LampMap = wetLamps,
  street: StreetReflections = createStreetReflections(),
) {
  // The clouds' field (clouds.ts, made before the weather) for what the puddles mirror.
  styles.surfaceCover = {
    glsl: coverGlslOf(!!styles.cloudShade),
    uniforms: coverUniforms,
    code: surfaceCoverCode,
  };
  // The height fog from the eye: no edge where it would start at the subject.
  styles.fogNear = 0;
  const field = clouds.field;
  const fallen = { rain: tiledFall(field), snow: tiledFall(field) };
  const shafts = createShafts(field);
  scene.add(fallen.rain.mesh, fallen.snow.mesh, shafts);

  let visual: VisualSettings | null = null;
  let preset: WeatherPreset = 'clear';
  const air = createAirEase();
  let targetAir: Air | null = null;
  let shownAir: Air | null = null;
  /** The weather the clouds draw over a switch, and when the switch began. */
  let cloudPreset: WeatherPreset = 'clear';
  let switchFrom: { preset: WeatherPreset; startMs: number } | null = null;
  let cloudOpacity = 1;
  const cover = createCover();
  /** Each kind's share of its particles shown, eased over a switch. */
  const amount = { rain: 0, snow: 0 };
  let amountMs: number | null = null;
  let light: SceneLight | null = null;
  let dayTimeS = 0;
  let firstAmounts = true;
  /** Whether a frame was drawn: the page's first settings (before it) are taken at once. */
  let framed = false;
  /** TASK-716: whether the wet surfaces mirror the street this frame (street-reflections.ts). */
  let streetWanted = false;
  /** TASK-735: whether the drawn styles' variants take the surfaces' code (style-pass.ts
   * `setCover`): the surfaces' weather on and water or snow lying, or the weather laying some. */
  let coverWanted = false;
  const lays = (next: VisualSettings) => {
    const t = coverTarget(weatherOf[next.weather]);
    return next.surfaceWeather && Math.max(t.wet, t.puddles, t.snow) > 0;
  };

  /** The fall's colour by the light drawn: the city's (the sky's horizon for rain, a white surface's
   * light for snow) and the street lamps' after dark. */
  function lightFall() {
    if (!light) return;
    const lamps = linear(lampColors.street, 0.15 * light.lamps);
    for (const kind of ['rain', 'snow'] as const) {
      const fall = fallen[kind];
      fall.setWeather(weatherOf[kind], light);
      const u = fall.mesh.material.uniforms;
      u.fallOpacity!.value = tiledFalls[kind].opacity;
      const c = u.fallColour!.value as Vector3;
      if (kind === 'rain')
        c.copy(skyUniforms.skyHorizon.value).multiplyScalar(tiledFalls.rain.horizon);
      c.set(c.x + lamps[0], c.y + lamps[1], c.z + lamps[2]);
    }
    const s = shafts.material.uniforms;
    // The shafts: the rain's grey under the deck, the snow's lighter veil, dimmed with the night.
    const level = 1 - 0.85 * nightDepth(light);
    const sky = linear(light.sky, 0.5 * level * Math.min(2, light.skyIntensity + 0.6));
    (s.shaftColour!.value as Color).setRGB(sky[0], sky[1], sky[2]);
  }

  return {
    /** The Look settings: the weather and its options. */
    setVisual(next: VisualSettings, nowMs = performance.now()) {
      if (framed && next.weather !== preset) {
        // A switch mid-way starts the clouds' fade again from the layer shown.
        switchFrom = { preset: cloudPreset, startMs: nowMs };
        air.jump(nowMs);
      }
      visual = next;
      preset = next.weather;
      targetAir = airOf(preset, next);
      // (Before the first frame too: the first programs compile as the weather wants them.)
      if (lays(next)) coverWanted = true;
    },
    /** The day clock's time, s (the surfaces move with it). */
    time(timeS: number) {
      dayTimeS = timeS;
    },
    /** The light drawn (for the fall's colour). */
    lit(next: SceneLight) {
      light = next;
      lightFall();
      // Standard's surfaces (weather-standard.ts): the night, the sky (set just before) and sun.
      const u = coverUniforms;
      u.cfxDark.value = nightDepth(next);
      u.cfxSkyHorizon.value.copy(skyUniforms.skyHorizon.value);
      u.cfxSkyZenith.value.copy(skyUniforms.skyHorizon.value).multiplyScalar(0.7);
      u.cfxSunColour.value.set(
        ...linear(next.sunColor, next.sunIntensity * (next.shadows ? 1 : 0)),
      );
    },
    /** The sky's weather: the target's with the eased air. */
    sky(): Weather {
      const w = weatherOf[preset];
      return shownAir ? { ...w, sky: shownAir.sky, blue: shownAir.blue } : w;
    },
    /** The weather the clouds draw now (the old one until half way through a switch) and the
     * Look settings to give them with it. */
    cloudWeather(): { visual: VisualSettings; weather: Weather } {
      return {
        visual: cloudPreset === visual!.weather ? visual! : { ...visual!, weather: cloudPreset },
        weather: weatherOf[cloudPreset],
      };
    },
    /** Whether the air or the clouds are easing (the sky is set each frame meanwhile). */
    get easing() {
      return air.easing || switchFrom !== null;
    },
    get cloudOpacity() {
      return cloudOpacity;
    },
    /** Each frame before drawing: the air, the clouds' fade, the surfaces and the fall. */
    frame(renderer: WebGLRenderer, target: Vector3, nowMs = performance.now()) {
      if (!visual || !targetAir) return;
      framed = true;
      shownAir = air.at(targetAir, nowMs);
      styles.fog.visibilityM = shownAir.visibilityM;
      styles.fog.heightM = shownAir.heightM;
      styles.fog.cover = shownAir.cover;
      styles.fog.wet = !!weatherOf[preset].precipitation;
      // The clouds: the old layer out, the new one in.
      if (switchFrom) {
        const t = (nowMs - switchFrom.startMs) / EASE_MS;
        const a = tiledLayer(switchFrom.preset, weatherOf[switchFrom.preset]),
          b = tiledLayer(preset, weatherOf[preset]);
        const deck = !!a && !!b && a.genus !== 'cumulus' && b.genus !== 'cumulus';
        const fade = cloudFade(t, deck);
        cloudPreset = fade.next ? preset : switchFrom.preset;
        cloudOpacity = fade.opacity;
        if (t >= 1) switchFrom = null;
      } else {
        cloudPreset = preset;
        cloudOpacity = 1;
      }
      // The surfaces, over the day clock.
      const c = cover.at(weatherOf[preset], dayTimeS, nowMs);
      const on = visual.surfaceWeather ? 1 : 0;
      seasonUniforms.cfSnow.value = coverUniforms.cfxSnow.value = c.snow * on;
      seasonUniforms.cfWet.value = coverUniforms.cfxWet.value = c.wet * on;
      coverUniforms.cfxPuddle.value = c.puddles * on;
      // (A thousandth: the amounts shown ease toward the state's and reach 0 only in the limit.)
      coverWanted = lays(visual) || (on > 0 && Math.max(c.wet, c.puddles, c.snow) > 1e-3);
      coverUniforms.cfxRain.value = weatherOf[preset].precipitation === 'rain' ? 1 : 0;
      coverUniforms.cfxTime.value = (nowMs / 1000) % 1000;
      // TASK-716: the ploughed roads after snow are wet asphalt with a trace of slush; the banks
      // along the kerbs rise with the snow and thin over the day after it (snow-banks.ts); the wet
      // surfaces mirror the street while anything is wet and the reflected scene is on.
      const afterSnow = preset === 'afterSnow';
      coverUniforms.cfxSlush.value = afterSnow ? 0.15 : 1;
      bankUniforms.cfxBank.value = bankAmount(c.snow, afterSnow, dayTimeS, on > 0);
      streetWanted = on > 0 && visual.waterScene && Math.max(c.wet, c.puddles, c.snow) > 0.01;
      if (light)
        coverUniforms.cfxSunView.value
          .set(...light.sun)
          .normalize()
          .transformDirection(camera.matrixWorldInverse);
      // TASK-595: the lamps mirrored in the wet after dark, from their map round the target.
      const lampLevel = light?.lamps ?? 0;
      const mirrored = on > 0 && lampLevel > 0 && Math.max(c.wet, c.puddles, c.snow) > 0.01;
      if (mirrored) {
        lamps.update(target.x, target.z, nowMs);
        coverUniforms.cfxLamps.value = lamps.texture;
        coverUniforms.cfxLampsRect.value.set(...lamps.rect);
      }
      const glint = linear(lampColors.street, mirrored ? LAMP_GLINT * lampLevel : 0);
      coverUniforms.cfxLampLight.value.set(...glint);
      const cloudLayer = visual.clouds ? tiledLayer(preset, weatherOf[preset]) : null;
      coverUniforms.cfxCloud.value.set(
        cloudLayer ? cloudOpacity * (1 - (light?.artificial ?? 0)) : 0,
        cloudLayer?.baseM ?? 1000,
      );
      // The fall: each kind toward its share over the ease (at once at the first weather).
      const counts = fallCounts(preset);
      const dt = amountMs === null ? 0 : Math.max(0, nowMs - amountMs) / EASE_MS;
      amountMs = nowMs;
      for (const kind of ['rain', 'snow'] as const) {
        const to = counts[kind] > 0 && visual.precipitation ? 1 : 0;
        amount[kind] = firstAmounts
          ? to
          : to > amount[kind]
            ? Math.min(to, amount[kind] + dt)
            : Math.max(to, amount[kind] - dt);
      }
      firstAmounts = false;
      const layer = clouds.field.layer;
      const base = weatherOf[preset].clouds?.baseM ?? layer?.baseM ?? 1000;
      const near = nearFall(camera.position.y, target.y, base);
      const time = nowMs / 1000;
      for (const kind of ['rain', 'snow'] as const) {
        const k = smooth(amount[kind]) * near;
        const fall = fallen[kind];
        const shows = fall.update(renderer, camera, time, k > 0.01);
        fall.mesh.geometry.instanceCount = Math.round(tiledFalls[kind].count * k);
        fall.mesh.material.uniforms.fallUnder!.value = layer ? 1 : 0;
        void shows;
      }
      // The shafts: whichever kind falls (rain's streaks, snow's veil), where the particles go.
      const rain = smooth(amount.rain),
        snow = smooth(amount.snow);
      const far = (1 - near) * Math.max(rain, snow);
      shafts.visible = far > 0.01;
      if (shafts.visible) {
        const s = shafts.material.uniforms;
        (s.shaftCentre!.value as Vector3).copy(camera.position);
        (s.shaftSpan!.value as Vector2).set(target.y - 300, base);
        s.shaftOn!.value = far;
        s.shaftUnder!.value = layer ? 1 : 0;
        s.shaftStreak!.value = rain >= snow ? 1 : 0;
        s.shaftOpacity!.value = rain >= snow ? 0.25 : 0.22;
      }
    },
    /** TASK-716: before a drawn-style frame, the last one copied for the street's reflections
     * (style-pass.ts `lastFrame`) while they are wanted; returns whether they draw this frame. */
    beforeDraw(renderer: WebGLRenderer, last: Parameters<StreetReflections['capture']>[1]) {
      return street.capture(renderer, last, camera, streetWanted);
    },
    /** TASK-735: whether the surfaces' code is wanted in the drawn styles' variants. */
    wantsCover() {
      return coverWanted;
    },
    /** For the page's tests: the amounts drawn. */
    stats() {
      return {
        slush: coverUniforms.cfxSlush.value,
        banks: kerbBanks.stats(),
        street: street.stats(),
        preset,
        snow: coverUniforms.cfxSnow.value,
        wet: coverUniforms.cfxWet.value,
        puddles: coverUniforms.cfxPuddle.value,
        lampsMirrored: coverUniforms.cfxLampLight.value.x > 0 ? lamps.lamps : 0,
        rain: fallen.rain.mesh.visible ? fallen.rain.mesh.geometry.instanceCount : 0,
        flakes: fallen.snow.mesh.visible ? fallen.snow.mesh.geometry.instanceCount : 0,
        shafts: shafts.visible ? shafts.material.uniforms.shaftOn!.value : 0,
        cloudOpacity,
      };
    },
    dispose() {
      street.dispose();
      for (const fall of Object.values(fallen)) fall.dispose();
      shafts.geometry.dispose();
      shafts.material.dispose();
    },
  };
}
export type TiledWeather = ReturnType<typeof createTiledWeather>;
