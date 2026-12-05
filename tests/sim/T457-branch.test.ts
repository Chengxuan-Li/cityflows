import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compileRail } from '../../src/network/rail';
import { branchTimetable, routeAlong, type TrainTimetable } from '../../src/network/trains';
import type { RailNetwork } from '../../src/schema/rail';
import { createTrains } from '../../src/sim/trains/engine';

function fork(merge: boolean) {
  const { city } = buildCity('Trams', 1);
  const rail: RailNetwork = {
    nodes: {
      'rn:1': { id: 'rn:1', pos: { x: 0, y: 0 }, kind: 'plain', layer: 0 },
      'rn:2': { id: 'rn:2', pos: { x: 500, y: 0 }, kind: 'switch', layer: 0 },
      'rn:3': { id: 'rn:3', pos: { x: 1000, y: -80 }, kind: 'plain', layer: 0 },
      'rn:4': { id: 'rn:4', pos: { x: 1000, y: 80 }, kind: 'plain', layer: 0 },
    },
    tracks: {},
    platforms: {},
  };
  for (const [id, from, to] of [
    ['rt:1', 'rn:1', 'rn:2'],
    ['rt:2', 'rn:2', 'rn:3'],
    ['rt:3', 'rn:2', 'rn:4'],
  ] as const)
    rail.tracks[id] = {
      id,
      from,
      to,
      line: [rail.nodes[from]!.pos, rail.nodes[to]!.pos],
      kind: 'tram',
      layer: 0,
    };
  city.rail = rail;
  const graph = compileRail(city)!;
  const routes = [1, 2].map((track) =>
    routeAlong(
      graph,
      'tram',
      (merge ? [track, 0] : [0, track]).map((track) => ({ track, forward: !merge })),
    ),
  );
  const table: TrainTimetable = {
    routes,
    periodS: 720,
    departures: [],
    unused: [],
    hash: 'fork',
  };
  return { graph, table };
}

test('two branches alternate on the trunk', () => {
  const { graph, table } = fork(false);
  const branched = branchTimetable(table, [{ offsetS: 15, headwayS: 180, slots: [0, 1] }]);
  expect(branched.departures.map(({ route, timeS }) => [route, timeS])).toEqual([
    [0, 15],
    [1, 195],
    [0, 375],
    [1, 555],
  ]);
  const mover = createTrains(graph, branched, { fromS: 0, untilS: 800 });
  mover.runTo(1000);
  expect(mover.runs.map(({ route, enteredS }) => [route, enteredS])).toEqual([
    [0, 15],
    [1, 195],
    [0, 375],
    [1, 555],
    [0, 735],
  ]);
  // Repeating a branch in the slot cycle gives it more than half the runs.
  const unequal = branchTimetable(table, [{ offsetS: 0, headwayS: 120, slots: [0, 1, 0] }]);
  expect(unequal.departures.map(({ route }) => route)).toEqual([0, 1, 0, 0, 1, 0]);
});

test('a late branch train keeps its order at the switch', () => {
  const { graph, table } = fork(true);
  const branched = branchTimetable(table, [{ offsetS: 0, headwayS: 180, slots: [0, 1] }], [0]);
  const mover = createTrains(graph, branched, {
    fromS: 0,
    untilS: 200,
    disruptions: [{ kind: 'closeTrack', track: 1, fromS: 0, toS: 240 }],
  });
  mover.runTo(210);
  expect(mover.runs[0]!.state).toBe('waiting');
  expect(mover.runs[1]!.state).toBe('running');
  const order = new Set<number>();
  while (mover.timeS < 500) {
    mover.step();
    if (mover.owner[0]! >= 0) order.add(mover.owner[0]!);
  }
  expect([...order]).toEqual([0, 1]);
  expect(mover.runs.map(({ state }) => state)).toEqual(['done', 'done']);
});
