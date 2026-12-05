import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compileRail } from '../../src/network/rail';
import {
  railBranchSwitches,
  routeAlong,
  statefulRailTimetable,
  type TrainTimetable,
} from '../../src/network/trains';
import type { RailNetwork } from '../../src/schema/rail';
import { createTrains } from '../../src/sim/trains/engine';

function fork(merge: boolean, mode: 'tram' | 'train' = 'tram', tagged = false) {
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
      kind: mode === 'tram' ? 'tram' : 'rail',
      layer: 0,
      ...(tagged && { preferredDirection: merge ? 'backward' : 'forward' }),
    };
  city.rail = rail;
  const graph = compileRail(city)!;
  const routes = [1, 2].map((track) =>
    routeAlong(
      graph,
      mode,
      (merge ? [track, 0] : [0, track]).map((track) => ({ track, forward: !merge })),
    ),
  );
  const table: TrainTimetable = {
    routes,
    periodS: 720,
    departures: [15, 45, 375, 405].map((timeS, i) => ({
      route: i % 2,
      timeS,
      requestedS: timeS,
    })),
    unused: [],
    hash: 'fork',
  };
  return { city, graph, table };
}

test('two branches alternate on the trunk', () => {
  const { graph, table } = fork(false);
  const branched = statefulRailTimetable(graph, table);
  expect(
    branched.departures
      .toSorted((a, b) => a.timeS - b.timeS)
      .map(({ route, timeS }) => [route, timeS]),
  ).toEqual([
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
});

test('a fork with unequal run counts keeps its published timetable', () => {
  const { graph, table } = fork(false);
  const unequal = { ...table, departures: table.departures.slice(0, 3) };
  expect(statefulRailTimetable(graph, unequal)).toBe(unequal);
});

test('topology, not track, node or route IDs, determines the slots', () => {
  const { graph, table } = fork(false);
  const renamed = {
    ...graph,
    nodes: graph.nodes.map((n) => ({ ...n, id: `rn:${n.idx + 101}` })),
    tracks: graph.tracks.map((t) => ({
      ...t,
      id: `rt:${t.idx + 201}`,
      from: `rn:${t.fromNode + 101}`,
      to: `rn:${t.toNode + 101}`,
    })),
  };
  const result = statefulRailTimetable(renamed, {
    ...table,
    routes: table.routes.map((r, i) => ({ ...r, id: `tram:other-${i}` })),
  });
  expect(result.departures.map((d) => d.timeS)).toEqual([15, 195, 375, 555]);
});

test('an untagged railway turnout is not scheduled using an inferred direction', () => {
  const untagged = fork(false, 'train');
  expect(railBranchSwitches(untagged.graph, untagged.table)).toEqual([]);
  expect(statefulRailTimetable(untagged.graph, untagged.table)).toBe(untagged.table);
  const tagged = fork(false, 'train', true);
  expect(statefulRailTimetable(tagged.graph, tagged.table).departures.map((d) => d.timeS)).toEqual([
    15, 195, 375, 555,
  ]);
});

test('diverging routes can rejoin before they reach different ends', () => {
  const { city, table } = fork(false);
  const rail = city.rail!;
  for (const [id, x, y] of [
    ['rn:5', 1500, 0],
    ['rn:6', 2000, 0],
    ['rn:7', 2500, -80],
    ['rn:8', 2500, 80],
  ] as const)
    rail.nodes[id] = { id, pos: { x, y }, kind: 'plain', layer: 0 };
  for (const [id, from, to] of [
    ['rt:4', 'rn:3', 'rn:5'],
    ['rt:5', 'rn:4', 'rn:5'],
    ['rt:6', 'rn:5', 'rn:6'],
    ['rt:7', 'rn:6', 'rn:7'],
    ['rt:8', 'rn:6', 'rn:8'],
  ] as const)
    rail.tracks[id] = {
      id,
      from,
      to,
      line: [rail.nodes[from]!.pos, rail.nodes[to]!.pos],
      kind: 'tram',
      layer: 0,
    };
  const graph = compileRail(city)!;
  const routes = [
    [0, 1, 3, 5, 6],
    [0, 2, 4, 5, 7],
  ].map((tracks) =>
    routeAlong(
      graph,
      'tram',
      tracks.map((track) => ({ track, forward: true })),
    ),
  );
  const switches = railBranchSwitches(graph, { ...table, routes });
  expect(switches.filter((s) => s.facing)).toHaveLength(2);
  expect(switches.filter((s) => !s.facing).map((s) => graph.nodes[s.node]!.id)).toEqual(['rn:5']);
});

test('a late branch train keeps its order at the switch', () => {
  const { graph, table } = fork(true);
  const branched = statefulRailTimetable(graph, table);
  expect(branched.merges).toEqual([0]);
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
