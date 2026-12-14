import { expect, test } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import type { CompiledCity } from '../../src/network';
import { cellKey, type DetailArea } from '../../src/network/detail';
import {
  AIRSIDE_MARGIN_M,
  createFarField,
  DISCHARGE_VPS,
  dischargeClass,
  farRoads,
} from '../../src/sim/far-field';
import { createEngine } from '../../src/sim/engine';
import { scenario, setup, trips } from './fixtures';

// TASK-523 (sim speed): the far field as point queues (`farField: 'meso'`) on the 5 x 5 grid,
// 480 m square: the homes at (0, 0), the offices at (480, 480).

/** The grid with its walk detail on `cells` of 100 m (none: everything is far). */
function city(cells: [number, number][]): CompiledCity {
  const compiled = setup(grid5x5());
  const detail: DetailArea = { cellM: 100, cells: cells.map(([x, y]) => cellKey(x, y)) };
  return { ...compiled, detail };
}

function run(compiled: CompiledCity, farField: 'micro' | 'meso', count: number, spacingS: number) {
  const engine = createEngine();
  const base = scenario();
  engine.load({
    compiled,
    scenario: { ...base, simParams: { ...base.simParams, farField } },
    trips: trips(grid5x5(), count, spacingS),
  });
  return engine;
}

test('the far field is every road away from the detail and its neighbours', () => {
  const all = city([]);
  expect(
    [...farRoads(all)].every((far, road) => far === Number(all.roads[road]!.group === undefined)),
  ).toBe(true);
  const corner = city([[0, 0]]);
  const far = farRoads(corner);
  expect(far.some((f) => f === 1)).toBe(true);
  expect(far.some((f) => f === 0)).toBe(true);
  // A road with a lane in the corner cell is near.
  for (const lane of corner.lanes)
    if (lane.polyline.some((p) => p.x >= 0 && p.y >= 0 && p.x < 100 && p.y < 100))
      expect(far[lane.road]).toBe(0);
  // Without a walk detail nothing is far, whatever the switch says.
  expect([...farRoads({ ...corner, detail: undefined })].every((f) => f === 0)).toBe(true);
});

test('a road a junction group path crosses before its exit is never far', () => {
  // A car holds a group's path until the path's exit lane (on the region a car queued on a road
  // between two of a path's movements, still holding the path, and entered the next group).
  const all = city([]);
  const before = farRoads(all);
  const road = (m: (typeof all.movements)[number]) => all.lanes[m.toLane]!.road;
  const a = all.movements.find((m) => before[road(m)] === 1)!;
  const b = all.movements.find((m) => m.fromLane === a.toLane)!;
  const grouped = {
    ...all,
    groups: [{ chains: [{ movements: [a.idx, b.idx] }] }],
  } as unknown as CompiledCity;
  const far = farRoads(grouped);
  expect(far[road(a)]).toBe(0);
  // The path's exit road keeps its own answer: the car lets go of the path on entering it.
  expect(far[road(b)]).toBe(before[road(b)]);
});

test("the airport's airside stays microscopic while flights are active", () => {
  // An airside node in the middle of the grid: the roads within 300 m of it stay near, though
  // no cell has detail.
  const base = city([]);
  const pos = { x: 240, y: 240 };
  const compiled = {
    ...base,
    airside: { nodes: [{ idx: 0, id: 'n', pos, edges: [], runways: [] }] },
  } as unknown as CompiledCity;
  const far = farRoads(compiled);
  for (const lane of compiled.lanes) {
    const by = lane.polyline.some(
      (p) => Math.abs(p.x - pos.x) <= AIRSIDE_MARGIN_M && Math.abs(p.y - pos.y) <= AIRSIDE_MARGIN_M,
    );
    if (by) expect(far[lane.road]).toBe(0);
  }
  expect([...farRoads(base)].some((f, road) => f === 1 && far[road] === 0)).toBe(true);
});

test('a fixed far-field focus stands in for the walk detail', () => {
  // A headless run keeps the opening detail as its focus wherever the view has moved the walk
  // detail: the same run as one whose walk detail is that focus.
  const base = scenario();
  const focus: DetailArea = { cellM: 100, cells: [cellKey(4, 4)] };
  const moved = createEngine();
  moved.load({
    compiled: city([[0, 0]]),
    scenario: { ...base, simParams: { ...base.simParams, farField: 'meso' } },
    trips: trips(grid5x5(), 200, 1),
    farFieldFocus: focus,
  });
  const fixed = run(city([[4, 4]]), 'meso', 200, 1);
  const free = run(city([[0, 0]]), 'meso', 200, 1);
  for (const engine of [moved, fixed, free]) engine.step(2000);
  expect(moved.stateHash()).toBe(fixed.stateHash());
  expect(free.stateHash()).not.toBe(fixed.stateHash());
});

