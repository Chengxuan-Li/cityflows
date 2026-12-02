import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { createEngine } from '../../src/sim/engine';
import { busTimes, planOperations } from '../../src/transit/blocks';
import { limit } from '../timeouts';
import { setup } from '../sim/fixtures';

test(
  'T452 Freiburg 08:00 to 08:30: every planned run ran, was cancelled with a reason, or is open',
  async () => {
    const { city } = await openBundled('freiburg');
    const compiled = setup(city);
    const startS = 8 * 3600;
    const endS = startS + 1800;
    const scenario = { ...defaultScenario('town', 1), startS, endS };
    scenario.demand.personsPerResident = 0.15;
    const population = generatePopulation(city, scenario.demand);
    const trips = scheduleTrips(city, population, scenario, compiled);
    const engine = createEngine();
    engine.load({ compiled, trips, scenario, population, busService: true });
    engine.step((endS - startS) * 10);

    const { runs: planned, blocks } = planOperations(
      compiled.transit!,
      busTimes(compiled.transit!),
    );
    const records = engine.busRuns();
    expect(records.map(({ run }) => run)).toEqual(planned.map(({ id }) => id));
    for (const [i, { departS }] of planned.entries()) {
      const { state, reason, calls } = records[i]!;
      if (departS < startS) {
        expect({ state, reason }).toEqual({ state: 'cancelled', reason: 'before_start' });
        continue;
      }
      if (departS >= endS) {
        expect(['waiting', 'running']).toContain(state);
        continue;
      }
      if (state === 'cancelled') expect(reason).toBeTruthy();
      else if (state === 'done') {
        for (const call of calls) expect(call.departedS ?? call.skipped).not.toBeNull();
        expect(calls.some(({ departedS }) => departedS !== null)).toBe(true);
      } else {
        // Open: its vehicle is on the road, on it or still on an earlier run of its block.
        const block = blocks.find(({ runs }) => runs.includes(i))!;
        const { vehicle } = engine.buses().find(({ id }) => id === block.id)!;
        const bus = engine.inspect(vehicle)!;
        expect(['driving', 'queued_destination', 'in_lot']).toContain(bus.state);
        const on = planned.findIndex(({ id }) => id === bus.bus!.run);
        expect(block.runs.slice(0, block.runs.indexOf(i) + 1)).toContain(on);
        if (state === 'running') expect(on).toBe(i);
      }
    }
    // TASK-480: the outcome of each run of the window, not only that one ran. The buses run late
    // (the first runs' 300 s take 915 and 1,518 s), so of the six only the first two are done.
    const outcomes = planned.flatMap(({ departS }, i) =>
      departS >= startS && departS < endS ? [records[i]!.state] : [],
    );
    expect(outcomes).toEqual(['done', 'done', 'running', 'running', 'waiting', 'waiting']);
    const { ledger } = engine.metrics().buses!;
    expect(ledger.served + ledger.skipped + ledger.open).toBe(ledger.calls);
    expect(ledger.done + ledger.cancelled + ledger.waiting + ledger.running).toBe(ledger.runs);
    for (const { vehicle } of engine.buses()) {
      const bus = engine.inspect(vehicle);
      if (bus) expect(bus).toMatchObject({ respawns: 0, failReason: null });
    }
  },
  limit(120_000),
);
