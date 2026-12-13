import { expect, test } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import type { CompiledCity } from '../../src/network';
import { cellKey } from '../../src/network/detail';
import { createEngine } from '../../src/sim/engine';
import { scenario, setup, trips } from './fixtures';

// TASK-523 (plan Task 8, Review Focus 2): with the focus moving under the cars at a high time
// scale, no vehicle is lost or duplicated where cars change between the lanes and the far
// field's queues, and every trip is accounted for.

const TRIPS = 1300;

function engineOn(compiled: CompiledCity) {
  const engine = createEngine();
  const base = scenario();
  engine.load({
    compiled,
    scenario: { ...base, endS: 20000, simParams: { ...base.simParams, farField: 'meso' } },
    trips: trips(grid5x5(), TRIPS, 2),
  });
  return engine;
}

/** A camera panning about the grid: a 100 to 300 m view, a new place every second of sim time (at
 * x10 or more the view crosses the grid in seconds), now and then none (all in the lanes). Every
 * step every trip is counted once; every tenth step every car on the road is drawn once. */
function pan(seed: number) {
  const grid = setup(grid5x5());
  // The 480 m grid on 100 m cells; it opens with its middle in focus.
  const compiled: CompiledCity = { ...grid, detail: { cellM: 100, cells: [cellKey(2, 2)] } };
  const engine = engineOn(compiled);
  let state = seed;
  const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 100000; i++) {
    if (i % 10 === 0) {
      const size = 100 + random() * 200;
      const x = random() * 480,
        y = random() * 480;
      engine.setFocus(
        i % 1000 === 650 ? null : { minX: x, minY: y, maxX: x + size, maxY: y + size },
      );
    }
    engine.step(1);
    const counts = engine.metrics().trips;
    expect(Object.values(counts).reduce((a, b) => a + b)).toBe(TRIPS);
    if (i % 10 === 0) {
      const ids = engine.snapshot().id;
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBe(counts.driving);
    }
    if (counts.completed + counts.failed === TRIPS) break;
  }
  const counts = engine.metrics().trips;
  expect(counts.completed + counts.failed).toBe(TRIPS);
  expect(counts.completed).toBeGreaterThan(TRIPS / 2);
  expect(engine.farFieldCounts()!.queued).toBe(0);
  return engine.farFieldCounts()!.handovers;
}

test('no vehicle is lost or duplicated across 10,000 hand-overs with the focus moving', () => {
  let handovers = 0;
  for (const seed of [1, 2, 3]) handovers += pan(seed);
  expect(handovers).toBeGreaterThanOrEqual(10000);
}, 120000);

test('a place without a walk detail takes no focus: the run is unchanged', () => {
  const grid = setup(grid5x5());
  const [a, b] = [engineOn(grid), engineOn(grid)];
  b.setFocus({ minX: 0, minY: 0, maxX: 100, maxY: 100 });
  a.step(3000);
  b.step(3000);
  expect(b.stateHash()).toBe(a.stateHash());
  expect(b.farFieldCounts()).toBeNull();
});
