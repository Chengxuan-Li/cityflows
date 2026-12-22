import { describe, expect, test } from 'vitest';
import { classify, Class, type Cloud } from '../../src/importers/lidar/classify';
import { findCrowns, treeSettings } from '../../src/importers/lidar/trees';
import { Code, lidarClasses, refineClasses } from '../../src/importers/lidar/classes';
import { createRandom } from '../../src/geo/random';
import type { Vec2 } from '../../src/geo/vec2';

// TASK-590: the point classes beyond ASPRS's on a synthetic street.

interface Point {
  x: number;
  y: number;
  z: number;
  returns?: number;
  number?: number;
}
const rectangle = (x: number, y: number, w: number, h: number): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
  { x, y },
];
const gauss = (random: () => number, sd: number) =>
  sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

/** A street along y = 20: a gabled house with a chimney and two seen walls, a tree, a pole with a
 * wire, a car on the carriageway, a hedge and a fence, over ground at 100 m. */
function street() {
  const random = createRandom(590).next;
  const points: Point[] = [];
  const add = (x: number, y: number, z: number, returns = 1, number = 1) =>
    points.push({ x, y, z: z + gauss(random, 0.03), returns, number });
  const house = { x0: 30, y0: 34, w: 16, d: 10, eave: 6, ridge: 10 };
  const inHouse = (x: number, y: number) =>
    x >= house.x0 && x <= house.x0 + house.w && y >= house.y0 && y <= house.y0 + house.d;
  const roofZ = (y: number) =>
    house.eave +
    (house.ridge - house.eave) * (1 - Math.abs(y - (house.y0 + house.d / 2)) / (house.d / 2));
  const chimney = (x: number, y: number) => Math.abs(x - 34) <= 0.6 && Math.abs(y - 37) <= 0.6;
  const tree = { x: 80, y: 40, r: 4, top: 13 };
  const car = (x: number, y: number) => Math.abs(x - 60) <= 2.2 && Math.abs(y - 19) <= 0.9;
  const hedge = (x: number, y: number) => x >= 10 && x <= 26 && Math.abs(y - 30) <= 0.4;
  const fence = (x: number, y: number) => x >= 52 && x <= 70 && Math.abs(y - 30) <= 0.15;
  for (let x = 0; x < 100; x += 0.5)
    for (let y = 0; y < 60; y += 0.5) {
      const px = x + random() * 0.5,
        py = y + random() * 0.5;
      const dt = Math.hypot(px - tree.x, py - tree.y) / tree.r;
      if (chimney(px, py)) add(px, py, 100 + roofZ(py) + 1.6);
      else if (inHouse(px, py)) add(px, py, 100 + roofZ(py));
      else if (dt <= 1) {
        const top = 100 + tree.top - 3 * dt * dt + gauss(random, 0.3);
        add(px, py, top, 3, 1);
        add(px, py, top - 1 - random() * 4, 3, 2);
        if (random() < 0.4) add(px, py, 100, 3, 3);
      } else if (car(px, py)) add(px, py, 101.4);
      else if (hedge(px, py)) {
        add(px, py, 101.6, 2, 1);
        add(px, py, 100.6 + random() * 0.8, 2, 2);
      } else if (fence(px, py)) add(px, py, 101.2, 2, 1);
      else add(px, py, 100);
    }
  // Two facades seen by the scan, a fence's boards, and a pole 8 m tall with a lamp.
  for (let x = house.x0; x <= house.x0 + house.w; x += 0.5)
    for (let z = 0.6; z < house.eave - 0.3; z += 0.5)
      add(x + random() * 0.3, house.y0 - 0.05, 100 + z);
  for (let y = house.y0; y <= house.y0 + house.d; y += 0.5)
    for (let z = 0.6; z < house.eave - 0.3; z += 0.5)
      add(house.x0 + house.w + 0.05, y + random() * 0.3, 100 + z);
  for (let x = 52; x <= 70; x += 0.4) add(x, 30 + gauss(random, 0.03), 100.5 + random() * 0.6);
  for (let z = 0.8; z <= 8; z += 0.7)
    add(20 + gauss(random, 0.04), 24 + gauss(random, 0.04), 100 + z);
  add(20.6, 24, 107.9);
  add(21.1, 24.1, 107.8);
  // A wire from the pole east, 7.5 m up, a return every 1.2 m.
  for (let x = 22; x <= 50; x += 1.2)
    add(x, 24 + (x - 22) * 0.02, 107.5 + 0.004 * ((x - 36) ** 2 - 196));
  const n = points.length;
  const cloud: Cloud = {
    count: n,
    x: Float64Array.from(points, (p) => p.x),
    y: Float64Array.from(points, (p) => p.y),
    z: Float64Array.from(points, (p) => p.z),
    numberOfReturns: Uint8Array.from(points, (p) => p.returns ?? 1),
    returnNumber: Uint8Array.from(points, (p) => p.number ?? 1),
    survey: new Uint8Array(n).fill(Class.unresolved),
  };
  const footprint = rectangle(house.x0, house.y0, house.w, house.d);
  return { cloud, footprint, car, chimney, inHouse, hedge, tree };
}

