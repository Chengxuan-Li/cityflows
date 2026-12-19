import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import { createEngine } from '../../src/sim/engine';
import { focusArea, type Bounds } from '../../src/sim/focus';
import { DRIVING, IN_LOT, QUEUED_DESTINATION } from '../../src/sim/vehicle';
import { limit } from '../timeouts';
import { setup } from './fixtures';

// Traffic cells, phase 3 (docs/decisions/2026-12-17-traffic-cells.md): the tiers follow the
// focus mid-run. On the fixture town (1.7 km square, 18 places, persons with agendas and parking)
// cut into cells of 6 lane-km: across a change of tier no car, trip, person or parking space is
// gained, lost or duplicated, and a run whose focus moves all the time finishes its trips.

type Engine = ReturnType<typeof createEngine>;

const CELL_M = 200;
const box = (x: number, y: number, size = 400): Bounds => ({
  minX: x,
  minY: y,
  maxX: x + size,
  maxY: y + size,
});

function start(
  dwellS = 60,
  tuning: { cells?: object; rerouteHysteresis?: number; personsPerResident?: number } = {},
) {
  const city = town();
  const compiled = setup(city);
  const settings = { ...defaultScenario('town', 1), startS: 7 * 3600, endS: 11 * 3600 };
  settings.demand.personsPerResident = tuning.personsPerResident ?? 0.3;
  settings.demand.modeChoice = { enabled: false };
  const population = generatePopulation(city, settings.demand);
  const trips = scheduleTrips(city, population, settings, compiled);
  const engine = createEngine();
  engine.load({
    compiled,
    trips,
    population,
    scenario: {
      ...settings,
      simParams: {
        farField: 'cells',
        // The tests of phases 3 and 3b move the tiers with the camera (Track 3: off by default).
        cells: { laneKm: 6, dwellS, followCamera: true, ...tuning.cells },
        ...(tuning.rerouteHysteresis !== undefined && {
          rerouteHysteresis: tuning.rerouteHysteresis,
        }),
      },
    },
    farFieldFocus: focusArea(box(0, 0), CELL_M),
  });
  return { engine, trips, population };
}

/** Where each car is: in a lane or movement list, a queue, a cell's records (how many of them
 * hold it), with its state, route and route's end, and every person's and facility's state. */
function census(engine: Engine, personIds: string[]) {
  const probe = engine.probe();
  const listed = probe.listed();
  const holders = Array.from(
    { length: probe.firstBus },
    (_, id) =>
      listed[id]! + Number(probe.queueRoad![id] !== -1) + Number(probe.recordCell![id] !== -1),
  );
  const metrics = engine.metrics();
  return {
    holders,
    state: Array.from(probe.state.subarray(0, probe.firstBus)),
    route: Array.from({ length: probe.firstBus }, (_, id) => probe.route[id]),
    destination: Array.from(probe.destination.subarray(0, probe.firstBus)),
    trips: metrics.trips,
    parking: {
      occupied: metrics.parking.facilities.map(({ id, occupied }) => [id, occupied]),
      parked: metrics.parking.parked,
      claims: metrics.parking.claims?.active,
    },
    persons: personIds.map((id) => JSON.stringify(engine.inspectPerson(id))),
  };
}

function expectHeldOnce(engine: Engine) {
  const probe = engine.probe();
  const listed = probe.listed();
  for (let id = 0; id < probe.firstBus; id++) {
    const holders =
      listed[id]! + Number(probe.queueRoad![id] !== -1) + Number(probe.recordCell![id] !== -1);
    if (holders > 1) throw new Error(`Car ${id} is held ${holders} times`);
    // In a queue or a cell a car drives; on a lane it may also wait for its destination or be in
    // a lot's aisle.
    const tiered = probe.queueRoad![id] !== -1 || probe.recordCell![id] !== -1;
    if (tiered && probe.state[id] !== DRIVING)
      throw new Error(`Car ${id} is in a queue or a cell in state ${probe.state[id]}`);
    if (holders && ![DRIVING, QUEUED_DESTINATION, IN_LOT].includes(probe.state[id] as never))
      throw new Error(`Car ${id} is held but in state ${probe.state[id]}`);
  }
}

const stepTo = (engine: Engine, untilS: number) => {
  while (engine.timeS + 1e-8 < untilS) engine.step(1);
};

