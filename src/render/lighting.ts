import type { LonLat } from '../geo/projection';
import type { CompiledCity } from '../network';
import { platformRing, spine } from './station-furniture';
import { style } from './style';
import type { TramStopPlacement } from './tram-stops';

/** TASK-163, TASK-341: view-only scene lighting and render quality, a per-viewer preference.
 * Nothing here reaches the simulation or the project. */
export type LightingMode = 'day' | 'evening' | 'night' | 'clock' | 'fixed';
export type LampMode = 'auto' | 'always' | 'off';
export type ShadowRange = 'near' | 'medium' | 'far';
export type ShadowResolution = 1024 | 2048 | 4096 | 8192;
export type Caster = 'buildings' | 'trees' | 'vehicles' | 'aircraft' | 'people' | 'furniture';
export type TreeKit = 'round' | 'spreading' | 'columnar' | 'palm' | 'cone' | 'cypress' | 'umbrella';
export type ClimateZone = 'tropical' | 'arid' | 'mediterranean' | 'temperate' | 'boreal';
export type SpeciesMix = 'map' | 'auto' | ClimateZone | 'street' | 'custom';
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';
export type FoliageColour = 'natural' | 'vivid' | 'muted' | 'map';
export type RenderScale = 1 | 1.5 | 2;
export type QualityPreset = 'low' | 'balanced' | 'high' | 'ultra' | 'cinematic';
/** The 3D view's drawn style (docs/decisions/2026-12-08-map-styles.md); Standard is the map look. */
export type MapStyle = 'standard' | 'diorama' | 'model' | 'line' | 'lowpoly' | 'cartoon';
/** The style the 3D view draws: the chosen one, or (plan v2 step 6) Standard's white model while
 * All white is on. The other styles take All white in their own draw (style-looks.ts). */
export type DrawnMapStyle = MapStyle | 'white';
export function drawnStyle(v: Pick<VisualSettings, 'style' | 'allWhite'>): DrawnMapStyle {
  return v.allWhite && v.style === 'standard' ? 'white' : v.style;
}
/** The settings the 3D view lights by: while All white is on, the Day light with its fixed sun in
 * every style, whatever the time of day, the clock or the date (owner, 2026-12-19), so the white
 * model and the colours on it always read the same. */
export function litBy(v: VisualSettings): VisualSettings {
  return v.allWhite && v.mode !== 'day' ? { ...v, mode: 'day' } : v;
}
/** TASK-583: the settings a tiled region lights by: the Clock until the viewer picks a time of day
 * (`modeChosen`), so its light follows the region's day clock. The city reads `mode` alone. */
export function clockByDefault(v: VisualSettings): VisualSettings {
  return v.modeChosen || v.mode === 'clock' ? v : { ...v, mode: 'clock' };
}
export const mapStyles: readonly MapStyle[] = [
  'standard',
  'diorama',
  'model',
  'line',
  'lowpoly',
  'cartoon',
];
/** TASK-510: the tone curve from the scene's linear light to the screen (src/render3d/effects.ts). */
export type ToneMapping = 'off' | 'highlights' | 'neutral' | 'agx' | 'aces';
export const toneMappings: readonly ToneMapping[] = ['off', 'highlights', 'neutral', 'agx', 'aces'];
export const blurRange = { min: 0.25, max: 3, step: 0.05 } as const;
/** Soft shadows' width over the preset's: 1 is Soft as the presets set it. */
export const shadowSoftnessRange = { min: 0.25, max: 3, step: 0.05 } as const;
/** How dark ambient occlusion draws: 0 none, 1 full. */
export const occlusionStrengthRange = { min: 0, max: 1, step: 0.05 } as const;
/** The model city's building colours: saturation as a factor, hue as a turn in degrees. */
export const buildingSaturationRange = { min: 0, max: 2, step: 0.05 } as const;
export const buildingHueRange = { min: -30, max: 30, step: 1 } as const;
/** The model city's fog: the weather's visibility times `fogDistance`, and the height over which the
 * fog thins by e, m. Both sliders move in steps of their logarithm. */
export const fogDistanceRange = { min: 0.1, max: 4 } as const;
export const fogHeightRange = { min: 5, max: 5000 } as const;
/** TASK-512: the 3D view's water: TASK-488's flat surface, or reflective with waves. */
export type WaterLook = 'flat' | 'reflective';
export const waterLooks: readonly WaterLook[] = ['flat', 'reflective'];
/** TASK-511: the 3D view's weather (src/render3d/weather.ts); visual only. TASK-595: "after rain"
 * and "after snow", a clearing sky over wet or snowy ground. */
export type WeatherPreset =
  'clear' | 'partlyCloudy' | 'overcast' | 'rain' | 'afterRain' | 'snow' | 'afterSnow' | 'fog';
export const weatherPresets: readonly WeatherPreset[] = [
  'clear',
  'partlyCloudy',
  'overcast',
  'rain',
  'afterRain',
  'snow',
  'afterSnow',
  'fog',
];
/** Each weather's meteorological visibility, m (the reasons are in src/render3d/weather.ts), here
 * so the Visual quality panel can show the model city's fog distance without the 3D view's code. */
export const weatherVisibilityM: Record<WeatherPreset, number> = {
  clear: 8_000,
  partlyCloudy: 15_000,
  overcast: 6_000,
  rain: 5_000,
  // Rain washes the air: behind a front the "very good" band, 20 to 50 km.
  afterRain: 25_000,
  snow: 1_500,
  // Cold clear air over snow: the "good" band, 10 to 20 km.
  afterSnow: 15_000,
  fog: 600,
};