describe('T590 class table', () => {
  test('codes are unique, parents are TASK-580 codes, colours are hex', () => {
    const codes = lidarClasses.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(new Set(lidarClasses.map((c) => c.key)).size).toBe(codes.length);
    for (const c of lidarClasses) {
      expect(Code[c.key]).toBe(c.code);
      expect([1, 2, 3, 4, 5, 6, 7, 9, 17]).toContain(c.parent);
      expect(c.colour).toMatch(/^#[0-9a-f]{6}$/);
      // ASPRS 1.4's own codes below 64, user codes from 64.
      if (c.code >= 64) expect(c.code).toBeLessThan(256);
    }
    expect(Object.keys(Code).length).toBe(lidarClasses.length);
  });
});

describe('T590 classes on a street', () => {
  const { cloud, footprint, car, chimney, inHouse, hedge, tree } = street();
  const masks = {
    footprints: [footprint],
    bridges: [],
    water: [],
    power: [],
    roads: [
      {
        line: [
          { x: -5, y: 20 },
          { x: 105, y: 20 },
        ],
        widthM: 7,
      },
    ],
    parking: [],
    rail: [],
  };
  const classified = classify(cloud, masks);
  const before = classified.classes.slice();
  const crowns = findCrowns(
    cloud,
    classified.classes,
    classified.terrain,
    () => true,
    treeSettings,
  );
  const { code, crown } = refineClasses({ cloud, classified, masks, crowns });
  const share = (test: (i: number) => boolean, codes: number[]) => {
    let n = 0,
      hit = 0;
    for (let i = 0; i < cloud.count; i++) {
      if (!test(i)) continue;
      n++;
      if (codes.includes(code[i]!)) hit++;
    }
    return { n, share: n ? hit / n : NaN };
  };
  const x = (i: number) => cloud.x[i]!,
    y = (i: number) => cloud.y[i]!,
    h = (i: number) => cloud.z[i]! - 100;

  test("classify()'s classes are left as they are", () => {
    expect(classified.classes).toEqual(before);
  });
  test('the roof is roof, the chimney roof furniture, the facades wall', () => {
    const roof = share(
      (i) => inHouse(x(i), y(i)) && !chimney(x(i), y(i)) && h(i) > 5.5,
      [Code.roof],
    );
    expect(roof.share).toBeGreaterThan(0.95);
    const stack = share((i) => chimney(x(i), y(i)) && h(i) > 6, [Code.roofFurniture]);
    expect(stack.n).toBeGreaterThan(0);
    expect(stack.share).toBeGreaterThan(0.6);
    const walls = share(
      (i) => (Math.abs(y(i) - 34) < 0.2 || Math.abs(x(i) - 46) < 0.2) && h(i) > 1 && h(i) < 5,
      [Code.wall],
    );
    expect(walls.share).toBeGreaterThan(0.8);
  });
  test('the open ground on the carriageway is road, elsewhere ground', () => {
    const road = share(
      (i) => Math.abs(y(i) - 20) < 3 && !car(x(i), y(i)) && x(i) > 2 && x(i) < 98 && h(i) < 0.2,
      [Code.road],
    );
    expect(road.share).toBeGreaterThan(0.95);
    const yard = share((i) => y(i) > 50 && x(i) < 60 && h(i) < 0.2, [Code.ground]);
    expect(yard.share).toBeGreaterThan(0.95);
  });
  test('the tree is crown with its crown id, the hedge shrub', () => {
    const top = share(
      (i) => Math.hypot(x(i) - tree.x, y(i) - tree.y) < 3 && h(i) > 6,
      [Code.crown],
    );
    expect(top.share).toBeGreaterThan(0.9);
    const ids = new Set<number>();
    for (let i = 0; i < cloud.count; i++) if (code[i] === Code.crown) ids.add(crown[i]!);
    expect(crowns.length).toBeGreaterThan(0);
    expect([...ids].filter((k) => k >= 0).length).toBe(1);
    const shrub = share((i) => hedge(x(i), y(i)) && h(i) > 0.5, [Code.shrub, Code.fence]);
    expect(shrub.share).toBeGreaterThan(0.8);
  });
  test('the car is vehicle, the pole pole, the wire wire', () => {
    const vehicle = share((i) => car(x(i), y(i)) && h(i) > 1, [Code.vehicle]);
    expect(vehicle.share).toBeGreaterThan(0.9);
    const pole = share((i) => Math.hypot(x(i) - 20, y(i) - 24) < 0.3 && h(i) > 1, [Code.pole]);
    expect(pole.share).toBeGreaterThan(0.8);
    const wire = share(
      (i) => x(i) > 24 && x(i) < 48 && Math.abs(y(i) - 24.3) < 0.6 && h(i) > 7,
      [Code.wire],
    );
    expect(wire.share).toBeGreaterThan(0.8);
  });
});
