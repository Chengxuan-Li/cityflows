import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compare, startMover } from '../../bench/train-compare';
import { runRailCity } from '../../bench/train-mover';
import { compileRail } from '../../src/network/rail';
import { railPlatformWarnings, statefulRailTimetable } from '../../src/network/trains';
import { railTimetable } from '../../src/network/trams';
import { compileOpened } from '../../src/project/fit-connectors';
import { limit } from '../timeouts';

// Actual engine state after 10 minutes from 07:00, without road demand, on 898189df.
// The timetable mover is unchanged everywhere. Only Freiburg changes on the stateful mover.
const cities = [
  ['boston-logan', 14867273, 2324534720, 3, 0],
  ['freiburg', 3402942874, null, 1, 23],
  ['heathrow', 2865945583, 519052439, 3, 0],
  ['london-city-airport', 4103696974, 2649453092, 11, 0],
  ['luebeck', 2505980938, 1051009196, 0, 0],
  ['munich', 2744352696, 1655919339, 0, 2],
  ['philadelphia', 2405885766, 2138753258, 10, 7],
  ['sindelfingen', 1981833353, 575886041, 0, 0],
  ['york', 3137830013, 3645536490, 0, 0],
  ['zurich-airport', 3878592280, 4237870482, 0, 8],
] as const;

test.each(cities)(
  '%s: cities without a branch keep their hash',
  { timeout: limit(180_000) },
  async (id, off, on, shortTrain, shortTram) => {
    const run = await runRailCity(id, { minutes: 10, scale: 0, digest: false });
    expect(run.stateHash).toBe(off);
    const warnings = railPlatformWarnings(run.rail);
    expect(warnings).toHaveLength(shortTrain + shortTram);
    expect(warnings.filter((w) => w.refs[1]!.startsWith('train:'))).toHaveLength(shortTrain);
    if (on !== null) {
      expect(statefulRailTimetable(run.rail, run.table)).toBe(run.table);
      const runOn = await runRailCity(id, {
        trains: 'stateful',
        minutes: 10,
        scale: 0,
        digest: false,
      });
      expect(runOn.stateHash).toBe(on);
    }
  },
);

test(
  'Freiburg: alternating stateful trams, no overlap or shared block in two hours',
  {
    timeout: limit(180_000),
  },
  async () => {
    const { city } = await openBundled('freiburg');
    const rail = compileRail(city)!;
    const legacy = railTimetable(rail);
    const table = statefulRailTimetable(rail, legacy);
    const watch = startMover(rail, table);
    expect(table.routes).toBe(legacy.routes);
    const tram = (id: string) => table.routes.findIndex((route) => route.id === `tram:${id}`);
    const branches = [tram('rn:12880>rn:12222'), tram('rn:12880>rn:12511')];
    expect(
      watch.trains.runs
        .filter((r) => branches.includes(r.route) && r.dueS >= 0)
        .slice(0, 4)
        .map((r) => [r.route, r.dueS]),
    ).toEqual([
      [branches[0], 8],
      [branches[1], 188],
      [branches[0], 368],
      [branches[1], 548],
    ]);
    expect(compare(watch).length).toBeGreaterThan(300);
    expect([watch.overlaps, watch.shared]).toEqual([0, 0]);
    expect(watch.longestHoldS).toBeLessThan(1800);
    const run = await runRailCity('freiburg', {
      trains: 'stateful',
      minutes: 10,
      scale: 0,
      digest: false,
    });
    expect(run.stateHash).toBe(1157514381);
  },
);

test(
  'Heathrow: all three served platforms are too short for their 135 m train',
  {
    timeout: limit(180_000),
  },
  async () => {
    const { city } = await openBundled('heathrow');
    const { validation } = compileOpened({ ...city, airport: undefined });
    expect(validation.ok).toBe(true);
    const warnings = validation.diagnostics.filter(({ code }) => code === 'rail_platform_short');
    expect(warnings).toHaveLength(3);
    expect(warnings.every(({ severity }) => severity === 'warning')).toBe(true);
  },
);
