import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { cellLayout, DEFAULT_CELL_PARAMS } from '../../src/sim/cells';
import { createEngine } from '../../src/sim/engine';
import {
  buildCellDetail,
  buildMapTiles,
  captureTrips,
  cellMembers,
  coreInput,
  runSignals,
} from '../../src/tiled/build';
import { signalStateAt } from '../../src/network/signals';
import { decodeCore, encodeCore } from '../../src/tiled/core';
import {
  cellDetail,
  movementRed,
  placePuppets,
  PUPPET_LENGTH_M,
  puppetLane,
} from '../../src/tiled/detail';
import { createCoreRunner } from '../../src/tiled/core-run';
import { decodeTiled, encodeTiled, gunzip, gzip, readTiled } from '../../src/tiled/format';
import { limit } from '../timeouts';
import { setup } from '../sim/fixtures';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md): the format, and the core runner on the
// town, its core built as bench/tiles-build.ts builds the region's (the demo camera's run, all
// coarse, its routes taken as the trips depart).

const START_S = 7 * 3600;
const END_S = 11 * 3600;

const built = (() => {
  let cached: ReturnType<typeof build> | undefined;
  return () => (cached ??= build());
})();

function build() {
  const city = town();
  const compiled = setup(city);
  const settings = { ...defaultScenario('town', 1), startS: START_S, endS: END_S };
  settings.demand.personsPerResident = 0.3;
  settings.demand.modeChoice = { enabled: false };
  const population = generatePopulation(city, settings.demand);
  const trips = scheduleTrips(city, population, settings, compiled);
  const cells = { laneKm: 6, allCoarse: true };
  const engine = createEngine();
  engine.load({
    compiled,
    trips,
    population,
    scenario: { ...settings, simParams: { farField: 'cells', cells } },
  });
  const captured = captureTrips(engine, compiled, trips, 9 * 3600);
  const cellParams = { ...DEFAULT_CELL_PARAMS, ...cells };
  const layout = cellLayout(compiled, cellParams);
  const input = coreInput(
    compiled,
    layout,
    cellParams,
    undefined,
    {
      startS: START_S,
      endS: END_S,
      dtS: DEFAULT_SIM_PARAMS.dtS,
      respawnS: DEFAULT_SIM_PARAMS.gridlock.respawnS,
      source: { place: 'town' },
    },
    captured,
  );
  const timed = runSignals(compiled, engine.signalTiming());
  const map = buildMapTiles(compiled, layout.cellOfRoad, 200);
  const cellTiles = Array.from({ length: layout.cellCount }, (_, c) =>
    buildCellDetail(compiled, layout, c, timed),
  );
  return { compiled, layout, timed, captured, core: encodeCore(input), map, cellTiles };
}

const runner = () => createCoreRunner(decodeCore(decodeTiled(built().core)));

test('a file round-trips through gzip: every array and the header as written', async () => {
  const arrays = {
    a: Int8Array.from([-128, 0, 127]),
    b: Uint8Array.from([0, 255, 7]),
    c: Int16Array.from([-32768, 32767]),
    d: Uint16Array.from([65535]),
    e: Int32Array.from([-(2 ** 31), 2 ** 31 - 1, 5]),
    f: Uint32Array.from([2 ** 32 - 1]),
    g: Float32Array.from([0.1, -3.5e7]),
    h: Float64Array.from([Math.PI, -0, Infinity, NaN]),
    empty: new Float64Array(0),
  };
  const bytes = encodeTiled('test', { note: 'x', n: [1, 2] }, arrays);
  const read = await readTiled(await gzip(bytes));
  expect(read.kind).toBe('test');
  expect(read.meta).toEqual({ note: 'x', n: [1, 2] });
  expect(Object.keys(read.arrays)).toEqual(Object.keys(arrays));
  for (const [name, array] of Object.entries(arrays)) {
    expect(read.arrays[name]!.constructor).toBe(array.constructor);
    expect(Array.from(read.arrays[name]!)).toEqual(Array.from(array));
  }
  // A buffer that does not start at a multiple of 8 reads the same.
  const shifted = new Uint8Array(bytes.length + 3);
  shifted.set(bytes, 3);
  expect(Array.from(decodeTiled(shifted.subarray(3)).arrays.h!)).toEqual(Array.from(arrays.h));
  expect(await gunzip(await gzip(bytes))).toEqual(bytes);
});

test(
  "a cell's detail from the cells' members listed once is the one it filters itself",
  () => {
    const { compiled, layout, timed, cellTiles } = built();
    const members = cellMembers(compiled, layout);
    expect(members.lanes.flat().length).toBeGreaterThan(0);
    cellTiles.forEach((tile, c) =>
      expect(buildCellDetail(compiled, layout, c, timed, undefined, members)).toEqual(tile),
    );
  },
  limit(240_000),
);

