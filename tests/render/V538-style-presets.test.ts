import { beforeEach, describe, expect, test } from 'vitest';
import {
  currentPreset,
  defaultVisual,
  firstVisual,
  mapStyles,
  presetFor,
  presetNames,
  restyle,
  styleLooks,
  type MapStyle,
  type QualityPreset,
  type VisualSettings,
} from '../../src/render/lighting';
import {
  lightingKey,
  loadVisual,
  saveVisual,
  useVisual,
  visualKey,
  visualVersion,
} from '../../src/ui/lighting-store';
import { standardLook } from '../e2e/standard-look';

// TASK-538 (owner 2026-12-14): a quality preset adjusts quality within a style and never changes
// its look; the reflected scene is on from Balanced; settings stored before move to the model city
// once.

/** The settings of a viewer who chose the style, then the preset. */
const at = (style: MapStyle, preset: QualityPreset): VisualSettings => ({
  ...defaultVisual,
  ...styleLooks[style],
  style,
  ...presetFor(style, preset),
});

const mapCasters = {
  buildings: true,
  trees: false,
  vehicles: true,
  aircraft: false,
  people: true,
  furniture: true,
};
const allCasters = { ...mapCasters, trees: true, aircraft: true };
const effects = {
  toneMapping: 'highlights',
  sky: true,
  haze: true,
  focalBlur: false,
  water: 'reflective',
  clouds: false,
  precipitation: true,
  seasonalTrees: true,
  surfaceWeather: true,
  // TASK-521: floodlit churches, on from Balanced.
  churchLights: true,
};
const high = {
  shadows: true,
  shadowSoft: true,
  casters: allCasters,
  speciesMix: 'auto',
  foliageColour: 'natural',
  ambientOcclusion: true,
  bloom: true,
  ...effects,
};
/** Standard's presets before TASK-538, the reflected scene aside. */
const before = {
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
    toneMapping: 'off',
    sky: false,
    haze: false,
    focalBlur: false,
    water: 'flat',
    clouds: false,
    precipitation: false,
    seasonalTrees: false,
    surfaceWeather: false,
    churchLights: false,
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
    ambientOcclusion: true,
    bloom: false,
    ...effects,
  },
  high: { ...high, shadowRange: 'medium', shadowResolution: 4096, renderScale: 1 },
  ultra: { ...high, shadowRange: 'far', shadowResolution: 4096, renderScale: 1.5 },
  cinematic: { ...high, shadowRange: 'far', shadowResolution: 8192, renderScale: 2 },
};

const memory = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

