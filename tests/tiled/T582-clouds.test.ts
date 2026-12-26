import { describe, expect, it } from 'vitest';
import type { WeatherPreset } from '../../src/render/lighting';
import { weatherOf } from '../../src/render3d/weather';
import {
  NEAR_END_M,
  NEAR_M,
  cloudFieldAt,
  driftOf,
  farWeight,
  layerRange,
  deckBreakGain,
  shadeGain,
  shadeOf,
  tiledLayer,
  windOf,
} from '../../src/tiled/clouds';

// TASK-582: the tiled view's cloud field, its layers by weather, its wind, the near and far
// march's weights and the shadows.

const presets: WeatherPreset[] = ['clear', 'partlyCloudy', 'overcast', 'rain', 'snow', 'fog'];

/** Places spread over 100 km round Frankfurt, apart from the quantiles' grid. */
const places = Array.from({ length: 300 }, (_, i) => {
  const a = i * 2.399963,
    r = 50_000 * Math.sqrt((i + 0.5) / 300);
  return [r * Math.cos(a), r * Math.sin(a)] as const;
});

function correlation(a: number[], b: number[]) {
  const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const ma = mean(a),
    mb = mean(b);
  let ab = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i]! - ma) * (b[i]! - mb);
    aa += (a[i]! - ma) ** 2;
    bb += (b[i]! - mb) ** 2;
  }
  return ab / Math.sqrt(aa * bb);
}

