import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import { createEngine } from '../../src/sim/engine';
import { focusArea, type Bounds } from '../../src/sim/focus';
import type { VehicleSnapshot } from '../../src/sim/types';
import { limit } from '../timeouts';
import { setup } from './fixtures';

// Traffic cells, Track 3 of the owner's plan (docs/decisions/2026-12-17-traffic-cells.md, section
// 16): the cell tier's records drawn along their routes. On the fixture town cut into cells of 6
// lane-km, every cell coarse but those of its south-west corner: a snapshot given a view draws
// the records there at their progress along their routes, read only, the same wherever the view
// reaches, and none jumps when its cell's travel time changes.

type Engine = ReturnType<typeof createEngine>;

const box = (x: number, y: number, size: number): Bounds => ({
  minX: x,
  minY: y,
  maxX: x + size,
  maxY: y + size,
});
const WHOLE = box(-1000, -1000, 4000);

function start() {
  const city = town();
  const compiled = setup(city);
  const settings = { ...defaultScenario('town', 1), startS: 7 * 3600, endS: 11 * 3600 };
  settings.demand.personsPerResident = 0.3;
  settings.demand.modeChoice = { enabled: false };
  const population = generatePopulation(city, settings.demand);
  const trips = scheduleTrips(city, population, settings, compiled);
  const engine = createEngine();
  engine.load({
    compiled,
    trips,
    population,
    scenario: { ...settings, simParams: { farField: 'cells', cells: { laneKm: 6 } } },
    farFieldFocus: focusArea(box(0, 0, 400), 200),
  });
  return { engine, compiled };
}

const stepTo = (engine: Engine, untilS: number) => {
  while (engine.timeS + 1e-8 < untilS) engine.step(1);
};

/** The snapshot's cars that are records (the cell tier's), by id: where each is drawn. */
function coarseOf(engine: Engine, snapshot: VehicleSnapshot) {
  const cell = engine.probe().recordCell!;
  const cars = new Map<
    number,
    { x: number; y: number; heading: number; speed: number; segment: number }
  >();
  for (let i = 0; i < snapshot.count; i++) {
    const id = snapshot.id[i]!;
    if (cell[id - 1] === -1) continue;
    if (cars.has(id)) throw new Error(`Car ${id} is drawn twice`);
    cars.set(id, {
      x: snapshot.x[i]!,
      y: snapshot.y[i]!,
      heading: snapshot.heading[i]!,
      speed: snapshot.speed[i]!,
      segment: snapshot.lane[i]!,
    });
  }
  return cars;
}

