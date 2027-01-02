import { describe, expect, test } from 'vitest';
import {
  currentPreset,
  defaultVisual,
  parseVisual,
  qualityPresets,
  sceneLight,
  weatherPresets,
  type VisualSettings,
} from '../../src/render/lighting';
import { cloudColors } from '../../src/render3d/clouds';
import { plumeWeather } from '../../src/render3d/plumes';
import { fairWeather, setSky, skyGlsl, skyUniforms } from '../../src/render3d/effects';
import {
  cieSkies,
  cloudyLayer,
  diffuseFraction,
  shadowDirect,
  weatherBalance,
  weatherLight,
  weatherOf,
} from '../../src/render3d/weather';
import { falls } from '../../src/render3d/precipitation';
import { loadVisual, saveVisual, visualKey, visualVersion } from '../../src/ui/lighting-store';

// TASK-511: the weather is a visual setting; its presets carry their reasons' values.
const switches = (v: VisualSettings) => ({ clouds: v.clouds, precipitation: v.precipitation });
/** What a viewer stored before TASK-511: the settings without the weather. */
const stored = (v: VisualSettings) => {
  const { weather, clouds, precipitation, ...rest } = v;
  void [weather, clouds, precipitation];
  return rest;
};

describe('V511 weather presets', () => {
  test('clear is 510’s fair weather and its clouds; each preset takes its CIE sky type', () => {
    const { clouds, ...clear } = weatherOf.clear;
    expect(clouds).not.toBeNull();
    expect({ ...clear, clouds: null }).toEqual(fairWeather);
    // ISO 15469:2004, table 1: (a, b, c, d, e).
    expect(cieSkies[1]).toEqual({ a: 4, b: -0.7, c: 0, d: -1, e: 0 });
    expect(cieSkies[3]).toEqual({ a: 1.1, b: -0.8, c: 0, d: -1, e: 0 });
    expect(cieSkies[5]).toEqual({ a: 0, b: -1, c: 0, d: -1, e: 0 });
    expect(cieSkies[10]).toEqual({ a: -1, b: -0.55, c: 5, d: -2.5, e: 0.3 });
    expect(weatherOf.partlyCloudy.sky).toBe(cieSkies[10]);
    expect(weatherOf.overcast.sky).toBe(cieSkies[3]);
    expect(weatherOf.rain.sky).toBe(cieSkies[1]);
    expect(weatherOf.snow.sky).toBe(cieSkies[1]);
    expect(weatherOf.fog.sky).toBe(cieSkies[5]);
  });

  test('visibility falls in each preset’s WMO band', () => {
    const band = (w: keyof typeof weatherOf) => weatherOf[w].visibilityM;
    expect(band('fog')).toBeLessThan(1_000);
    expect(band('snow')).toBeGreaterThanOrEqual(1_000);
    expect(band('snow')).toBeLessThanOrEqual(2_000);
    for (const w of ['clear', 'overcast', 'rain'] as const) {
      expect(band(w)).toBeGreaterThanOrEqual(4_000);
      expect(band(w)).toBeLessThanOrEqual(10_000);
    }
    expect(band('partlyCloudy')).toBeGreaterThanOrEqual(10_000);
    expect(band('partlyCloudy')).toBeLessThanOrEqual(20_000);
  });

  test('cloud layers follow their genus: cumulus near 1 km, stratiform low; fog has none', () => {
    expect(weatherOf.fog.clouds).toBeNull();
    const cu = weatherOf.partlyCloudy.clouds!;
    // Clear has few clouds (1 to 2 oktas), higher, far shallower and fewer than partly cloudy's.
    const few = weatherOf.clear.clouds!;
    expect(few.genus).toBe('cumulus');
    expect(few.cover).toBeGreaterThanOrEqual(1 / 8);
    expect(few.cover).toBeLessThanOrEqual(2 / 8);
    expect(few.baseM).toBeGreaterThan(cu.baseM);
    expect(few.thicknessM).toBeLessThan(cu.thicknessM / 3);
    expect(weatherOf.clear.aloft).toEqual([]);
    expect(cu.genus).toBe('cumulus');
    expect(cu.baseM).toBe(1_000);
    expect(cu.cover).toBeCloseTo(3.5 / 8);
    for (const w of ['overcast', 'rain', 'snow'] as const) {
      const layer = weatherOf[w].clouds!;
      expect(layer.cover).toBe(1);
      expect(layer.baseM).toBeLessThan(cu.baseM);
    }
    expect(weatherOf.rain.clouds!.genus).toBe('nimbostratus');
    expect(weatherOf.overcast.clouds!.genus).toBe('stratocumulus');
  });

  test('few clouds are only drawn: they grey no sky, lid no plume and light no night', () => {
    expect(cloudyLayer(weatherOf.clear)).toBeNull();
    expect(cloudyLayer(weatherOf.fog)).toBeNull();
    for (const w of ['partlyCloudy', 'overcast', 'rain', 'snow'] as const)
      expect(cloudyLayer(weatherOf[w])).toBe(weatherOf[w].clouds);
    const night = sceneLight({ ...defaultVisual, mode: 'night' }, 0);
    expect(cloudColors('model', night, weatherOf.clear)).toEqual(
      cloudColors('model', night, fairWeather),
    );
    for (const season of ['summer', 'winter'] as const)
      expect(plumeWeather(weatherOf.clear, season)).toEqual(plumeWeather(fairWeather, season));
  });

  test('rain falls at 9 m/s, snow at 1 m/s; only snow leaves the season its cover hook', () => {
    expect(weatherOf.rain.precipitation).toBe('rain');
    expect(weatherOf.snow.precipitation).toBe('snow');
    for (const w of ['clear', 'partlyCloudy', 'overcast', 'fog'] as const)
      expect(weatherOf[w].precipitation).toBeNull();
    expect(falls.rain.speedMs).toBe(9);
    expect(falls.snow.speedMs).toBe(1);
    // The streak is the drop's path over the eye's 0.1 s.
    expect(falls.rain.speedMs * falls.rain.streakS).toBeCloseTo(0.9);
    expect(weatherOf.snow.snowCover).toBe(1);
    for (const w of weatherPresets.filter((w) => w !== 'snow'))
      expect(weatherOf[w].snowCover).toBe(0);
  });
});