test(
  "the town's core keeps every trip's route and times",
  () => {
    const { captured, compiled, layout } = built();
    expect(captured.length).toBeGreaterThan(100);
    const core = decodeCore(decodeTiled(built().core));
    expect(core.trips.count).toBe(captured.length);
    captured.forEach((trip, i) => {
      const roads = core.trips.roads.subarray(core.trips.offsets[i], core.trips.offsets[i + 1]);
      expect(Array.from(roads)).toEqual(Array.from(trip.roads));
      expect(core.trips.source[i]).toBe(trip.source);
      expect(Math.abs(core.trips.startS[i]! - trip.startS)).toBeLessThan(0.051);
      expect(Math.abs(core.trips.startFrac[i]! - trip.startFrac)).toBeLessThan(0.002);
    });
    expect(core.roadFreeFlowS.length).toBe(compiled.roads.length);
    expect(Array.from(core.roadCell)).toEqual(Array.from(layout.cellOfRoad));
    expect(Array.from(core.cellLaneM)).toEqual(Array.from(layout.laneM));
  },
  limit(240_000),
);

test(
  'two runs of the core give the same hash at every check',
  () => {
    const a = runner();
    const b = runner();
    a.warmUp(START_S);
    b.warmUp(START_S);
    for (let k = 0; k < 40; k++) {
      a.step(300);
      b.step(300);
      expect(a.hash()).toBe(b.hash());
    }
  },
  limit(240_000),
);

test(
  "the core runner's traffic does not depend on which tiles load, in what order, or reading it",
  async () => {
    const { map, cellTiles } = built();
    const keys = [...map.tiles.keys()];
    const plain = runner();
    const loading = [runner(), runner()];
    const orders = [
      [...keys.map((k) => map.tiles.get(k)!), ...cellTiles],
      [...cellTiles.slice().reverse(), ...keys.reverse().map((k) => map.tiles.get(k)!)],
    ];
    const zipped = await Promise.all(orders.map((files) => Promise.all(files.map(gzip))));
    for (let k = 0; k < 24; k++) {
      plain.step(150);
      for (const [i, run] of loading.entries()) {
        const file = zipped[i]![k % zipped[i]!.length]!;
        await readTiled(file);
        run.step(75);
        if (i === 1) run.records();
        await readTiled(file);
        run.step(75);
        expect(run.hash()).toBe(plain.hash());
      }
    }
  },
  limit(240_000),
);

test(
  'every trip of the town arrives, none lost on the way',
  () => {
    const run = runner();
    const total = run.metrics().trips;
    let last = 0;
    for (let k = 0; k < 6 * 12 && run.metrics().done < total; k++) {
      run.step(300);
      const m = run.metrics();
      expect(m.departed).toBe(m.onRoad + m.done);
      expect(m.done).toBeGreaterThanOrEqual(last);
      last = m.done;
      const records = run.records();
      expect(records.count).toBe(m.onRoad);
      const inCells = records.cell.reduce((n, c) => n + Number(c >= 0), 0);
      expect(m.recordsPerCell.reduce((n, c) => n + c, 0)).toBe(inCells);
      for (let i = 0; i < records.count; i++) {
        expect(records.along[i]).toBeGreaterThanOrEqual(0);
        expect(records.along[i]).toBeLessThanOrEqual(1);
        expect(Number.isFinite(records.delayS[i])).toBe(true);
      }
    }
    const m = run.metrics();
    expect(m.done).toBe(total);
    expect(m.meanTravelS).toBeGreaterThan(30);
    expect(m.p90TravelS).toBeGreaterThanOrEqual(m.meanTravelS * 0.8);
  },
  limit(240_000),
);

test(
  "the core carries each cell's hull: its nodes' convex hull, holding every node of the cell",
  () => {
    const { compiled, layout } = built();
    const core = decodeCore(decodeTiled(built().core));
    expect(core.hullOffsets.length).toBe(layout.cellCount + 1);
    for (let c = 0; c < layout.cellCount; c++) {
      const ring: { x: number; y: number }[] = [];
      for (let k = core.hullOffsets[c]!; k < core.hullOffsets[c + 1]!; k++)
        ring.push({ x: core.hullXy[2 * k]!, y: core.hullXy[2 * k + 1]! });
      const nodes = compiled.nodes.filter((n) => layout.cellOfNode[n.idx] === c);
      if (nodes.length < 3) continue;
      expect(ring.length).toBeGreaterThanOrEqual(3);
      // Each corner is one of the cell's nodes (to Float32).
      for (const p of ring)
        expect(
          nodes.some((n) => Math.abs(n.pos.x - p.x) < 1e-3 && Math.abs(n.pos.y - p.y) < 1e-3),
        ).toBe(true);
      // Counter-clockwise in x east, y south: every node on the inner side of every edge.
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!,
          b = ring[(i + 1) % ring.length]!;
        for (const { pos } of nodes)
          expect((b.x - a.x) * (pos.y - a.y) - (b.y - a.y) * (pos.x - a.x)).toBeGreaterThanOrEqual(
            -1e-2,
          );
      }
    }
  },
  limit(240_000),
);