export interface VisualSettings {
  mode: LightingMode;
  /** TASK-583: the viewer picked the time of day (`mode`) themselves; until then a tiled region
   * follows its day clock (`clockByDefault`). */
  modeChosen: boolean;
  /** Multiplies the scene's light: sun, sky, unlit surfaces and the background. */
  exposure: number;
  /** The day Clock and Fixed light, `YYYY-MM-DD`; Auto foliage takes its season from it. */
  date: string;
  /** Fixed's local clock time, `HH:MM`. */
  time: string;
  /** Overrides the project's geo origin. */
  location: LonLat | null;
  /** An IANA zone; null derives one from the longitude. */
  timeZone: string | null;
  sunIntensity: number;
  /** The sun's colour temperature in kelvin; null keeps the preset's colour. */
  sunKelvin: number | null;
  skyIntensity: number;
  lampIntensity: number;
  lampMode: LampMode;
  /** Multiplies the share of windows lit after dark, and their brightness. */
  windowShare: number;
  windowBrightness: number;
  vehicleLights: number;
  airfieldLights: number;
  railLights: number;
  shadows: boolean;
  shadowRange: ShadowRange;
  shadowResolution: ShadowResolution;
  shadowSoft: boolean;
  /** With soft shadows, how wide their edges blur, over Soft's own width (the viewer's, not a
   * preset's). */
  shadowSoftness: number;
  casters: Record<Caster, boolean>;
  speciesMix: SpeciesMix;
  /** Custom mix weights, 0 to 1 per kit. */
  kitWeights: Record<TreeKit, number>;
  foliageSeason: Season | 'auto';
  foliageColour: FoliageColour;
  /** Colour difference between trees, 0 (all alike) to 1; 0.3 is the map palette's spread. */
  colourVariation: number;
  /** Times the device pixel ratio (itself capped at 2). */
  renderScale: RenderScale;
  dropLines: boolean;
  style: MapStyle;
  /** Plan v2 step 6 (owner, 2026-12-19): the city drawn all white, in whichever style, for the data
   * overlays to colour; vehicles, people and aircraft keep their colours. */
  allWhite: boolean;
  /** Contact shadows from the frame's depth (docs/decisions/2026-12-09-model-city-style.md). */
  ambientOcclusion: boolean;
  /** How dark the occlusion draws (the viewer's; no preset of its own). */
  occlusionStrength: number;
  /** The model city's building colours, around its palette: saturation times this. */
  buildingSaturation: number;
  /** ... and hue turned by this many degrees. */
  buildingHue: number;
  /** The model city's fog: how far one sees, times the weather's visibility. */
  fogDistance: number;
  /** ... and its scale height, m: low values keep the fog near the ground, high ones make it even. */
  fogHeight: number;
  /** Bright light spreads into its surroundings. */
  bloom: boolean;
  /** TASK-510: the 3D view's effects (src/render3d/effects.ts). */
  toneMapping: ToneMapping;
  sky: boolean;
  haze: boolean;
  focalBlur: boolean;
  /** Multiplies the focal blur's circle of confusion. */
  blurStrength: number;
  /** TASK-512: the water (src/render3d/water-shader.ts), and whether reflective water shows the
   * scene (buildings, bridges, banks, trees) as well as the sky. */
  water: WaterLook;
  waterScene: boolean;
  /** TASK-511: the weather, the viewer's like the light; the cloud layer and the rain or snow
   * round the camera are quality switches. */
  weather: WeatherPreset;
  clouds: boolean;
  precipitation: boolean;
  /** TASK-513: trees follow the place's phenology: bare broadleaves in winter, autumn colours,
   * spring blossom. Off keeps TASK-341's trees and calendar seasons. */
  seasonalTrees: boolean;
  /** TASK-524: wet paving and puddles after rain, snow lying after snow (src/render3d/wet-snow.ts);
   * a quality switch, like the rain and snow. */
  surfaceWeather: boolean;
  /** TASK-521: churches floodlit from the foot of their walls while the street lamps are on, their
   * windows glowing softly (src/render3d/church-lights.ts); a quality switch. */
  churchLights: boolean;
  /** TASK-400: shows the sidebar's Debug section. */
  developerTools: boolean;
}

export const lightingModes: readonly LightingMode[] = ['day', 'evening', 'night', 'clock', 'fixed'];
export const exposureRange = { min: 0.5, max: 3, step: 0.05 } as const;
export const intensityRange = { min: 0, max: 2, step: 0.05 } as const;
export const casters: readonly Caster[] = [
  'buildings',
  'trees',
  'vehicles',
  'aircraft',
  'people',
  'furniture',
];
export const treeKits: readonly { kit: TreeKit; needle: boolean }[] = [
  { kit: 'round', needle: false },
  { kit: 'spreading', needle: false },
  { kit: 'columnar', needle: false },
  { kit: 'palm', needle: false },
  { kit: 'cone', needle: true },
  { kit: 'cypress', needle: true },
  { kit: 'umbrella', needle: true },
];
const weights = (w: Partial<Record<TreeKit, number>>): Record<TreeKit, number> => ({
  round: 0,
  spreading: 0,
  columnar: 0,
  palm: 0,
  cone: 0,
  cypress: 0,
  umbrella: 0,
  ...w,
});
/** Weights over the kits. Broadleaved trees pick among the broadleaf kits, needleleaved trees
 * among the conifers, so the mapped leaf type always holds. Map is the map's two shapes. */
export const speciesMixes: Record<
  Exclude<SpeciesMix, 'auto' | 'custom'>,
  Record<TreeKit, number>
> = {
  map: weights({ round: 1, cone: 1 }),
  temperate: weights({ round: 0.45, spreading: 0.35, columnar: 0.2, cone: 1 }),
  boreal: weights({ round: 0.5, columnar: 0.5, cone: 0.6, cypress: 0.4 }),
  mediterranean: weights({
    round: 0.45,
    spreading: 0.25,
    columnar: 0.15,
    palm: 0.15,
    cypress: 0.5,
    umbrella: 0.5,
  }),
  tropical: weights({ palm: 0.45, spreading: 0.35, round: 0.2, umbrella: 0.5, cone: 0.5 }),
  arid: weights({ palm: 0.4, spreading: 0.4, round: 0.2, umbrella: 0.6, cypress: 0.4 }),
  street: weights({ round: 0.6, columnar: 0.4, cypress: 0.5, cone: 0.5 }),
};

const allCasters = {
  buildings: true,
  trees: true,
  vehicles: true,
  aircraft: true,
  people: true,
  furniture: true,
};
/** Today's casters: trees and aircraft cast no shadow in the map look. */
const mapCasters = { ...allCasters, trees: false, aircraft: false };
const munich: LonLat = { lon: 11.575, lat: 48.137 };

export const defaultVisual: VisualSettings = {
  mode: 'day',
  modeChosen: false,
  exposure: 1,
  date: '2026-03-21',
  time: '12:00',
  location: null,
  timeZone: null,
  sunIntensity: 1,
  sunKelvin: null,
  skyIntensity: 1,
  lampIntensity: 1,
  lampMode: 'auto',
  windowShare: 1,
  windowBrightness: 1,
  vehicleLights: 1,
  airfieldLights: 1,
  railLights: 1,
  shadows: true,
  shadowRange: 'near',
  shadowResolution: 2048,
  shadowSoft: false,
  shadowSoftness: 1,
  casters: mapCasters,
  speciesMix: 'map',
  kitWeights: speciesMixes.temperate,
  foliageSeason: 'auto',
  foliageColour: 'map',
  colourVariation: 0.3,
  renderScale: 1,
  dropLines: true,
  style: 'standard',
  allWhite: false,
  ambientOcclusion: true,
  occlusionStrength: 0.45,
  buildingSaturation: 1,
  buildingHue: 0,
  fogDistance: 1,
  fogHeight: 600,
  bloom: false,
  toneMapping: 'highlights',
  sky: true,
  haze: true,
  focalBlur: false,
  blurStrength: 1,
  water: 'reflective',
  waterScene: true,
  weather: 'clear',
  clouds: true,
  precipitation: true,
  seasonalTrees: true,
  surfaceWeather: true,
  churchLights: true,
  developerTools: false,
};

export type PresetFields = Pick<
  VisualSettings,
  | 'shadows'
  | 'shadowRange'
  | 'shadowResolution'
  | 'shadowSoft'
  | 'casters'
  | 'speciesMix'
  | 'foliageColour'
  | 'renderScale'
  | 'ambientOcclusion'
  | 'bloom'
  | 'toneMapping'
  | 'sky'
  | 'haze'
  | 'focalBlur'
  | 'water'
  | 'waterScene'
  | 'clouds'
  | 'precipitation'
  | 'seasonalTrees'
  | 'surfaceWeather'
  | 'churchLights'
>;
/** TASK-510: Low keeps the look before the effects; an effect is on from Balanced up only where
 * its frame cost at London City and Munich in 3D at 1920 x 1080 is at most 10% (owner rule,
 * 2026-12-09; measured in docs/findings/2026-12-09-510-visual-fx). Tone mapping, the sky and the
 * haze cost the GPU at most 6%. The focal blur cost 86% at both places (TASK-510's multisampled
 * frame target); TASK-517's costs about 0% but is off in every preset (below, at `effects`). */
