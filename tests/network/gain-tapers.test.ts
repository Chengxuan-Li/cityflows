import { expect, test } from 'vitest';
import { importOsm } from '../../src/importers/osm';
import { compile, type CRoad } from '../../src/network';
import { shiftTaperM, taperLength } from '../../src/network/lanes';
import { transitionAt } from '../../src/render/road-paint';
import { osm } from '../importers/junction-group-osm';

// TASK-440 phase 2 (class 7, lane fans): where a one-way road gains lanes at a plain node and the
// gaining road is short, the road before takes the widening over a length set by speed, and the
// gaining road's surface starts at its full width (Sindelfingen n:594: one lane opened to four
// within 10 m of a 20 m way).

function chain(
  lengths: number[],
  lanes: string[],
  extra: { id: number; tags: Record<string, string>; points: [number, number][] }[] = [],
) {
  let x = -lengths.reduce((a, b) => a + b) / 2;
  const ways = lengths.map((length, i) => {
    const points: [number, number][] = [
      [x, 0],
      [x + length, 0],
    ];
    x += length;
    return {
      id: i + 1,
      tags: { highway: 'tertiary', oneway: 'yes', maxspeed: '40', lanes: lanes[i]!, name: `W${i}` },
      points,
    };
  });
  const result = importOsm(osm([...ways, ...extra]), { importerVersion: 'test' });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const compiled = compile(result.city);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
  const net = compiled.compiled;
  const roads = lengths.map((_, i) =>
    net.roads.find((r) => result.city.roads[r.id]!.provenance.osmIds!.includes(i + 1))!,
  );
  return { net, roads, city: result.city };
}

const widthAt = (road: CRoad, i: number) => {
  const a = road.surface[i]!,
    b = road.surface.at(-1 - i)!;
  return Math.hypot(a.x - b.x, a.y - b.y);
};
const last = (road: CRoad) => road.surface.length / 2 - 1;

test('a short road gaining lanes opens at full width; the road before takes the widening', () => {
  const { net, roads, city } = chain([120, 20, 120], ['1', '4', '4']);
  const [narrow, wide] = roads as [CRoad, CRoad, CRoad];
  const lane = city.roads[wide.id]!.lanes[0]!.widthM;
  const full = 4 * lane;
  // The gaining road is full width from the node: no fan of its own.
  expect(widthAt(wide, 0)).toBeCloseTo(full, 2);
  for (let i = 0; i <= last(wide); i++) expect(widthAt(wide, i)).toBeCloseTo(full, 1);
  // The road before widens to it, smoothly, over the shifting taper for each side's move.
  const overM = shiftTaperM(city.roads[narrow.id]!, 1.5 * lane);
  expect(overM).toBeGreaterThan(2 * taperLength(city.roads[wide.id]!));
  expect(widthAt(narrow, last(narrow))).toBeCloseTo(full, 2);
  const end = narrow.stations.at(-1)!;
  const started = [...narrow.stations].findIndex((_, i) => widthAt(narrow, i) > lane + 0.01);
  expect(Math.abs(end - narrow.stations[started - 1]! - overM)).toBeLessThan(1.5);
  for (let i = 1; i <= last(narrow); i++)
    expect(Math.abs(widthAt(narrow, i) - widthAt(narrow, i - 1))).toBeLessThan(0.5);
  // The corners meet.
  for (const [a, b] of [
    [narrow.surface[last(narrow)]!, wide.surface[0]!],
    [narrow.surface[last(narrow) + 1]!, wide.surface.at(-1)!],
  ] as const)
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(0.05);
  // The paint reads it as a transition, and the cars' lanes still part from the fed lane.
  expect(transitionAt(net, wide, false)?.road).toBe(narrow);
  expect(wide.lanes.slice(1).every((i) => net.lanes[i]!.taperStartM > 0)).toBe(true);
});

test('a road before too short for a longer taper leaves the gain to the gaining road', () => {
  const { roads } = chain([120, 8, 40, 120], ['2', '2', '3', '3']);
  const [, short, wide] = roads as [CRoad, CRoad, CRoad, CRoad];
  expect(widthAt(short, last(short))).toBeCloseTo(widthAt(short, 0), 2);
  expect(widthAt(wide, 0)).toBeCloseTo(widthAt(short, last(short)), 2);
});

// The ways lie along the x axis: each edge's distance from it, along both roads.
const edges = (roads: CRoad[]) =>
  [0, 1].map((side) =>
    roads.flatMap((road) => {
      const half = road.surface.length / 2;
      const points = side ? road.surface.slice(half).reverse() : road.surface.slice(0, half);
      return points.map((p) => Math.abs(p.y));
    }),
  );

test('the edges run from the first road to the second block without a belly or a jog', () => {
  // Munich n:202: three lanes to four whose own line runs on the three's; the kept lanes meet in
  // line and ease left onto their own places, so the edges move out by half a lane on each side.
  for (const lanes of [
    ['3', '4', '4'],
    ['1', '4', '4'],
  ]) {
    const { roads } = chain([120, 30, 120], lanes);
    for (const edge of edges(roads.slice(0, 2)))
      for (let i = 1; i < edge.length; i++)
        expect(edge[i]!).toBeGreaterThanOrEqual(edge[i - 1]! - 0.01);
    const [narrow, wide] = roads as [CRoad, CRoad, CRoad];
    expect(widthAt(narrow, last(narrow))).toBeCloseTo(widthAt(wide, 0), 2);
  }
});

test('the move of the lanes and the widening do not run up to a plain node behind the road', () => {
  // Freiburg n:1367: the road before a gain would carry both over its whole length, and its lanes
  // kinked where they continue the road behind it.
  const { roads } = chain([120, 24, 40, 120], ['1', '1', '4', '4']);
  const [, short, wide] = roads as [CRoad, CRoad, CRoad, CRoad];
  expect(widthAt(short, last(short))).toBeCloseTo(widthAt(short, 0), 2);
  expect(widthAt(wide, 0)).toBeLessThan(widthAt(wide, last(wide)) - 1);
  // With room for both before the plain node, it widens (the first test's case).
  const { roads: longer } = chain([120, 30, 40, 120], ['1', '1', '4', '4']);
  expect(widthAt(longer[1]!, last(longer[1]!))).toBeGreaterThan(widthAt(longer[1]!, 0) + 1);
});

test('a gaining road shorter than the width it adds into a junction is left', () => {
  // Philadelphia n:1119: a 2.6 m two-lane road between the gain and a junction; the widening
  // drew the junction's corner with the next arm sharp.
  const cross = (id: number, y: number) => ({
    id,
    tags: { highway: 'residential', name: `X${id}` },
    points: [
      [91, 0],
      [91, y],
    ] as [number, number][],
  });
  const { roads } = chain([120, 60, 2], ['1', '1', '2'], [cross(10, 60), cross(11, -60)]);
  const [, before] = roads as [CRoad, CRoad, CRoad];
  expect(widthAt(before, last(before))).toBeCloseTo(widthAt(before, 0), 2);
});