describe('T582 the cloud field', () => {
  it('does not repeat within 100 km', () => {
    const here = places.map(([x, z]) => cloudFieldAt(x, z));
    let worst = 0;
    // Shifted by 5 to 100 km, every 2.5 km, along three directions: the field there is unrelated.
    for (const [dx, dz] of [
      [1, 0],
      [0, 1],
      [0.6, 0.8],
    ] as const)
      for (let d = 5_000; d <= 100_000; d += 2_500) {
        const there = places.map(([x, z]) => cloudFieldAt(x + dx * d, z + dz * d));
        worst = Math.max(worst, correlation(here, there));
      }
    expect(worst).toBeLessThan(0.35);
    // The baked texture's own period, 204.8 km, does not show either: its envelope differs there.
    const period = places.map(([x, z]) => cloudFieldAt(x + 204_800, z));
    expect(correlation(here, period)).toBeLessThan(0.95);
  });

  it('gives each weather its layer, and covers its share of the sky', () => {
    const expected = {
      clear: ['cumulus', 0.1, 1300, 400],
      partlyCloudy: ['cumulus', 3.5 / 8, 1000, 700],
      overcast: ['stratocumulus', 1, 700, 400],
      rain: ['nimbostratus', 1, 600, 2000],
      snow: ['nimbostratus', 1, 500, 1500],
      fog: ['stratocumulus', 1, 100, 300],
    } as const;
    // Over 400 km (the envelope's streets reach tens of kilometres along the wind, so a smaller
    // stretch has its own cover), off the quantiles' grid.
    const fields = Array.from({ length: 1600 }, (_, i) =>
      cloudFieldAt(((i % 40) + 0.37) * 10_240, (Math.floor(i / 40) + 0.61) * 10_240),
    );
    for (const preset of presets) {
      const layer = tiledLayer(preset, weatherOf[preset])!;
      const [genus, cover, base, thickness] = expected[preset];
      expect([layer.genus, layer.cover, layer.baseM, layer.thicknessM]).toEqual([
        genus,
        cover,
        base,
        thickness,
      ]);
      const { range, breakAt } = layerRange(layer);
      expect(range[1]).toBeGreaterThan(range[0]);
      // The share of the region under cloud: the cover for cumulus, all but the breaks for a deck.
      const share =
        fields.filter((f) => (layer.genus === 'cumulus' ? f > range[0] : f > breakAt)).length /
        fields.length;
      const wanted = layer.genus === 'cumulus' ? cover : 1 - layer.breaks;
      expect(Math.abs(share - wanted)).toBeLessThan(0.06);
    }
    expect(tiledLayer('overcast', weatherOf.overcast)!.breaks).toBeGreaterThan(0);
    expect(tiledLayer('rain', weatherOf.rain)!.breaks).toBe(0);
  });

  it('drifts with the wind', () => {
    const weather = weatherOf.partlyCloudy;
    const [wx, wz] = windOf(weather);
    // From the west-south-west, toward the east-north-east (z is south), at twice the surface wind.
    expect(wx).toBeGreaterThan(0);
    expect(wz).toBeLessThan(0);
    expect(Math.hypot(wx, wz)).toBeCloseTo(2 * weather.windMs, 9);
    const t = 1_800;
    const drift = driftOf(weather, t);
    expect(drift[0]).toBeCloseTo(wx * t, 6);
    expect(drift[1]).toBeCloseTo(wz * t, 6);
    // The field is carried along: what lay at a place lies downwind after t (the envelope, which
    // drifts a little slower, held with it here).
    const carried: [number, number, number, number] = [drift[0], drift[1], drift[0], drift[1]];
    for (const [x, z] of places.slice(0, 40))
      expect(cloudFieldAt(x + drift[0], z + drift[1], carried)).toBeCloseTo(cloudFieldAt(x, z), 9);
    // The envelope slides against the field, so the clouds change as they go; only slowly.
    const both = places.map(([x, z]) => cloudFieldAt(x + drift[0], z + drift[1], drift));
    const r = correlation(
      places.map(([x, z]) => cloudFieldAt(x, z)),
      both,
    );
    expect(r).toBeGreaterThan(0.5);
    expect(r).toBeLessThan(0.999);
  });

  it('hands the near march over to the far layer smoothly', () => {
    expect(farWeight(0)).toBe(0);
    expect(farWeight(NEAR_M)).toBe(0);
    expect(farWeight(NEAR_END_M)).toBe(1);
    expect(farWeight(200_000)).toBe(1);
    let last = 0;
    for (let t = 0; t <= NEAR_END_M + 1_000; t += 10) {
      const w = farWeight(t);
      expect(w).toBeGreaterThanOrEqual(last);
      expect(w - last).toBeLessThan(0.01);
      expect(w + (1 - w)).toBe(1);
      last = w;
    }
  });

  it('keeps the shadows in range, and the mean light', () => {
    for (const preset of presets) {
      const layer = tiledLayer(preset, weatherOf[preset])!;
      const gain = shadeGain(layer, preset);
      expect(gain).toBeGreaterThanOrEqual(1);
      expect(gain).toBeLessThanOrEqual(2);
      for (let c = 0; c <= 1; c += 0.05)
        for (let s = 0; s <= 1; s += 0.25) {
          const f = shadeOf(c, s, gain);
          expect(f).toBeGreaterThanOrEqual(0);
          expect(f).toBeLessThanOrEqual(gain + 1e-12);
        }
      expect(shadeOf(0.7, 0, gain)).toBe(1);
    }
    // A deck with breaks: under it the light model's own sun (the gain times its inverse), in a
    // break the sun back to half a clear day's; an unbroken deck and cumulus have no break gain.
    const overcast = tiledLayer('overcast', weatherOf.overcast)!;
    const breaks = deckBreakGain(overcast, weatherOf.overcast);
    expect(breaks).toBeGreaterThan(5);
    expect(breaks).toBeLessThanOrEqual(15);
    expect(deckBreakGain(tiledLayer('rain', weatherOf.rain)!, weatherOf.rain)).toBe(1);
    expect(
      deckBreakGain(tiledLayer('partlyCloudy', weatherOf.partlyCloudy)!, weatherOf.partlyCloudy),
    ).toBe(1);
    // Clear: no gain; the shadow under a cloud leaves a fifth of the sun or less.
    expect(shadeGain(tiledLayer('clear', weatherOf.clear)!, 'clear')).toBe(1);
    expect(shadeOf(1, 1, 1)).toBeGreaterThan(0.05);
    expect(shadeOf(1, 1, 1)).toBeLessThan(0.2);
    // Partly cloudy: the sunlit ground takes back what the shadows take, on the mean.
    const layer = tiledLayer('partlyCloudy', weatherOf.partlyCloudy)!;
    const gain = shadeGain(layer, 'partlyCloudy');
    const { range } = layerRange(layer);
    const mean =
      places
        .map(([x, z]) => cloudFieldAt(x * 2, z * 2))
        .reduce((s, f) => s + shadeOf((f - range[0]) / (range[1] - range[0]), 1, gain), 0) /
      places.length;
    expect(mean).toBeGreaterThan(0.9);
    expect(mean).toBeLessThan(1.1);
  });
});