const noEffects = {
  toneMapping: 'off',
  sky: false,
  haze: false,
  focalBlur: false,
  water: 'flat',
  waterScene: false,
  clouds: false,
  precipitation: false,
  seasonalTrees: false,
  surfaceWeather: false,
  churchLights: false,
} as const;
// TASK-512: reflective water costs the GPU at most 1.4% at either place; the reflected scene costs
// about 1% while the camera stands (it is cached) but 12.1% at London City while it moves, after four
// attempts (docs/findings/2026-12-09-512-water).
// TASK-538 (owner 2026-12-14): the reflected scene is on from Balanced up all the same, past the 10%
// rule; the model city measured +26% frame while turning over the Trave at Balanced
// (docs/decisions/2026-12-09-model-city-style.md).
// TASK-511 (docs/findings/2026-12-09-511-weather): the rain and snow cost the GPU at most 6%, so
// they are on from Balanced. The cloud layer costs up to 9.5% in three presets but 14% with rain at
// London City (its camera inside the nimbostratus), after two attempts, so it was off in every
// preset, like the focal blur. It does not draw in the default clear weather. (Owner 2026-12-11:
// the model-city-style branch's presets win over main's TASK-516, which had the cloud layer on from
// Balanced.) Owner 2026-12-18: the cloud layer is on by default, from Balanced up, past the 10%
// rule, as the reflected scene is (TASK-538).
// TASK-524 (docs/findings/2026-12-10-524-wet-snow): wet and snowy surfaces (with round 2's drainage
// map, grains, roof lift and snow banks) cost the GPU at most 0.07 ms (6.4% of the Balanced frame)
// and the frame at most 6% at London City and Munich, so they are on from Balanced; they draw
// nothing until rain or snow has fallen. They replace TASK-513's snow cover.
// TASK-521 (docs/findings/2026-12-11-521-church-lights): floodlit churches cost nothing by day and
// little at night (see its README), so they are on from Balanced.
const effects = {
  toneMapping: 'highlights',
  sky: true,
  haze: true,
  // TASK-517 (docs/findings/2026-12-10-517-focal-blur): the focal blur, drawn without
  // multisampling and gathered at half resolution, costs the GPU about 0% at London City and
  // Munich, standing or orbiting (at most +3.1%; TASK-510's: +62% to +76% in the same runs). It
  // stays off in every preset (owner, 2026-12-10): in focus FXAA replaces the canvas's 4x MSAA, and
  // thin lines (wires, rails) step and break; the owner agreed ("Keep it off", 2026-12-10).
  focalBlur: false,
  water: 'reflective',
  waterScene: true,
  clouds: true,
  precipitation: true,
  // TASK-513 (docs/findings/2026-12-09-513-season): the seasonal trees cost the GPU at most 2.1%
  // at London City and Munich in 3D at 1920 x 1080, so they are on from Balanced.
  seasonalTrees: true,
  surfaceWeather: true,
  churchLights: true,
} as const;
const effectsOf = ({
  ambientOcclusion,
  bloom,
  toneMapping,
  sky,
  haze,
  focalBlur,
  water,
  waterScene,
  clouds,
  precipitation,
  seasonalTrees,
  surfaceWeather,
  churchLights,
}: PresetFields) => ({
  ambientOcclusion,
  bloom,
  toneMapping,
  sky,
  haze,
  focalBlur,
  water,
  waterScene,
  clouds,
  precipitation,
  seasonalTrees,
  surfaceWeather,
  churchLights,
});
/** Quality presets move the settings whose cost or look is a matter of quality. Balanced is the
 * look before TASK-341; the light itself (mode, date, sources) is the viewer's and stays. These are
 * the presets of Standard and of every style whose look sets none of these fields; `presetFor`
 * gives a style's. */
export const qualityPresets: Record<QualityPreset, PresetFields> = {
  low: {
    shadows: false,
    shadowRange: 'near',
    shadowResolution: 1024,
    shadowSoft: false,
    casters: mapCasters,
    speciesMix: 'map',
    foliageColour: 'map',
    renderScale: 1,
    ambientOcclusion: false,
    bloom: false,
    ...noEffects,
  },
  balanced: {
    shadows: true,
    shadowRange: 'near',
    shadowResolution: 2048,
    shadowSoft: false,
    casters: mapCasters,
    speciesMix: 'map',
    foliageColour: 'map',
    renderScale: 1,
    // About 2% of the model city's frame (docs/decisions/2026-12-09-model-city-style.md).
    ambientOcclusion: true,
    bloom: false,
    ...effects,
  },
  high: {
    shadows: true,
    shadowRange: 'medium',
    shadowResolution: 4096,
    shadowSoft: true,
    casters: allCasters,
    speciesMix: 'auto',
    foliageColour: 'natural',
    renderScale: 1,
    ambientOcclusion: true,
    bloom: true,
    ...effects,
  },
  ultra: {
    shadows: true,
    shadowRange: 'far',
    shadowResolution: 4096,
    shadowSoft: true,
    casters: allCasters,
    speciesMix: 'auto',
    foliageColour: 'natural',
    renderScale: 1.5,
    ambientOcclusion: true,
    bloom: true,
    ...effects,
  },
  cinematic: {
    shadows: true,
    shadowRange: 'far',
    shadowResolution: 8192,
    shadowSoft: true,
    casters: allCasters,
    speciesMix: 'auto',
    foliageColour: 'natural',
    renderScale: 2,
    ambientOcclusion: true,
    bloom: true,
    ...effects,
  },
};

/** The look each style sets when it is chosen (owner request, 2026-12-09): the viewer can change
 * any of it afterwards, and choosing a style again sets it again. The model city brings the light
 * and effects its look was tuned with (docs/decisions/2026-12-09-model-city-style.md); the other
 * styles put the light back to neutral. Quality (shadows, occlusion, resolution, range, casters,
 * render scale) is the quality preset's (TASK-538: before, the model city turned its shadows and
 * occlusion on). The time of day and the place stay the viewer's in every style. */
const neutralLook = {
  exposure: 1,
  sunIntensity: 1,
  sunKelvin: null,
  skyIntensity: 1,
  shadowSoftness: 1,
  occlusionStrength: 0.45,
  colourVariation: 0.3,
  blurStrength: 1,
  buildingSaturation: 1,
  buildingHue: 0,
  fogDistance: 1,
  fogHeight: 600,
} satisfies Partial<VisualSettings>;
export const styleLooks: Record<MapStyle, Partial<VisualSettings>> = {
  standard: neutralLook,
  diorama: neutralLook,
  line: neutralLook,
  lowpoly: neutralLook,
  cartoon: neutralLook,
  model: {
    // A warm afternoon sun over a slightly dimmer sky, a little over the neutral exposure: the
    // references' high key.
    exposure: 1.05,
    sunIntensity: 1.1,
    sunKelvin: 4500,
    skyIntensity: 0.9,
    shadowSoft: true,
    shadowSoftness: 1.6,
    occlusionStrength: 0.4,
    bloom: false,
    // AgX: the model city lights in high dynamic range under a filmic curve (style-looks.ts).
    toneMapping: 'agx',
    sky: true,
    haze: true,
    focalBlur: false,
    blurStrength: 1,
    foliageColour: 'natural',
    colourVariation: 0.35,
    // The references' brick and tiles are muted beside the palette's.
    buildingSaturation: 0.75,
    buildingHue: 0,
    fogDistance: 1,
    fogHeight: 600,
  },
};

