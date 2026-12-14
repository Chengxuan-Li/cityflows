import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { compile, detailAround, detailBounds, withWalkDetail } from '../../src/network';
import type { CompiledCity } from '../../src/network';
import { createEngine } from '../../src/sim/engine';
import { limit } from '../timeouts';

// TASK-523: a walk-detail move keeps the parking geometry's arrays, so the engine keeps the drive
// outs and holds worked out from them (10 s and 9.5 GB in the worker per move on the region,
// worked out again). The same move given as copies of those arrays takes the full patch, which
// works everything out again: both engines must stay in the same state. The move comes at 08:00,
// in the morning peak, with cars queued in lots and walkers on the crossings.
test(
  'luebeck-region-w3-3: a walk-detail move mid-peak keeps the parking work and the same state',
  async () => {
    const project = await openBundled('luebeck-region-w3-3');
    const xs = Object.values(project.city.nodes).map((n) => n.pos.x),
      ys = Object.values(project.city.nodes).map((n) => n.pos.y);
    const middle = {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: (Math.min(...ys) + Math.max(...ys)) / 2,
    };
    const detail = detailAround(middle, 1000);
    const result = compile(project.city, undefined, { detail });
    if (!result.ok) throw new Error('compile');
    const { compiled } = result;
    const scenario = project.scenarios[0]!;
    const population = project.population ?? generatePopulation(project.city, scenario.demand);
    const trips = scheduleTrips(project.city, population, scenario, compiled);
    const kept = createEngine(),
      full = createEngine();
    kept.load({ compiled, trips, scenario, population });
    full.load({ compiled, trips, scenario, population });
    const dtS = scenario.simParams.dtS ?? 0.1;
    const steps = Math.max(0, Math.round((8 * 3600 - kept.time()) / dtS));
    kept.step(steps);
    full.step(steps);
    expect(kept.stateHash()).toBe(full.stateHash());
    const at = kept.metrics();
    expect(at.trips.queuedOrigin + at.trips.driving).toBeGreaterThan(0);
    expect(at.walkers?.active ?? 0).toBeGreaterThan(0);

    const box = detailBounds(detail);
    const moved = withWalkDetail(
      project.city,
      compiled,
      detailAround({ x: (box.minX + box.maxX) / 2 + 1000, y: (box.minY + box.maxY) / 2 }, 1000),
    );
    const copied: CompiledCity = {
      ...moved,
      lanes: [...moved.lanes],
      connectors: [...moved.connectors],
      parking: [...moved.parking],
      ...(moved.parkingSpaces && { parkingSpaces: [...moved.parkingSpaces] }),
      ...(moved.lots && { lots: [...moved.lots] }),
    };
    let started = performance.now();
    kept.patch(moved);
    const keptMs = performance.now() - started;
    started = performance.now();
    full.patch(copied);
    const fullMs = performance.now() - started;
    console.info(`walk-detail patch: ${keptMs.toFixed(0)} ms kept, ${fullMs.toFixed(0)} ms full`);
    expect(kept.stateHash()).toBe(full.stateHash());
    const after = Math.round(900 / dtS);
    kept.step(after);
    full.step(after);
    expect(kept.stateHash()).toBe(full.stateHash());
    expect(kept.metrics().trips.completed).toBe(full.metrics().trips.completed);
  },
  limit(900_000),
);
