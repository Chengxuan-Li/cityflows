/** What is measured of a building's outline: its size, whether it stands against others, and how much is
 * built round it. */
import { describe, expect, it } from 'vitest';
import { frameOf } from '../../src/earth/contract';
import { EXTENT, metresPerUnit, type Polygon, type Unit } from '../../src/earth/tiles/shapes';
import { builtSquares, measure, type Outlined } from '../../src/earth/types/facts';
import { HOME } from './tiles-served';

const m = metresPerUnit(HOME);
/** An outline given in metres from the tile's middle, turned by `turn` degrees about it. */
const outline = (id: string, points: [number, number][], turn = 0): Outlined => {
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const ring = points.map(([x, y]): Unit => [
    EXTENT / 2 + (x * c - y * s) / m,
    EXTENT / 2 + (x * s + y * c) / m,
  ]);
  return { id, polygon: [ring] };
};
const box = (x: number, y: number, w: number, h: number): [number, number][] => [
  ...[[x, y] as [number, number], [x + w, y] as [number, number]],
  ...[[x + w, y + h] as [number, number], [x, y + h] as [number, number]],
];
const factsOf = (one: Outlined, around: Outlined[] = []) =>
  measure([one], [one, ...around], HOME, builtSquares([one, ...around]))[0]!;

describe('the facts of a building', () => {
  it('are its size, however it is turned', () => {
    for (const turn of [0, 30, 45, 77]) {
      const facts = factsOf(outline('a', box(0, 0, 8, 20), turn));
      expect(facts.areaM2).toBeCloseTo(160, 0);
      expect(facts.widthM).toBeCloseTo(8, 1);
      expect(facts.lengthM).toBeCloseTo(20, 1);
      expect(facts.fills).toBeCloseTo(1, 2);
      expect(facts.touches).toBe(0);
      expect(facts.sidesDeg).toBeUndefined();
    }
  });

  it('say how much of its box a crooked one fills, and leave its courtyard out of its area', () => {
    const corner = outline('a', [
      ...([
        [0, 0],
        [20, 0],
        [20, 10],
        [10, 10],
        [10, 20],
        [0, 20],
      ] as [number, number][]),
    ]);
    expect(factsOf(corner).fills).toBeCloseTo(0.75, 2);
    const court = outline('b', box(0, 0, 30, 30));
    court.polygon.push(outline('', box(10, 10, 10, 10)).polygon[0]!.reverse());
    expect(factsOf(court).areaM2).toBeCloseTo(800, 0);
  });

  it('say how much of its outline stands against others, and how those walls run', () => {
    for (const turn of [0, 30, 90]) {
      const row = [0, 6, 12].map((x, i) => outline(`${i}`, box(x, 0, 6, 15), turn));
      const middle = factsOf(row[1]!, row),
        end = factsOf(row[0]!, row);
      expect(middle.touches).toBeCloseTo(30 / 42, 1);
      expect(end.touches).toBeCloseTo(15 / 42, 1);
      // The walls between them run north to south, before the row is turned (clockwise on the map).
      for (const { sidesDeg } of [middle, end]) expect(sidesDeg! % 180).toBeCloseTo(turn % 180, 0);
    }
  });

  it('take a neighbour two metres off for none, and another outline of its own for none', () => {
    const one = outline('a', box(0, 0, 6, 15));
    expect(factsOf(one, [outline('b', box(8, 0, 6, 15))]).touches).toBe(0);
    expect(factsOf(one, [outline('a', box(6, 0, 6, 15))]).touches).toBe(0);
  });

  it('see a neighbour that is longer, shorter, or overlaps it a little', () => {
    const one = outline('a', box(0, 0, 10, 10));
    const touches = (b: [number, number][]) => factsOf(one, [outline('b', b)]).touches;
    expect(touches(box(10, -30, 10, 70))).toBeCloseTo(0.25, 1);
    expect(touches(box(10, 0, 10, 5))).toBeCloseTo(0.125, 1);
    expect(touches(box(9.5, 0, 10, 10))).toBeGreaterThan(0.2);
  });

  it('say where it is, and how much is built round it', () => {
    const one = outline('a', box(-5, -5, 10, 10));
    const facts = factsOf(one);
    expect(facts.lon).toBeCloseTo(frameOf(HOME).lon, 6);
    expect(facts.lat).toBeCloseTo(frameOf(HOME).lat, 6);
    const side = (EXTENT / 8) * m;
    const full = outline('b', box(0, 0, side, side / 2));
    expect(factsOf(full).built).toBeCloseTo(0.5, 1);
    expect(factsOf(one).built).toBeLessThan(0.01);
  });

  it('do not change with the order of the outlines', () => {
    const row = [0, 6, 12, 18].map((x, i) => outline(`${i}`, box(x, 0, 6, 15 + i), 20));
    const squares = builtSquares(row);
    const there = measure(row, row, HOME, squares),
      back = measure([...row].reverse(), [...row].reverse(), HOME, squares);
    expect(back.reverse()).toEqual(there);
  });

  it('are whole for an outline of no size', () => {
    const flat: Polygon = [[[0, 0] as Unit, [10, 0] as Unit, [20, 0] as Unit]];
    for (const value of Object.values(measure([{ id: 'a', polygon: flat }], [], HOME, [])[0]!))
      expect(Number.isFinite(value)).toBe(true);
  });
});
