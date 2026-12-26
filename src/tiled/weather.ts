import {
  Color,
  InstancedBufferGeometry,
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
import { weatherOf } from '../render3d/weather';
import { tiledLayer, type TiledClouds } from './clouds';
import { EASE_MS } from './light-ease';
import { seasonUniforms } from './season';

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

/** How much water and snow lie on the surfaces, each 0 to 1. */
export interface Cover {
  wet: number;
  snow: number;
}
/** Seconds of the day clock from none to full and back. Paving wets in a few minutes of moderate
 * rain and dries in about an hour after it; moderate snow (1 to 2 cm an hour) whitens the ground in
 * about an hour and a half and lies for hours after (a few, under rain). */
export const coverTimes = {
  wetS: 8 * 60,
  dryS: 60 * 60,
  snowS: 90 * 60,
  meltS: 6 * 3600,
  rainMeltS: 2 * 3600,
};
/** The longest a step of the day clock counts, s: a clock set forward by hours lays what that
 * time would have. */
const MAX_STEP_S = 12 * 3600;

/** Where the surfaces settle under `weather`. */
export const coverTarget = (weather: Pick<Weather, 'precipitation' | 'snowCover'>): Cover => ({
  wet: weather.precipitation === 'rain' ? 1 : 0,
  snow: weather.snowCover,
});

/** The surfaces `dtS` seconds of the day clock on, toward `weather`'s at `coverTimes`' rates. */
export function stepCover(
  cover: Cover,
  weather: Pick<Weather, 'precipitation' | 'snowCover'>,
  dtS: number,
): Cover {
  const to = coverTarget(weather);
  const t = coverTimes;
  const toward = (v: number, target: number, upS: number, downS: number) =>
    v < target ? Math.min(target, v + dtS / upS) : Math.max(target, v - dtS / downS);
  return {
    wet: toward(cover.wet, to.wet, t.wetS, t.dryS),
    snow: toward(cover.snow, to.snow, t.snowS, to.wet > 0 ? t.rainMeltS : t.meltS),
  };
}

/** The seconds the day clock moved from `from` to `to` (wrapping at midnight); 0 when it was set
 * back, at most `MAX_STEP_S`. */
export function clockStep(from: number, to: number) {
  let dt = to - from;
  if (dt < -43_200) dt += 86_400;
  return Math.min(MAX_STEP_S, Math.max(0, dt));
}

/** The surface amounts the frame draws: `stepCover` on the day clock (settled at the first
 * weather), shown through a short lag of wall time so a clock set forward does not pop. */
export function createCover(lagS = 0.3) {
  let state: Cover | null = null;
  let shown: Cover = { wet: 0, snow: 0 };
  let clock: number | null = null;
  let wall: number | null = null;
  return {
    /** The weather at the day clock's `timeS` (s) and the wall's `nowMs`; returns the amounts shown. */
    at(weather: Weather, timeS: number, nowMs: number): Cover {
      if (!state || clock === null || wall === null) {
        state = coverTarget(weather);
        shown = { ...state };
      } else state = stepCover(state, weather, clockStep(clock, timeS));
      const k = wall === null ? 1 : 1 - Math.exp(-Math.max(0, nowMs - wall) / 1000 / lagS);
      shown = {
        wet: shown.wet + (state.wet - shown.wet) * k,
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

/** The uniforms of the drawn styles' surface cover: snow and wetness, 0 to 1. */
export const coverUniforms = {
  cfxSnow: { value: 0 },
  cfxWet: { value: 0 },
};

/** Snow on what faces up and wet paving, on a lit variant's `base` (before the style's light) and
 * its sheen on `col` after it (the tail's `sw`, `wp`, `nv`, `shade`, `vViewPosition`). Snow lies
 * patchy as it begins (a 4 m and a 40 m noise, each giving way to its mean where a pixel spans
 * it) and whole by about two thirds of its fall; cleared paving (the roads) stays wet and dark
 * under it, with a little grey slush. Wet paving darkens (light caught in the water film) and
 * shows the sky at a grazing view and the sun's glint, which give way as a pixel spans metres. */
export const coverGlsl = `
uniform float cfxSnow, cfxWet;
float cfxNoise(vec2 p, float span, float scale) {
  return mix(cfNoise(p / scale), 0.5, smoothstep(0.25 * scale, scale, span));
}
vec3 cfxCover(vec3 base, vec3 n, vec3 p, float span, float paved, float dark, float cleared, float holds, out float wet) {
  float up = smoothstep(holds - 0.2, holds + 0.1, n.y);
  float patchy = 0.6 * cfxNoise(p.xz, span, 4.0) + 0.4 * cfxNoise(p.xz + 91.0, span, 40.0);
  float lies = up * smoothstep(0.0, 0.25, cfxSnow * 1.45 - 0.4 * patchy - 0.05) * (1.0 - cleared);
  float slushy = cleared * up * smoothstep(0.0, 0.3, cfxSnow);
  wet = paved * max(cfxWet * smoothstep(0.5, 0.9, n.y), slushy) * (1.0 - lies);
  base *= mix(1.0, dark, wet);
  vec3 snow = vec3(0.84, 0.87, 0.92) * (0.93 + 0.1 * cfxNoise(p.xz + 17.0, span, 1.3));
  // At night under the snow's cloud the city's sodium glow, not the moon's blue, lights it.
  snow *= mix(vec3(1.0), vec3(0.78, 0.66, 0.56), styleDark);
  float slush = slushy * 0.3 * smoothstep(0.45, 0.75, cfxNoise(p.xz + 5.0, span, 1.7));
  return mix(base, mix(vec3(0.5, 0.52, 0.55), snow, lies / max(lies + slush, 1e-4)), max(lies, slush));
}
`;

/** Each element's rule: whether paving takes water, its albedo wet over dry, whether snow is
 * cleared off it (1 the roads, a half the walks and decks) and the upward share of the normal from
 * which snow lies whole. Water, vehicles, trees (the seasons' shaders snow them) and aircraft take
 * none. */
const coverRules: Partial<
  Record<Element, { paved: number; dark: number; cleared: number; holds: number }>
> = {
  road: { paved: 1, dark: 0.42, cleared: 1, holds: 0.85 },
  airside: { paved: 1, dark: 0.5, cleared: 1, holds: 0.85 },
  marking: { paved: 1, dark: 0.7, cleared: 1, holds: 0.85 },
  walk: { paved: 1, dark: 0.5, cleared: 0.5, holds: 0.85 },
  deck: { paved: 1, dark: 0.55, cleared: 0.5, holds: 0.85 },
  building: { paved: 1, dark: 0.6, cleared: 0, holds: 0.6 },
  ground: { paved: 0.4, dark: 0.85, cleared: 0, holds: 0.75 },
  surroundings: { paved: 0.4, dark: 0.85, cleared: 0, holds: 0.75 },
  place: { paved: 0.4, dark: 0.85, cleared: 0, holds: 0.75 },
  rail: { paved: 0.3, dark: 0.85, cleared: 0, holds: 0.75 },
  furniture: { paved: 0.5, dark: 0.85, cleared: 0, holds: 0.7 },
  other: { paved: 0.6, dark: 0.8, cleared: 0, holds: 0.7 },
};

/** The drawn tail's code for element `e`, or null. Not on a material that defines CF_SEASON (the
 * seasons' ground draws the same snow itself). */
export function surfaceCoverCode(e: Element): { before: string; after: string } | null {
  const r = coverRules[e];
  if (!r) return null;
  const f = (v: number) => v.toFixed(2);
  return {
    before: `#ifndef CF_SEASON
    float cfxWetK = 0.0;
    float cfxSpan = length(fwidth(wp.xz));
    if (cfxSnow > 0.0 || cfxWet > 0.0)
      base = cfxCover(base, sw, wp, cfxSpan, ${f(r.paved)}, ${f(r.dark)}, ${f(r.cleared)}, ${f(r.holds)}, cfxWetK);
    #endif`,
    after: `#ifndef CF_SEASON
    if (cfxWetK > 0.0) {
      float cfxFade = cfxWetK * (1.0 - smoothstep(0.5, 6.0, cfxSpan));
      vec3 cfxV = normalize(cameraPosition - wp);
      float cfxF = 0.02 + 0.98 * pow(1.0 - clamp(dot(sw, cfxV), 0.0, 1.0), 5.0);
      vec3 cfxR = reflect(-cfxV, sw);
      vec3 cfxSky = mix(styleHorizon, styleZenith, smoothstep(0.0, 0.7, abs(cfxR.y)));
      col = mix(col, cfxSky * (1.0 - 0.8 * styleDark), min(cfxF, 0.3) * cfxFade);
      float cfxG = pow(max(dot(reflect(normalize(vViewPosition), nv), styleSunView), 0.0), 64.0);
      col += styleSunColour * shade * (1.0 - styleNight) * cfxG * 0.6 * cfxFade;
    }
    #endif`,
  };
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

/** The tiled view's weather in `scene`, drawn in `styles`, under `clouds`. */
export function createTiledWeather(
  scene: Scene,
  camera: PerspectiveCamera,
  styles: StylePass,
  clouds: TiledClouds,
) {
  styles.surfaceCover = { glsl: coverGlsl, uniforms: coverUniforms, code: surfaceCoverCode };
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
    },
    /** The day clock's time, s (the surfaces move with it). */
    time(timeS: number) {
      dayTimeS = timeS;
    },
    /** The light drawn (for the fall's colour). */
    lit(next: SceneLight) {
      light = next;
      lightFall();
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
    /** For the page's tests: the amounts drawn. */
    stats() {
      return {
        preset,
        snow: coverUniforms.cfxSnow.value,
        wet: coverUniforms.cfxWet.value,
        rain: fallen.rain.mesh.visible ? fallen.rain.mesh.geometry.instanceCount : 0,
        flakes: fallen.snow.mesh.visible ? fallen.snow.mesh.geometry.instanceCount : 0,
        shafts: shafts.visible ? shafts.material.uniforms.shaftOn!.value : 0,
        cloudOpacity,
      };
    },
    dispose() {
      for (const fall of Object.values(fallen)) fall.dispose();
      shafts.geometry.dispose();
      shafts.material.dispose();
    },
  };
}
export type TiledWeather = ReturnType<typeof createTiledWeather>;
