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

type Plan = { x: number; z: number }[];
/** Two convex polygons on the plan (x, z) overlap: no edge of either separates them. */
function polygonsOverlap(a: Plan, b: Plan) {
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!,
        q = poly[(i + 1) % poly.length]!;
      const l = Math.hypot(q.x - p.x, q.z - p.z);
      if (l < 1e-9) continue;
      const n = { x: -(q.z - p.z) / l, z: (q.x - p.x) / l };
      const span = (s: Plan) => s.map((v) => v.x * n.x + v.z * n.z);
      const [sa, sb] = [span(a), span(b)];
      if (Math.min(...sa) > Math.max(...sb) || Math.min(...sb) > Math.max(...sa)) return false;
    }
  return true;
}
/** Two convex polygons on the plan come within `gap` of each other: they overlap, or a corner of
 * one lies nearer than `gap` to an edge of the other. TASK-593: the distance itself. Until then
 * this compared the spans along the edges' normals with the gap, which calls two corners 0.22 m
 * apart nearer than 0.19 m when no edge faces the other polygon squarely. */
function polygonsMeet(a: Plan, b: Plan, gap: number) {
  if (polygonsOverlap(a, b)) return true;
  const toEdge = (v: Plan[number], p: Plan[number], q: Plan[number]) => {
    const dx = q.x - p.x,
      dz = q.z - p.z;
    const t = Math.max(
      0,
      Math.min(1, ((v.x - p.x) * dx + (v.z - p.z) * dz) / (dx * dx + dz * dz || 1)),
    );
    return Math.hypot(v.x - p.x - t * dx, v.z - p.z - t * dz);
  };
  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const)
    for (const v of from)
      for (let i = 0; i < to.length; i++)
        if (toEdge(v, to[i]!, to[(i + 1) % to.length]!) < gap - 1e-9) return true;
  return false;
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
    const square = (x: number, z: number, turn = 0): Plan =>
      [0, 1, 2, 3].map((k) => ({
        x: x + Math.SQRT1_2 * Math.cos(turn + Math.PI / 4 + (k * Math.PI) / 2),
        z: z + Math.SQRT1_2 * Math.sin(turn + Math.PI / 4 + (k * Math.PI) / 2),
      }));
    // Unit squares side by side, 0.25 m apart.
    expect(polygonsMeet(square(0, 0), square(1.25, 0), 0.2)).toBe(false);
    expect(polygonsMeet(square(0, 0), square(1.25, 0), 0.3)).toBe(true);
    expect(polygonsMeet(square(0, 0), square(0.9, 0), 0)).toBe(true);
    // Corner to corner on the diagonal, 0.25 m apart: the distance, not the spans along x and z.
    const d = 1 + 0.25 * Math.SQRT1_2;
    expect(polygonsMeet(square(0, 0), square(d, d), 0.2)).toBe(false);
    expect(polygonsMeet(square(0, 0), square(d, d), 0.3)).toBe(true);
  });
});
