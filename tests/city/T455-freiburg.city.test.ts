import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { compile } from '../../src/network';
import { transitNetwork } from '../../src/routing/transit';
import type { City, OperationsPlan } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createTransit, scheduledServices } from '../../src/sim/transit';
import { withoutRailLines } from '../../src/transit/rail-operations';
import { limit } from '../timeouts';

const built = (city: City) => {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result.compiled;
};

// Digest of main before TASK-455: who boards which run and gets off when, four riders at every stop
// of every line to the stop after next, in vehicles with 4 places (tram) or 22. No walk network and no road traffic, so
// that it moves with the trams alone. Of the derived service, without the archive's rail lines.
test('T455 without a plan, riders as before', { timeout: limit(120_000) }, async () => {
  const compiled = built(withoutRailLines((await openBundled('freiburg')).city));
  const network = transitNetwork(compiled)!;
  expect(new Set(network.stops.map(({ kind }) => kind))).toEqual(new Set(['tram', 'sbahn']));
  const transit = createTransit(compiled, network, DEFAULT_SIM_PARAMS, 1, 0.02, (timeS) =>
    scheduledServices(network, timeS),
  );
  const log: unknown[] = [];
  const startS = 8 * 3600;
  let riders = 0;
  for (const line of network.lines)
    line.visits.forEach(({ stop }, k) => {
      const to = line.visits[k + 2] ?? line.visits[k + 1];
      if (!to) return;
      for (let i = 0; i < 4; i++) {
        const id = `p${riders++}`;
        transit.wait({
          personId: id,
          tripId: id,
          from: network.stops[stop]!.centre,
          stop,
          routes: [line.route],
          toStop: to.stop,
          exit: network.stops[to.stop]!.centre,
          timeS: startS,
          onBoard: (timeS, vehicle) => log.push([id, 'on', timeS.toFixed(1), vehicle]),
          onAlight: (timeS) => log.push([id, 'off', timeS.toFixed(1)]),
          onGiveUp: (timeS) => log.push([id, 'up', timeS.toFixed(1)]),
        });
      }
    });
  for (let i = 0; i < 27000; i++) transit.step(startS + i / 10);
  expect([riders, log.length]).toEqual([140, 280]);
  const digest = createHash('sha256').update(JSON.stringify(log)).digest('hex').slice(0, 12);
  expect(digest).toBe('0473d8cfe1e7');
});

test(
  'T455 without a plan, or with the service off, the same hash',
  { timeout: limit(300_000) },
  async () => {
    // The archive has stops and a line (TASK-453), which no run serves with the service off. Its rail
    // lines (TASK-454) are served.
    const planned = withoutRailLines((await openBundled('freiburg')).city);
    const { transit: plan, ...city } = planned;
    expect(Object.keys(plan!.lines)).toHaveLength(1);
    const [road] = Object.values(city.roads).filter(({ lanes }) =>
      lanes.every(({ allowed }) => allowed.includes('bus')),
    );
    const transit: OperationsPlan = {
      stops: {
        'sp:900001': {
          id: 'sp:900001',
          name: 'Somewhere',
          at: { kind: 'road', roadId: road!.id, lane: 0, positionM: 1 },
          bay: { kind: 'lane' },
        },
      },
      lines: {},
      vehicleTypes: {},
      depots: {},
      source: 'generated',
    };
    const run = (source: City, busService: boolean) => {
      const compiled = built(source);
      const scenario = { ...defaultScenario('town', 1), startS: 7 * 3600, endS: 8 * 3600 };
      scenario.demand.personsPerResident = 0.15;
      const population = generatePopulation(source, scenario.demand);
      const trips = scheduleTrips(source, population, scenario, compiled);
      const engine = createEngine();
      engine.load({ compiled, trips, scenario, population, busService });
      engine.step(12_000);
      return engine;
    };
    const plain = run(city, false);
    expect(plain.metrics().transit!.lines.some(({ boardings }) => boardings > 0)).toBe(true);
    expect(plain.metrics().transit).not.toHaveProperty('setDown');
    for (const other of [run(city, true), run({ ...city, transit }, true), run(planned, false)]) {
      expect(other.stateHash()).toBe(plain.stateHash());
      expect(other.metrics().transit).toEqual(plain.metrics().transit);
      expect(other.metrics().persons).toEqual(plain.metrics().persons);
    }
  },
);
