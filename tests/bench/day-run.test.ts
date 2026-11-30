import { expect, test } from 'vitest';
import { dayTable, runDay, type DayOptions, type DayRun } from '../../bench/day-run';
import { grid5x5 } from '../../src/fixtures/grid5x5';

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
