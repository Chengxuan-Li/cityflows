import { expect, it } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { compile } from '../network';
import type { City } from '../schema';
import { cityHeights, grading, heightAt, roadStation, sidewalkM } from './heights';
import { createTerrain } from './terrain';

// On terrain the ground is graded for the roads at grade: a smooth profile along each, a small
// crossfall across, the ground beside it on its plane; and a bridge over a gorge stands at its rims.

function terrainOf(ground: (x: number, y: number) => number): NonNullable<City['terrain']> {
  const cols = 61,
    rows = 61,
    bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      bytes.writeInt16LE(Math.round(ground(-300 + c * 10, -300 + r * 10) * 10), (r * cols + c) * 2);
  return {
    source: 'Test elevations',
    originM: { x: -300, y: -300 },
    cellM: 10,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  };
}

function heightsOf(city: City) {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return { net: result.compiled, heights: cityHeights(result.compiled, city) };
}

/** A hillside rising 15% to the south (+y), with a grade break along x: level west of x = 0 and
 * climbing 10% east of it. A street runs along y = 0 and a side street climbs south from (0, 0). */
const hillside = (x: number, y: number) => 0.15 * y + 0.1 * Math.max(0, x);

function hillCity() {
  const { city, node, street } = buildCity('Hillside', 105);
  const junction = node(0, 0);
  street(node(-200, 0), junction);
  street(junction, node(200, 0));
  street(junction, node(0, 150));
  city.terrain = terrainOf(hillside);
  return { city, ...heightsOf(city) };
}

it('keeps a road on a hillside nearly level across, its sidewalks and the ground beside it too', () => {
  const { heights } = hillCity();
  const surface = (x: number, y: number) => heights.terrain.surfaceAt(x, y);
  for (let x = -170; x <= 170; x += 7) {
    if (Math.abs(x) < 30) continue;
    // The carriageway (a lane each way) and the sidewalks beside it.
    for (const offset of [3, 3 + sidewalkM, 3 + sidewalkM + 4]) {
      const across = (surface(x, offset) - surface(x, -offset)) / (2 * offset);
      expect(Math.abs(across), `at x ${x}, ${offset} m out`).toBeLessThan(
        grading.crossfall + 0.005,
      );
    }
    // The hillside's own: 15%. Well clear of the road the ground is the hillside again.
    expect(surface(x, 45) - 100).toBeCloseTo(hillside(x, 45), 1);
    expect(surface(x, -45) - 100).toBeCloseTo(hillside(x, -45), 1);
  }
});

it('eases a grade break along a road over tens of metres', () => {
  const { heights } = hillCity();
  const along = (x: number) => heights.terrain.surfaceAt(x, 0);
  let largest = 0;
  for (let x = -150; x <= 140; x += 5) {
    const before = (along(x + 10) - along(x)) / 10,
      after = (along(x + 20) - along(x + 10)) / 10;
    largest = Math.max(largest, Math.abs(after - before));
  }
  // The bare ground's grade changes by 10% at once at x = 0.
  expect(largest).toBeLessThan(0.025);
  // Away from the break the road keeps the ground's grade.
  expect((along(-150) - along(-170)) / 20).toBeCloseTo(0, 2);
  expect((along(170) - along(150)) / 20).toBeCloseTo(0.1, 2);
});

it('meets the roads it joins at one height', () => {
  const { net, heights } = hillCity();
  const junction = net.nodes.find((n) => n.pos.x === 0 && n.pos.y === 0)!;
  const ends = net.roads
    .filter((r) => r.from === junction.idx || r.to === junction.idx)
    .map((r) => {
      const height = heights.roads[r.idx]!;
      return heightAt(height, r.from === junction.idx ? 0 : height.lengthM);
    });
  expect(ends.length).toBe(6);
  // Each road's surface cut lies a few metres from the junction, on a smooth surface.
  for (const h of ends) expect(Math.abs(h - heights.nodes[junction.idx]!)).toBeLessThan(0.6);
  for (let t = -20; t <= 20; t += 1) {
    for (const [x, y] of [
      [t, 0],
      [0, t + 20],
    ] as const) {
      const step = heights.terrain.surfaceAt(x + (y ? 0 : 1), y + (y ? 1 : 0));
      expect(Math.abs(step - heights.terrain.surfaceAt(x, y))).toBeLessThan(0.2);
    }
  }
});

/** The rims rise 0.05 m per metre eastward; a gorge 20 m deep runs north along x = 0, its floor
 * 40 m wide and its walls 20 m wide (`bridge-spans.test.ts`). */
const gorge = (x: number) => 0.05 * x - 20 * Math.max(0, Math.min(1, (40 - Math.abs(x)) / 20));

/** A bridge on layer 1 mapped from x = -30 to 30, its abutments halfway down the gorge's walls, and
 * streets on to x = +-200. */
function gorgeCity() {
  const { city, node, road, street } = buildCity('Gorge approach', 557);
  const west = node(-30, 0),
    middle = node(0, 0, 1),
    east = node(30, 0);
  const [far, near] = [node(-90, 0), node(90, 0)];
  street(node(-200, 0), far);
  street(far, west);
  road(west, middle).layer = 1;
  road(middle, east).layer = 1;
  street(east, near);
  street(near, node(200, 0));
  city.terrain = terrainOf((x) => gorge(x));
  return { city, ...heightsOf(city) };
}

it('stands a bridge over a gorge at its rims, its approaches climbing gently onto it', () => {
  const { net, heights } = gorgeCity();
  const deck = (x: number) => {
    const r = net.roads.find((r) => {
      const xs = r.reference.map((p) => p.x);
      return r.grade >= 1 && Math.min(...xs) <= x && x <= Math.max(...xs);
    })!;
    return heightAt(heights.roads[r.idx]!, roadStation(r, { x, y: 0 }));
  };
  const road = (x: number) => (Math.abs(x) < 30 ? deck(x) : heights.terrain.surfaceAt(x, 0));
  // The abutments were 10 m down the walls; the deck now spans near the rims' height.
  for (const x of [-30, 0, 30]) expect(Math.abs(deck(x) - (100 + 0.05 * x))).toBeLessThan(2.5);
  // No steep ramps: the road keeps a gentle grade from rim to rim.
  for (let x = -150; x < 150; x += 5) {
    const grade = (road(x + 5) - road(x)) / 5;
    expect(Math.abs(grade), `at x ${x}`).toBeLessThan(0.09);
  }
  // The ground beside an approach is filled to meet it.
  for (const x of [-35, -32, 32, 35])
    expect(heights.terrain.surfaceAt(x, 5 + sidewalkM) - road(x)).toBeGreaterThan(-0.5);
  // The gorge stays open under the bridge.
  expect(heights.terrain.surfaceAt(0, 0) - 100).toBeLessThan(-15);
});

it('leaves the ground of a city whose roads lie on flat terrain as it was', () => {
  const { city, node, street } = buildCity('Flat terrain', 1);
  street(node(-100, 0), node(100, 0));
  city.terrain = terrainOf(() => 0);
  const { heights } = heightsOf(city);
  const bare = createTerrain(city.terrain);
  for (let x = -120; x <= 120; x += 9)
    for (let y = -40; y <= 40; y += 9)
      expect(heights.terrain.surfaceAt(x, y)).toBeCloseTo(bare.surfaceAt(x, y), 9);
});