/** A viewer with no stored settings starts in the model city, with its look (TASK-525, owner
 * 2026-12-12). `defaultVisual` stays what a missing field of stored settings reads as, so a viewer
 * who saved settings before the styles existed keeps Standard. */
export const firstVisual: VisualSettings = {
  ...defaultVisual,
  ...styleLooks.model,
  style: 'model',
};

/** The settings that light the 2D map. Styles draw in 3D only, so the light a style's look set
 * reads as neutral there (TASK-525); light the viewer changed counts in both views. */
export function mapVisual(settings: VisualSettings): VisualSettings {
  const look = styleLooks[settings.style];
  const own = <K extends 'exposure' | 'sunIntensity' | 'sunKelvin' | 'skyIntensity'>(key: K) =>
    settings[key] === look[key] ? defaultVisual[key] : settings[key];
  return {
    ...settings,
    exposure: own('exposure'),
    sunIntensity: own('sunIntensity'),
    sunKelvin: own('sunKelvin'),
    skyIntensity: own('skyIntensity'),
  };
}

export const presetNames = Object.keys(qualityPresets) as QualityPreset[];
export const presetKeys = Object.keys(qualityPresets.low) as (keyof PresetFields)[];

/** TASK-538 (owner 2026-12-14): a quality preset adjusts quality within a style and never changes
 * its look. A style's preset is the quality preset with the style's look winning on every field the
 * look sets. Only the model city's look sets preset fields: its tone curve (AgX), sky, haze, soft
 * edges, no bloom, no focal blur and natural foliage, at every preset, Low included. They are cheap
 * (tone curve, sky and haze at most 6% of the GPU frame, TASK-510; AgX against Highlights within
 * noise; soft edges inside the model city's Balanced, which measured no more than the diorama's;
 * bloom off is cheaper), and Low without them was the hybrid the owner saw. Shadows, occlusion, the
 * shadow range and resolution, casters, render scale, water, clouds, rain and snow, wet surfaces
 * and seasonal trees are the preset's in every style. */
export function presetFor(style: MapStyle, preset: QualityPreset): PresetFields {
  const look = styleLooks[style];
  return {
    ...qualityPresets[preset],
    ...Object.fromEntries(presetKeys.filter((key) => key in look).map((key) => [key, look[key]])),
  };
}

/** Whether a preset field holds a value (the casters compared one by one). */
export const samePresetValue = (a: unknown, b: unknown) =>
  typeof a === 'object' && a && b
    ? casters.every((c) => (a as Record<Caster, boolean>)[c] === (b as Record<Caster, boolean>)[c])
    : a === b;

/** The preset whose style-adjusted fields the settings match, or 'custom' once any of them changed. */
export function currentPreset(settings: VisualSettings): QualityPreset | 'custom' {
  return (
    presetNames.find((name) => {
      const preset = presetFor(settings.style, name);
      return presetKeys.every((key) => samePresetValue(settings[key], preset[key]));
    }) ?? 'custom'
  );
}

/** The settings in another style (TASK-538): the style's look, and the viewer's quality preset
 * (the one the settings match, else the one chosen last) for the new style. A preset field the
 * viewer changed from the preset keeps its value, unless the new style's look sets it. */
export function restyle(
  settings: VisualSettings,
  style: MapStyle,
  chosen: QualityPreset | null,
): VisualSettings {
  const exact = currentPreset(settings);
  const preset = exact === 'custom' ? chosen : exact;
  const before = preset && presetFor(settings.style, preset);
  const after = preset && presetFor(style, preset);
  const unchanged =
    before && after
      ? Object.fromEntries(
          presetKeys
            .filter((key) => samePresetValue(settings[key], before[key]))
            .map((key) => [key, after[key]]),
        )
      : {};
  return { ...settings, ...styleLooks[style], ...unchanged, style };
}

/** Shipping category of a value (TASK-341): 3 experimental, lowers the frame rate; 4 offline
 * rendering, very slow. 1 and 2 need no marking. */
export function category(settings: Pick<VisualSettings, 'shadowResolution' | 'renderScale'>) {
  return {
    shadowResolution: settings.shadowResolution === 8192 ? 4 : 2,
    renderScale: settings.renderScale === 2 ? 4 : settings.renderScale === 1.5 ? 3 : 2,
  } as const;
}
/** Whether `next` turns on an offline (category 4) value that `previous` did not have. */
export function addsOffline(previous: VisualSettings, next: VisualSettings) {
  const before = category(previous),
    after = category(next);
  return (Object.keys(after) as (keyof typeof after)[]).some(
    (key) => after[key] === 4 && before[key] !== 4,
  );
}

const finite = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
const oneOf = <T>(value: unknown, values: readonly T[], fallback: T) =>
  values.includes(value as T) ? (value as T) : fallback;
const validDate = (value: unknown) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};
const validTime = (value: unknown) =>
  typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
