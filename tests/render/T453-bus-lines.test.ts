import { expect, test } from 'vitest';
import { applyPatch } from '../../src/editor/patch';
import { busTown } from '../../src/fixtures/bus-town';
import { nearestOnPolyline } from '../../src/geo/polyline';
import { compile } from '../../src/network';
import { busLineShapes } from '../../src/render/bus-lines';
import type { City, DrivingSide } from '../../src/schema';
import { generate } from '../../src/transit/generate';

// TASK-453: the ways of the bus lines on the map, a pure function of the compiled plan.

function compiled(city: City) {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result.compiled;
}
function served(side: DrivingSide) {
  const town = busTown(side);
  const { transit, nextId } = generate(town, 1);
  const city = applyPatch(town, { set: {}, remove: {}, transit, nextId });
  return { city, c: compiled(city) };
}

test.for(['right', 'left'] as const)(
  'a line is drawn stop to stop on its lanes, %s-hand',
  (side) => {
    const { city, c } = served(side);
    const shapes = busLineShapes(c, city);
    expect(shapes).toHaveLength(c.transit!.patterns.length);
    shapes.forEach(({ line, color, points }, i) => {
      const pattern = c.transit!.patterns[i]!;
      expect(color).toBe(city.transit!.lines[line]!.color);
      const ends = [pattern.stops[0]!, pattern.stops.at(-1)!].map(
        ({ stop }) => c.transit!.stops[stop]!.pos!,
      );
      [points[0]!, points.at(-1)!].forEach(({ pos }, end) => {
        expect(Math.hypot(pos.x - ends[end]!.x, pos.y - ends[end]!.y)).toBeLessThan(0.01);
      });
      const lanes = pattern.legs
        .flatMap((leg) => leg.roads)
        .flatMap((road) => c.roads[road]!.lanes.map((lane) => c.lanes[lane]!));
      for (const { pos, kerb } of points) {
        const near = Math.min(...lanes.map((lane) => nearestOnPolyline(lane.polyline, pos).away));
        expect(near).toBeLessThan(0.01);
        expect(Math.hypot(kerb.x, kerb.y)).toBeCloseTo(1, 5);
      }
      // Right of travel is (-dy, dx): y points south.
      const [from, to] = [points[0]!.pos, points[1]!.pos];
      const { kerb } = points[0]!;
      const right = kerb.y * (to.x - from.x) - kerb.x * (to.y - from.y);
      expect(Math.sign(right)).toBe(side === 'right' ? 1 : -1);
    });
  },
);

test('lines on one street lie beside each other', () => {
  const { city, c } = served('right');
  const at = new Map<string, Map<string, number>>();
  for (const { line, points } of busLineShapes(c, city))
    for (const { pos, order } of points) {
      const key = `${pos.x.toFixed(2)},${pos.y.toFixed(2)}`;
      const here = at.get(key) ?? new Map<string, number>();
      at.set(key, here.set(line, order));
    }
  const shared = [...at.values()].filter((here) => here.size > 1);
  expect(shared.length).toBeGreaterThan(0);
  for (const here of shared) expect(new Set(here.values()).size).toBe(here.size);
});

test('a line that is off, and a city without lines, has no shape', () => {
  const { city, c } = served('right');
  const [line] = Object.values(city.transit!.lines);
  const gone = { ...line!, patterns: [{ ...line!.patterns[0]!, stops: [] }] };
  const off = {
    ...city,
    transit: { ...city.transit!, lines: { ...city.transit!.lines, [line!.id]: gone } },
  };
  const lines = new Set(busLineShapes(compiled(off), off).map((shape) => shape.line));
  expect(lines.has(line!.id)).toBe(false);
  expect(lines.size).toBe(c.transit!.lines.length - 1);
  expect(busLineShapes(compiled(busTown()), busTown())).toEqual([]);
  const bare: City = busTown();
  delete bare.transit;
  expect(busLineShapes(compiled(bare), bare)).toEqual([]);
});
