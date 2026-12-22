import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { createEditor } from '../../src/editor';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import type { CompiledCity } from '../../src/network';
import type { Command } from '../../src/editor';
import { createEngine } from '../../src/sim/engine';
import { focusArea } from '../../src/sim/focus';
import { DRIVING, FAILED, IN_LOT, QUEUED_DESTINATION } from '../../src/sim/vehicle';
import { limit } from '../timeouts';

// Traffic cells, phase 5 (docs/decisions/2026-12-17-traffic-cells.md, section 15): edits with the
// cells on. On the fixture town cut into cells of 6 lane-km, the focus on its north-west corner:
// an edit keeps every car and trip (no car held twice, none lost), a record whose road the edit
// removes goes back to the lanes and on as the cars there do, and a record whose way the edit
// closes leaves it.

type Engine = ReturnType<typeof createEngine>;

function start() {
  const city = town();
  const editor = createEditor(city);
  const settings = { ...defaultScenario('town', 1), startS: 7 * 3600, endS: 11 * 3600 };
  settings.demand.personsPerResident = 0.3;
  settings.demand.modeChoice = { enabled: false };
  const population = generatePopulation(editor.city, settings.demand);
  const trips = scheduleTrips(editor.city, population, settings, editor.compiled);
  const engine = createEngine();
  engine.load({
    compiled: editor.compiled,
    trips,
    population,
    scenario: { ...settings, simParams: { farField: 'cells', cells: { laneKm: 6 } } },
    farFieldFocus: focusArea({ minX: 0, minY: 0, maxX: 400, maxY: 400 }, 200),
  });
  return { engine, editor, trips };
}

const stepTo = (engine: Engine, untilS: number) => {
  while (engine.timeS + 1e-8 < untilS) engine.step(1);
};

/** Each car held by at most one of the lanes, a queue and a cell, and only while on the road. */
function expectHeldOnce(engine: Engine) {
  const probe = engine.probe();
  const listed = probe.listed();
  for (let id = 0; id < probe.firstBus; id++) {
    const tiered = probe.queueRoad![id] !== -1 || probe.recordCell![id] !== -1;
    const holders =
      listed[id]! + Number(probe.queueRoad![id] !== -1) + Number(probe.recordCell![id] !== -1);
    if (holders > 1) throw new Error(`Car ${id} is held ${holders} times`);
    if (tiered && probe.state[id] !== DRIVING)
      throw new Error(`Car ${id} is in a queue or a cell in state ${probe.state[id]}`);
    if (holders && ![DRIVING, QUEUED_DESTINATION, IN_LOT].includes(probe.state[id] as never))
      throw new Error(`Car ${id} is held but in state ${probe.state[id]}`);
  }
}

const tripSum = (engine: Engine) =>
  Object.values(engine.metrics().trips).reduce((a, b) => a + b, 0);

/** The records on the road (their route step's road) and the roads they have yet to drive. */
function records(engine: Engine, compiled: CompiledCity) {
  const probe = engine.probe();
  const list: { id: number; road: string; ahead: string[] }[] = [];
  for (let id = 0; id < probe.firstBus; id++) {
    if (probe.recordCell![id] === -1) continue;
    const route = probe.route[id]!;
    const step = probe.routeStep[id]!;
    list.push({
      id,
      road: compiled.roads[route.roads[step]!]!.id,
      ahead: route.roads.slice(step).map((r) => compiled.roads[r]!.id),
    });
  }
  return list;
}

/** Applies the first command the editor takes, of those `commands` gives the records in turn. */
function edit(
  engine: Engine,
  editor: ReturnType<typeof createEditor>,
  commands: (record: ReturnType<typeof records>[number]) => Command | null,
) {
  for (const record of records(engine, editor.compiled)) {
    const command = commands(record);
    if (!command) continue;
    const result = editor.apply(command);
    if (result.ok) return { record, compiled: result.compiled };
  }
  throw new Error('No record takes the edit');
}