test(
  'a puppet stands on a lane of its road whose movement goes onto its next road, and a red light or its exit holds it at the stop line',
  () => {
    const { compiled, layout, cellTiles } = built();
    const details = cellTiles.map((bytes) => cellDetail(decodeTiled(bytes)));
    let checked = 0;
    for (const detail of details)
      for (const [key, moves] of detail.moves) {
        const [road, next] = key.split('>').map(Number) as [number, number];
        for (let id = 0; id < 3; id++) {
          const choice = puppetLane(detail, road, next, id)!;
          const lane = compiled.lanes[detail.lane[choice.lane]!]!;
          const movement = compiled.movements[detail.movement[choice.movement]!]!;
          expect(lane.road).toBe(road);
          expect(movement.fromLane).toBe(lane.idx);
          expect(compiled.lanes[movement.toLane]!.road).toBe(next);
          expect(choice.movement).toBe(moves[id % moves.length]);
          checked++;
        }
        // On its last road, or with no movement onto `next`: a lane of its road.
        const last = puppetLane(detail, road, -1, 5)!;
        expect(compiled.lanes[detail.lane[last.lane]!]!.road).toBe(road);
        expect(last.movement).toBe(-1);
      }
    expect(checked).toBeGreaterThan(50);
    // A signalled movement: red when its signal's program (the package's) does not show it green.
    const signalled = details.find((d) => d.programs.length)!;
    expect(signalled).toBeDefined();
    const slot = signalled.movementSignal.findIndex((s) => s >= 0);
    const movement = compiled.movements[signalled.movement[slot]!]!;
    const signal = compiled.nodes[movement.node]!.signal!;
    let reds = 0;
    for (let t = 0; t < signal.cycleS; t += 0.5) {
      const { phase, state } = signalStateAt(signal, 25_200 + t);
      const green = state === 'green' && signal.phases[phase]!.movements.includes(movement.idx);
      expect(movementRed(signalled, slot, 25_200 + t)).toBe(!green);
      reds += Number(!green);
    }
    expect(reds).toBeGreaterThan(0);
    // Three records on the movement's road: two at its end (one waiting at its exit), packed back
    // from the stop line while red; one further back, free.
    const fromRoad = compiled.lanes[movement.fromLane]!.road;
    const nextRoad = compiled.lanes[movement.toLane]!.road;
    const cell = layout.cellOfRoad[fromRoad]!;
    let redAt = 25_200;
    while (!movementRed(signalled, slot, redAt)) redAt += 0.5;
    const ids = [0, 1, 2].map((k) => {
      const moves = signalled.moves.get(`${fromRoad}>${nextRoad}`)!;
      return moves.indexOf(slot) + k * moves.length;
    });
    const records = {
      count: 3,
      id: Int32Array.from(ids),
      road: Int32Array.from([fromRoad, fromRoad, fromRoad]),
      along: Float32Array.from([0.99, 0.99, 0.02]),
      next: Int32Array.from([nextRoad, nextRoad, nextRoad]),
      cell: Int32Array.from([cell, cell, cell]),
      waiting: Uint8Array.from([0, 1, 0]),
      delayS: Float32Array.from([0, 0, 0]),
    };
    const placed = placePuppets(new Map([[cell, signalled]]), records, redAt);
    expect(placed.count).toBe(3);
    const lane = compiled.lanes[movement.fromLane]!;
    const along = (k: number) => {
      const p = { x: placed.x[k]!, y: placed.y[k]! };
      let best = Infinity,
        at = 0;
      for (let i = 1; i < lane.polyline.length; i++) {
        const a = lane.polyline[i - 1]!,
          b = lane.polyline[i]!;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const t = Math.max(
          0,
          Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (len * len)),
        );
        const d = Math.hypot(a.x + (b.x - a.x) * t - p.x, a.y + (b.y - a.y) * t - p.y);
        if (d < best) [best, at] = [d, lane.cumulative[i - 1]! + t * len];
      }
      return at;
    };
    expect(placed.held[0]! + placed.held[1]!).toBeGreaterThanOrEqual(1);
    const front = Math.max(along(0), along(1));
    const second = Math.min(along(0), along(1));
    expect(front).toBeLessThanOrEqual(lane.stopM + 0.2);
    expect(front - second).toBeGreaterThanOrEqual(PUPPET_LENGTH_M + 2 - 0.2);
    expect(placed.held[2]).toBe(0);
  },
  limit(240_000),
);
