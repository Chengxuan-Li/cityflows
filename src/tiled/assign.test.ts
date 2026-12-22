import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../demand';
import { defaultScenario } from '../fixtures/scenarios';
import { town } from '../fixtures/town';
import { compile } from '../network';
import { cellLayout, DEFAULT_CELL_PARAMS, GENERIC_G } from '../sim/cells';
import { DEFAULT_SIM_PARAMS } from '../sim/params';
import {
  averageCosts,
  cellTimes,
  createTreeRouter,
  reroutes,
  roadNet,
  roadWeights,
  routeBatch,
  routedTrips,
  transferCalibration,
  tripEnds,
  ZONE_ENTRY_S,
  type RoadNet,
} from './assign';
import { coreInput } from './build';
import { decodeCore, encodeCore } from './core';
import { createCoreRunner } from './core-run';
import { decodeTiled } from './format';

/** Edges by source road (compressed rows). Roads 0..5: 0 -> 1 -> 2 -> 5 and 0 -> 3 -> 4 -> 5,
 * road 4 a zone's; road 6 unreachable. */
function smallNet(): RoadNet {
  const edges: [number, number, number][] = [
    [0, 1, 2],
    [0, 3, 8],
    [1, 2, 2],
    [2, 5, 2],
    [3, 4, 0],
    [4, 5, 0],
  ];
  const edgeStart = new Int32Array(8);
  for (const [a] of edges) edgeStart[a + 1]!++;
  for (let r = 0; r < 7; r++) edgeStart[r + 1]! += edgeStart[r]!;
  return {
    roadCount: 7,
    edgeStart,
    edgeTo: Int32Array.from(edges, ([, b]) => b),
    edgePenaltyS: Float64Array.from(edges, ([, , p]) => p),
    open: Uint8Array.of(1, 1, 1, 1, 1, 1, 1),
    zone: Uint8Array.of(0, 0, 0, 0, 1, 0, 0),
  };
}

test('the tree router takes the least cost, pays a zone entry, and finds none where none is', () => {
  const router = createTreeRouter(smallNet());
  const w = Float64Array.of(10, 30, 30, 5, 5, 10, 10);
  // Upper: 2+30+2+30 = 64 to the end of 2; lower: 8+5+0+5+entry 120. Upper wins to 5.
  const [to5, to6, to0] = router(0, [5, 6, 0], w);
  expect(Array.from(to5!)).toEqual([0, 1, 2, 5]);
  expect(to6).toBeNull();
  expect(Array.from(to0!)).toEqual([0]);
  // Cheaper upper roads cannot beat a free lower path once the entry is gone.
  const net = smallNet();
  net.zone[4] = 0;
  expect(Array.from(createTreeRouter(net)(0, [5], w)[0]!)).toEqual([0, 3, 4, 5]);
  expect(ZONE_ENTRY_S).toBeGreaterThan(0);
  // Into the zone's own road it goes, paying the entry.
  expect(Array.from(router(0, [4], w)[0]!)).toEqual([0, 3, 4]);
});

test('a batch routes each origin once and keeps the trips in order', () => {
  const router = createTreeRouter(smallNet());
  const w = Float64Array.of(10, 30, 30, 5, 5, 10, 10);
  const { offsets, roads } = routeBatch(router, Int32Array.of(0, 0, 3), Int32Array.of(5, 6, 5), w);
  expect(Array.from(offsets)).toEqual([0, 4, 4, 7]);
  expect(Array.from(roads)).toEqual([0, 1, 2, 5, 3, 4, 5]);
});

test('reroutes picks about its share, the same each time', () => {
  let n = 0;
  for (let k = 0; k < 10000; k++) if (reroutes(k, 2, 1 / 3)) n++;
  expect(Math.abs(n - 3333)).toBeLessThan(150);
  expect(reroutes(17, 1, 0.5)).toBe(reroutes(17, 1, 0.5));
});

