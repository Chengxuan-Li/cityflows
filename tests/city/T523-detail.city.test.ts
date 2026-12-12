import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { compile, detailAround, detailTest, withWalkDetail } from '../../src/network';
import { createEngine } from '../../src/sim/engine';
import { limit } from '../timeouts';

// TASK-523 (plan Task 5a, lever 1): a place compiled by detail has its walk graph only on the
// cells near the focus; walks that reach beyond it are timed along a straight line, and none fails
// for want of a walk route.
test(
  'luebeck-region-w3-3: the walk graph by detail, coarse walks beyond it, and a moved detail',
  async () => {
    const project = await openBundled('luebeck-region-w3-3');
    const full = compile(project.city);
    if (!full.ok) throw new Error('compile');
    const xs = full.compiled.nodes.map((n) => n.pos.x),
      ys = full.compiled.nodes.map((n) => n.pos.y);
    const middle = {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: (Math.min(...ys) + Math.max(...ys)) / 2,
    };
    const west = detailAround({ x: middle.x - 700, y: middle.y }, 500);
    const result = compile(project.city, undefined, { detail: west });
    if (!result.ok) throw new Error('compile with detail');
    const { compiled } = result;
    expect(compiled.detail).toEqual(west);
    const walk = compiled.walk;
    expect(walk.links.length).toBeGreaterThan(0);
    expect(walk.links.length).toBeLessThan(full.compiled.walk.links.length / 3);
    // Links reach the cells or lie within a block of them; only pieces of long mapped ways and
    // the sidewalks of long roads run on beyond.
    const near = detailTest(detailAround({ x: middle.x - 700, y: middle.y }, 900));
    expect(walk.links.filter((l) => !l.line.some(near)).length).toBeLessThan(
      walk.links.length / 100,
    );
    // The lane network is the whole place's.
    expect(compiled.lanes.length).toBe(full.compiled.lanes.length);

    const scenario = project.scenarios[0]!;
    const population = project.population ?? generatePopulation(project.city, scenario.demand);
    const trips = scheduleTrips(project.city, population, scenario, compiled);
    const engine = createEngine();
    engine.load({ compiled, trips, scenario, population });
    const steps = Math.round(600 / (scenario.simParams.dtS ?? 0.1));
    engine.step(steps);
    // The detail moves east: the engine takes the new walk graph and keeps going.
    const east = withWalkDetail(
      project.city,
      compiled,
      detailAround({ x: middle.x + 700, y: middle.y }, 500),
    );
    expect(east.walk.links.length).toBeGreaterThan(0);
    expect(east.lanes).toBe(compiled.lanes);
    expect(compiled.walk).toBe(walk);
    engine.patch(east);
    engine.step(steps);
    const metrics = engine.metrics();
    expect(metrics.persons!.coarseWalks).toBeGreaterThan(0);
    expect(metrics.failedByReason.no_walk_route).toBe(0);
    expect(metrics.trips.completed).toBeGreaterThan(0);
  },
  limit(900_000),
);
