import { describe, expect, test } from 'vitest';
import { Class, type Cloud, type Grid } from '../../src/importers/lidar/classify';
import {
  creases,
  extraCreasesOf,
  fitBuilding,
  roofSettings,
  type BuildingFit,
} from '../../src/importers/lidar/roofs';
import { buildRoof } from '../../src/render3d/roofs';
import { createRandom } from '../../src/geo/random';
import { pointInPolygon } from '../../src/geo/polyline';
import type { ContextAreaFeature } from '../../src/schema';
import type { Vec2 } from '../../src/geo/vec2';

// TASK-584: LiDAR roofs on notched outlines are not drawn as straight-skeleton fans.

const flat: Grid = {
  x0: -100,
  y0: -100,
  cellM: 2,
  cols: 200,
  rows: 200,
  z: new Float64Array(200 * 200),
};
const gauss = (random: () => number, sd: number) =>
  sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

function fit(outline: Vec2[], z: (p: Vec2) => number, settings = roofSettings) {
  const random = createRandom(584).next;
  const xs = outline.map((p) => p.x),
    ys = outline.map((p) => p.y);
  const pts: { x: number; y: number; z: number }[] = [];
  for (let x = Math.min(...xs); x < Math.max(...xs); x += 0.5)
    for (let y = Math.min(...ys); y < Math.max(...ys); y += 0.5) {
      const p = { x: x + random() * 0.5, y: y + random() * 0.5 };
      if (pointInPolygon(p, outline)) pts.push({ ...p, z: z(p) + gauss(random, 0.05) });
    }
  const n = pts.length;
  const cloud: Cloud = {
    count: n,
    x: Float64Array.from(pts, (p) => p.x),
    y: Float64Array.from(pts, (p) => p.y),
    z: Float64Array.from(pts, (p) => p.z),
    numberOfReturns: new Uint8Array(n).fill(1),
    returnNumber: new Uint8Array(n).fill(1),
    survey: new Uint8Array(n).fill(Class.unresolved),
  };
  const feature: ContextAreaFeature = {
    kind: 'area',
    class: 'building',
    sub: 'house',
    rings: [outline],
  };
  const result = fitBuilding(
    feature,
    cloud,
    new Uint8Array(n).fill(Class.building),
    flat,
    pts.map((_, i) => i),
    { x: 0, y: 0 },
    {},
    settings,
  );
  return { feature, result };
}

/** Each roof drawn for a fit (its parts, or the whole) and the creases beyond its box form. */
const drawnExtra = (feature: ContextAreaFeature, result: BuildingFit) =>
  (result.parts
    ? result.parts.map((p) => ({ f: { ...feature, rings: p.rings }, fit: p.fit }))
    : [{ f: feature, fit: result.fit! }]
  ).map(({ f, fit }) => extraCreasesOf(f, fit));

// A gabled body 12 by 8 m (ridge along x, eaves 6 m, ridge 9 m), a porch 4 by 2 m in front of it
// and a bay 1.5 by 3 m on its east end, both flat at 3.5 m: the outline fills 80% of its box and
// is not convex, so a gable on it is drawn from its straight skeleton.
const notched: Vec2[] = [
  { x: 0, y: 0 },
  { x: 4, y: 0 },
  { x: 4, y: -2 },
  { x: 8, y: -2 },
  { x: 8, y: 0 },
  { x: 12, y: 0 },
  { x: 12, y: 2.5 },
  { x: 13.5, y: 2.5 },
  { x: 13.5, y: 5.5 },
  { x: 12, y: 5.5 },
  { x: 12, y: 8 },
  { x: 0, y: 8 },
  { x: 0, y: 0 },
];
const body = (p: Vec2) => p.x >= 0 && p.x <= 12 && p.y >= 0 && p.y <= 8;
const notchedRoof = (p: Vec2) => (body(p) ? 6 + 3 * (1 - Math.abs(p.y - 4) / 4) : 3.5);

describe('T584 creases', () => {
  test('a box roof has no extra creases; a hipped box more creases than a gable', () => {
    const box: ContextAreaFeature = {
      kind: 'area',
      class: 'building',
      rings: [
        [
          { x: 0, y: 0 },
          { x: 12, y: 0 },
          { x: 12, y: 8 },
          { x: 0, y: 8 },
          { x: 0, y: 0 },
        ],
      ],
      heightM: 9,
    };
    const drawn = (shape: 'gabled' | 'hipped') =>
      buildRoof({ ...box, roof: { shape, heightM: 3 } }).roof.getAttribute('position').array;
    expect(creases(drawn('hipped'))).toBeGreaterThan(creases(drawn('gabled')));
    expect(creases(drawn('gabled'))).toBeGreaterThan(0);
    expect(extraCreasesOf(box, { shape: 'gabled', orientation: 'along' })).toBe(0);
    expect(extraCreasesOf(box, { shape: 'hipped', orientation: 'along' })).toBe(0);
  });

  test('a gable on the notched outline is drawn with extra creases (a fan)', () => {
    const { feature } = fit(notched, notchedRoof);
    expect(extraCreasesOf(feature, { shape: 'gabled', orientation: 'along' })).toBeGreaterThan(0);
  });

  test('a notched house is not drawn with more creases than a gable', () => {
    const { feature, result } = fit(notched, notchedRoof);
    expect(result.fit).toBeDefined();
    expect(drawnExtra(feature, result).every((n) => n === 0)).toBe(true);
    // The body's gable is kept, as a gable or as two slopes meeting at its ridge near 9 m.
    const roofs = result.parts?.map((p) => p.fit) ?? [result.fit!];
    const top = Math.max(...roofs.map((r) => r.topM));
    expect(Math.abs(top - 9)).toBeLessThan(0.3);
    expect(roofs.some((r) => r.shape === 'gabled' || r.shape === 'skillion')).toBe(true);
  });
});
