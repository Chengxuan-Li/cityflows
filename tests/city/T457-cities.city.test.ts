import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compare, startMover } from '../../bench/train-compare';
import { runRailCity } from '../../bench/train-mover';
import { compileRail } from '../../src/network/rail';
import {
  railBranchSwitches,
  railPlatformWarnings,
  statefulRailTimetable,
} from '../../src/network/trains';
import { railTimetable } from '../../src/network/trams';
import { compileOpened } from '../../src/project/fit-connectors';
import { limit } from '../timeouts';

// Actual engine state after 10 minutes from 07:00, without road demand, on 898189df.
// The timetable mover is unchanged everywhere. Only Freiburg changes on the stateful mover.
// TASK-447 rule H: bays that reached a lane's driven strip move clear of it or are dropped, so the cars
// parked at the start move the state of each city that loses bays (Freiburg and Sindelfingen lose none);
// a mapped area's bays move only within it (London City, Lübeck, Munich and Zurich lose a few more).
const cities = [
  // TASK-447 rule 4: Boston's and Zurich's car parks leave the motorway, ramp and bridge, so their parking state moves.
  ['boston-logan', 1805858541, 1007245372, 3, 0],
  ['freiburg', 3402942874, null, 1, 23],
  // TASK-440 phase 2: Heathrow's lane gains taper on the road before (`gainWidenings`).
  // TASK-447 merged on main 76de5daa: rebuilt archive (or main's archive compiled) with the parking rules on top.
  ['heathrow', 3519071480, 492674796, 3, 0],
  // TASK-447 merged on main 76de5daa: rebuilt archive (or main's archive compiled) with the parking rules on top.
  ['london-city-airport', 1309709311, 4146975089, 11, 0],
  // TASK-449: Lübeck's import allocates one id more, so its rail ids and train offsets move (as T454's).
  ['luebeck', 199748448, 1433997472, 0, 0],
  ['munich', 717342743, 3621427124, 0, 2],
  ['philadelphia', 2101233929, 594223609, 10, 7],
  ['sindelfingen', 1981833353, 575886041, 0, 0],
  // TASK-447 merged on main 76de5daa: rebuilt archive (or main's archive compiled) with the parking rules on top.
  ['york', 2099406786, 578333845, 0, 0],
  // TASK-471 (York 45 and the leftovers): Zurich's rebuilt archive, 16 strip ends and pk:20272's bay.
  // TASK-447 merged on main 76de5daa: rebuilt archive (or main's archive compiled) with the parking rules on top.
  ['zurich-airport', 2386333872, 3400668154, 0, 8],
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
      expect(railBranchSwitches(run.rail, run.table)).toEqual([]);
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
    const switches = railBranchSwitches(rail, legacy);
    const splits = switches.filter((s) => s.facing);
    expect(splits).toHaveLength(3);
    expect(switches.filter((s) => !s.facing)).toHaveLength(3);
    expect(new Set(switches.map((s) => s.node)).size).toBe(6);
    for (const { track, routes } of splits) {
      expect(routes).toHaveLength(2);
      const slots = table.departures
        .filter((d) => routes.includes(d.route))
        .map(({ route, timeS }) => ({
          route,
          atS:
            (timeS + table.routes[route]!.occupancy.find((span) => span.track === track)!.enterS) %
            table.periodS,
        }))
        .sort((a, b) => a.atS - b.atS);
      expect(slots).toHaveLength(4);
      for (const [i, { route, atS }] of slots.entries()) {
        const next = slots[(i + 1) % slots.length]!;
        expect(route).not.toBe(next.route);
        expect(Math.abs(((next.atS - atS + table.periodS) % table.periodS) - 180)).toBeLessThan(
          0.02,
        );
      }
    }
    expect(compare(watch).length).toBeGreaterThan(300);
    expect([watch.overlaps, watch.shared]).toEqual([0, 0]);
    expect(watch.longestHoldS).toBeLessThan(1800);
    const run = await runRailCity('freiburg', {
      trains: 'stateful',
      minutes: 10,
      scale: 0,
      digest: false,
    });
    expect(run.stateHash).toBe(1732268626);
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