export function validZone(zone: unknown): zone is string {
  if (typeof zone !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
/** The three seasons Clock had before TASK-341 become days of the year. */
const seasonDates: Record<string, string> = {
  summer: '2026-06-21',
  equinox: '2026-03-21',
  winter: '2026-12-21',
};

/** Settings from storage or any other untrusted source, including the lighting stored before
 * TASK-341 ({mode, exposure, season}); each malformed field falls back on its own. */
export function parseVisual(value: unknown): VisualSettings {
  if (typeof value !== 'object' || value === null) return defaultVisual;
  const v = value as Record<string, unknown>;
  const d = defaultVisual;
  const record = <K extends string, T>(
    input: unknown,
    keys: readonly K[],
    fallback: Record<K, T>,
    parse: (value: unknown, fallback: T) => T,
  ) =>
    Object.fromEntries(
      keys.map((k) => [
        k,
        parse(
          typeof input === 'object' && input ? (input as Record<K, unknown>)[k] : undefined,
          fallback[k],
        ),
      ]),
    ) as Record<K, T>;
  const location = v.location as Record<string, unknown> | null | undefined;
  const intensity = (key: keyof VisualSettings) =>
    finite(v[key], intensityRange.min, intensityRange.max, d[key] as number);
  const parsed: VisualSettings = {
    mode: oneOf(v.mode, lightingModes, d.mode),
    // Settings stored before TASK-583 had no record of the choice: any time of day but the
    // default Day was the viewer's.
    modeChosen:
      typeof v.modeChosen === 'boolean'
        ? v.modeChosen
        : oneOf(v.mode, lightingModes, d.mode) !== d.mode,
    exposure: finite(v.exposure, exposureRange.min, exposureRange.max, d.exposure),
    date: validDate(v.date) ? (v.date as string) : (seasonDates[v.season as string] ?? d.date),
    time: validTime(v.time) ? (v.time as string) : d.time,
    location:
      location &&
      typeof location.lat === 'number' &&
      typeof location.lon === 'number' &&
      Math.abs(location.lat) <= 90 &&
      Math.abs(location.lon) <= 180
        ? { lat: location.lat, lon: location.lon }
        : null,
    timeZone: validZone(v.timeZone) ? v.timeZone : null,
    sunIntensity: intensity('sunIntensity'),
    sunKelvin:
      v.sunKelvin === null || v.sunKelvin === undefined
        ? null
        : finite(v.sunKelvin, 1500, 12000, 5500),
    skyIntensity: intensity('skyIntensity'),
    lampIntensity: intensity('lampIntensity'),
    lampMode: oneOf(v.lampMode, ['auto', 'always', 'off'] as const, d.lampMode),
    windowShare: intensity('windowShare'),
    windowBrightness: intensity('windowBrightness'),
    vehicleLights: intensity('vehicleLights'),
    airfieldLights: intensity('airfieldLights'),
    railLights: intensity('railLights'),
    shadows: typeof v.shadows === 'boolean' ? v.shadows : d.shadows,
    shadowRange: oneOf(v.shadowRange, ['near', 'medium', 'far'] as const, d.shadowRange),
    shadowResolution: oneOf(
      v.shadowResolution,
      [1024, 2048, 4096, 8192] as const,
      d.shadowResolution,
    ),
    shadowSoft: typeof v.shadowSoft === 'boolean' ? v.shadowSoft : d.shadowSoft,
    shadowSoftness: finite(
      v.shadowSoftness,
      shadowSoftnessRange.min,
      shadowSoftnessRange.max,
      d.shadowSoftness,
    ),
    casters: record(v.casters, casters, d.casters, (x, f) => (typeof x === 'boolean' ? x : f)),
    speciesMix: oneOf(
      v.speciesMix,
      [
        'map',
        'auto',
        'temperate',
        'boreal',
        'mediterranean',
        'tropical',
        'arid',
        'street',
        'custom',
      ] as const,
      d.speciesMix,
    ),
    kitWeights: record(
      v.kitWeights,
      treeKits.map((k) => k.kit),
      d.kitWeights,
      (x, f) => finite(x, 0, 1, f),
    ),
    foliageSeason: oneOf(
      v.foliageSeason,
      ['auto', 'spring', 'summer', 'autumn', 'winter'] as const,
      d.foliageSeason,
    ),
    foliageColour: oneOf(
      v.foliageColour,
      ['natural', 'vivid', 'muted', 'map'] as const,
      d.foliageColour,
    ),
    colourVariation: finite(v.colourVariation, 0, 1, d.colourVariation),
    renderScale: oneOf(v.renderScale, [1, 1.5, 2] as const, d.renderScale),
    dropLines: typeof v.dropLines === 'boolean' ? v.dropLines : d.dropLines,
    style: oneOf(v.style, mapStyles, d.style),
    allWhite: typeof v.allWhite === 'boolean' ? v.allWhite : d.allWhite,
    ambientOcclusion:
      typeof v.ambientOcclusion === 'boolean' ? v.ambientOcclusion : d.ambientOcclusion,
    occlusionStrength: finite(
      v.occlusionStrength,
      occlusionStrengthRange.min,
      occlusionStrengthRange.max,
      d.occlusionStrength,
    ),
    buildingSaturation: finite(
      v.buildingSaturation,
      buildingSaturationRange.min,
      buildingSaturationRange.max,
      d.buildingSaturation,
    ),
    buildingHue: finite(v.buildingHue, buildingHueRange.min, buildingHueRange.max, d.buildingHue),
    fogDistance: finite(v.fogDistance, fogDistanceRange.min, fogDistanceRange.max, d.fogDistance),
    fogHeight: finite(v.fogHeight, fogHeightRange.min, fogHeightRange.max, d.fogHeight),
    bloom: typeof v.bloom === 'boolean' ? v.bloom : d.bloom,
    ...noEffects,
    blurStrength: finite(v.blurStrength, blurRange.min, blurRange.max, d.blurStrength),
    weather: oneOf(v.weather, weatherPresets, d.weather),
    developerTools: v.developerTools === true,
  };
  // Settings stored before TASK-510 (or TASK-511's, TASK-513's and TASK-524's switches, or the model
  // city's ambient occlusion and bloom) take the effects of the preset they match, so Low stays as
  // it was; custom settings take Balanced's.
  const matched = presetNames.find(
    (name) => currentPreset({ ...parsed, ...effectsOf(presetFor(parsed.style, name)) }) === name,
  );
  const e = matched ? presetFor(parsed.style, matched) : d;
  const flag = (
    key:
      | 'ambientOcclusion'
      | 'bloom'
      | 'sky'
      | 'haze'
      | 'focalBlur'
      | 'waterScene'
      | 'clouds'
      | 'precipitation'
      | 'seasonalTrees'
      | 'surfaceWeather'
      | 'churchLights',
  ) => (typeof v[key] === 'boolean' ? (v[key] as boolean) : e[key]);
  return {
    ...parsed,
    ambientOcclusion: flag('ambientOcclusion'),
    bloom: flag('bloom'),
    toneMapping: oneOf(v.toneMapping, toneMappings, e.toneMapping),
    sky: flag('sky'),
    haze: flag('haze'),
    focalBlur: flag('focalBlur'),
    water: oneOf(v.water, waterLooks, e.water),
    waterScene: flag('waterScene'),
    clouds: flag('clouds'),
    precipitation: flag('precipitation'),
    seasonalTrees: flag('seasonalTrees'),
    surfaceWeather: flag('surfaceWeather'),
    churchLights: flag('churchLights'),
  };
}

// --- Place, time zone and sun ---------------------------------------------------------------

/** Where the light is computed: the override, else the project's origin, else Munich (synthetic
 * cities carry no location; Munich's was the only sun before TASK-341). */
export function lightPlace(settings: VisualSettings, origin: LonLat | undefined) {
  const at = settings.location ?? origin ?? munich;
  return { ...at, timeZone: settings.timeZone ?? zoneFor(at.lon, at.lat) };
}

const formats = new Map<string, Intl.DateTimeFormat>();
/** Minutes the zone's clock runs ahead of UTC at `utcMs`, daylight saving included. */
export function zoneOffset(zone: string, utcMs: number) {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formats.set(zone, format);
  }
  const part = Object.fromEntries(
    format.formatToParts(new Date(utcMs)).map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>;
  const wall = Date.UTC(
    part.year!,
    part.month! - 1,
    part.day!,
    part.hour!,
    part.minute!,
    part.second!,
  );
  return Math.round((wall - Math.floor(utcMs / 1000) * 1000) / 60000);
}
/** The UTC instant of a local clock reading: `date` at `seconds` past its local midnight. */
export function localToUtc(date: string, seconds: number, zone: string) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d) + seconds * 1000;
  let utc = wall - zoneOffset(zone, wall) * 60000;
  utc = wall - zoneOffset(zone, utc) * 60000;
  return utc;
}

/** Zones to prefer when several share the nearest standard offset in a region. */
const preferredZones = [
  'Europe/London',
  'Europe/Berlin',
  'Europe/Athens',
  'Europe/Moscow',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Africa/Lagos',
  'Africa/Johannesburg',
];
const zones = new Map<number, string>();
/** TASK-341: with no zone recorded, the zone whose standard offset is nearest to longitude / 15,
 * among the zones of the longitude's continent, a major city's zone first. The standard offset is
 * the smaller of January's and July's, which drops daylight saving in either hemisphere. */
