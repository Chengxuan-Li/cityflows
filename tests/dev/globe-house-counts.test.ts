// Prototype (not for main): the count of what lies in the houses of a baked tile (bench/globe-house-counts.ts).
import { describe, expect, it } from 'vitest';
import {
  Surface,
  bareIn,
  inHouses,
  lengthIn,
  throughRoofs,
  type Outline,
  type P,
} from '../../bench/globe-house-counts';

const box = (x: number, y: number, w: number, h: number): P[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
/** A slab of two triangles, its height by its place. */
const slab = ([a, b, c, d]: P[], height: (p: P) => number) =>
  new Surface(new Float32Array([a!, b!, c!, a!, c!, d!].flatMap((p) => [p.x, height(p), p.y])));
const house: Outline = { ref: 'a', rings: [box(10, 10, 10, 8)] };
const yard: Outline = { ref: 'b', rings: [box(40, 10, 10, 10), box(43, 13, 4, 4)] };
const away: Outline = { ref: 'c', rings: [box(80, 40, 5, 5)] };
const houses = [house, yard, away];

describe('what lies in the houses', () => {
  it('is the area of a path that runs through them, but not through a courtyard', () => {
    const path = slab(box(0, 14, 60, 2), () => 0);
    const { m2, most } = inHouses(path, houses);
    expect(most.map(({ ref, m2 }) => [ref, Math.round(m2 * 100) / 100])).toEqual([
      ['a', 20],
      ['b', 12],
    ]);
    expect(m2).toBeCloseTo(32);
    // Whichever way round an outline goes, and closed or not.
    const turned = { ...house, rings: [[...house.rings[0]!].reverse()] };
    const closed = { ...house, rings: [[...house.rings[0]!, house.rings[0]![0]!]] };
    for (const other of [turned, closed]) expect(path.areaIn(other)).toBeCloseTo(20);
  });

  it('is nothing of one that runs along a wall, or of what is upright', () => {
    expect(
      inHouses(
        slab(box(0, 18, 60, 2), () => 0),
        [house, away],
      ).houses,
    ).toBe(0);
    const wall = new Surface(new Float32Array([12, 0, 12, 18, 0, 12, 18, 5, 12]));
    expect(inHouses(wall, houses).houses).toBe(0);
  });

  it('leaves open what the ground does not reach', () => {
    const ground = slab(box(0, 0, 45, 60), () => 0);
    expect(bareIn(ground, house)).toBeCloseTo(0);
    expect(bareIn(ground, yard)).toBeCloseTo(50 - 2 * 4);
    expect(bareIn(ground, away)).toBeCloseTo(25);
  });

  it('is the length of a line between their walls', () => {
    const line = [
      { x: 0, y: 15 },
      { x: 60, y: 15 },
    ];
    expect(lengthIn(line, houses)).toBeCloseTo(10 + 6);
    expect(lengthIn(line, [away])).toBe(0);
  });

  it('comes out of a roof where it is higher, and by how much is said', () => {
    // A slope up to the east, and flat roofs of 3 m.
    const ground = slab(box(0, 0, 100, 60), ({ x }) => x / 6);
    const roofs = slab(box(0, 0, 100, 60), () => 3);
    const out = throughRoofs(ground, roofs, [house, away]);
    expect(out.map(({ ref }) => ref)).toEqual(['c', 'a']);
    expect(out[1]!.byM).toBeCloseTo(20 / 6 - 3, 1);
    expect(out[1]!.at.x).toBeGreaterThan(19);
    expect(out[1]!.share).toBeLessThan(0.4);
    expect(out[0]!.share).toBe(1);
    expect(
      throughRoofs(
        slab(box(0, 0, 100, 60), () => 2.9),
        roofs,
        houses,
      ),
    ).toEqual([]);
  });
});
