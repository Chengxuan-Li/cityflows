import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import type { ContextFeature } from '../../src/schema';
import {
  cityHeights,
  heightAt,
  pierEmbedM,
  roadStation,
  shortSpanM,
} from '../../src/render3d/heights';

// Owner 2026-12-19: a short bridge over a canal or a stream spans it at the bank rather than rising
// in a hump; a pier in the water stands in it.

const waterway = (sub: string, widthM: number): ContextFeature[] => [
  {
    kind: 'line',
    class: 'waterway',
    sub,
    widthM,
    line: [
      { x: 0, y: -100 },
      { x: 0, y: 100 },
    ],
  },
];

/** A street from x = -200 to 200 over `features`, its middle 40 m a layer-1 bridge. */
function crossing(features: ContextFeature[]) {
  const { city, node, street } = buildCity('Short bridge', 1219);
  const [a, b, c, d] = [node(-200, 0), node(-20, 0), node(20, 0), node(200, 0)];
  street(a!, b!);
  for (const deck of street(b!, c!)) deck.layer = 1;
  street(c!, d!);
  city.context = { features };
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const heights = cityHeights(net, city);
  const surface = (x: number) => {
    const road = net.roads.find((r) => {
      const xs = r.reference.map((p) => p.x);
      return (
        r.lanes.length &&
        Math.min(...xs) <= x &&
        x <= Math.max(...xs) &&
        r.reference[0]!.x < r.reference.at(-1)!.x
      );
    })!;
    return heightAt(heights.roads[road.idx]!, roadStation(road, { x, y: 0 }));
  };
  return { heights, surface };
}

test('a bridge over an 8 m untagged canal keeps the level of its approaches', () => {
  expect(8).toBeLessThanOrEqual(shortSpanM);
  const { heights, surface } = crossing(waterway('canal', 8));
  for (const x of [-30, -3, 0, 3, 30]) expect(surface(x)).toBeCloseTo(0, 6);
  expect(heights.clearance.map((c) => c.heightM)).toEqual(
    heights.clearance.map(() => expect.closeTo(0, 6)),
  );
  // The water lies below the bank, and a pier there would stand in it.
  const level = heights.waterAt(0, 0)!;
  expect(level).toBeLessThan(0);
  expect(heights.foundationAt(0, 0)).toBeCloseTo(level - pierEmbedM, 6);
  expect(heights.foundationAt(-30, 0)).toBe(0);
});

test('a bridge over a 40 m river still clears it', () => {
  // Over the water 2 m down, a river's 0.6 m clearance and the 0.8 m deck (TASK-518).
  const { surface } = crossing(waterway('river', 40));
  expect(surface(0)).toBeCloseTo(0.8, 6);
});
