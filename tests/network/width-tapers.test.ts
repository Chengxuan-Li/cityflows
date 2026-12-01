import { expect, test } from 'vitest';
import { polylineLength } from '../../src/geo/polyline';
import { importOsm } from '../../src/importers/osm';
import { compile, type CRoad } from '../../src/network';
import { laneEdges } from '../../src/network/lanes';
import { osm } from '../importers/junction-group-osm';

// TASK-440: where a one-way street runs on at a plain node in a narrower block, the wider road's
// edges taper to it (Lübeck n:2098 and n:2100: a `width=4.5` way between 3 m ones).

function street(points: [number, number][], widths: (string | undefined)[]) {
  const tags = { highway: 'residential', oneway: 'yes', lanes: '1', name: 'Nebenhofstraße' };
  const xml = osm(
    widths.map((width, i) => ({
      id: i + 1,
      tags: { ...tags, ...(width && { width, 'parking:both': 'no' }) },
      points: [points[i]!, points[i + 1]!],
    })),
  );
  const result = importOsm(xml, { importerVersion: 'test' });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const compiled = compile(result.city);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
  const net = compiled.compiled;
  const roads = widths.map((_, i) =>
    net.roads.find((r) => result.city.roads[r.id]!.provenance.osmIds!.includes(i + 1))!,
  );
  return { net, roads };
}

const widthAt = (road: CRoad, i: number) => {
  const a = road.surface[i]!,
    b = road.surface.at(-1 - i)!;
  return Math.hypot(a.x - b.x, a.y - b.y);
};
const last = (road: CRoad) => road.surface.length / 2 - 1;

test('a wider one-way road tapers to the narrower ones it meets', () => {
  const { net, roads } = street(
    [
      [-200, 0],
      [-40, 0],
      [40, 4],
      [200, 4],
    ],
    [undefined, '4.5', undefined],
  );
  const [before, wide, after] = roads as [CRoad, CRoad, CRoad];
  const n = last(wide);
  expect(widthAt(wide, 0)).toBeCloseTo(3, 2);
  expect(widthAt(wide, n)).toBeCloseTo(3, 2);
  // The corners meet the narrower roads' corners.
  for (const [a, b] of [
    [before.surface[last(before)]!, wide.surface[0]!],
    [before.surface[last(before) + 1]!, wide.surface.at(-1)!],
    [wide.surface[n]!, after.surface[0]!],
    [wide.surface[n + 1]!, after.surface.at(-1)!],
  ] as const)
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(0.01);
  // Full width past the 7.5 m taper, and no step on it.
  const middle = [...wide.stations].findIndex((s) => s - wide.stations[0]! > 8);
  expect(widthAt(wide, middle)).toBeCloseTo(4.5, 2);
  for (let i = 1; i <= n; i++)
    expect(Math.abs(widthAt(wide, i) - widthAt(wide, i - 1))).toBeLessThan(0.15);
  // The narrower roads are as before, the lane keeps its line, and the paint follows the surface.
  expect(widthAt(before, last(before))).toBeCloseTo(3, 2);
  const lane = net.lanes[wide.lanes[0]!]!;
  expect(lane.widthM).toBe(4.5);
  expect(lane.lengthM).toBeCloseTo(polylineLength(wide.reference), 2);
  const edges = laneEdges(lane, [lane]);
  edges.left.forEach((p, i) => {
    const q = wide.surface[i]!;
    expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(0.02);
  });
});

test('equal widths, and roads cut at a junction, keep their edges', () => {
  const equal = street(
    [
      [-100, 0],
      [0, 0],
      [100, 0],
    ],
    ['4', '4'],
  );
  for (const road of equal.roads)
    expect([widthAt(road, 0), widthAt(road, last(road))]).toEqual([
      expect.closeTo(4, 2),
      expect.closeTo(4, 2),
    ]);
  // A step under 0.5 m a side is left.
  const small = street(
    [
      [-100, 0],
      [0, 0],
      [100, 0],
    ],
    [undefined, '3.5'],
  );
  expect(widthAt(small.roads[1]!, 0)).toBeCloseTo(3.5, 2);
  // A right-angle corner is a junction, whose surface takes the difference.
  const corner = street(
    [
      [-100, 0],
      [0, 0],
      [0, 100],
    ],
    ['4', undefined],
  );
  expect(widthAt(corner.roads[0]!, last(corner.roads[0]!))).toBeCloseTo(4, 2);
});

test('a short road between two narrower ones tapers over its halves', () => {
  const { roads } = street(
    [
      [-100, 0],
      [0, 0],
      [9, 0],
      [100, 0],
    ],
    ['3', '4.5', '3.5'],
  );
  const wide = roads[1]!;
  expect(widthAt(wide, 0)).toBeCloseTo(3, 2);
  expect(widthAt(wide, last(wide))).toBeCloseTo(3.5, 2);
  expect(Math.max(...[...wide.stations].map((_, i) => widthAt(wide, i)))).toBeCloseTo(4.5, 1);
});
