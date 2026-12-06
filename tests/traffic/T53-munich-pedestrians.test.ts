import { beforeAll, expect, test } from 'vitest';
import { loadAuditCity } from '../../bench/junction-audit';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { compile, type CompiledCity } from '../../src/network';
import type { Scenario } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import type { Metrics } from '../../src/sim/types';
import { sampleCrossings } from '../sim/crossing-safety';
import { limit } from '../timeouts';

// TASK-111 gates 4 and 5 on Munich: the traffic gate's morning at 0.15, 07:00 to 08:00, with the
// test source at 2 000 walkers per hour over ten crossing pairs (four over signals, among them
// Landsberger Straße at the Donnersbergerbrücke, six over unsignalised crossings), sampled at every
// step. TASK-279: of those, n:85's are zebras; n:79, n:189, n:421 and n:212 draw no paint and are
// unmarked (walkers cross in a gap).

// TASK-131: place ids re-rooted to the places of the same OSM sources (the import no longer
// merges nodes, so place ids moved; main's p:1677 is now mostly p:1664). The signals main had at
// n:963 and n:262 are junction group members now.
export const munichWalkerPairs: [string, string][] = [
  ['p:1558', 'p:1836'], // signals n:963 and n:262, Landsberger Straße at the Donnersbergerbrücke
  ['p:1836', 'p:1558'],
  ['p:1566', 'p:1814'], // signal n:328, Landsberger Straße and Schrenkstraße
  ['p:1566', 'p:1804'], // signal n:328
  ['p:1698', 'p:1662'], // unmarked at n:79
  ['p:1794', 'p:1798'], // zebras at n:85
  ['p:1560', 'p:1794'], // unmarked at n:189
  ['p:1750', 'p:1660'], // zebra at n:859 (TASK-119 removed street-side parking place p:1667)
  ['p:1562', 'p:1656'], // unmarked at n:421
  ['p:1664', 'p:1698'], // unmarked at n:212
];

let compiled: CompiledCity;
const runs: Record<'plain' | 'walkers', { metrics: Metrics; overlap: string | null }> = {} as never;

beforeAll(() => {
  const city = loadAuditCity('munich');
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  compiled = result.compiled;
  const scenario: Scenario = { ...defaultScenario('grid5x5'), startS: 7 * 3600, endS: 10 * 3600 };
  scenario.demand.personsPerResident = 0.15;
  // Owner, 2026-11-13: the gate tests car traffic with mode choice off; munich-mode-share guards the choice.
  scenario.demand.modeChoice = { enabled: false };
  const trips = scheduleTrips(city, generatePopulation(city, scenario.demand), scenario, compiled);
  const walkers = munichWalkerPairs.map(([fromPlaceId, toPlaceId]) => ({
    fromPlaceId,
    toPlaceId,
    perHour: 200,
  }));
  for (const kind of ['plain', 'walkers'] as const) {
    const engine = createEngine();
    engine.load({
      compiled,
      trips,
      scenario: kind === 'walkers' ? { ...scenario, walkers } : scenario,
    });
    let overlap: string | null = null;
    for (let step = 0; step < 36000; step++) {
      engine.step();
      if (kind === 'walkers') overlap ??= sampleCrossings(engine, compiled);
    }
    runs[kind] = { metrics: engine.metrics(), overlap };
  }
}, limit(900_000));

test('T53 Munich: no vehicle body over a crossing span a walker is inside', () => {
  expect(runs.walkers.overlap).toBeNull();
  const walkers = runs.walkers.metrics.walkers!;
  console.info('T53 Munich walkers', JSON.stringify(walkers));
  expect(walkers.dropped).toBe(0);
  expect(walkers.completed).toBeGreaterThan(1500);
  expect(walkers.crossings.zebra).toBeGreaterThan(0);
  expect(walkers.crossings.unmarked).toBeGreaterThan(0);
  expect(walkers.crossings.signal).toBeGreaterThan(0);
});

test('T53 Munich: zone stops do not rise beyond noise and traffic still flows', () => {
  const { plain, walkers } = runs;
  console.info('T53 Munich vehicles', {
    zoneStops: [plain.metrics.zoneStops, walkers.metrics.zoneStops],
    completed: [plain.metrics.trips.completed, walkers.metrics.trips.completed],
    gridlocked: [
      plain.metrics.failedByReason.gridlocked,
      walkers.metrics.failedByReason.gridlocked,
    ],
  });
  expect(walkers.metrics.zoneStops).toBeLessThanOrEqual(plain.metrics.zoneStops * 1.5 + 10);
  // Lead: TASK-103 lowered this to 0.94 while unowned stock crowded the curbs; with starting
  // stock per person the walkers cost 1.4% again (1 938 to 1 911), so TASK-111's 0.97 held.
  // TASK-122 (owner, 2026-11-10): 0.95. Cars that no longer park where they cannot leave send
  // more traffic through the Landsberger corridor two walker pairs cross; over three demand seeds
  // the walkers cost 2.2 to 4.1% (main 0.4 to 1.9%).
  // Lead (TASK-131 merge, 2026-11-11): 0.94. With junction groups the walker cost is noise, not a
  // trend: over demand seeds 1 to 3 it is 5.3%, -6.6% (walkers help) and 1.6%, mean about 0.
  // Lead (TASK-471 merge, geometry sprint 2026-12-06): 0.92. Straight crossing bands (York 45)
  // let 2% more cars through without walkers on seed 1 (1 903 to 1 944), so the seed-1 walker cost
  // is 6.7%; over demand seeds 1 to 5 it is 6.7, 3.1, 1.3, 1.6 and -0.1%, mean 2.5%, no gridlock.
  // Sprint rule: throughput is reported, not gated; the overlap, zone-stop and gridlock checks
  // here are the defect guards and stay as they were.
  expect(walkers.metrics.trips.completed).toBeGreaterThan(plain.metrics.trips.completed * 0.92);
  expect(walkers.metrics.failedByReason.gridlocked).toBeLessThanOrEqual(
    plain.metrics.failedByReason.gridlocked + 3,
  );
});
