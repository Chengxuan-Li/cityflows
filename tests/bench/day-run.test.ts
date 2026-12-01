import { expect, test } from 'vitest';
import {
  dayReport,
  dayTable,
  runDay,
  type DayOptions,
  type DayRun,
  type StoredRun,
} from '../../bench/day-run';
import { openSums } from '../../bench/day-transit';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { transitTown } from '../../src/fixtures/transit-plan';
import type { Disruption, DrivingSide } from '../../src/schema';

const options: DayOptions = {
  city: 'grid5x5',
  scale: 0.1,
  seed: 1,
  fromH: 7,
  toH: 9,
  choice: true,
};
const run = (changes: Partial<DayOptions> = {}) => runDay(grid5x5(), { ...options, ...changes });
const results = ({ timing, ...rest }: DayRun) => {
  expect(timing.hourWallS).toHaveLength(rest.hours.length);
  return rest;
};
const stored = (r: DayRun) => ({ ...r, code: 'test', limitMin: 1 });
const cells = (line: string) =>
  line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());

test('a run repeats exactly but for its timing, and the seed, hours and choice reach it', () => {
  const first = run();
  expect(results(run())).toEqual(results(first));
  const hashes = [run({ seed: 2 }), run({ fromH: 8 }), run({ choice: false })].map(
    (r) => r.hours.at(-1)!.stateHash,
  );
  expect(new Set([first.hours.at(-1)!.stateHash, ...hashes]).size).toBe(4);
  expect(first.hours.map((h) => h.timeS)).toEqual([8 * 3600, 9 * 3600]);
});

test('the counts of a run and its table row add up', () => {
  const r = run({ scale: 0.5, toH: 8 });
  if (!r.finished) throw new Error('cut');
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  expect(r.requested).toBe(r.held + r.completed + r.failed + r.unfinished);
  expect(r.failed).toBe(sum(Object.values(r.failedByReason)));
  expect(r.unfinished).toBe(r.driving + r.queuedOrigin + r.queuedDestination);
  expect(r.unfinished).toBeGreaterThan(0);
  expect(r.completed).toBe(r.hours.at(-1)!.completed);
  expect(r.stateHash).toBe(r.hours.at(-1)!.stateHash);
  expect(r.worstDelayS).toBeGreaterThan(r.meanDelayS);

  const [header, rule, row, ...rest] = dayTable([stored(r)])
    .trim()
    .split('\n');
  expect(rest).toEqual([]);
  expect(cells(rule!)).toHaveLength(cells(header!).length);
  const value = (name: string) => cells(row!)[cells(header!).indexOf(name)]!;
  expect(Number(value('Requested'))).toBe(
    sum(['Held', 'Completed', 'Failed', 'Unfinished'].map((name) => parseInt(value(name)))),
  );
  expect(Number(value('State hash'))).toBe(r.stateHash);
});

test('a run over its wall limit keeps its full hours only, in a row of the same width', () => {
  const r = runDay(grid5x5(), options, 0);
  expect(r).toMatchObject({ finished: false, hours: [] });
  const [header, , row] = dayTable([stored(r)])
    .trim()
    .split('\n');
  expect(cells(row!)).toHaveLength(cells(header!).length);
});

/** The transit town from 07:00 to 08:00, its line 1 every 7 minutes each way. */
function transitDay(
  changes: Partial<DayOptions>,
  disruptions: Disruption[] = [],
  side: DrivingSide = 'right',
) {
  const { city, lines } = transitTown(side);
  for (const { service } of city.transit.lines[lines.cross]!.patterns)
    if (service.kind === 'headway') service.windows[0]!.headwayS = 420;
  city.transit.disruptions = disruptions;
  const r = runDay(city, { ...options, city: 'transit', scale: 1, toH: 8, ...changes });
  if (!r.finished) throw new Error('cut');
  return r;
}
const sum = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);
const both = { buses: true, trains: 'stateful' } as const;
const cross = transitTown().lines.cross;

