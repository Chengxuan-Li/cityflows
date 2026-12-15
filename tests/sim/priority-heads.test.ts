import { expect, test } from 'vitest';
import { cases as jam } from '../../bench/capacity/jam';
import { cases as ring } from '../../bench/capacity/ring';
import { cases as roundabout } from '../../bench/capacity/roundabout';
import { runOnce, type CapacityCase } from '../../bench/capacity/harness';
import { limit } from '../timeouts';

// TASK-445: with `driver.waitingHeadKeepsClaim` a car that outranks a stream is not passed by it
// without end. Off, the cases are the run before the option to the bit (hashes of 62c41234), with
// TASK-490's `letWaitingHeadIn` (on by default since 2026-12-03) and TASK-523's `anticipation` (on
// by default since 2026-12-15) off too, as they were then. Re-pinned for TASK-540 (smooth stops at
// junctions), which the option does not touch.
const run = (cases: CapacityCase[], id: string, waitingHeadKeepsClaim = true) =>
  runOnce(
    cases.find((c) => c.id === id)!,
    1,
    {
      warmupS: 300,
      windowS: 300,
      driver: {
        waitingHeadKeepsClaim,
        ...(!waitingHeadKeepsClaim && { letWaitingHeadIn: false, anticipation: false }),
      },
    },
  );

test('circulating cars pass a saturated entry, and the entry still flows', () => {
  const { flow, respawns, overlaps } = run(roundabout, 'R1@400');
  expect(respawns).toBe(0);
  expect(overlaps).toBe(0);
  expect(flow.circulating).toBeGreaterThan(250);
  expect(flow.bottleneck).toBeGreaterThan(500);
});

test('a ring with four saturated arms keeps moving', () => {
  const { flow, respawns, overlaps, hash } = run(ring, 'R3');
  expect(respawns).toBe(0);
  expect(overlaps).toBe(0);
  for (const arm of ['south', 'east', 'north', 'west']) expect(flow[arm], arm).toBeGreaterThan(300);
  expect(run(ring, 'R3').hash).toBe(hash);
});

test.each(['J1', 'J2'])('%s: a jammed road still lets its side street in', (id) => {
  const { flow, respawns, overlaps } = run(jam, id);
  expect(respawns).toBe(0);
  expect(overlaps).toBe(0);
  expect(flow.minor).toBeGreaterThan(20);
  expect(flow.major).toBeGreaterThan(flow.minor!);
});

test.each([
  ['R1@400', roundabout, 1427960615],
  ['R3', ring, 489933511],
  ['J1', jam, 2865690777],
  ['J2', jam, 612531896],
] as const)(
  '%s with the option off equals the run before it',
  (id, cases, pin) => expect(run([...cases], id, false).hash).toBe(pin),
  limit(60_000),
);