test(
  'a change of tier keeps every car, trip, person and parking space',
  () => {
    const { engine, population } = start(0);
    const persons = population.map(({ id }) => id);
    stepTo(engine, 7.6 * 3600);
    const tiersBefore = engine.cellCounts()!.cellTier;
    // The far corner of the town: its cells turn micro, the old focus's turn queue or cell.
    const before = census(engine, persons);
    expect(engine.cellCounts()!.records).toBeGreaterThan(10);
    engine.setFocus(box(1300, 1300));
    const after = census(engine, persons);
    const counts = engine.cellCounts()!;
    expect(counts.tierChanges).toBe(1);
    expect(counts.cellTier).not.toEqual(tiersBefore);
    expect(counts.handedBack + counts.pendingHandBack).toBeGreaterThan(0);
    // Nothing moves but the cars between tiers: the same states, routes and ends, each car held
    // by one tier before and after (or by none: in a lot, at its origin, parked), the same
    // trips, persons and parking.
    expect(after.state).toEqual(before.state);
    expect(after.route).toEqual(before.route);
    expect(after.destination).toEqual(before.destination);
    expect(after.holders).toEqual(before.holders);
    expect(Math.max(...after.holders)).toBe(1);
    expect(after.trips).toEqual(before.trips);
    expect(after.parking).toEqual(before.parking);
    expect(after.persons).toEqual(before.persons);
    // Back: the records of the corner turn into cars on its roads again, the same way.
    stepTo(engine, 7.7 * 3600);
    const again = census(engine, persons);
    engine.setFocus(box(0, 0));
    const back = census(engine, persons);
    expect(back.state).toEqual(again.state);
    expect(back.holders).toEqual(again.holders);
    expect(back.trips).toEqual(again.trips);
    expect(back.parking).toEqual(again.parking);
    expect(back.persons).toEqual(again.persons);
  },
  limit(120_000),
);

test(
  'a camera moving all the time: every car held once each step, and the trips finish',
  () => {
    const { engine, trips } = start(20);
    let state = 7;
    const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
    let changes = 0;
    for (let i = 0; engine.timeS < 10.5 * 3600; i++) {
      // A new view every 15 simulated seconds; now and then all of the town, or none of it (a
      // warm-up's tiers, `holdCoarse`).
      if (i % 150 === 0) {
        const kind = random();
        if (kind < 0.05) engine.setFocus(null);
        else engine.setFocus(box(random() * 1500, random() * 1500, 200 + random() * 500));
        changes++;
      }
      engine.step(1);
      const counts = engine.metrics().trips;
      expect(Object.values(counts).reduce((a, b) => a + b)).toBe(trips.length);
      if (i % 50 === 0) expectHeldOnce(engine);
      const ids = i % 50 === 0 ? engine.snapshot().id : null;
      if (ids) expect(new Set(ids).size).toBe(ids.length);
    }
    const cells = engine.cellCounts()!;
    expect(changes).toBeGreaterThan(100);
    expect(cells.tierChanges).toBeGreaterThan(50);
    expect(cells.handedBack).toBeGreaterThan(50);
    const { completed, failed } = engine.metrics().trips;
    expect(failed).toBe(0);
    expect(completed).toBeGreaterThan(trips.length * 0.4);
  },
  limit(240_000),
);

test(
  'a focus that leaves keeps its cells finer for the dwell, and a warm-up has none micro',
  () => {
    const { engine } = start(60);
    stepTo(engine, 7.2 * 3600);
    const micro = () => engine.cellCounts()!.tiers[0]!;
    const atA = micro();
    engine.setFocus(box(1300, 1300));
    const both = micro();
    expect(both).toBeGreaterThan(atA);
    // Back and forth within the dwell: the union holds, no tier changes.
    engine.setFocus(box(0, 0));
    engine.setFocus(box(1300, 1300));
    expect(micro()).toBe(both);
    stepTo(engine, engine.timeS + 61);
    expect(micro()).toBeLessThan(both);
    const seen: number[] = [];
    engine.warmUp(7.4 * 3600, () => seen.push(micro()));
    expect(seen.length).toBeGreaterThan(5);
    expect(Math.max(...seen)).toBe(0);
    expect(micro()).toBeGreaterThan(0);
    expectHeldOnce(engine);
  },
  limit(120_000),
);

