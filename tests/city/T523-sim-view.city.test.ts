import { expect, test } from 'vitest';
import { localPlace, openBundled } from '../../bench/bundled-cities';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { simView } from '../../src/host/sim-view';
import { compile } from '../../src/network';
import { createEngine } from '../../src/sim/engine';
import { limit } from '../timeouts';

// TASK-523: the worker gets the compiled city without the geometry only the map draws; the
// engine runs the same on it as on the whole city.
test.each(['sindelfingen', 'luebeck-region-w3-3'].filter(localPlace))(
  '%s: the engine runs the same on the simulation view',
  async (id) => {
    const project = await openBundled(id);
    const result = compile(project.city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const { compiled } = result;
    const scenario = project.scenarios[0]!;
    const population = project.population ?? generatePopulation(project.city, scenario.demand);
    const trips = scheduleTrips(project.city, population, scenario, compiled);
    const view = simView(compiled);
    expect(view.roads.every((road) => !road.surface.length)).toBe(true);
    const engines = [compiled, view].map((city) => {
      const engine = createEngine();
      engine.load({ compiled: city, trips, scenario, population });
      return engine;
    });
    // Five simulated minutes a check, at the scenario's step.
    const steps = Math.round(300 / (scenario.simParams.dtS ?? 0.1));
    for (const check of [1, 2, 3]) {
      const hashes = engines.map((engine) => {
        engine.step(steps);
        return engine.stateHash();
      });
      expect(hashes[1], `after ${check * 5} min`).toBe(hashes[0]);
    }
    expect(engines[0]!.metrics().trips.completed).toBeGreaterThan(0);
  },
  limit(900_000),
);