describe('V511 weather light', () => {
  test('Erbs’ diffuse share: 0.165 for a clear sky, nearly all under heavy cloud, continuous', () => {
    expect(diffuseFraction(0.9)).toBe(0.165);
    expect(diffuseFraction(0.1)).toBeCloseTo(0.991);
    expect(diffuseFraction(0.22)).toBeCloseTo(1 - 0.09 * 0.22, 2);
    expect(diffuseFraction(0.8)).toBeCloseTo(0.165, 1);
    expect(weatherBalance(fairWeather)).toEqual({ direct: 1, level: 1 });
  });

  test('clear leaves the light exactly as it was', () => {
    const light = sceneLight(defaultVisual, 12 * 3600);
    expect(weatherLight(light, weatherOf.clear)).toBe(light);
  });

  test('cloud moves the sun’s light into the sky’s and dims it with the clearness', () => {
    const light = sceneLight(defaultVisual, 12 * 3600);
    const horizontal = (l: typeof light) => l.skyIntensity + l.sunIntensity * l.sun[1];
    for (const w of weatherPresets.filter((w) => w !== 'clear')) {
      const weather = weatherOf[w];
      const { direct, level } = weatherBalance(weather);
      const lit = weatherLight(light, weather);
      expect(lit.sunIntensity).toBeCloseTo(light.sunIntensity * direct * level, 10);
      // The Day sky and sun are white: the upward light keeps the clear day's times the level.
      expect(horizontal(lit)).toBeCloseTo(horizontal(light) * level, 10);
      expect(lit.shadows).toBe(direct >= shadowDirect);
      expect(level).toBeLessThan(1);
    }
    // Partly cloudy keeps its shadows; the overcast skies drop them.
    expect(weatherLight(light, weatherOf.partlyCloudy).shadows).toBe(true);
    for (const w of ['overcast', 'rain', 'snow', 'fog'] as const)
      expect(weatherLight(light, weatherOf[w]).shadows).toBe(false);
  });

  test('a cloud deck greys the sky dome: its blue share reaches the shader', () => {
    expect(skyGlsl).toContain('skyBlue');
    const light = weatherLight(sceneLight(defaultVisual, 12 * 3600), weatherOf.overcast);
    setSky(light, weatherOf.overcast);
    expect(skyUniforms.skyBlue.value).toBe(0);
    setSky(sceneLight(defaultVisual, 12 * 3600), fairWeather);
    expect(skyUniforms.skyBlue.value).toBe(1);
  });
});

