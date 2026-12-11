import { describe, expect, test } from 'vitest';
import { defaultVisual, sceneLight } from '../render/lighting';
import { clearRadius, cloudColors, coverageRange, hazeDensity, noiseTexture } from './clouds';
import { fallsAt, weatherLight, weatherOf } from './weather';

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

describe('a camera in and above the layer', () => {
  const cu = weatherOf.partlyCloudy.clouds!;
  const top = cu.baseM + cu.thicknessM;

  test('in the layer the cloud clears round the camera, by its distance to the subject', () => {
    expect(clearRadius(1000, cu.baseM + 300, cu)).toBe(800);
    expect(clearRadius(100, cu.baseM + 300, cu)).toBe(400);
    expect(clearRadius(50_000, cu.baseM + 300, cu)).toBe(4000);
  });

  test('outside, the clearing shrinks smoothly and is gone half its radius off the layer', () => {
    // No step at the base or the top.
    for (const edge of [cu.baseM, top])
      expect(
        Math.abs(clearRadius(3000, edge + 0.01, cu) - clearRadius(3000, edge - 0.01, cu)),
      ).toBeLessThan(0.1);
    // How far the clear sphere reaches into the layer, from above it.
    const reach = (above: number) => clearRadius(3000, top + above, cu) - above;
    expect(reach(0)).toBe(2400);
    expect(reach(600)).toBeCloseTo(1200);
    expect(reach(1200)).toBeLessThanOrEqual(0);
    expect(reach(5000)).toBeLessThan(0);
    for (let above = 0; above < 2000; above += 100)
      expect(reach(above + 100)).toBeLessThan(reach(above));
  });

  test('the rain falls below the top of its cloud, not above it', () => {
    const rain = weatherOf.rain;
    const deckTop = rain.clouds!.baseM + rain.clouds!.thicknessM;
    expect(fallsAt(rain, 0)).toBe(true);
    expect(fallsAt(rain, deckTop - 1)).toBe(true);
    expect(fallsAt(rain, deckTop + 1)).toBe(false);
    expect(fallsAt(weatherOf.clear, 30_000)).toBe(true);
  });
});