test(
  "a record rerouted at its exit is handed back from its new route's first road",
  () => {
    // Regression (1d007269): every record due at its exit takes the reroute check with no
    // hysteresis; with demand over three times the other tests', cells that hold few records
    // (a fiftieth of their jam density) and exits at a tenth of their discharge, records wait at
    // their exits and some of them reroute there. One such stands on its new route's first road
    // (route step 0), with no movement that led it on; handing it back once read the movement
    // before step 0 and threw.
    const { engine, population } = start(0, {
      cells: { rerouteShare: 1, exitShare: 0.1, jamShare: 0.02 },
      rerouteHysteresis: 0,
      personsPerResident: 1,
    });
    const persons = population.map(({ id }) => id);
    const rerouted = () => {
      const probe = engine.probe();
      for (let id = 0; id < probe.firstBus; id++)
        if (probe.recordCell![id] !== -1 && probe.routeStep[id] === 0) return id;
      return -1;
    };
    let id = -1;
    while (id === -1 && engine.timeS < 9 * 3600) {
      engine.step(1);
      id = rerouted();
    }
    expect(id).not.toBe(-1);
    expect(engine.cellCounts()!.reroutes).toBeGreaterThan(0);
    // Every cell micro: the record goes back to its road's lanes (or its queue) as the others do.
    const before = census(engine, persons);
    engine.setFocus(null);
    const after = census(engine, persons);
    expect(engine.probe().recordCell![id]).toBe(-1);
    expect(after.state).toEqual(before.state);
    expect(after.route).toEqual(before.route);
    expect(after.destination).toEqual(before.destination);
    expect(after.holders).toEqual(before.holders);
    expect(after.trips).toEqual(before.trips);
    expect(after.parking).toEqual(before.parking);
    expect(after.persons).toEqual(before.persons);
    stepTo(engine, engine.timeS + 300);
    expectHeldOnce(engine);
    expect(engine.metrics().trips.failed).toBe(0);
  },
  limit(120_000),
);

test(
  'a panning camera turns the cells ahead of it micro for the dwell, a jump does not',
  () => {
    const microAfter = (lookahead: number, moves: Bounds[]) => {
      const { engine } = start(60, { cells: { lookahead } });
      stepTo(engine, 7.1 * 3600);
      for (const bounds of moves) engine.setFocus(bounds);
      const micro = engine.cellCounts()!.tiers[0]!;
      // Past the dwell only the camera's own focus is left.
      stepTo(engine, engine.timeS + 61);
      return [micro, engine.cellCounts()!.tiers[0]!] as const;
    };
    const pan = [box(0, 0), box(200, 0)];
    const [withAhead, laterAhead] = microAfter(1, pan);
    const [without, later] = microAfter(0, pan);
    expect(withAhead).toBeGreaterThan(without);
    expect(laterAhead).toBe(later);
    // A move wider than the focus is a jump: nothing ahead.
    const jump = [box(0, 0), box(1300, 1300)];
    expect(microAfter(1, jump)[0]).toBe(microAfter(0, jump)[0]);
  },
  limit(120_000),
);

test(
  'pinned cells stay micro wherever the focus goes',
  () => {
    const coarse = start(60).engine.cellCounts()!.cellTier;
    const pinned = [coarse.indexOf(2), coarse.lastIndexOf(2)];
    const { engine } = start(60, { cells: { pinned, ring: 0 } });
    stepTo(engine, 7.3 * 3600);
    for (const c of pinned) expect(engine.cellCounts()!.cellTier[c]).toBe(0);
    engine.setFocus(box(1300, 1300));
    stepTo(engine, engine.timeS + 61);
    for (const c of pinned) expect(engine.cellCounts()!.cellTier[c]).toBe(0);
    expectHeldOnce(engine);
  },
  limit(120_000),
);

test(
  'the camera never changes traffic: two camera paths, the same run',
  () => {
    // Track 3 of the owner's plan: by default (`followCamera` off) the focus the page sends
    // changes no tier, so 15 simulated minutes give the same state whatever the camera did. This
    // covers the focus at every zoom (the page sends one from any view, capped at 4 km). At street
    // zoom the page would also move the walk detail (a patch, which changes the cars); with cells
    // it holds the detail instead (tests/sim/focus-store.test.ts).
    const pathA = (minute: number) => box(100 * minute, 100 * minute);
    const pathB = (minute: number) => (minute % 2 ? box(1300, 1300) : null);
    const run = (followCamera: boolean, path?: (minute: number) => Bounds | null) => {
      const { engine } = start(60, { cells: { followCamera } });
      const hashes: number[] = [];
      for (let minute = 0; minute < 15; minute++) {
        if (path) engine.setFocus(path(minute));
        stepTo(engine, 7 * 3600 + 60 * (minute + 1));
        hashes.push(engine.stateHash());
      }
      expectHeldOnce(engine);
      return { hashes, counts: engine.cellCounts()! };
    };
    const still = run(false);
    const a = run(false, pathA);
    const b = run(false, pathB);
    expect(still.counts.records + still.counts.handedBack).toBeGreaterThan(0);
    expect(a.hashes).toEqual(still.hashes);
    expect(b.hashes).toEqual(still.hashes);
    expect(a.counts.tierChanges).toBe(0);
    expect(b.counts.tierChanges).toBe(0);
    // The test can tell: with the tiers following the camera the two paths part.
    const followA = run(true, pathA);
    const followB = run(true, pathB);
    expect(followA.counts.tierChanges).toBeGreaterThan(0);
    expect(followA.hashes.at(-1)).not.toBe(followB.hashes.at(-1));
  },
  limit(240_000),
);