test('the town: offline routes follow the graph, end to end, and the core runner drives them', () => {
  const city = town();
  const result = compile(city);
  if (!result.ok) throw new Error('town does not compile');
  const compiled = result.compiled;
  const scenario = defaultScenario('town');
  const persons = generatePopulation(city, scenario.demand);
  const trips = scheduleTrips(city, persons, scenario, compiled).filter(
    (t) => t.departS < 10 * 3600,
  );
  const net = roadNet(compiled);
  const ends = tripEnds(compiled, net, trips);
  expect(ends.trip.length).toBeGreaterThan(50);
  const layout = cellLayout(compiled, { ...DEFAULT_CELL_PARAMS, laneKm: 2 });
  const freeFlowS = Float64Array.from(compiled.roads, (r) => r.lengthM / r.speedLimitMps);
  const factor = new Float64Array(layout.cellCount).fill(GENERIC_G.g0);
  const weightS = roadWeights(freeFlowS, layout.cellOfRoad, layout.byAirside, factor);
  const order = Array.from(ends.trip, (_, k) => k).sort(
    (a, b) => ends.origin[a]! - ends.origin[b]! || a - b,
  );
  const { offsets, roads } = routeBatch(
    createTreeRouter(net),
    Int32Array.from(order, (k) => ends.origin[k]!),
    Int32Array.from(order, (k) => ends.destination[k]!),
    weightS,
  );
  const routes: (Int32Array | null)[] = new Array(ends.trip.length).fill(null);
  order.forEach((k, i) => (routes[k] = roads.slice(offsets[i]!, offsets[i + 1]!)));
  const edges = new Set<string>();
  for (let r = 0; r < net.roadCount; r++)
    for (let e = net.edgeStart[r]!; e < net.edgeStart[r + 1]!; e++)
      edges.add(`${r}>${net.edgeTo[e]}`);
  routes.forEach((route, k) => {
    expect(route![0]).toBe(ends.origin[k]);
    expect(route!.at(-1)).toBe(ends.destination[k]);
    for (let i = 1; i < route!.length; i++)
      expect(edges.has(`${route![i - 1]}>${route![i]}`)).toBe(true);
  });
  const captured = routedTrips(trips, ends, routes, 7 * 3600);
  const cellParams = { ...DEFAULT_CELL_PARAMS, laneKm: 2, allCoarse: true };
  const input = coreInput(
    compiled,
    layout,
    cellParams,
    undefined,
    {
      startS: 7 * 3600,
      endS: 12 * 3600,
      dtS: DEFAULT_SIM_PARAMS.dtS,
      respawnS: DEFAULT_SIM_PARAMS.gridlock.respawnS,
      source: { place: 'town' },
    },
    captured,
  );
  const times = cellTimes(layout.cellCount, compiled.roads.length);
  const runner = createCoreRunner(decodeCore(decodeTiled(encodeCore(input))), times.observer);
  runner.warmUp(12 * 3600);
  expect(runner.metrics().done).toBe(captured.length);
  // The cells' measured times and the exits' waits average into the costs, half way in pass 1.
  const delayS = new Float64Array(compiled.roads.length).fill(10);
  const next = averageCosts(factor, delayS, times, 1, 0);
  const measured = times.freeS.findIndex((s) => s > 0);
  expect(measured).toBeGreaterThanOrEqual(0);
  expect(next.factor[measured]).toBeCloseTo(
    (factor[measured]! + times.actualS[measured]! / times.freeS[measured]!) / 2,
    9,
  );
  const exit = times.exitCount.findIndex((n) => n > 0);
  expect(next.delayS[exit]).toBeCloseTo(
    (10 + times.exitWaitS[exit]! / times.exitCount[exit]!) / 2,
    9,
  );
  const unused = times.exitCount.findIndex((n) => n === 0);
  expect(next.delayS[unused]).toBe(5);
  const weights = roadWeights(
    freeFlowS,
    layout.cellOfRoad,
    layout.byAirside,
    next.factor,
    next.delayS,
  );
  expect(weights[unused]).toBeCloseTo(
    (layout.cellOfRoad[unused]! >= 0 && !layout.byAirside[unused]
      ? freeFlowS[unused]! * next.factor[layout.cellOfRoad[unused]!]!
      : freeFlowS[unused]!) + 5,
    9,
  );
});

test('a calibration transfers by storage share and by road kind', () => {
  // Two source cells of 750 and 1500 lane metres (storage 100 and 200), fitted alike by share.
  const source = {
    laneM: Float64Array.of(750, 1500),
    roadClass: Uint8Array.of(2, 2, 5),
    roadLanes: Uint8Array.of(1, 2, 1),
    roadSignal: Uint8Array.of(1, 1, 0),
  };
  const calibration = {
    laneKm: 25,
    cells: 2,
    roads: 3,
    generic: { g0: 1.1, a: 10, b: 2 },
    g: {
      '0': [
        [10, 20],
        [1.2, 1.5],
      ] as [number[], number[]],
      '1': [
        [20, 40],
        [1.2, 1.5],
      ] as [number[], number[]],
    },
    discharge: {
      generic: [900, 1700] as [number, number],
      roads: [0, 1, 2],
      vph: [800, 1800, 1500],
    },
  };
  const target = {
    laneM: Float64Array.of(3000),
    roadClass: Uint8Array.of(2, 5, 0),
    roadLanes: Uint8Array.of(3, 2, 2),
    roadSignal: Uint8Array.of(1, 0, 0),
  };
  const moved = transferCalibration(calibration, source, target, 25, 2);
  const [n, g] = moved.g['0']!;
  // Shares 0.1 and 0.2 of storage 400; then the generic curve past them, never below.
  expect(n.slice(0, 2)).toEqual([40, 80]);
  expect(g.slice(0, 2)).toEqual([1.2, 1.5]);
  expect(n[2]).toBeCloseTo(120, 9);
  expect(g[2]).toBeCloseTo(Math.max(1.5, 1.1 * (1 + 10 * 0.3 ** 2)), 9);
  for (let k = 1; k < g.length; k++) expect(g[k]).toBeGreaterThanOrEqual(g[k - 1]!);
  // Discharge a lane by class and signal: primary with one, the median of 800 and 900 (the
  // lower), times 3 lanes; residential without, 1500, times 2; motorway, which no source road
  // has: the generic rate without a signal, times 2.
  expect(moved.discharge!.vph).toEqual([2400, 3000, 3400]);
  expect([moved.cells, moved.roads]).toEqual([1, 3]);
});
