import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { cumulativeLengths, segmentDistance } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile } from '../../src/network';
import { BODY_M, populateConflicts } from '../../src/network/conflicts';
import { PART_M, partPaths } from '../../src/network/movements';
import { sharesGreen } from '../../src/network/signals';

/** Two through movements at a four-arm node, given new centre lines; `oneRoad` makes their
 * lanes lanes of one road, side by side, heading east. */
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
  if (oneRoad) {
    // The second lane runs beside the first (which heads east) up to its path's start.
    const lane = net.lanes[paths[1]!.fromLane]!;
    const end = paths[1]!.polyline[0]!;
    lane.road = net.lanes[paths[0]!.fromLane]!.road;
    lane.polyline = [{ x: end.x - 10, y: end.y }, end];
  }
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

// TASK-502: two lanes of one road, side by side 3.5 m apart where they end; `b` swings to `gap` of `a`
// over its middle and either comes back (`back`) or stays there to its end (a fold).
const beside = (gap: number, back: boolean): [Vec2[], Vec2[]] => [
  [
    { x: 0, y: 0 },
    { x: 30, y: 0 },
  ],
  [
    { x: 0, y: -3.5 },
    { x: 12, y: -gap },
    { x: 18, y: -gap },
    { x: 30, y: back ? -3.5 : -gap },
  ],
];

const gapOf = (a: Vec2[], b: Vec2[]) =>
  Math.min(...a.map((p) => Math.min(...b.slice(1).map((q, i) => segmentDistance(p, b[i]!, q)))));

test('TASK-502: paths of lanes side by side part to a body and a margin, their ends kept', () => {
  const { net, paths } = pair(...beside(1.2, true), true);
  const [a, b] = paths;
  const ends = paths.map((p) => [p!.polyline[0], p!.polyline.at(-1)]);
  const before = paths.map((p) => p!.polyline);
  const junction = net.nodes[a!.node]!;
  const rank = Math.max(a!.priority, b!.priority);
  // On the outline the two paths pave, each outer edge is the outline's: no room, no parting.
  partPaths(junction, net.movements, net.lanes);
  expect(paths.map((p) => p!.polyline)).toEqual(before);
  // Paved wider (a junction whose other movements pave beside them), they part.
  const paved = [
    { x: -1, y: -8 },
    { x: 31, y: -8 },
    { x: 31, y: 5 },
    { x: -1, y: 5 },
    { x: -1, y: -8 },
  ];
  partPaths(junction, net.movements, net.lanes, paved);
  // Both move, each by half, and their lane ends stay where they were.
  expect(paths.map((p) => [p!.polyline[0], p!.polyline.at(-1)])).toEqual(ends);
  expect(gapOf(a!.polyline, b!.polyline)).toBeGreaterThan(PART_M - 0.1);
  expect(Math.max(...a!.polyline.map((p) => Math.abs(p.y)))).toBeGreaterThan(0.3);
  // Bodies clear: no pair, and neither yields.
  for (const p of paths) Object.assign(p!, { conflicts: [], conflictZones: [], priority: rank });
  populateConflicts(junction, net.movements, net.lanes);
  expect(a!.conflicts).toEqual([]);
  expect(a!.priority).toBe(b!.priority);
});

test('TASK-502: lanes of one road that fold into each other pair, and the folding one yields', () => {
  const { net, paths } = pair(...beside(1.2, false), true);
  const [a, b] = paths;
  const before = b!.polyline;
  const rank = Math.max(a!.priority, b!.priority);
  // The fold leaves no room to part: the paths keep their shape.
  partPaths(net.nodes[a!.node]!, net.movements, net.lanes);
  expect(b!.polyline).toBe(before);
  for (const p of paths) Object.assign(p!, { conflicts: [], conflictZones: [], priority: rank });
  populateConflicts(net.nodes[a!.node]!, net.movements, net.lanes);
  expect(a!.conflicts).toEqual([b!.idx]);
  // The zone is where the bodies meet, from the fold to the end.
  const [from, to] = b!.conflictZones[0]!;
  expect(from).toBeGreaterThan(5);
  expect(to).toBeGreaterThan(b!.lengthM - 1);
  // `a` keeps its line and has priority; `b` folds across into it and yields half a rank.
  expect(a!.priority).toBe(rank);
  expect(b!.priority).toBe(rank - 0.5);
  // One green serves both; the grant rule orders them at the zone.
  expect(sharesGreen(net, a!, b!.idx)).toBe(true);
});

test('TASK-502: two of one road that keep a body but not its margin apart fold too', () => {
  // 1.9 m apart to their ends: clear of a body on the centre lines, not of a car turning beside.
  const { net, paths } = pair(...beside(1.9, false), true);
  const [a, b] = paths;
  partPaths(net.nodes[a!.node]!, net.movements, net.lanes);
  expect(gapOf(a!.polyline, b!.polyline)).toBeLessThan(PART_M - 0.1);
  expect(a!.conflicts).toEqual([b!.idx]);
  expect(b!.priority).toBe(a!.priority - 0.5);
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