test(
  'an edit removes the road a record is on: it goes back to the lanes, and every car and trip is kept',
  () => {
    const { engine, editor, trips } = start();
    stepTo(engine, 7.6 * 3600);
    const before = records(engine, editor.compiled);
    expect(before.length).toBeGreaterThan(10);
    // The road records stand on that most records have ahead of them.
    const ahead = (road: string) => before.filter((r) => r.ahead.includes(road)).length;
    const { record, compiled } = edit(engine, editor, ({ road }) =>
      ahead(road) > 1 ? { kind: 'deleteRoad', roadId: road } : null,
    );
    const behind = before.filter((r) => r.id !== record.id && r.ahead.includes(record.road));
    const result = engine.patch(compiled);
    expect(result.version).toBe(compiled.version);
    const counts = engine.cellCounts()!;
    expect(counts.editHandBacks).toBeGreaterThan(1);
    // The car whose road went: on a lane of the edited city (it drove on from where it stood), or
    // stranded as a car on the lanes would be.
    const probe = engine.probe();
    expect(probe.recordCell![record.id]).toBe(-1);
    expect([DRIVING, QUEUED_DESTINATION, FAILED]).toContain(probe.state[record.id]);
    if (probe.state[record.id] !== FAILED) expect(probe.listed()[record.id]).toBe(1);
    // Those with it ahead: on the lanes of their roads, and rerouted there as the cars on them.
    expect(behind.length).toBeGreaterThan(0);
    for (const { id } of behind) {
      expect(probe.recordCell![id]).toBe(-1);
      expect(probe.listed()[id]).toBe(1);
    }
    expect(result.rerouted).toBeGreaterThanOrEqual(behind.length);
    // The records the edit did not touch stay records; none keeps the removed road ahead.
    const after = records(engine, compiled);
    expect(after.length).toBeGreaterThan(0);
    for (const { ahead } of after) expect(ahead).not.toContain(record.road);
    const untouched = before.filter(({ ahead }) => !ahead.includes(record.road));
    expect(after.length).toBeGreaterThanOrEqual(untouched.length - counts.editHandBacks);
    expectHeldOnce(engine);
    expect(tripSum(engine)).toBe(trips.length);
    // On for 20 simulated minutes: still every car held once and every trip counted.
    for (let i = 0; i < 12_000; i++) {
      engine.step(1);
      if (i % 200 === 0) {
        expectHeldOnce(engine);
        expect(tripSum(engine)).toBe(trips.length);
      }
    }
    const { failed } = engine.metrics().trips;
    expect(failed).toBeLessThanOrEqual(engine.metrics().failedByReason.stranded ?? 0);
  },
  limit(180_000),
);

test(
  'an edit closes a road records have ahead: they leave it, and every car and trip is kept',
  () => {
    const { engine, editor, trips } = start();
    stepTo(engine, 7.6 * 3600);
    // A road a record has ahead, not the one it is on.
    const { record, compiled } = edit(engine, editor, ({ road, ahead }) =>
      ahead.length > 2 && ahead[1] !== road
        ? { kind: 'setRoadAccess', roadId: ahead[1]!, access: { all: 'no' } }
        : null,
    );
    const closed = record.ahead[1]!;
    const recordsBefore = engine.cellCounts()!.records;
    engine.patch(compiled);
    expect(engine.probe().recordCell![record.id]).toBe(-1);
    const after = records(engine, compiled);
    for (const { ahead } of after) expect(ahead).not.toContain(closed);
    expect(after.length).toBeLessThan(recordsBefore);
    expectHeldOnce(engine);
    expect(tripSum(engine)).toBe(trips.length);
    // Within a minute every car on the lanes has left the closed road out of its route ahead,
    // but those on it.
    stepTo(engine, engine.timeS + 60);
    const probe = engine.probe();
    const road = compiled.index.road.get(closed)!;
    for (let id = 0; id < probe.firstBus; id++) {
      const route = probe.route[id];
      if (probe.state[id] !== DRIVING || !route) continue;
      const step = probe.routeStep[id]!;
      if (route.roads[step] === road) continue;
      expect(route.roads.slice(step + 1)).not.toContain(road);
    }
    for (let i = 0; i < 6_000; i++) {
      engine.step(1);
      if (i % 200 === 0) {
        expectHeldOnce(engine);
        expect(tripSum(engine)).toBe(trips.length);
      }
    }
  },
  limit(180_000),
);
