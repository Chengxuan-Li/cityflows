import type { SceneLight, WeatherPreset } from '../render/lighting';
import { hexToLinear, linearToHex, weatherVisibilityM } from '../render/lighting';
import { clearSky, fairWeather, type CieSky, type Weather } from './effects';

// TASK-511: the weather in the 3D view. Visual only: nothing here reaches the simulation.
// Each preset names its reasons:
// - the sky's luminance pattern: a CIE standard general sky type (ISO 15469:2004, table 1);
// - the visibility: the WMO international visibility code's bands (fog under 1 km, mist 1 to
//   2 km, poor 2 to 4 km, moderate 4 to 10 km, good 10 to 20 km);
// - the light: a clearness index kt per sky, which gives the diffuse share of the daylight
//   (Erbs, Klein and Duffie 1982) and its level;
// - the cloud layers: each genus's usual base and depth in the mid-latitudes, in its étage (WMO
//   International Cloud Atlas: low clouds below 2 km, middle 2 to 7 km, high 5 to 13 km);
// - the wind: the Beaufort force such a day has, from the mid-latitudes' prevailing west-south-west;
//   aloft it strengthens and veers with height (`windAt`).

/** CIE standard general sky types (ISO 15469:2004): the gradation (a, b) and indicatrix (c, d, e)
 * parameters. Type 12 is 510's clear sky. */
const cie = (a: number, b: number, c: number, d: number, e: number): CieSky => ({ a, b, c, d, e });
export const cieSkies = {
  /** Type 1: overcast, steep gradation toward the zenith, uniform in azimuth (the CIE standard
   * overcast sky of 1955). */
  1: cie(4, -0.7, 0, -1, 0),
  /** Type 3: overcast, moderate gradation, uniform in azimuth. */
  3: cie(1.1, -0.8, 0, -1, 0),
  /** Type 5: a sky of uniform luminance. */
  5: cie(0, -1, 0, -1, 0),
  /** Type 10: partly cloudy, with a brighter circumsolar region. */
  10: cie(-1, -0.55, 5, -2.5, 0.3),
  12: clearSky,
} as const;

