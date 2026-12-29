// Prototype (not for main): the count of what lies in the houses of a baked tile (bench/globe-house-counts.ts).
import { describe, expect, it } from 'vitest';
import {
  LEFT_M,
  Surface,
  anyHouseAt,
  bareIn,
  coveredWalls,
  inHouses,
  lengthIn,
  risenAtWalls,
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

  it('covers the walls from outside, also where nothing comes out of the roof', () => {
    const flat = slab(box(0, 0, 100, 60), () => 0);
    const roofs = slab(box(0, 0, 100, 60), () => 3);
    // A bank along the east wall of the first house, 8 m long, up to half a metre under its eaves.
    const bank = slab(box(20, 0, 5, 60), () => 2.5);
    const inHouse = anyHouseAt(houses);
    const isSeen = (p: P) => !inHouse(p);
    expect(throughRoofs(bank, roofs, houses)).toEqual([]);
    expect(coveredWalls([flat], roofs, houses, isSeen)).toEqual([]);
    const [covered, ...others] = coveredWalls([flat, bank], roofs, houses, isSeen);
    expect(others).toEqual([]);
    expect(covered).toMatchObject({ ref: 'a', m: 8 });
    expect(covered!.byM).toBeCloseTo(2.5 - (3 - LEFT_M));
    expect(covered!.at.x).toBeCloseTo(20.3);
    // And than it was before the bank.
    const risen = (least: number) => risenAtWalls([flat, bank], [flat], houses, isSeen, least);
    expect(risen(1)).toMatchObject([{ ref: 'a', byM: 2.5, m: 8 }]);
    expect(risen(2.6)).toEqual([]);
    expect(risenAtWalls([flat, bank], [flat, bank], houses, isSeen, 0.1)).toEqual([]);
  });

  it('covers no wall that a neighbour stands against, but one of a courtyard', () => {
    const roofs = slab(box(0, 0, 100, 60), () => 3);
    const beside: Outline = { ref: 'd', rings: [box(20, 10, 5, 8)] };
    const isSeen = (all: Outline[]) => {
      const inHouse = anyHouseAt(all);
      return (p: P) => !inHouse(p);
    };
    const bank = slab(box(20, 10, 5, 8), () => 3);
    expect(coveredWalls([bank], roofs, [house], isSeen([house]))[0]).toMatchObject({
      m: 8,
    });
    expect(coveredWalls([bank], roofs, [house], isSeen([house, beside]))).toEqual([]);
    const court = slab(box(43, 13, 4, 4), () => 3);
    expect(coveredWalls([court], roofs, houses, isSeen(houses))).toMatchObject([
      { ref: 'b', m: 16 },
    ]);
  });
});
