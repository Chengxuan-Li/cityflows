import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { cumulativeLengths } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile } from '../../src/network';
import { BODY_M, populateConflicts } from '../../src/network/conflicts';
import { sharesGreen } from '../../src/network/signals';

/** Two through movements at a four-arm node, given new centre lines; `oneRoad` makes their
 * lanes lanes of one road, side by side. */
function pair(a: Vec2[], b: Vec2[], oneRoad = false) {
  const { city, node, road } = buildCity('Body contact', 1);
  const center = node(0, 0);
  road(node(-100, 0), center);
  road(node(0, -100), center);
  road(center, node(100, 0));
  road(center, node(0, 100));
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const net = result.compiled;
  const paths = net.movements.filter((m) => m.turn === 'through');
  paths.forEach((path, i) => {
    path.polyline = [a, b][i]!;
    path.cumulative = cumulativeLengths(path.polyline);
    path.lengthM = path.cumulative.at(-1)!;
    path.conflicts = [];
    path.conflictZones = [];
  });
  if (oneRoad) net.lanes[paths[1]!.fromLane]!.road = net.lanes[paths[0]!.fromLane]!.road;
  const junction = net.nodes[paths[0]!.node]!;
  junction.movements = paths.map((p) => p.idx);
  populateConflicts(junction, net.movements, net.lanes);
  return { net, paths };
}

// Two paths that run side by side for 10 m, their centre lines `gap` apart and never crossing.
const passing = (gap: number): [Vec2[], Vec2[]] => [
  [
    { x: 0, y: 0 },
    { x: 30, y: 0 },
  ],
  [
    { x: 30, y: -20 },
    { x: 20, y: -gap },
    { x: 10, y: -gap },
    { x: 0, y: -20 },
  ],
];

test('TASK-447 C: two bodies that meet conflict where their centre lines never cross', () => {
  const { net, paths } = pair(...passing(1.2));
  const [a, b] = paths;
  expect(a!.conflicts).toEqual([b!.idx]);
  // The zone is where the centre lines come within a body's width, not a lane's.
  const [from, to] = a!.conflictZones[0]!;
  expect(from).toBeGreaterThan(5);
  expect(to).toBeLessThan(25);
  expect(BODY_M).toBe(1.8);
  // One green may serve both; the grant rule orders them at the zone.
  expect(sharesGreen(net, a!, b!.idx)).toBe(true);
});

test('TASK-447 C: bodies a body width apart do not conflict', () => {
  const [a] = pair(...passing(2)).paths;
  expect(a!.conflicts).toEqual([]);
});

test('TASK-447 C: lanes side by side are left to their paths', () => {
  const [a] = pair(...passing(1.2), true).paths;
  expect(a!.conflicts).toEqual([]);
});

test('TASK-447 C: crossing centre lines still part greens', () => {
  const { net, paths } = pair(
    [
      { x: 0, y: 0 },
      { x: 30, y: 0 },
    ],
    [
      { x: 15, y: -20 },
      { x: 15, y: 20 },
    ],
  );
  expect(sharesGreen(net, paths[0]!, paths[1]!.idx)).toBe(false);
});
