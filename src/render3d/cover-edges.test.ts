import { expect, test } from 'vitest';
import type { ContextFeature } from '../schema';
import { coverEdges, edgeBand } from './cover-edges';

const square = (x: number, y: number, s: number) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
  { x, y },
];
const area = (cls: 'green' | 'landuse' | 'water', sub: string | undefined, x: number) =>
  ({ kind: 'area', class: cls, sub, rings: [square(x, 0, 100)] }) as ContextFeature;

/** The band's points: their x, and the largest `coverEdge`. */
function band(features: ContextFeature[], which: number) {
  const geometry = coverEdges(features).bandsOf(features[which]!);
  if (!geometry) return undefined;
  const p = geometry.getAttribute('position'),
    e = geometry.getAttribute('coverEdge');
  const xs: number[] = [],
    edges: number[] = [];
  for (let i = 0; i < p.count; i++) {
    xs.push(p.getX(i));
    edges.push(e.getX(i));
    expect(p.getY(i)).toBe(0);
  }
  // Every triangle faces up.
  for (let i = 0; i < p.count; i += 3) {
    const [ax, az, bx, bz, cx, cz] = [0, 1, 2].flatMap((k) => [p.getX(i + k), p.getZ(i + k)]);
    expect((bz! - az!) * (cx! - ax!) - (bx! - ax!) * (cz! - az!)).toBeGreaterThanOrEqual(0);
  }
  return { xs, edges };
}

test('edges: soft between rural and woodland, mown at a lawn, crisp at built land and water', () => {
  expect(edgeBand('rural', 'rural')).toEqual({ widthM: 4, kind: 1 });
  expect(edgeBand('woodland', 'rural').kind).toBe(1);
  expect(edgeBand('rural', 'open').kind).toBe(1);
  expect(edgeBand('managed', 'rural')).toEqual({ widthM: 0.8, kind: 3 });
  expect(edgeBand('rural', 'managed').kind).toBe(3);
  for (const crisp of ['built', 'bare', 'water'] as const) {
    expect(edgeBand('rural', crisp).kind).toBe(0);
    expect(edgeBand(crisp, 'rural').kind).toBe(0);
  }
  expect(edgeBand('open', 'rural').kind).toBe(0);
});

test('a meadow bands over the meadow beside it, softly and outward only', () => {
  const features = [area('landuse', 'meadow', 0), area('landuse', 'meadow', 100)];
  const b = band(features, 1)!;
  // Outward from the second square: over the first (x < 100) by up to 4 m, and into the open.
  expect(Math.min(...b.xs)).toBeCloseTo(96, 0);
  expect(Math.max(...b.xs)).toBeCloseTo(204, 0);
  expect(new Set(b.edges)).toEqual(new Set([1, 2]));
});

test('a meadow beside residential land is crisp there; a lawn has a mown edge', () => {
  const beside = [area('landuse', 'residential', 0), area('landuse', 'meadow', 100)];
  const b = band(beside, 1)!;
  // No band over the residential square: nothing reaches past x 100 minus a hair, but the far side
  // is banded into the open (with a taper at the corners).
  expect(Math.min(...b.xs)).toBeGreaterThan(99.9);
  const lawn = [area('landuse', 'meadow', 0), area('landuse', 'grass', 100)];
  expect(new Set(band(lawn, 1)!.edges)).toEqual(new Set([3, 4]));
  expect(band([area('landuse', 'residential', 0)], 0)).toBeUndefined();
  expect(band([area('water', undefined, 0), area('landuse', 'meadow', 100)], 0)).toBeUndefined();
});

test('a field inside a forest takes the forest as its neighbour', () => {
  const forest = {
    kind: 'area',
    class: 'landuse',
    sub: 'forest',
    rings: [square(0, 0, 300)],
  } as ContextFeature;
  const field = {
    ...area('landuse', 'meadow', 100),
    rings: [square(100, 100, 100)],
  } as ContextFeature;
  const inside = { kind: 'area', class: 'landuse', sub: 'residential', rings: [square(0, 0, 300)] };
  const b = band([forest, field], 1)!;
  expect(Math.min(...b.xs)).toBeCloseTo(97, 0);
  expect(band([inside as ContextFeature, field], 1)).toBeUndefined();
});
