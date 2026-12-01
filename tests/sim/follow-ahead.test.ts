import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import type { Vec2 } from '../../src/geo/vec2';
import { vehicleClasses } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { boxesOverlap } from '../../src/sim/ground-vehicles';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { bodyBox, scenario, setup, trips } from './fixtures';

const sizes = vehicleClasses.map((name) => DEFAULT_SIM_PARAMS.vehicleClasses[name]);

/** Cars along `points`, then on to `ends`: the first car stands at the full place `fullM` past the
 * last point, the second goes to the last end. `spawnM`: it starts there on the first road instead. */
function follow(
  points: Vec2[],
  ends: Vec2[],
  fullM: number,
  { branchM = 0, side = 0, spawnM = 0, speedKmh = 50, truck = false, edit = false } = {},
) {
  const { city, node, road, place } = buildCity('Follow', 1);
  const nodes = points.map((p) => node(p.x, p.y));
  const roads = nodes.slice(1).map((to, i) => road(nodes[i]!, to, { speedKmh }));
  const fork = nodes.at(-1)!;
  if (side) road(node(fork.pos.x, 2 * side), fork);
  const branches = ends.map((end, i) => {
    if (i || !branchM) return road(fork, node(end.x, end.y), { speedKmh });
    const along = Math.hypot(end.x - fork.pos.x, end.y - fork.pos.y);
    const middle = node(
      fork.pos.x + ((end.x - fork.pos.x) * branchM) / along,
      fork.pos.y + ((end.y - fork.pos.y) * branchM) / along,
    );
    road(fork, middle, { speedKmh });
    return road(middle, node(end.x, end.y), { speedKmh });
  });
  place('Start', 'residential', points[0]!, [{ road: roads[0]!, direction: 'out' }]);
  place('Full', 'work', ends[0]!, [{ road: branches[0]!, direction: 'in', positionM: fullM }]);
  place('Open', 'work', ends.at(-1)!, [
    { road: branches.at(-1)!, direction: 'in', positionM: 150 },
  ]);
  if (spawnM)
    place('Start 2', 'residential', points[0]!, [
      { road: roads[0]!, direction: 'out', positionM: spawnM },
    ]);
  const [, full, open, second] = Object.values(city.places);
  full!.capacity = 0;
  const engine = createEngine();
  const demand = trips(city, 2, spawnM ? 60 : 6);
  if (truck) demand[0]!.vehicleClass = 'truck';
  demand[1]!.destinationPlaceId = open!.id;
  if (second) demand[1]!.originPlaceId = second.id;
  engine.load({ compiled: setup(city), scenario: scenario(), trips: demand });
  const trails: Vec2[][] = [];
  let overlaps = 0;
  let tail = false; // the first car stands within a length of the start of its lane
  for (let step = 0; step < 1500; step++) {
    if (edit && step === 300) engine.patch(setup({ ...city, version: 1 }));
    engine.step();
    const s = engine.snapshot();
    const boxes = Array.from({ length: s.count }, (_, i) => {
      const trail = (trails[s.id[i]!] ??= []);
      trail.push({ x: s.x[i]!, y: s.y[i]! });
      return bodyBox(trail, s.heading[i]!, sizes[s.vclass[i]!]);
    });
    const first = engine.inspect(1)!;
    tail ||= first.state === 'queued_destination' && first.positionM < 4.5;
    if (s.count === 2 && boxesOverlap(boxes[0]!, boxes[1]!)) overlaps++;
  }
  const { state, speedMps } = engine.inspect(2)!;
  return { overlaps, tail, state, speedMps };
}

const waits = { overlaps: 0, tail: true, state: 'driving', speedMps: 0 };
const straight = (...xs: number[]) => xs.map((x) => ({ x, y: 0 }));

// TASK-460: the first car stands 0.5 m past a 2 m road, its tail over that road and 1.5 m of the one
// before it, at the ends of which both are one way.
test('a car follows a leader past the end of a short lane', () => {
  expect(follow(straight(0, 200, 202), straight(400), 0.5)).toEqual(waits);
});

test('a car follows a leader past the end of two short lanes', () => {
  expect(follow(straight(0, 200, 201, 202), straight(400), 0.5, { speedKmh: 80 })).toEqual(waits);
});

// A truck 12 m long is past the branch's first lane (5 m), its tail in the movement onto that lane.
test.each([50, -50])('a car waits for a tail whose front is past a short branch (%d)', (y) => {
  const run = follow(straight(0, 200), [...straight(400), { x: 400, y }], 3, {
    branchM: 7,
    side: -y,
    truck: true,
  });
  expect(run).toEqual(waits);
});

test.each([false, true])('a car does not appear on a tail past two lanes (edit: %s)', (edit) => {
  const run = follow(straight(0, 200, 202), straight(400), 0.5, { spawnM: 197, edit });
  expect(run).toEqual({ ...waits, state: 'queued_origin' });
});

/** Two lanes: the first car changes lanes for the side street, the second, if it departs at all, goes
 * straight on from a place `secondM` along the lane the first car starts on. */
function changing(secondM: number, secondS?: number) {
  const { city, node, road, place } = buildCity('Change', 1);
  const [from, fork] = [node(0, 0), node(400, 0)];
  const main = road(from, fork, { lanes: 2 });
  const ahead = road(fork, node(600, 0));
  const right = road(fork, node(400, 200));
  place('Start', 'residential', { x: 0, y: 0 }, [{ road: main, direction: 'out' }]);
  place('Right', 'work', { x: 400, y: 200 }, [{ road: right, direction: 'in', positionM: 100 }]);
  place('Ahead', 'work', { x: 600, y: 0 }, [{ road: ahead, direction: 'in', positionM: 100 }]);
  place('Start 2', 'residential', { x: 200, y: 0 }, [
    { road: main, direction: 'out', positionM: secondM },
  ]);
  const [, , open, second] = Object.values(city.places);
  const demand = trips(city, secondS === undefined ? 1 : 2);
  if (secondS !== undefined)
    Object.assign(demand[1]!, {
      originPlaceId: second!.id,
      destinationPlaceId: open!.id,
      departS: secondS,
    });
  const engine = createEngine();
  engine.load({ compiled: setup(city), scenario: scenario(), trips: demand });
  return engine;
}

// TASK-460: a place lets the second car out where the first one, changing lanes, still is.
test.each([0, 0.5, 1])(
  'a changing car holds the lane it leaves, %d s into the change',
  (afterS) => {
    const alone = changing(200);
    do alone.step();
    while (!alone.snapshot().lateralM[0]);
    for (let i = 0; i < afterS * 10; i++) alone.step();
    const { positionM, lane } = alone.inspect(1)!;
    const engine = changing(positionM + 1, alone.timeS + 0.1);
    do engine.step();
    while (engine.snapshot().count < 2);
    const s = engine.snapshot();
    expect(s.lane[0]).toBe(lane);
    expect(s.lane[1]).not.toBe(lane);
    expect(s.lateralM[0] === 0 || Math.abs(s.x[0]! - s.x[1]!) > 4.5).toBe(true);
  },
);