export function zoneFor(lon: number, lat = 45) {
  const key = Math.round(lon * 10) * 1000 + Math.round(lat);
  const cached = zones.get(key);
  if (cached) return cached;
  const region =
    lon < -30
      ? 'America/'
      : lon < 60 && lat > 35
        ? 'Europe/'
        : lon < 35 && lat <= 35
          ? 'Africa/'
          : lon > 110 && lat < -10
            ? 'Australia/'
            : 'Asia/';
  const standard = (zone: string) =>
    Math.min(zoneOffset(zone, Date.UTC(2026, 0, 15)), zoneOffset(zone, Date.UTC(2026, 6, 15))) / 60;
  const all = Intl.supportedValuesOf('timeZone');
  const candidates = all.filter((z) => z.startsWith(region));
  const pool = candidates.length ? candidates : all;
  const nearest = Math.min(...pool.map((z) => Math.abs(standard(z) - lon / 15)));
  const matching = pool.filter((z) => Math.abs(standard(z) - lon / 15) === nearest);
  const zone = preferredZones.find((z) => matching.includes(z)) ?? matching.sort()[0]!;
  zones.set(key, zone);
  return zone;
}

const rad = Math.PI / 180;
/** The sun's position by the NOAA solar calculator's equations (Meeus): `elevation` in degrees
 * above the horizon with atmospheric refraction, as NOAA reports it, and compass `azimuth`. */
export function solarPosition(utcMs: number, lat: number, lon: number) {
  const jd = utcMs / 86400000 + 2440587.5;
  const t = (jd - 2451545) / 36525;
  const l0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const c =
    Math.sin(m * rad) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m * rad) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m * rad) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const apparent = l0 + c - 0.00569 - 0.00478 * Math.sin(omega * rad);
  const obliquity =
    23 +
    (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60 +
    0.00256 * Math.cos(omega * rad);
  const declination = Math.asin(Math.sin(obliquity * rad) * Math.sin(apparent * rad));
  const y = Math.tan((obliquity / 2) * rad) ** 2;
  const equationOfTime =
    (4 *
      (y * Math.sin(2 * l0 * rad) -
        2 * e * Math.sin(m * rad) +
        4 * e * y * Math.sin(m * rad) * Math.cos(2 * l0 * rad) -
        0.5 * y * y * Math.sin(4 * l0 * rad) -
        1.25 * e * e * Math.sin(2 * m * rad))) /
    rad;
  const minutes = (((utcMs / 60000) % 1440) + 1440) % 1440;
  const solarTime = (((minutes + equationOfTime + 4 * lon) % 1440) + 1440) % 1440;
  const hourAngle = (solarTime / 4 < 0 ? solarTime / 4 + 180 : solarTime / 4 - 180) * rad;
  const phi = lat * rad;
  const cosZenith = Math.min(
    1,
    Math.max(
      -1,
      Math.sin(phi) * Math.sin(declination) +
        Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle),
    ),
  );
  const zenith = Math.acos(cosZenith);
  const geometric = 90 - zenith / rad;
  const tanE = Math.tan(geometric * rad);
  const refraction =
    geometric > 85
      ? 0
      : geometric > 5
        ? 58.1 / tanE - 0.07 / tanE ** 3 + 0.000086 / tanE ** 5
        : geometric > -0.575
          ? 1735 +
            geometric * (-518.2 + geometric * (103.4 + geometric * (-12.79 + geometric * 0.711)))
          : -20.772 / tanE;
  const cosAzimuth =
    (Math.sin(phi) * Math.cos(zenith) - Math.sin(declination)) / (Math.cos(phi) * Math.sin(zenith));
  const fromNorth = Math.acos(Math.min(1, Math.max(-1, cosAzimuth))) / rad;
  const azimuth = hourAngle > 0 ? (fromNorth + 180) % 360 : (540 - fromNorth) % 360;
  return { elevation: geometric + refraction / 3600, geometric, azimuth };
}

/** The sun for Clock (`seconds` of simulation time past midnight on the settings' date) or Fixed
 * (the settings' time): elevation in degrees, 0 at sunrise and sunset (the upper limb, with
 * refraction: the geometric elevation plus 0.833), compass azimuth and the local clock hour. */
export function sunAt(settings: VisualSettings, seconds: number, origin?: LonLat) {
  const place = lightPlace(settings, origin);
  const local =
    settings.mode === 'fixed'
      ? Number(settings.time.slice(0, 2)) * 3600 + Number(settings.time.slice(3)) * 60
      : seconds;
  const { geometric, azimuth } = solarPosition(
    localToUtc(settings.date, local, place.timeZone),
    place.lat,
    place.lon,
  );
  return { elevation: geometric + 0.833, azimuth, hour: (((local / 3600) % 24) + 24) % 24 };
}

/** TASK-341: a climate zone from a location by a few rules, no dataset: the dry belts and the
 * Mediterranean-climate coasts by boxes, then latitude. */
export function climateZone({ lat, lon }: LonLat): ClimateZone {
  const box = (lat0: number, lat1: number, lon0: number, lon1: number) =>
    lat >= lat0 && lat <= lat1 && lon >= lon0 && lon <= lon1;
  if (
    box(31, 45, -10, 40) || // the Mediterranean basin
    box(32, 42, -125, -117) || // California
    box(-38, -30, -75, -70) || // central Chile
    box(-36, -30, 113, 120) || // south-western Australia
    box(-35, -32, 17, 21) // the Cape
  )
    return 'mediterranean';
  if (
    box(15, 31, -17, 35) || // the Sahara
    box(12, 38, 35, 62) || // Arabia, Mesopotamia and Iran
    box(35, 48, 50, 110) || // the Central Asian steppe and deserts
    box(23, 37, -117, -100) || // the American south-west
    box(-32, -18, 117, 148) || // inland Australia
    box(-30, -15, -75, -68) || // the Atacama
    box(-30, -17, 12, 25) // Namib and Kalahari
  )
    return 'arid';
  if (Math.abs(lat) <= 23.5) return 'tropical';
  if (Math.abs(lat) >= 58 || (lat >= 50 && (lon < -60 || lon > 40))) return 'boreal';
  return 'temperate';
}

/** TASK-513: the phenological seasons' first days of the year at 51°N, the mean latitude of the
 * German Weather Service's (DWD) phenological network, from its phenological clock for Germany,
 * 1991–2020. Each season starts with the DWD's lead phase:
 * - spring with Erstfrühling, forsythia flowering, 25 March: blossom and the first leaves;
 * - summer with Frühsommer, black elder flowering, 27 May: the crowns in full leaf;
 * - autumn with Spätherbst, the pedunculate oak's leaves colouring, 17 October;
 * - winter with the oak's leaf fall, 5 November: deciduous trees bare. */
export const phenologyDays = { spring: 84, summer: 147, autumn: 290, winter: 309 } as const;

/** The latitude a place's phenology follows. Hopkins' bioclimatic law (Hopkins 1918) puts spring 4
 * days later, and autumn as much earlier, per degree poleward; it holds within a climate region.
 * Eastern North America's continental climate is colder than western Europe's maritime one at the
 * same latitude: half the plants at the Arnold Arboretum (Boston, 42.3°N) had turned or dropped
 * their leaves by 19 and 20 October (2012 and 2013; Gallinat, Primack et al. 2015), the stage
 * Germany's oaks reach about 27 October (midway between colouring and fall), 7 days later, so
 * Boston follows the clock 10 degrees further north. The law is a mid-latitude rule: the latitude
 * is kept within 12 degrees of the clock's. */
export function phenologyLatitude({ lat, lon }: LonLat) {
  const eastNorthAmerica = lat >= 25 && lat <= 60 && lon >= -100 && lon <= -50;
  return Math.min(63, Math.max(39, Math.abs(lat) + (eastNorthAmerica ? 10 : 0)));
}

