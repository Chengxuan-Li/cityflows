import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildContext } from '../../src/render3d/context';
import { accessoryRadiusM, guessedRoofs, modelRoof } from '../../src/render3d/guessed-roofs';
import { accessoryClearanceM, Parts } from '../../src/render3d/roof-accessories';
import type { RoofRegion } from '../../src/render3d/roof-finish';
import { itemsOverlap, roofClearanceM, rooftopProps } from '../../src/render3d/rooftops';
import { MeshLambertMaterial } from 'three';

// TASK-543: nothing on a Model city roof stands in another's way. On flat roofs every prop (plant,
// stair bulkheads, roof windows, solar racks, water tanks, the sheds' rooflight strips, air
// handlers and vents) keeps its footprint and a clearance from the rest; on pitched roofs every
// accessory (chimneys, dormers, solar arrays, roof windows, vents) does. Checked pair by pair on
// the roofs of three real cities: an old town, a city centre and an industrial estate.

// The sign textures draw on a canvas: a stand-in that draws nothing (no DOM here).
const pen = new Proxy({}, { get: () => () => undefined, set: () => true });
(globalThis as { document?: unknown }).document ??= {
  createElement: () => ({ getContext: () => pen }),
};

type Features = Parameters<typeof buildContext>[0];
const places: [string, RoofRegion, { x: number; y: number }][] = [
  ['freiburg', 'tile', { x: 0, y: 0 }],
  ['munich', 'tile', { x: 600, y: 300 }],
  ['sindelfingen', 'tile', { x: 400, y: 0 }],
];
const load = (city: string) =>
  JSON.parse(readFileSync(`fixtures/projects/${city}.cityflows.json`, 'utf8')).city.context
    .features as Features[number][];

/** Two convex polygons on the plan (x, z) come within `gap` of each other. */
function polygonsMeet(a: { x: number; z: number }[], b: { x: number; z: number }[], gap: number) {
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!,
        q = poly[(i + 1) % poly.length]!;
      const l = Math.hypot(q.x - p.x, q.z - p.z);
      if (l < 1e-9) continue;
      const n = { x: -(q.z - p.z) / l, z: (q.x - p.x) / l };
      const span = (s: typeof a) => s.map((v) => v.x * n.x + v.z * n.z);
      const [sa, sb] = [span(a), span(b)];
      if (Math.min(...sa) > Math.max(...sb) + gap - 1e-9) return false;
      if (Math.min(...sb) > Math.max(...sa) + gap - 1e-9) return false;
    }
  return true;
}

describe('TASK-543 roof clearance', () => {
  for (const [city, region, centre] of places) {
    const features = load(city);
    const context = buildContext(features, undefined, false, undefined, undefined, false, region);

    it(`keeps every flat-roof prop clear of the others in ${city}`, () => {
      const kept = guessedRoofs(
        context.roofs,
        features,
        centre,
        accessoryRadiusM,
        new MeshLambertMaterial(),
        region,
        1,
      );
      const props = rooftopProps(kept.kept, () => 0, centre, accessoryRadiusM, false, {
        region,
        sun: 1,
        // TASK-544: with the penthouses, PV fields and roof gardens.
        roofs: kept.roofInfo,
      });
      let roofs = 0,
        pairs = 0;
      for (const plan of props.plans.values()) {
        if (plan.items.length < 2) continue;
        roofs++;
        for (let i = 0; i < plan.items.length; i++)
          for (let j = i + 1; j < plan.items.length; j++) {
            pairs++;
            const meet = itemsOverlap(plan.items[i]!, plan.items[j]!, roofClearanceM - 0.01);
            if (meet) expect({ city, a: plan.items[i], b: plan.items[j] }).toBeUndefined();
          }
      }
      expect(roofs).toBeGreaterThan(5);
      expect(pairs).toBeGreaterThan(50);
      props.dispose();
      kept.dispose();
    });

    it(`keeps every pitched-roof accessory clear of the others in ${city}`, () => {
      const footprints: { x: number; z: number }[][][] = [];
      const parts = new Parts();
      for (const source of context.roofs) modelRoof(source, region, 1, parts, centre, footprints);
      let pairs = 0;
      for (const roof of footprints)
        for (let i = 0; i < roof.length; i++)
          for (let j = i + 1; j < roof.length; j++) {
            pairs++;
            if (polygonsMeet(roof[i]!, roof[j]!, accessoryClearanceM - 0.01))
              expect({ city, a: roof[i], b: roof[j] }).toBeUndefined();
          }
      if (city !== 'sindelfingen') expect(pairs).toBeGreaterThan(20);
    });
  }

  it('tells overlapping footprints from clear ones', () => {
    const box = (x: number, angle: number) => ({ x, y: 0, angle, w: 4, d: 2, gapM: 0 });
    expect(itemsOverlap(box(0, 0), box(3.9, 0), 0)).toBe(true);
    expect(itemsOverlap(box(0, 0), box(4.1, 0), 0)).toBe(false);
    expect(itemsOverlap(box(0, 0), box(4.1, 0), 0.6)).toBe(true);
    // Turned a quarter: 1 m half-width against 2 m.
    expect(itemsOverlap(box(0, 0), box(2.9, Math.PI / 2), 0)).toBe(true);
    expect(itemsOverlap(box(0, 0), box(3.1, Math.PI / 2), 0)).toBe(false);
  });
});