test('micro is the default and a place without a walk detail stays micro with meso set', () => {
  const plain = setup(grid5x5());
  const hashes = [run(plain, 'micro', 60, 2), run(plain, 'meso', 60, 2)].map((engine) => {
    engine.step(3000);
    return engine.stateHash();
  });
  expect(hashes[1]).toBe(hashes[0]);
});

test('queued cars finish their trips, every vehicle id accounted for', () => {
  const engine = run(city([]), 'meso', 300, 1);
  const micro = run(city([]), 'micro', 300, 1);
  for (let i = 0; i < 720; i++) {
    engine.step(100);
    micro.step(100);
    expect(Object.values(engine.metrics().trips).reduce((a, b) => a + b)).toBe(300);
    // Queued cars drive otherwise than in the lanes.
    if (i === 30) expect(engine.stateHash()).not.toBe(micro.stateHash());
  }
  const [meso, full] = [engine, micro].map((e) => e.metrics().trips);
  expect(meso!.pending + meso!.driving + meso!.queuedDestination).toBe(0);
  expect(meso!.completed).toBeGreaterThanOrEqual(full!.completed * 0.95);
});

test('a car changes between lanes and queue where it is drawn, within a metre', () => {
  // Lanes at the homes, queues in the middle, lanes again at the offices.
  const compiled = city([
    [0, 0],
    [4, 4],
  ]);
  const far = farRoads(compiled);
  const engine = run(compiled, 'meso', 80, 3);
  const last = new Map<number, { x: number; y: number; lane: number; speed: number }>();
  let handovers = 0;
  for (let i = 0; i < 4000; i++) {
    engine.step(1);
    const s = engine.snapshot();
    for (let k = 0; k < s.count; k++) {
      const h = s.heading[k]!;
      const at = {
        x: s.x[k]! - Math.sin(h) * s.lateralM[k]!,
        y: s.y[k]! + Math.cos(h) * s.lateralM[k]!,
        lane: s.lane[k]!,
        speed: s.speed[k]!,
      };
      const before = last.get(s.id[k]!);
      last.set(s.id[k]!, at);
      if (!before) continue;
      const road = (lane: number) => (lane >= 0 ? compiled.lanes[lane]!.road : -1);
      const [a, b] = [road(before.lane), road(at.lane)];
      // A hop from one far road's queue to the next is not drawn across the junction.
      if (a !== -1 && b !== -1 && a !== b && far[a] && far[b]) continue;
      if ((a !== -1 && far[a]) !== (b !== -1 && far[b])) handovers++;
      const moved = Math.hypot(at.x - before.x, at.y - before.y);
      expect(moved).toBeLessThanOrEqual(Math.max(before.speed, at.speed) * 0.1 + 1);
    }
  }
  expect(handovers).toBeGreaterThan(0);
});

for (const [name, cells] of [
  // Lanes at the offices: a jam there backs up into the queues.
  ['queues into jammed lanes', [[4, 4]]],
  // Lanes at the homes: full queues back up into the lanes.
  ['lanes into full queues', [[0, 0]]],
] as const)
  test(`heavy demand drains without a deadlock: ${name}`, () => {
    const engine = run(city(cells.map(([x, y]) => [x, y] as [number, number])), 'meso', 400, 0.5);
    engine.step(72000);
    const counts = engine.metrics().trips;
    expect(counts.pending + counts.driving + counts.queuedDestination + counts.queuedOrigin).toBe(
      0,
    );
    expect(counts.completed).toBeGreaterThan(300);
  });

test("a road's own measured flow raises its exit's discharge above its class rate", () => {
  const compiled = city([]);
  const movement = compiled.movements.find((m) => compiled.nodes[m.node]!.control !== 'signal')!;
  const road = compiled.roads[compiled.lanes[movement.fromLane]!.road]!;
  const plain = createFarField(compiled, 1, compiled.detail);
  const kind = dischargeClass(compiled, movement.idx);
  const fast = createFarField(compiled, 1, compiled.detail, { [road.id]: 2 * DISCHARGE_VPS[kind] });
  expect(fast.dischargeS(movement.idx)).toBeCloseTo(plain.dischargeS(movement.idx) / 2, 9);
  // Below the class rate it changes nothing.
  const slow = createFarField(compiled, 1, compiled.detail, { [road.id]: DISCHARGE_VPS[kind] / 2 });
  expect(slow.dischargeS(movement.idx)).toBe(plain.dischargeS(movement.idx));
});
