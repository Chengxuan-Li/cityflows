import { describe, expect, it } from 'vitest';
import { weatherOf, windAt } from '../../src/render3d/weather';
import {
  NEAR_END_M,
  NEAR_M,
  cloudFieldAt,
  driftOf,
  farWeight,
  fieldRead,
  layerRange,
  deckBreakGain,
  shadeGain,
  shadeOf,
  tallnessAt,
  tiledLayer,
  tiledLayers,
  windOf,
  type FieldRead,
} from '../../src/tiled/clouds';

// TASK-582: the tiled view's cloud field, its layers by weather, its wind, the near and far
// march's weights and the shadows. TASK-744: the layers aloft, each in its own wind, cells that
// grow and decay while the cover holds, and the low layer's tallness.

const presets = ['clear', 'partlyCloudy', 'overcast', 'rain', 'snow', 'fog'] as const;

/** Places spread over 100 km round Frankfurt, apart from the quantiles' grid. */
const places = Array.from({ length: 300 }, (_, i) => {
  const a = i * 2.399963,
    r = 50_000 * Math.sqrt((i + 0.5) / 300);
  return [r * Math.cos(a), r * Math.sin(a)] as const;
});

/** 1,600 places over 400 km (the envelope's streets reach tens of kilometres along the wind, so a
 * smaller stretch has its own cover), off the quantiles' grid. */
const wide = Array.from(
  { length: 1600 },
  (_, i) => [((i % 40) + 0.37) * 10_240, (Math.floor(i / 40) + 0.61) * 10_240] as const,
);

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

