import { describe, expect, test } from 'vitest';
import { defaultVisual, sceneLight, type VisualSettings } from '../../src/render/lighting';
import { mapPalettes, mixColor, placeColors, style } from '../../src/render/style';
import type { PlaceKind } from '../../src/schema';
import { buildContext } from '../../src/render3d/context';
import { vertexColours } from '../../src/render3d/building-palette';
import type { ContextFeature } from '../../src/schema';
import {
  appearanceKey,
  defaultAppearance,
  loadAppearance,
  nightLighting,
  resolveAppearance,
  saveAppearance,
  type AppearanceSettings,
} from '../../src/ui/appearance-store';

const lit = (mode: VisualSettings['mode']): VisualSettings => ({ ...defaultVisual, mode });
const settings = (matchLighting = false): AppearanceSettings => ({ matchLighting });

describe('V166 appearance setting', () => {
  test('stored per viewer, with a fallback for missing, malformed or blocked storage', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    expect(loadAppearance(storage)).toEqual(defaultAppearance);
    saveAppearance(storage, settings(true));
    expect(JSON.parse(values.get(appearanceKey)!)).toEqual(settings(true));
    expect(loadAppearance(storage)).toEqual(settings(true));
    values.set(appearanceKey, '{"matchLighting":"yes"}');
    expect(loadAppearance(storage)).toEqual(defaultAppearance);
    values.set(appearanceKey, 'not json');
    expect(loadAppearance(storage)).toEqual(defaultAppearance);
    const blocked = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadAppearance(blocked)).toEqual(defaultAppearance);
    expect(() => saveAppearance(blocked, settings())).not.toThrow();
    expect(loadAppearance(undefined)).toEqual(defaultAppearance);
  });

  // TASK-531: the top bar's switch, shared with the front page; a first visit follows the system.
  test('the switch decides; before any choice the system does', () => {
    for (const systemDark of [false, true]) {
      const day = (theme: 'light' | 'dark' | null) =>
        resolveAppearance(settings(), theme, systemDark, defaultVisual, 0);
      expect(day(null)).toBe(systemDark);
      expect(day('light')).toBe(false);
      expect(day('dark')).toBe(true);
    }
  });

  test("Follow the city's light: dark with Evening, Night and the clock after dusk only", () => {
    const follow = (lighting: VisualSettings, timeS: number) =>
      resolveAppearance(settings(true), 'dark', false, lighting, timeS);
    expect(follow(lit('day'), 0)).toBe(false);
    expect(follow(lit('evening'), 0)).toBe(true);
    expect(follow(lit('night'), 0)).toBe(true);
    expect(follow(lit('clock'), 12 * 3600)).toBe(false);
    expect(follow(lit('clock'), 21 * 3600)).toBe(true);
    expect(follow(lit('clock'), 5 * 3600)).toBe(true);
    // Before a run starts, the clock reads as day.
    expect(nightLighting(lit('clock'), undefined)).toBe(false);
    // Off by default: Evening alone leaves a light interface light.
    expect(resolveAppearance(settings(), 'light', false, lit('evening'), 0)).toBe(false);
  });
});

describe('V166 dark map palette', () => {
  test('covers every class the light palette colours', () => {
    const { light, dark } = mapPalettes;
    expect(light.context).toBe(style.context);
    expect(Object.keys(dark.context.landuseSub).sort()).toEqual(
      Object.keys(light.context.landuseSub).sort(),
    );
    expect(Object.keys(dark.buildings.walls).sort()).toEqual(
      Object.keys(light.buildings.walls).sort(),
    );
    expect(Object.keys(dark.buildings.roofs).sort()).toEqual(
      Object.keys(light.buildings.roofs).sort(),
    );
  });

  test('place tints and paving are toned for the dark ground, not near-white', () => {
    const light = placeColors('work'),
      dark = placeColors('work', mapPalettes.dark.placeBase);
    const grey = (c: number) => ((c >> 16) & 255) + ((c >> 8) & 255) + (c & 255);
    expect(grey(dark.fill)).toBeLessThan(grey(light.fill) / 3);
    // Paving: toned down from near-white, below the real asphalt, above the ground.
    const { sidewalk, footway } = mapPalettes.dark.walk;
    for (const paving of [sidewalk, footway]) {
      expect(grey(paving)).toBeLessThan(grey(style.asphalt));
      expect(grey(paving)).toBeGreaterThan(2 * grey(mapPalettes.dark.background));
    }
    expect(grey(dark.fill)).toBeGreaterThan(grey(mapPalettes.dark.background));
    expect(grey(dark.edge)).toBeGreaterThan(grey(dark.fill));
  });

  test('label inks meet 4.5:1 on the canvas, the place tints and their halo, in both', () => {
    const luminance = (c: number) =>
      [16, 8, 0]
        .map((shift) => ((c >> shift) & 255) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    const ratio = (a: number, b: number) => {
      const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    const kinds: PlaceKind[] = [
      'residential',
      'work',
      'retail',
      'school',
      'station',
      'airport',
      'parking',
      'gateway',
      'other',
    ];
    for (const [name, palette] of Object.entries(mapPalettes)) {
      const { halo, ...inks } = palette.label;
      const grounds = [
        palette.background,
        halo,
        // Labels sit on polygon places, tinted at placeAlpha over the canvas; point markers are
        // small and labelled beside them.
        ...kinds.map((kind) =>
          mixColor(palette.background, placeColors(kind, palette.placeBase).fill, style.placeAlpha),
        ),
      ];
      for (const [ink, colour] of Object.entries(inks))
        for (const ground of grounds)
          expect(ratio(colour, ground), `${name} ${ink} on ${ground.toString(16)}`).toBeGreaterThan(
            4.5,
          );
    }
  });

  test('daylight in dark keeps the Day light and swaps only the canvas', () => {
    const day = sceneLight(defaultVisual, 0);
    const dark = sceneLight(defaultVisual, 0, mapPalettes.dark.background);
    expect(dark).toEqual({ ...day, background: mapPalettes.dark.background });
    expect(sceneLight(defaultVisual, 0, style.background)).toEqual(day);
  });

  test('3D buildings and ground take the dark colours, a step lighter than the canvas', () => {
    const square = (x: number) => [
      { x, y: 0 },
      { x: x + 20, y: 0 },
      { x: x + 20, y: 20 },
      { x, y: 20 },
      { x, y: 0 },
    ];
    const features: ContextFeature[] = [
      { kind: 'area', class: 'building', rings: [square(0)], levels: 3 },
      { kind: 'area', class: 'green', rings: [square(40)] },
    ];
    const mean = (palette = mapPalettes.light) => {
      const context = buildContext(features, undefined, true, palette);
      const colours = vertexColours(context.palette, context.detailedBuildings);
      let sum = 0;
      for (let i = 1; i < colours.length; i += 3) sum += colours[i]!;
      return {
        buildings: sum / (colours.length / 3),
        ground: context.ground.getAttribute('color').getY(0),
      };
    };
    const light = mean(),
      dark = mean(mapPalettes.dark);
    expect(dark.buildings).toBeLessThan(light.buildings / 4);
    expect(dark.ground).toBeLessThan(light.ground / 4);
    // Linear green channel of the dark canvas: buildings stand a step above it.
    const canvasGreen = (((mapPalettes.dark.background >> 8) & 255) / 255) ** 2.2;
    expect(dark.buildings).toBeGreaterThan(canvasGreen);
  });
});
