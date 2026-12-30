import { describe, expect, test } from 'vitest';
import { defaultVisual, sceneLight } from '../render/lighting';
import {
  clearRadius,
  cloudColors,
  coverageRange,
  coverageZ,
  genera,
  hazeDensity,
  layerDrift,
  noiseTexture,
} from './clouds';
import { cloudLayers, fallsAt, weatherLight, weatherOf, windAt } from './weather';

const { texture, levels } = noiseTexture();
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

  // The coverage field's values in the texture's slice z, 0 to 1 along the third axis.
  const sliceAt = (z: number) => {
    const k = Math.round(z * size - 0.5);
    return Array.from({ length: size * size }, (_, i) => data[(k * size * size + i) * 2]!);
  };
  const share = (values: number[], low: number) =>
    values.filter((v) => v / 255 > low).length / values.length;

  test('a heaped or fibrous layer covers its oktas, at every time; a deck spans trough to crest', () => {
    for (const w of ['partlyCloudy', 'overcast', 'rain', 'snow'] as const)
      cloudLayers(weatherOf[w]).forEach((layer, i) => {
        const [low, high] = coverageRange(levels, layer);
        expect(high).toBeGreaterThan(low);
        const target = genera[layer.genus].shape === 1 ? 0.9 : layer.cover;
        // Over the field's whole life the layer covers its oktas (to the texture's 8 bits); at any
        // moment within an okta and a half, as the cells come and go.
        expect(Math.abs(share(Array.from(levels), low) - target)).toBeLessThan(0.02);
        const lifeS = genera[layer.genus].lifeS;
        for (let t = 0; t < 4 * lifeS; t += lifeS / 4)
          expect(Math.abs(share(sliceAt(coverageZ(layer, i, t)), low) - target)).toBeLessThan(
            1.5 / 8,
          );
      });
  });

  test('the cells renew over their lifetime: a minute changes little, a lifetime all', () => {
    const correlation = (a: number[], b: number[]) => {
      const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
      const ma = mean(a),
        mb = mean(b);
      let ab = 0,
        aa = 0,
        bb = 0;
      a.forEach((x, i) => {
        ab += (x - ma) * (b[i]! - mb);
        aa += (x - ma) ** 2;
        bb += (b[i]! - mb) ** 2;
      });
      return ab / Math.sqrt(aa * bb);
    };
    const cu = weatherOf.partlyCloudy.clouds!;
    const { lifeS } = genera.cumulus;
    const now = sliceAt(coverageZ(cu, 0, 0));
    // One texel along the third axis is a sixteenth of a lifetime, 75 s.
    expect(correlation(now, sliceAt(coverageZ(cu, 0, lifeS / 16)))).toBeGreaterThan(0.9);
    expect(Math.abs(correlation(now, sliceAt(coverageZ(cu, 0, lifeS))))).toBeLessThan(0.3);
    // Each layer reads its own part of the field, so the layers are not copies of one another.
    expect(Math.abs(correlation(now, sliceAt(coverageZ(cu, 1, 0))))).toBeLessThan(0.3);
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

describe('layers at their heights, each in its own wind', () => {
  test('each layer lies in its étage, lowest first, without overlapping the next', () => {
    const etage = {
      cumulus: [0, 2_000],
      stratocumulus: [0, 2_000],
      nimbostratus: [0, 2_000],
      altocumulus: [2_000, 7_000],
      cirrus: [5_000, 13_000],
    } as const;
    for (const w of ['partlyCloudy', 'overcast', 'rain', 'snow'] as const) {
      const layers = cloudLayers(weatherOf[w]);
      expect(layers.length).toBeGreaterThan(1);
      expect(layers.length).toBeLessThanOrEqual(4);
      layers.forEach((layer, i) => {
        const [low, high] = etage[layer.genus];
        expect(layer.baseM).toBeGreaterThanOrEqual(low);
        expect(layer.baseM).toBeLessThan(high);
        // Below the tropopause.
        expect(layer.baseM + layer.thicknessM).toBeLessThanOrEqual(11_000);
        const next = layers[i + 1];
        if (next) expect(next.baseM).toBeGreaterThan(layer.baseM + layer.thicknessM);
      });
    }
    expect(cloudLayers(weatherOf.clear)).toEqual([]);
    expect(cloudLayers(weatherOf.fog)).toEqual([]);
  });

  test('the wind is the roof’s at 10 m, strengthens upward and veers through the boundary layer', () => {
    const w = weatherOf.partlyCloudy;
    expect(windAt(w, 10)).toEqual({ speedMs: w.windMs, fromDeg: w.windFromDeg });
    expect(windAt(w, 0)).toEqual(windAt(w, 10));
    const at1km = windAt(w, 1_000);
    expect(at1km.speedMs / w.windMs).toBeCloseTo(100 ** (1 / 7), 6);
    expect(at1km.fromDeg).toBeCloseTo(w.windFromDeg + 25, 6);
    expect(windAt(w, 9_000).fromDeg).toBe(at1km.fromDeg);
    expect(windAt(w, 9_000).speedMs).toBeCloseTo(at1km.speedMs + 24, 6);
    for (let h = 10; h < 11_000; h += 250)
      expect(windAt(w, h + 250).speedMs).toBeGreaterThan(windAt(w, h).speedMs);
  });

  test('the layers slide past one another: higher ones faster, toward the wind’s veered heading', () => {
    const w = weatherOf.partlyCloudy;
    const [cu, ac, ci] = cloudLayers(w).map((layer) => layerDrift(w, layer, 600));
    const speed = (d: { x: number; y: number }) => Math.hypot(d.x, d.y) / 600;
    expect(speed(ac!)).toBeGreaterThan(speed(cu!));
    expect(speed(ci!)).toBeGreaterThan(speed(ac!));
    expect(speed(ci!)).toBeCloseTo(windAt(w, 8_500 + 600).speedMs, 6);
    // From 250 degrees, veered to 275: toward 95 degrees, a little south of east (+x, +z).
    expect(ci!.x).toBeGreaterThan(0);
    expect(ci!.y).toBeGreaterThan(0);
    expect(ci!.heading).toBeCloseTo((5 * Math.PI) / 180, 6);
    expect(layerDrift(w, cloudLayers(w)[0]!, 0)).toMatchObject({ x: 0, y: 0 });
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
