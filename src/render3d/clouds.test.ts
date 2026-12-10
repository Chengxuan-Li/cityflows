import { describe, expect, test } from 'vitest';
import { defaultVisual, sceneLight } from '../render/lighting';
import { cloudColors, coverageRange, hazeDensity, noiseTexture } from './clouds';
import { weatherLight, weatherOf } from './weather';

const { texture, slice } = noiseTexture();
const data = texture.image.data as Uint8Array;
const size = texture.image.width;
const luminance = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
const saturation = (c: readonly number[]) => (Math.max(...c) - Math.min(...c)) / Math.max(...c);

describe('cloud noise and coverage', () => {
  test('both noises tile: across the wrap they change no more than between any neighbours', () => {
    for (const channel of [0, 1]) {
      const at = (x: number, y: number, z: number) =>
        data[(((x + size) % size) + y * size + z * size * size) * 2 + channel]!;
      let inside = 0,
        across = 0;
      for (let z = 0; z < size; z++)
        for (let y = 0; y < size; y++) {
          inside = Math.max(inside, Math.abs(at(1, y, z) - at(0, y, z)));
          across = Math.max(across, Math.abs(at(0, y, z) - at(-1, y, z)));
        }
      expect(across).toBeLessThanOrEqual(inside + 1);
    }
  });

  test('a cumulus layer covers its oktas; a deck spans the field from trough to crest', () => {
    for (const w of ['partlyCloudy', 'overcast', 'rain'] as const) {
      const layer = weatherOf[w].clouds!;
      const [low, high] = coverageRange(slice, layer);
      expect(high).toBeGreaterThan(low);
      const above = slice.filter((v) => v / 255 > low).length / slice.length;
      if (layer.genus === 'cumulus') expect(above).toBeCloseTo(layer.cover, 1);
      else expect(above).toBeCloseTo(0.9, 1);
    }
  });

  test('the haze thins upward: 1 at the ground, less along a path up to the cloud base', () => {
    expect(hazeDensity(0, 0)).toBe(1);
    expect(hazeDensity(-20, 0)).toBe(1);
    // The mean of exp(-y / 1200) from 0 to 1200 m: 1 - 1 / e.
    expect(hazeDensity(0, 1200)).toBeCloseTo(1 - Math.exp(-1), 6);
    expect(hazeDensity(1200, 0)).toBeCloseTo(hazeDensity(0, 1200), 10);
    expect(hazeDensity(100, 700)).toBeLessThan(hazeDensity(100, 300));
  });
});

describe('cloud colors by style', () => {
  const noon = sceneLight(defaultVisual, 12 * 3600);
  const night = sceneLight({ ...defaultVisual, mode: 'fixed', time: '23:30' }, 23.5 * 3600);
  const at = (light: typeof noon, w: keyof typeof weatherOf) => weatherLight(light, weatherOf[w]);

  test('Standard: the clear day’s sun above the layer, the weather’s diffuse light below it', () => {
    for (const w of ['partlyCloudy', 'overcast', 'rain'] as const) {
      const c = cloudColors('standard', at(noon, w), weatherOf[w]);
      // A sunlit top outshines the skylight below the layer.
      expect(luminance(c.sun)).toBeGreaterThan(luminance(c.sky));
      expect(c.glowShare).toBe(0);
      expect(c.toon || c.line).toBe(false);
    }
  });

  test('the model city’s night lights the deck from the city below; by day it does not', () => {
    const day = cloudColors('model', at(noon, 'overcast'), weatherOf.overcast);
    expect(day.glowShare).toBe(0);
    const lit = cloudColors('model', at(night, 'overcast'), weatherOf.overcast);
    expect(lit.glowShare).toBeGreaterThan(0.5);
    // Warm: sodium and warm-white lamps.
    expect(lit.sky[0]!).toBeGreaterThan(lit.sky[2]!);
    expect(cloudColors('standard', at(night, 'overcast'), weatherOf.overcast).glowShare).toBe(0);
  });

  test('the diorama’s clouds are grayer and softer than Standard’s; cartoon bands, line inks', () => {
    const light = sceneLight({ ...defaultVisual, mode: 'fixed', time: '19:30' }, 19.5 * 3600);
    const lit = at(light, 'partlyCloudy');
    const standard = cloudColors('standard', lit, weatherOf.partlyCloudy);
    const diorama = cloudColors('diorama', lit, weatherOf.partlyCloudy);
    expect(saturation(diorama.sun)).toBeLessThan(saturation(standard.sun));
    const contrast = (c: typeof standard) => luminance(c.sun) / luminance(c.sky);
    expect(contrast(diorama)).toBeLessThan(contrast(standard));
    expect(cloudColors('cartoon', lit, weatherOf.partlyCloudy).toon).toBe(true);
    expect(cloudColors('line', lit, weatherOf.partlyCloudy).line).toBe(true);
  });
});
