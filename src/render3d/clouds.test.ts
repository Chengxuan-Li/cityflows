import { describe, expect, test } from 'vitest';
import { defaultVisual, sceneLight } from '../render/lighting';
import {
  clearRadius,
  cloudColors,
  columnTop,
  coverageRange,
  fieldSeed,
  genera,
  hazeDensity,
  layerDrift,
  noiseTexture,
  tallness,
  tallnessRange,
} from './clouds';
import { cloudField } from './cloud-field';
import { cloudLayers, fallsAt, weatherLight, weatherOf, windAt } from './weather';

const texture = noiseTexture();
const data = texture.image.data as Uint8Array;
const size = texture.image.width;
const luminance = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
const saturation = (c: readonly number[]) => (Math.max(...c) - Math.min(...c)) / Math.max(...c);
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

describe('cloud noise and the weather field', () => {
  test('both shape noises tile: across the wrap they change no more than between neighbours', () => {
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

  // A layer's field over a stretch 24 cells square (some 60 km for cumulus), every half cell,
  // offset by (x, z) cells, at t lifetimes.
  const patch = (seed: number, octaves: number, t: number, x = 0, z = 0, n = 48) =>
    Array.from({ length: n * n }, (_, i) =>
      cloudField(x + (i % n) * 0.5, z + Math.floor(i / n) * 0.5, t, seed, octaves),
    );

  test('a heaped or fibrous layer covers its oktas at every time; a deck spans trough to crest', () => {
    for (const w of ['partlyCloudy', 'overcast', 'rain', 'snow'] as const)
      cloudLayers(weatherOf[w]).forEach((layer, i) => {
        const { shape, octaves } = genera[layer.genus];
        const [low, high] = coverageRange(layer, i);
        expect(high).toBeGreaterThan(low);
        const target = shape === 1 ? 0.9 : layer.cover;
        // At any moment within an okta and a half, as the cells come and go; over four
        // lifetimes within a quarter of an okta.
        let total = 0;
        for (let t = 0; t < 4; t += 0.5) {
          const values = patch(fieldSeed(i), octaves, t, 40, -25);
          const share = values.filter((v) => v > low).length / values.length;
          expect(Math.abs(share - target)).toBeLessThan(1.5 / 8);
          total += share / 8;
        }
        expect(Math.abs(total - target)).toBeLessThan(0.25 / 8);
      });
  });

  test('the field does not repeat: no shift up to 300 cells brings the same clouds back', () => {
    const { octaves } = genera.cumulus;
    const home = patch(fieldSeed(0), octaves, 0, 0, 0, 16);
    let most = 0;
    for (let shift = 4; shift <= 300; shift += 1)
      for (const [x, z] of [
        [shift, 0],
        [0, shift],
        [shift, shift],
      ] as const)
        most = Math.max(most, correlation(home, patch(fieldSeed(0), octaves, 0, x, z, 16)));
    // A tiled field comes back whole (1) at its tile.
    expect(most).toBeLessThan(0.6);
  });

  test('the cells renew over their lifetime: a minute changes little, a lifetime all', () => {
    const { octaves, lifeS } = genera.cumulus;
    const now = patch(fieldSeed(0), octaves, 0);
    expect(correlation(now, patch(fieldSeed(0), octaves, 60 / lifeS))).toBeGreaterThan(0.9);
    expect(Math.abs(correlation(now, patch(fieldSeed(0), octaves, 1)))).toBeLessThan(0.3);
    // Each layer has its own seed, so the layers are not copies of one another.
    expect(Math.abs(correlation(now, patch(fieldSeed(1), octaves, 0)))).toBeLessThan(0.3);
  });

  test('most cumulus stay low, a few tower: the tallness spreads the tops through the layer', () => {
    const cu = weatherOf.partlyCloudy.clouds!;
    const [low, high] = tallnessRange();
    const values = patch(tallness.seed, tallness.octaves, 0.3);
    const tops = values.map(
      (v) =>
        columnTop(1, Math.min(Math.max((v - low) / (high - low), 0), 1) ** 1.5) * cu.thicknessM,
    );
    const share = (f: (m: number) => boolean) => tops.filter(f).length / tops.length;
    // The lowest: 18% of 2.5 km, 450 m, a cumulus humilis.
    expect(Math.min(...tops)).toBeCloseTo(0.18 * cu.thicknessM, 6);
    expect(share((m) => m < 700)).toBeGreaterThan(0.45);
    // Congestus over 1.5 km deep, some 5 to 20% of the cells, and the tallest fill the layer.
    expect(share((m) => m > 1_500)).toBeGreaterThan(0.05);
    expect(share((m) => m > 1_500)).toBeLessThan(0.2);
    expect(Math.max(...tops)).toBeCloseTo(cu.thicknessM, 6);
    // Toward a cell's edge the column falls to nothing: a dome.
    expect(columnTop(0.05, 1)).toBeLessThan(columnTop(0.2, 1));
    expect(columnTop(0.2, 1)).toBe(columnTop(0.9, 1));
    expect(columnTop(0, 1)).toBe(0);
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
