import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import type { TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { scenario, setup } from './fixtures';

// TASK-500 (TASK-496's P1): a car may pass its line only if its exit has room for its whole body,
// counting the room already promised to cars granted ahead of it. A three-arm node whose
// approaches have their line 10 m before the lane's end (as TASK-471 moves lines back) feeds a
// short exit that a signal fills each red. On main a car granted behind a car granted ahead of
// it on its own lane (a platoon), or behind a merge partner on the other approach, found the room
// taken once past its line and stood at the lane's end, in the crossing.
function scene(offsetS: number, merge: boolean) {
  const { city, node, road, place } = buildCity('Stop at the line', 1);
  const centre = node(0, 0),
    light = node(EXIT_M, 0);
  const west = road(node(-300, 0), centre),
    other = road(node(-250, merge ? 160 : -400), centre),
    exit = road(centre, light),
    out = road(light, node(400, 0));
  road(node(0, 150), centre);
  const side = road(node(EXIT_M, 100), light);
  // No crossing at the exit's start: its reserved room is checked at the lane's end against a
  // shorter horizon than at the grant (TASK-500's separate finding), which this test leaves out.
  exit.crossings = { start: false };
  light.control = 'signal';
  light.signal = {
    offsetS,
    amberS: 3,
    allRedS: 1,
    phases: [
      { durationS: 30, groups: [{ from: exit.id, to: out.id }] },
      { durationS: 30, groups: [{ from: side.id, to: out.id }] },
    ],
  };
  const origins = merge ? [west, other] : [west];
  origins.forEach((road, i) =>
    place(`O${i}`, 'gateway', road.centerline[0]!, [{ road, direction: 'out', positionM: 10 }]),
  );
  place('East', 'work', { x: 400, y: 0 }, [{ road: out, direction: 'in', positionM: 250 }]);
  const places = Object.values(city.places);
  const east = places.at(-1)!;
  const trips: TripRequest[] = Array.from({ length: N }, (_, i) => ({
    id: `trip:${i}`,
    personId: null,
    originPlaceId: places[i % origins.length]!.id,
    destinationPlaceId: east.id,
    departS: 100 + GAP_S * i,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [],
  }));
  const compiled = setup(city);
  const lanes = origins.map((road) => compiled.lanes[compiled.index.lane.get(`${road.id}#0`)!]!);
  for (const lane of lanes) {
    lane.stopM = lane.lengthM - 10;
    lane.stopMoved = true;
  }
  return { compiled, trips, lanes };
}
const EXIT_M = 37,
  GAP_S = 2,
  N = 6;

function run(offsetS: number, merge: boolean) {
  const { compiled, trips, lanes } = scene(offsetS, merge);
  const engine = createEngine();
  engine.load({ compiled, trips, scenario: scenario(), params: { maxReplans: 0 } });
  const past = new Map<number, number>();
  let atLine = 0;
  for (let i = 0; i < 2000; i++) {
    engine.step();
    for (let id = 1; id <= trips.length; id++) {
      const car = engine.inspect(id);
      const lane = lanes.find((l) => l.idx === car?.lane);
      if (!car || !lane || car.speedMps > 0) continue;
      if (car.positionM > lane.stopM + 0.1)
        past.set(id, Math.max(past.get(id) ?? 0, car.positionM - lane.stopM));
      else if (car.positionM > lane.stopM - 2.5) atLine++;
    }
  }
  const done = trips.filter((_, i) => engine.inspect(i + 1)?.state === 'completed').length;
  return { past: [...past].map(([id, m]) => `car ${id} ${m.toFixed(1)} m`), atLine, done };
}

test.each([
  ['a platoon', false],
  ['merge partners', true],
] as const)('%s: a car whose exit fills stands at its line, not past it', (_, merge) => {
  let waited = 0;
  for (let offsetS = 0; offsetS < 68; offsetS += 2) {
    const { past, atLine, done } = run(offsetS, merge);
    expect({ offsetS, past, done }).toEqual({ offsetS, past: [], done: N });
    waited += atLine;
  }
  // The exit fills on some cycles, and cars then wait at their line.
  expect(waited).toBeGreaterThan(1000);
});