export const weatherOf: Record<WeatherPreset, Weather> = {
  // 510's fair day, unchanged: the default look is 510's.
  clear: fairWeather,
  partlyCloudy: {
    ...fairWeather,
    sky: cieSkies[10],
    // Cumulus grow in a well-mixed layer that lifts the city's haze: the "good" band, 10 to 20 km.
    visibilityM: weatherVisibilityM.partlyCloudy,
    // Light scattered by the cumulus whitens the blue between them a little.
    blue: 0.85,
    clearness: 0.55,
    // Scattered (3 to 4 oktas) cumulus. Their base is the lifting condensation level, about 125 m
    // per kelvin of dew-point spread: 8 K gives 1 km. The layer is as deep as the tallest grow: most
    // are humilis to mediocris, a few hundred metres to about a kilometre deep, and a few build into
    // congestus some 2.5 km deep (clouds.ts's tallness).
    clouds: { genus: 'cumulus', cover: 3.5 / 8, baseM: 1_000, thicknessM: 2_500 },
    aloft: [
      // Patches of altocumulus in the middle étage, above the tallest cumulus, a few hundred
      // metres thick; and cirrus near the top of the troposphere (some 11 km in the
      // mid-latitudes), a kilometre or so deep.
      { genus: 'altocumulus', cover: 2 / 8, baseM: 5_000, thicknessM: 300 },
      { genus: 'cirrus', cover: 2 / 8, baseM: 8_500, thicknessM: 1_200 },
    ],
    // Beaufort 3, a gentle breeze.
    windMs: 5,
  },
  overcast: {
    ...fairWeather,
    sky: cieSkies[3],
    // A stable layer under the deck keeps the city's haze in: the "moderate" band, 4 to 10 km.
    visibilityM: weatherVisibilityM.overcast,
    blue: 0,
    clearness: 0.25,
    // Stratocumulus, 8 oktas: a low cloud, its base mostly 600 to 1,500 m, its layer a few
    // hundred metres deep, its turrets up to 800 m.
    clouds: { genus: 'stratocumulus', cover: 1, baseM: 700, thicknessM: 800 },
    // A broken altocumulus layer above the deck, seen from above it.
    aloft: [{ genus: 'altocumulus', cover: 5 / 8, baseM: 3_200, thicknessM: 500 }],
    windMs: 4,
  },
  rain: {
    ...fairWeather,
    sky: cieSkies[1],
    // Moderate rain: the drops scatter little, the "moderate" band, 4 to 10 km.
    visibilityM: weatherVisibilityM.rain,
    blue: 0,
    clearness: 0.15,
    // Nimbostratus: a low base (often near 600 m) and a layer several kilometres deep; 2 km of it
    // already leave its base dark.
    clouds: { genus: 'nimbostratus', cover: 1, baseM: 600, thicknessM: 2_000 },
    // The front's cirrostratus shield, high over its rain.
    aloft: [{ genus: 'cirrus', cover: 7 / 8, baseM: 7_000, thicknessM: 1_500 }],
    precipitation: 'rain',
    // Beaufort 5, a fresh breeze, as with a front's rain.
    windMs: 8,
  },
  snow: {
    ...fairWeather,
    sky: cieSkies[1],
    // Moderate snow: flakes scatter far more than drops at the same rate, the 1 to 2 km band.
    visibilityM: weatherVisibilityM.snow,
    blue: 0,
    clearness: 0.2,
    clouds: { genus: 'nimbostratus', cover: 1, baseM: 500, thicknessM: 1_500 },
    // Winter's tropopause is lower: the shield lies lower too.
    aloft: [{ genus: 'cirrus', cover: 6 / 8, baseM: 6_500, thicknessM: 1_200 }],
    precipitation: 'snow',
    windMs: 3,
    snowCover: 1,
  },
  // TASK-595: the hour after a front's rain: the deck breaks into cumulus in
  // cooler, washed air, the paving still wet and its puddles full.
  afterRain: {
    ...fairWeather,
    sky: cieSkies[10],
    visibilityM: weatherVisibilityM.afterRain,
    blue: 0.95,
    clearness: 0.55,
    // Post-frontal cumulus (4 oktas): a lower base than a fair day's (moist air, a small dew-point
    // spread) and deeper, mediocris to congestus.
    clouds: { genus: 'cumulus', cover: 4 / 8, baseM: 800, thicknessM: 1_100 },
    // Beaufort 4: the wind behind a front.
    windMs: 6,
    windFromDeg: 280,
    wetCover: 1,
  },
  // TASK-595: the clear cold day after snow: a few cumulus (2 oktas), the snow lying.
  afterSnow: {
    ...fairWeather,
    sky: cieSkies[12],
    visibilityM: weatherVisibilityM.afterSnow,
    blue: 1,
    clearness: 0.7,
    clouds: { genus: 'cumulus', cover: 2 / 8, baseM: 900, thicknessM: 400 },
    windMs: 2,
    snowCover: 1,
  },
  fog: {
    ...fairWeather,
    // The sky seen through fog is an even glow.
    sky: cieSkies[5],
    // Fog is visibility under 1 km; light fog, 500 m to 1 km. It is cloud on the ground, drawn by
    // the haze; there is no layer above it to draw.
    visibilityM: weatherVisibilityM.fog,
    blue: 0,
    clearness: 0.3,
    clouds: null,
    // Fog lasts only in light air, Beaufort 0 to 1.
    windMs: 1,
  },
};

/** The weather's cloud layers, lowest first: the low layer and those aloft. */
export const cloudLayers = (weather: Weather) =>
  weather.clouds ? [weather.clouds, ...weather.aloft] : weather.aloft;

/** The wind at `heightM` above the ground, m/s and the direction it blows from, degrees clockwise
 * from north, given the weather's wind at roof height (taken as 10 m):
 * - through the boundary layer (to 1 km) it strengthens by the power law with Hellmann's exponent
 *   1/7, to about twice the surface wind, and veers 25 degrees clockwise (the Ekman spiral of the
 *   northern hemisphere, as surface friction fades);
 * - above, it strengthens by 3 m/s per km, the mid-latitudes' thermal wind, toward the jet stream
 *   near the tropopause (some 35 m/s at 9 km on a fresh day). */