/** The phenological season on `date` (`YYYY-MM-DD`) at a place: the clock's days shifted by
 * Hopkins' 4 days per degree from 51°N, half a year on in the southern hemisphere. */
export function phenologySeason(date: string, place: LonLat): Season {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const day = (Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86400000 + 1;
  const local = place.lat < 0 ? ((day + 181) % 365) + 1 : day;
  const shift = 4 * (phenologyLatitude(place) - 51);
  const at = phenologyDays;
  if (local < at.spring + shift || local >= at.winter - shift) return 'winter';
  if (local < at.summer + shift) return 'spring';
  return local < at.autumn - shift ? 'summer' : 'autumn';
}

/** The season foliage shows: the chosen one, or the date's at the place: by its phenology with
 * seasonal trees (TASK-513), else by calendar month in the place's hemisphere (TASK-341). The
 * tropics and dry belts keep their leaves. */
export function foliageSeason(settings: VisualSettings, origin?: LonLat): Season {
  if (settings.foliageSeason !== 'auto') return settings.foliageSeason;
  const place = lightPlace(settings, origin);
  const zone = climateZone(place);
  if (zone === 'tropical' || zone === 'arid') return 'summer';
  if (settings.seasonalTrees) return phenologySeason(settings.date, place);
  const month = Number(settings.date.slice(5, 7));
  const shifted = place.lat < 0 ? ((month + 5) % 12) + 1 : month;
  return shifted >= 3 && shifted <= 5
    ? 'spring'
    : shifted >= 6 && shifted <= 8
      ? 'summer'
      : shifted >= 9 && shifted <= 11
        ? 'autumn'
        : 'winter';
}

/** The kit weights a species choice draws from at a place. */
export function mixWeights(settings: VisualSettings, origin?: LonLat): Record<TreeKit, number> {
  const mix = settings.speciesMix;
  if (mix === 'custom') return settings.kitWeights;
  return speciesMixes[mix === 'auto' ? climateZone(lightPlace(settings, origin)) : mix];
}

/** An sRGB colour for a black body at `kelvin`, by Tanner Helland's fit to the CIE 1964 data. */
export function kelvinToHex(kelvin: number) {
  const t = kelvin / 100;
  const clamp = (c: number) => Math.round(Math.min(255, Math.max(0, c)));
  const r = t <= 66 ? 255 : clamp(329.698727446 * (t - 60) ** -0.1332047592);
  const g =
    t <= 66
      ? clamp(99.4708025861 * Math.log(t) - 161.1195681661)
      : clamp(288.1221695283 * (t - 60) ** -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : clamp(138.5177312231 * Math.log(t - 10) - 305.0447927307);
  return (r << 16) | (g << 8) | b;
}

export type Rgb = readonly [number, number, number];
interface Preset {
  /** Unit vector towards the sun (or moon) in the 3D frame: x east, y up, z south. */
  sun: Rgb;
  sunColor: number;
  sunIntensity: number;
  sky: number;
  ground: number;
  skyIntensity: number;
  background: number;
}

/** The resolved light for one frame. Colours are sRGB hex; `ambient` is linear. */
export interface SceneLight {
  sun: Rgb;
  sunColor: number;
  sunIntensity: number;
  /** The sun (not the moon) is up and casts shadows. */
  shadows: boolean;
  sky: number;
  ground: number;
  skyIntensity: number;
  /** Of `skyIntensity`, the share a cloud took from the sun's direct light and scattered into the
   * sky's (TASK-511's `weatherLight`); 0 or absent under a clear sky. */
  skyFromSun?: number;
  background: number;
  /** Light on a flat, upward surface relative to the Day preset, per linear channel: it shades
   * the unlit 3D surfaces (rail paint, wires, sign faces) and tints the 2D map. */
  ambient: Rgb;
  /** 0 by day, 1 when street lamps, windows and vehicle lights are on. */
  artificial: number;
  /** Share of facade windows lit. */
  windows: number;
  /** TASK-341: each source's level, `artificial` times its intensity (street lamps by their mode). */
  lamps: number;
  windowGlow: number;
  vehicleLights: number;
  airfieldLights: number;
  railLights: number;
}

const toward = (elevationDeg: number, azimuthDeg: number): Rgb => {
  const e = (elevationDeg * Math.PI) / 180,
    a = (azimuthDeg * Math.PI) / 180;
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
};
const dayLength = Math.hypot(1, 1.5, 1);
/** TASK-162's light, unchanged: a white sun from the north-west and a strong white sky. */
const dayPreset: Preset = {
  sun: [-1 / dayLength, 1.5 / dayLength, -1 / dayLength],
  sunColor: 0xffffff,
  sunIntensity: 0.95,
  sky: 0xffffff,
  ground: 0xd9dad6,
  skyIntensity: 2,
  background: style.background,
};
/** Low warm sun in the west-north-west, a dim blue sky. */
const evening: Preset = {
  sun: toward(8, 290),
  sunColor: 0xff9548,
  sunIntensity: 2,
  sky: 0x7489bd,
  ground: 0x34343c,
  skyIntensity: 1,
  background: 0x4a5680,
};
/** Moonlight and a dark blue sky; the moon casts no shadow. */
const night: Preset = {
  sun: toward(38, 200),
  sunColor: 0xa9bcff,
  sunIntensity: 0.3,
  sky: 0x2c3a62,
  ground: 0x0e1017,
  skyIntensity: 0.85,
  background: 0x0f1424,
};

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
export function hexToLinear(hex: number): Rgb {
  return [
    linear(((hex >> 16) & 255) / 255),
    linear(((hex >> 8) & 255) / 255),
    linear((hex & 255) / 255),
  ];
}
export function linearToHex([r, g, b]: Rgb): number {
  const byte = (c: number) => Math.round(Math.min(1, Math.max(0, srgb(c))) * 255);
  return (byte(r) << 16) | (byte(g) << 8) | byte(b);
}
const mixHex = (a: number, b: number, t: number) => {
  const x = hexToLinear(a),
    y = hexToLinear(b);
  return linearToHex([0, 1, 2].map((i) => x[i]! + (y[i]! - x[i]!) * t) as unknown as Rgb);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const scaleHex = (hex: number, k: number) =>
  k === 1 ? hex : linearToHex(hexToLinear(hex).map((c) => c * k) as unknown as Rgb);

function irradiance(sky: number, skyIntensity: number, sun: Rgb, color: number, intensity: number) {
  const s = hexToLinear(sky),
    c = hexToLinear(color),
    up = Math.max(0, sun[1]);
  return [0, 1, 2].map((i) => s[i]! * skyIntensity + c[i]! * intensity * up) as unknown as Rgb;
}
const dayIrradiance = irradiance(
  dayPreset.sky,
  dayPreset.skyIntensity,
  dayPreset.sun,
  dayPreset.sunColor,
  dayPreset.sunIntensity,
);

/** Share of windows lit through the day: offices by day, homes in the evening, few after midnight. */
function windowShare(hour: number) {
  const points: [number, number][] = [
    [0, 0.2],
    [2, 0.1],
    [5, 0.12],
    [7, 0.3],
    [9, 0.15],
    [17, 0.2],
    [19, 0.45],
    [22, 0.4],
    [24, 0.2],
  ];
  const i = points.findIndex(([h]) => h > hour);
  const [h0, s0] = points[i - 1]!,
    [h1, s1] = points[i]!;
  return mix(s0, s1, (hour - h0) / (h1 - h0));
}

function resolve(
  preset: Preset,
  shadows: boolean,
  artificial: number,
  windows: number,
  settings: VisualSettings,
): SceneLight {
  const { exposure } = settings;
  const sunColor = settings.sunKelvin === null ? preset.sunColor : kelvinToHex(settings.sunKelvin);
  const sunIntensity = preset.sunIntensity * settings.sunIntensity,
    skyIntensity = preset.skyIntensity * settings.skyIntensity;
  const lit = irradiance(preset.sky, skyIntensity, preset.sun, sunColor, sunIntensity);
  const lamps = settings.lampMode === 'off' ? 0 : settings.lampMode === 'always' ? 1 : artificial;
  return {
    sun: preset.sun,
    sunColor,
    sunIntensity: sunIntensity * exposure,
    shadows,
    sky: preset.sky,
    ground: preset.ground,
    skyIntensity: skyIntensity * exposure,
    background: scaleHex(preset.background, exposure),
    ambient: lit.map((v, i) => (v / dayIrradiance[i]!) * exposure) as unknown as Rgb,
    artificial,
    windows: Math.min(1, windows * settings.windowShare),
    lamps: lamps * settings.lampIntensity,
    windowGlow: artificial * settings.windowBrightness,
    vehicleLights: artificial * settings.vehicleLights,
    airfieldLights: artificial * settings.airfieldLights,
    railLights: artificial * settings.railLights,
  };
}

/** The light for `settings` at simulation time `timeS` (seconds since midnight). `canvas` is the
 * map's canvas under the Day light (TASK-166: the dark appearance's canvas); `origin` is the
 * project's geo origin, where Clock and Fixed put the sun (TASK-341). */
export function sceneLight(
  settings: VisualSettings,
  timeS: number,
  canvas: number = style.background,
  origin?: LonLat,
): SceneLight {
  const { mode } = settings;
  const day = canvas === dayPreset.background ? dayPreset : { ...dayPreset, background: canvas };
  if (mode === 'day') return resolve(day, true, 0, 0, settings);
  if (mode === 'evening') return resolve(evening, true, 1, 0.45, settings);
  if (mode === 'night') return resolve(night, false, 1, 0.22, settings);
  const { elevation, azimuth, hour } = sunAt(settings, timeS, origin);
  // Day above 20°, golden light to evening at the horizon, night below -12° (past nautical
  // twilight).
  const [from, to, t] =
    elevation >= 0
      ? [evening, day, clamp01(elevation / 20)]
      : [evening, night, clamp01(-elevation / 12)];
  const up = elevation > 0;
  const sunIntensity = up
    ? mix(evening.sunIntensity, day.sunIntensity, t) * clamp01(elevation / 3)
    : night.sunIntensity * t;
  const artificial = clamp01((4 - elevation) / 4);
  return resolve(
    {
      sun: up ? toward(elevation, azimuth) : night.sun,
      sunColor: up ? mixHex(evening.sunColor, day.sunColor, t) : night.sunColor,
      sunIntensity,
      sky: mixHex(from.sky, to.sky, t),
      ground: mixHex(from.ground, to.ground, t),
      skyIntensity: mix(from.skyIntensity, to.skyIntensity, t),
      background: mixHex(from.background, to.background, t),
    },
    up,
    artificial,
    artificial * windowShare(hour),
    settings,
  );
}

const luminance = (hex: number) => {
  const [r, g, b] = hexToLinear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const eveningSky = luminance(evening.sky),
  nightSky = luminance(night.sky);

/** How deep into night `light` is, 0 to 1: 0 by day and under the Evening light, 1 under the
 * Night light, and between them as the clock's sky darkens from the one to the other (the sky's
 * colour, not its intensity, so the sky fill setting does not move it). The artificial light's
 * level rises from 4° above the horizon to it; this rises only after, from the horizon to 12°
 * below, so dusk is its own light and not the start of night. */
export function nightDepth(light: SceneLight) {
  if (light.artificial <= 0) return 0;
  const sky = luminance(light.sky);
  return light.artificial * clamp01((eveningSky - sky) / (eveningSky - nightSky));
}

/** A stable key: equal keys draw the same light. */
export const lightKey = (light: SceneLight) =>
  [
    ...light.sun.map((v) => v.toFixed(3)),
    light.sunColor,
    light.sunIntensity.toFixed(3),
    light.shadows,
    light.sky,
    light.ground,
    light.skyIntensity.toFixed(3),
    light.background,
    ...light.ambient.map((v) => v.toFixed(3)),
    ...[
      light.artificial,
      light.windows,
      light.lamps,
      light.windowGlow,
      light.vehicleLights,
      light.airfieldLights,
      light.railLights,
    ].map((v) => v.toFixed(3)),
  ].join(',');

/** Warm street lamps, cool platform lights, as sRGB hex. */
export const lampColors = { street: 0xffc47e, platform: 0xe4ecff, window: 0xffcf8f } as const;

/** 32-bit integer mix (lowbias32). `windowLitGlsl` runs the same arithmetic on the GPU. */
export function mix32(x: number) {
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

/** A building's window seed: 24 bits, so it survives a float32 vertex attribute exactly. Context
 * buildings carry no id, so the outer ring stands in for one (as in the wall tint's hash). */
export function buildingSeed(ring: readonly { x: number; y: number }[]) {
  return buildingRingHash(ring) >>> 8;
}
/** FNV-1a over the outer ring at 10 cm; the wall tint in 3D uses the same hash. */
export function buildingRingHash(ring: readonly { x: number; y: number }[]) {
  let hash = 2166136261;
  for (const p of ring)
    for (const n of [p.x, p.y]) hash = Math.imul(hash ^ Math.round(n * 10), 16777619);
  return hash >>> 0;
}

/** Whether the window at `level` (0 at the bottom) and `column` (along the facade) of the
 * building with `seed` is lit when `share` of all windows are. */
export function windowLit(seed: number, level: number, column: number, share: number) {
  const cell = mix32((Math.imul(level, 0x9e3779b1) + column) >>> 0);
  return (mix32((seed ^ cell) >>> 0) & 0xffff) / 65536 < share;
}

export const windowLitGlsl = `
uint cfMix32(uint x) {
  x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
  return x;
}
uint cfWindowHash(uint seed, uint level, uint column) {
  return cfMix32(seed ^ cfMix32(level * 0x9e3779b1u + column));
}`;

/** Where platform lighting falls: along railway platforms about every 12 m, and at each tram
 * shelter. `island` points sit on a raised tram island. */
export function platformLights(
  city: CompiledCity,
  tramStops: readonly TramStopPlacement[],
): { x: number; y: number; layer: number; radiusM: number; island: boolean }[] {
  const lights: ReturnType<typeof platformLights> = [];
  for (const platform of city.rail?.platforms ?? []) {
    if (platform.mode !== 'rail') continue;
    const ring = platformRing(platform.shape);
    const line = ring && spine(ring);
    if (!line) continue;
    for (let i = 2; i < line.line.length; i += 6) {
      const p = line.line[i]!;
      lights.push({
        x: p.x,
        y: p.y,
        layer: platform.layer,
        radiusM: Math.max(4.5, line.half[i]! * 1.8),
        island: false,
      });
    }
  }
  for (const stop of tramStops)
    for (const box of stop.shelters)
      lights.push({ x: box.x, y: box.y, layer: stop.layer, radiusM: 5, island: true });
  return lights;
}