/** `read` with its drift taken back: the field in the layer's own frame. */
const still = (read: FieldRead): FieldRead => ({
  ...read,
  drift: [0, 0],
  envelope: read.envelope && { ...read.envelope, drift: [0, 0] },
});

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

  it('gives each weather its layers, and each covers its share of the sky as it changes', () => {
    const expected = {
      clear: [['cumulus', 0.1, 1300, 400]],
      partlyCloudy: [
        ['cumulus', 3.5 / 8, 1000, 2500],
        ['altocumulus', 2 / 8, 5000, 300],
        ['cirrus', 2 / 8, 8500, 1200],
      ],
      overcast: [
        ['stratocumulus', 1, 700, 800],
        ['altocumulus', 5 / 8, 3200, 500],
      ],
      rain: [
        ['nimbostratus', 1, 600, 2000],
        ['cirrus', 7 / 8, 7000, 1500],
      ],
      snow: [
        ['nimbostratus', 1, 500, 1500],
        ['cirrus', 6 / 8, 6500, 1200],
      ],
      fog: [['stratocumulus', 1, 100, 300]],
    } as const;
    const off: number[] = [];
    for (const preset of presets) {
      const weather = weatherOf[preset];
      const layers = tiledLayers(preset, weather);
      expect(layers[0]).toEqual(tiledLayer(preset, weather));
      expect(layers.map((l) => [l.genus, l.cover, l.baseM, l.thicknessM])).toEqual(
        expected[preset],
      );
      layers.forEach((layer, index) => {
        const { range, breakAt } = layerRange(layer, index);
        expect(range[1]).toBeGreaterThan(range[0]);
        const deck = layer.genus === 'stratocumulus' || layer.genus === 'nimbostratus';
        const wanted = deck ? 1 - layer.breaks : layer.cover;
        // The share of the region under cloud at moments over three lifetimes: the cover for
        // heaped and fibrous layers, all but the breaks for a deck.
        for (const lives of [0, 0.35, 1.2, 2.7]) {
          const read = fieldRead(weather, layer, index, lives * 1_200);
          const share =
            wide.filter(([x, z]) => {
              const f = cloudFieldAt(x, z, read);
              return deck ? f > breakAt : f > range[0];
            }).length / wide.length;
          off.push(Math.abs(share - wanted));
        }
      });
    }
    // Within half an okta at any moment.
    expect(Math.max(...off)).toBeLessThan(0.0625);
    expect(tiledLayer('overcast', weatherOf.overcast)!.breaks).toBeGreaterThan(0);
    expect(tiledLayer('rain', weatherOf.rain)!.breaks).toBe(0);
  });

  it('carries each layer in the wind at its height', () => {
    const weather = weatherOf.partlyCloudy;
    const [low, alto, cirrus] = tiledLayers('partlyCloudy', weather);
    const [wx, wz] = windOf(weather, low!);
    // From the west, veered with height, toward the east (z is south), at the wind at its middle.
    expect(wx).toBeGreaterThan(0);
    expect(Math.hypot(wx, wz)).toBeCloseTo(windAt(weather, 1000 + 2500 / 2).speedMs, 9);
    // The layers aloft go faster: they slide over the one below.
    const speed = (l: typeof low) => Math.hypot(...windOf(weather, l!));
    expect(speed(alto)).toBeGreaterThan(speed(low) * 1.2);
    expect(speed(cirrus)).toBeGreaterThan(speed(alto) * 1.2);
    const t = 600;
    const drift = driftOf(weather, low!, t);
    expect(drift[0]).toBeCloseTo(wx * t, 6);
    expect(drift[1]).toBeCloseTo(wz * t, 6);
    // In the layer's own frame the field is carried along: what lay at a place lies downwind
    // after t (the fields' mix and the envelope held as they were).
    const then = fieldRead(weather, low!, 0, 0),
      now = fieldRead(weather, low!, 0, t);
    const carried: FieldRead = {
      ...then,
      drift: now.drift,
      envelope: { ...then.envelope!, drift: now.drift },
    };
    for (const [x, z] of places.slice(0, 40))
      expect(cloudFieldAt(x + drift[0], z + drift[1], carried)).toBeCloseTo(
        cloudFieldAt(x, z, then),
        9,
      );
  });

  it('grows and decays its cells where they stand, each layer its own', () => {
    const weather = weatherOf.partlyCloudy;
    const layers = tiledLayers('partlyCloudy', weather);
    const lives = { cumulus: 1_200, altocumulus: 1_800, cirrus: 3_600 } as const;
    layers.forEach((layer, index) => {
      const life = lives[layer.genus as keyof typeof lives];
      const at = (t: number) => {
        const read = still(fieldRead(weather, layer, index, t));
        return places.map(([x, z]) => cloudFieldAt(x, z, read));
      };
      const now = at(3_000);
      // A minute later nearly the same; a lifetime later unrelated.
      expect(correlation(now, at(3_060))).toBeGreaterThan(0.9);
      expect(Math.abs(correlation(now, at(3_000 + life)))).toBeLessThan(0.45);
    });
    // Two layers' fields are unrelated.
    const a = still(fieldRead(weather, layers[0]!, 0, 0)),
      b = still(fieldRead(weather, layers[1]!, 1, 0));
    expect(
      Math.abs(
        correlation(
          places.map(([x, z]) => cloudFieldAt(x, z, a)),
          places.map(([x, z]) => cloudFieldAt(x, z, b)),
        ),
      ),
    ).toBeLessThan(0.3);
  });

  it('raises a few cumulus into towers, most staying low', () => {
    const weather = weatherOf.partlyCloudy;
    const low = tiledLayer('partlyCloudy', weather)!;
    // A humilis fills 700 m of the 2.5 km layer; only the towers reach the rest.
    expect(low.towers).toBeCloseTo(1 - 700 / 2500, 9);
    expect(tiledLayer('clear', weatherOf.clear)!.towers).toBe(0);
    expect(tiledLayer('overcast', weatherOf.overcast)!.towers).toBe(0);
    const tall = wide.map(([x, z]) => tallnessAt(x, z, fieldRead(weather, low, 0, 900)));
    const depth = tall.map((T) => (1 - low.towers + low.towers * T) * low.thicknessM);
    // Some 45% stay at a humilis's depth; 5 to 25% of the columns may rise over 1.5 km.
    expect(tall.filter((T) => T === 0).length / tall.length).toBeGreaterThan(0.4);
    const towering = depth.filter((d) => d > 1_500).length / depth.length;
    expect(towering).toBeGreaterThan(0.05);
    expect(towering).toBeLessThan(0.25);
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