export function windAt(weather: Weather, heightM: number) {
  const boundary = Math.min(Math.max(heightM, 10), 1_000);
  const speedMs =
    weather.windMs * (boundary / 10) ** (1 / 7) + Math.max(0, heightM - 1_000) * 0.003;
  return { speedMs, fromDeg: (weather.windFromDeg + (25 * (boundary - 10)) / 990) % 360 };
}

/** Whether the rain or snow falls at the height `heightM`, m: below the top of the cloud it falls
 * from (anywhere, without a layer), so a camera that climbs out of the deck leaves it behind. */
export function fallsAt(weather: Weather, heightM: number) {
  const layer = weather.clouds;
  return !layer || heightM < layer.baseM + layer.thicknessM;
}

/** The diffuse share of the global horizontal irradiance for a clearness index kt (Erbs, Klein and
 * Duffie 1982). */
export function diffuseFraction(kt: number) {
  if (kt <= 0.22) return 1 - 0.09 * kt;
  if (kt > 0.8) return 0.165;
  return 0.9511 - 0.1604 * kt + 4.388 * kt ** 2 - 16.638 * kt ** 3 + 12.336 * kt ** 4;
}

/** How the weather changes the clear day's light, relative to clear:
 * - `direct`, the sun's share: (1 − kd(kt)) / (1 − kd(kt clear)), the rest goes to the sky's
 *   diffuse light, so a shadow (which takes away only the direct light) weakens with it;
 * - `level`, the whole light: (kt / kt clear)^(1/3). A camera's meter, like the eye, makes up most
 *   of the fall in daylight; a third of it, in log terms, is left so that a rainy day reads darker
 *   than a clear one while the map stays readable. */
export function weatherBalance(weather: Weather) {
  const kt0 = fairWeather.clearness,
    kt = weather.clearness;
  return {
    direct: (1 - diffuseFraction(kt)) / (1 - diffuseFraction(kt0)),
    level: Math.cbrt(kt / kt0),
  };
}

/** Below a tenth of the clear day's direct light a shadow is too faint to draw: overcast, rain,
 * snow and fog drop the shadow map. */
export const shadowDirect = 0.1;

const luminance = ([r, g, b]: readonly number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
/** `hex` with its colour taken out by `grey` (0 to 1) and its level times `level`, in linear light. */
const greyed = (hex: number, grey: number, level: number) => {
  const c = hexToLinear(hex);
  const y = luminance(c);
  return linearToHex(c.map((v) => (v + (y - v) * grey) * level) as [number, number, number]);
};

/** The scene's light under `weather`: the sun's direct light moves into the sky's diffuse light,
 * the whole light falls with the clearness, and the sky's colours grey under cloud. Clear leaves
 * the light as it is. */
export function weatherLight(light: SceneLight, weather: Weather): SceneLight {
  if (weather.clearness === fairWeather.clearness && weather.blue === 1) return light;
  const { direct, level } = weatherBalance(weather);
  const sunHorizontal =
    luminance(hexToLinear(light.sunColor)) * light.sunIntensity * Math.max(0, light.sun[1]);
  const skyLuminance = Math.max(1e-6, luminance(hexToLinear(light.sky)));
  const grey = 1 - weather.blue;
  return {
    ...light,
    sunIntensity: light.sunIntensity * direct * level,
    shadows: light.shadows && direct >= shadowDirect,
    sky: greyed(light.sky, grey, 1),
    skyIntensity: (light.skyIntensity + (sunHorizontal * (1 - direct)) / skyLuminance) * level,
    skyFromSun: ((sunHorizontal * (1 - direct)) / skyLuminance) * level,
    background: greyed(light.background, grey, level),
    ambient: light.ambient.map((v) => v * level) as unknown as SceneLight['ambient'],
  };
}