describe('V538 presets within a style', () => {
  test('a preset never changes a look field the style sets, in any style', () => {
    for (const style of mapStyles)
      for (const preset of presetNames) {
        const look: Partial<VisualSettings> = styleLooks[style];
        const v = at(style, preset);
        for (const key of Object.keys(look) as (keyof VisualSettings)[])
          expect(v[key], `${style} ${preset} ${key}`).toEqual(look[key]);
      }
    // Model city keeps its tone curve, sky, haze and soft edges at Low; Low still turns the
    // shadows, occlusion, effects that cost and the reflected scene off.
    expect(presetFor('model', 'low')).toMatchObject({
      toneMapping: 'agx',
      sky: true,
      haze: true,
      shadowSoft: true,
      bloom: false,
      foliageColour: 'natural',
      shadows: false,
      ambientOcclusion: false,
      shadowResolution: 1024,
      water: 'flat',
      waterScene: false,
      precipitation: false,
      surfaceWeather: false,
    });
    expect(presetFor('model', 'cinematic')).toMatchObject({
      toneMapping: 'agx',
      bloom: false,
      renderScale: 2,
      shadowResolution: 8192,
    });
  });

  test("Standard's presets are as before but for the reflected scene and the clouds, on from Balanced, and so are the other styles'", () => {
    for (const preset of presetNames) {
      // Owner 2026-12-18: the cloud layer is on from Balanced too.
      expect(presetFor('standard', preset)).toEqual({
        ...before[preset],
        waterScene: preset !== 'low',
        clouds: preset !== 'low',
      });
      for (const style of mapStyles.filter((s) => s !== 'model'))
        expect(presetFor(style, preset)).toEqual(presetFor('standard', preset));
      expect(presetFor('model', preset).waterScene).toBe(preset !== 'low');
      expect(presetFor('model', preset).clouds).toBe(preset !== 'low');
    }
    expect(firstVisual.waterScene).toBe(true);
    expect(defaultVisual.waterScene).toBe(true);
  });

  test('currentPreset reads every style at every preset as that preset', () => {
    for (const style of mapStyles)
      for (const preset of presetNames) expect(currentPreset(at(style, preset))).toBe(preset);
    expect(currentPreset(firstVisual)).toBe('balanced');
    // A changed field reads as custom.
    expect(currentPreset({ ...at('model', 'balanced'), toneMapping: 'highlights' })).toBe('custom');
    expect(currentPreset({ ...at('model', 'low'), shadows: true })).toBe('custom');
  });

  test('switching style keeps the preset, and fields the viewer changed', () => {
    for (const from of mapStyles)
      for (const to of mapStyles)
        for (const preset of presetNames) {
          const v = restyle(at(from, preset), to, null);
          expect(v.style).toBe(to);
          expect(currentPreset(v), `${from} to ${to} at ${preset}`).toBe(preset);
          expect(v).toMatchObject(styleLooks[to]);
        }
    // High, modified: the changed render scale stays, the rest is the new style's High.
    const modified = { ...at('standard', 'high'), renderScale: 2 as const };
    const model = restyle(modified, 'model', 'high');
    expect(model).toEqual({ ...at('model', 'high'), renderScale: 2 });
    expect(restyle(model, 'standard', 'high')).toEqual(modified);
    // With no preset to go by, the look alone.
    const custom = { ...at('standard', 'low'), shadows: true };
    expect(restyle(custom, 'model', null)).toEqual({
      ...custom,
      ...styleLooks.model,
      style: 'model',
    });
  });

  describe('through the store', () => {
    beforeEach(() => useVisual.setState({ visual: firstVisual, quality: null }));

    test('choosing a style keeps the chosen preset; choosing a preset keeps the style', () => {
      const { setVisual, setQuality } = useVisual.getState();
      setVisual({ style: 'standard' });
      setQuality('low');
      setVisual(presetFor('standard', 'low'));
      expect(currentPreset(useVisual.getState().visual)).toBe('low');
      setVisual({ style: 'model' });
      let v = useVisual.getState().visual;
      expect(v).toMatchObject({ ...styleLooks.model, ...presetFor('model', 'low') });
      expect(currentPreset(v)).toBe('low');
      expect(useVisual.getState().quality).toBe('low');
      setVisual(presetFor('model', 'high'));
      v = useVisual.getState().visual;
      expect(v).toMatchObject({ toneMapping: 'agx', bloom: false, shadowResolution: 4096 });
      setVisual({ style: 'standard' });
      v = useVisual.getState().visual;
      expect(v).toMatchObject({ toneMapping: 'highlights', bloom: true, shadowResolution: 4096 });
      expect(currentPreset(v)).toBe('high');
    });
  });
});

describe('V538 the move to the model city', () => {
  test('runs once, keeps quality, time, date, place and weather, and Standard chosen after stays', () => {
    const storage = memory();
    const stored = {
      ...at('standard', 'low'),
      mode: 'fixed',
      date: '2026-07-04',
      time: '19:30',
      location: { lat: 47.99, lon: 7.85 },
      timeZone: 'Europe/Berlin',
      weather: 'rain',
    };
    storage.values.set(visualKey, JSON.stringify(stored));
    const moved = loadVisual(storage);
    expect(moved).toEqual({
      ...stored,
      ...styleLooks.model,
      style: 'model',
      ...presetFor('model', 'low'),
    });
    expect(currentPreset(moved)).toBe('low');
    expect(moved).toMatchObject({
      style: 'model',
      date: '2026-07-04',
      time: '19:30',
      weather: 'rain',
      waterScene: false,
    });
    // Recorded at once: loading again reads the moved settings.
    expect(JSON.parse(storage.values.get(visualKey)!).version).toBe(visualVersion);
    expect(loadVisual(storage)).toEqual(moved);
    // A viewer who picks Standard afterwards keeps it.
    saveVisual(storage, { ...moved, style: 'standard' });
    expect(loadVisual(storage).style).toBe('standard');
  });

  test('takes the reflected scene of the preset; a viewer already in the model city keeps the look', () => {
    for (const preset of presetNames) {
      const storage = memory();
      storage.values.set(
        visualKey,
        JSON.stringify({ ...at('standard', preset), waterScene: false }),
      );
      const moved = loadVisual(storage);
      expect(currentPreset(moved), preset).toBe(preset);
      expect(moved.waterScene).toBe(preset !== 'low');
    }
    const storage = memory();
    const model = { ...at('model', 'balanced'), waterScene: false, buildingSaturation: 1.4 };
    storage.values.set(visualKey, JSON.stringify(model));
    expect(loadVisual(storage)).toEqual({ ...model, waterScene: true });
  });

  test('the e2e specs keep Standard with tests/e2e/standard-look.ts', () => {
    const storage = memory();
    for (const { name, value } of standardLook('http://localhost:5671').origins[0]!.localStorage)
      storage.values.set(name, value);
    expect(storage.values.has(lightingKey)).toBe(true);
    expect(loadVisual(storage)).toEqual(defaultVisual);
  });
});