test.each(['right', 'left'] as const)(
  'transit columns add up and repeat, %s-hand traffic',
  (side) => {
    const disruptions: Disruption[] = [
      { kind: 'cancelTrips', line: cross, fromS: 7.2 * 3600, toS: 7.4 * 3600 },
      {
        kind: 'closeStop',
        stop: Object.keys(transitTown().city.transit.stops)[1]!,
        fromS: 7.5 * 3600,
        toS: 8 * 3600,
      },
    ];
    const r = transitDay(both, disruptions, side);
    expect(results(transitDay(both, disruptions, side))).toEqual(results(r));
    expect(openSums(r.transit!)).toEqual([]);

    // Line 1 leaves 06:00, 06:07, ..., 25:23, so nine times in the hour each way; line 2 at 07:00,
    // 07:15, 07:30 and 24:30.
    const { buses, trains, riders } = r.transit!;
    expect(buses).toMatchObject({
      dayRuns: 2 * 168 + 4,
      beforeRuns: 2 * 9,
      runs: 2 * 9 + 3,
      calls: 2 * 9 * 3 + 3 * 4,
      detours: {},
      sparedJams: 0,
    });
    // The runs of 07:17, and the stop from 07:30 on.
    expect(buses!.cancelled.cancelled).toBeGreaterThanOrEqual(2);
    expect(buses!.skipped.closed).toBeGreaterThanOrEqual(2);
    expect(buses!.lostCalls).toBe(3 * sum(buses!.cancelled));
    expect(sum(buses!.open)).toBeGreaterThan(0);
    expect(buses!.openCalls).toBeGreaterThan(0);
    // A missing run leaves a gap of a headway more.
    expect(buses!.headwayDeviation.maxS).toBeGreaterThan(300);
    expect(buses!.lateness.maxS).toBeGreaterThan(buses!.lateness.meanS);
    expect(trains).toMatchObject({ stateful: true, outside: 0, late: 0, closures: 0 });
    expect(trains!.entered).toBeGreaterThan(10);
    expect(riders!.bus.boarded).toBeGreaterThan(0);

    const off = transitDay({}, disruptions, side);
    expect(off.transit!.buses).toBeNull();
    expect(off.transit!.trains).toMatchObject({ stateful: false, delayS: null });
    expect(off.transit!.riders).toMatchObject({ bus: { boarded: 0 } });
    const runs = [off, r].map(stored);
    const sections = dayReport(runs).split('\n## ');
    expect(sections[0]).toBe(dayTable([runs[0]!]));
    expect(sections.slice(1).map((section) => section.split('\n')[0])).toEqual([
      'Cars, buses-trains',
      'Cars, on less off',
      'Buses',
      'Trains',
      'Riders',
    ]);
    for (const section of sections.slice(1)) {
      const [header, , ...rows] = section.split('\n').filter((line) => line.startsWith('|'));
      for (const line of rows) {
        expect(cells(line)).toHaveLength(cells(header!).length);
        if (cells(header!).includes('Sums')) expect(['close', '-']).toContain(cells(line).at(-1));
      }
    }
    // A run cut before its first full hour has no columns, and no difference.
    const cut: StoredRun = { ...runs[1]!, hours: [], transit: null, finished: false } as StoredRun;
    expect(dayReport([runs[0]!, cut])).toContain('| buses-trains | - | - | - |');
  },
);

test('a run without transit has the table it had', () => {
  const r = transitDay({});
  expect(dayReport([stored(r)])).toBe(dayTable([stored(r)]));
});

test('a bus is not a car trip in the table', () => {
  // Without mode choice the same cars, whatever runs.
  const cars = { choice: false, scale: 0.1 };
  const off = transitDay(cars);
  const on = transitDay({ ...cars, buses: true });
  expect(on.transit!.buses!.done).toBeGreaterThan(10);
  expect(on.requested).toBe(off.requested);
  expect(on.hours.map(({ completed, failed }) => completed + failed)).toEqual(
    off.hours.map(({ completed, failed }) => completed + failed),
  );
  expect(on.stateHash).not.toBe(off.stateHash);

  // Line 1's buses before a light that is never green: they stand at the head of their lanes, in
  // their own columns and not in the cars'.
  const { city, lines } = transitTown();
  const { path } = city.transit.lines[lines.cross]!.patterns[0]!;
  if (path?.kind !== 'roads') throw new Error('no path');
  const roads = Object.values(city.roads);
  const node = city.nodes[city.roads[path.roads[0]!]!.to]!;
  const arms = roads.filter(({ to, lanes }) => to === node.id && lanes.length === 1);
  Object.assign(node, {
    control: 'signal',
    signal: {
      offsetS: 0,
      amberS: 3,
      allRedS: 2,
      // Red for ten hours, then every arm on its own.
      phases: [
        { durationS: 36000, groups: [] },
        ...arms.map((arm) => ({
          durationS: 20,
          groups: roads
            .filter(({ from, to }) => from === node.id && to !== arm.from)
            .map(({ id }) => ({ from: arm.id, to: id })),
        })),
      ],
    },
  });
  const stuck = runDay(city, { ...options, city: 'stuck', scale: 0, toH: 8, buses: true });
  if (!stuck.finished) throw new Error('cut');
  const { buses } = stuck.transit!;
  expect(openSums(stuck.transit!)).toEqual([]);
  expect(buses!.longestStand.s).toBeGreaterThan(900);
  expect(buses!.cancelled.blocked).toBeGreaterThan(0);
  expect(stuck).toMatchObject({ requested: 0, respawns: 0, stalledHeads: 0, drains: true });
});