describe('V511 weather settings', () => {
  test('the default is clear; Low has no clouds or rain; the switches are quality settings', () => {
    expect(defaultVisual.weather).toBe('clear');
    expect(switches({ ...defaultVisual, ...qualityPresets.low })).toEqual({
      clouds: false,
      precipitation: false,
    });
    expect(currentPreset(defaultVisual)).toBe('balanced');
    // The rain and snow pass the 10% frame-cost bar from Balanced; the cloud layer does not (up to
    // 12.8%, 14% with rain at London City), but it is on from Balanced all the same (owner
    // 2026-12-18), as the reflected scene is.
    expect(switches(defaultVisual)).toEqual({ clouds: true, precipitation: true });
    for (const name of ['balanced', 'high', 'ultra', 'cinematic'] as const)
      expect(switches({ ...defaultVisual, ...qualityPresets[name] })).toEqual({
        clouds: true,
        precipitation: true,
      });
    // The weather is the viewer's, like the light: it leaves the preset as it is.
    expect(currentPreset({ ...defaultVisual, ...qualityPresets.low, weather: 'rain' })).toBe('low');
    expect(currentPreset({ ...defaultVisual, clouds: !defaultVisual.clouds })).toBe('custom');
  });

  test('settings stored before TASK-511 keep their preset, so Low stays Low', () => {
    const low = parseVisual(stored({ ...defaultVisual, ...qualityPresets.low }));
    expect(currentPreset(low)).toBe('low');
    expect(low.weather).toBe('clear');
    expect(switches(low)).toEqual({ clouds: false, precipitation: false });
    for (const name of ['balanced', 'high', 'ultra'] as const)
      expect(
        currentPreset(parseVisual(stored({ ...defaultVisual, ...qualityPresets[name] }))),
      ).toBe(name);
  });

  test('settings saved before the clouds came on take them once, from Balanced up', () => {
    const storageWith = (settings: object) => {
      const values = new Map<string, string>([[visualKey, JSON.stringify(settings)]]);
      return {
        values,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
      };
    };
    const balanced = { ...defaultVisual, ...qualityPresets.balanced, clouds: false, version: 1 };
    const storage = storageWith(balanced);
    expect(loadVisual(storage).clouds).toBe(true);
    expect(currentPreset(loadVisual(storage))).toBe('balanced');
    // Low keeps none.
    const low = { ...defaultVisual, ...qualityPresets.low, version: 1 };
    expect(loadVisual(storageWith(low)).clouds).toBe(false);
    // Once moved, a viewer's choice to turn them off stays.
    saveVisual(storage, { ...loadVisual(storage), clouds: false });
    expect(loadVisual(storage).clouds).toBe(false);
  });

  test('the weather round-trips through storage, and a malformed one falls back to clear', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    for (const weather of weatherPresets) {
      const changed: VisualSettings = {
        ...defaultVisual,
        ...qualityPresets.low,
        weather,
        clouds: true,
      };
      saveVisual(storage, changed);
      expect(JSON.parse(values.get(visualKey)!)).toEqual({ ...changed, version: visualVersion });
      expect(loadVisual(storage)).toEqual(changed);
    }
    expect(parseVisual({ ...defaultVisual, weather: 'hail' }).weather).toBe('clear');
    expect(parseVisual({ ...defaultVisual, clouds: 'yes' }).clouds).toBe(defaultVisual.clouds);
  });
});