test(
  'coarse cars are drawn along their routes, the same wherever the view reaches',
  () => {
    const { engine } = start();
    stepTo(engine, 7.5 * 3600);
    const records = engine.probe().recordCell!;
    const recordIds = [...records.keys()].filter((id) => records[id] !== -1).map((id) => id + 1);
    expect(recordIds.length).toBeGreaterThan(10);
    // Without a view, none is drawn (as before); with the whole town, each record once.
    expect(coarseOf(engine, engine.snapshot()).size).toBe(0);
    const hash = engine.stateHash();
    const whole = coarseOf(engine, engine.snapshot(undefined, { coarseView: WHOLE }));
    expect([...whole.keys()].sort((a, b) => a - b)).toEqual(recordIds);
    // On the town's roads, not stacked at one point.
    const places = new Set(
      [...whole.values()].map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`),
    );
    expect(places.size).toBeGreaterThan(whole.size * 0.8);
    // Zoomed in on a quarter of the town: the same cars there at the same places, and none else;
    // out and in again: the same.
    const quarter = box(850, 850, 850);
    const inside = (p: { x: number; y: number }) =>
      p.x >= quarter.minX && p.x <= quarter.maxX && p.y >= quarter.minY && p.y <= quarter.maxY;
    const zoomed = coarseOf(engine, engine.snapshot(undefined, { coarseView: quarter }));
    expect(zoomed.size).toBeGreaterThan(0);
    expect(zoomed.size).toBeLessThan(whole.size);
    expect(zoomed).toEqual(new Map([...whole].filter(([, p]) => inside(p))));
    expect(coarseOf(engine, engine.snapshot(undefined, { coarseView: WHOLE }))).toEqual(whole);
    expect(coarseOf(engine, engine.snapshot(undefined, { coarseView: quarter }))).toEqual(zoomed);
    // Reading them changed nothing.
    expect(engine.stateHash()).toBe(hash);
  },
  limit(120_000),
);

test(
  'drawing the coarse cars never changes traffic',
  () => {
    const drawn = start().engine;
    const plain = start().engine;
    for (let minute = 0; minute < 10; minute++) {
      for (let s = 0; s < 60; s++) {
        drawn.step(10);
        plain.step(10);
        const view = minute % 2 ? WHOLE : box(200 * (minute % 5), 0, 800);
        drawn.snapshot(undefined, { coarseView: view });
      }
      expect(drawn.stateHash()).toBe(plain.stateHash());
    }
  },
  limit(120_000),
);

test(
  'no coarse car jumps when its cell travel time changes',
  () => {
    const { engine, compiled } = start();
    stepTo(engine, 7.4 * 3600);
    let before = coarseOf(engine, engine.snapshot(undefined, { coarseView: WHOLE }));
    let records = engine.cellCounts()!.records;
    let compared = 0;
    let changes = 0;
    let worst = 0;
    let laneChanges = 0;
    /** Whether a car on segment `a` (a lane, or -movement - 1) goes on along the same line on `b`:
     * the same segment, a lane into a movement from it, or a movement onto the lane it ends on. */
    const joined = (a: number, b: number) =>
      a === b ||
      (a >= 0 && b < 0 && compiled.movements[-b - 1]!.fromLane === a) ||
      (a < 0 && b >= 0 && compiled.movements[-a - 1]!.toLane === b);
    // Two minutes a step (0.1 s) at a time: the cells' rates change at each tick of their clock
    // (every 5 s) with the records in them; a car drawn moving in both snapshots moves on no
    // further than its speed takes it (its route changing lane at the start of a road is a step
    // aside, counted apart).
    for (let k = 0; k < 1200; k++) {
      engine.step(1);
      const after = coarseOf(engine, engine.snapshot(undefined, { coarseView: WHOLE }));
      const now = engine.cellCounts()!.records;
      if (now !== records) changes++;
      records = now;
      for (const [id, b] of after) {
        const a = before.get(id);
        if (!a || !a.speed || !b.speed) continue;
        if (!joined(a.segment, b.segment)) {
          laneChanges++;
          continue;
        }
        compared++;
        const moved = Math.hypot(b.x - a.x, b.y - a.y);
        worst = Math.max(worst, moved - Math.max(a.speed, b.speed) * 0.1);
      }
      before = after;
    }
    expect(changes).toBeGreaterThan(5);
    expect(compared).toBeGreaterThan(1000);
    expect(worst).toBeLessThan(0.01);
    expect(laneChanges).toBeLessThan(compared / 50);
  },
  limit(120_000),
);

test(
  'a view with no coarse cell looks at no record',
  () => {
    const { engine } = start();
    stepTo(engine, 7.5 * 3600);
    expect(engine.cellCounts()!.records).toBeGreaterThan(10);
    const scanned = engine.cellCounts()!.coarseScanned;
    const far = box(50_000, 50_000, 1000);
    expect(coarseOf(engine, engine.snapshot(undefined, { coarseView: far })).size).toBe(0);
    expect(engine.cellCounts()!.coarseScanned).toBe(scanned);
    engine.snapshot(undefined, { coarseView: WHOLE });
    expect(engine.cellCounts()!.coarseScanned).toBe(scanned + engine.cellCounts()!.records);
  },
  limit(120_000),
);
