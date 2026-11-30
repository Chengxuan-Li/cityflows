import { expect, test } from 'vitest';
import { cases as jam } from '../../bench/capacity/jam';
import { cases as ring } from '../../bench/capacity/ring';
import { cases as roundabout } from '../../bench/capacity/roundabout';
import { runOnce, type CapacityCase } from '../../bench/capacity/harness';

// TASK-434: a car that outranks a stream is not passed by it without end.
const run = (cases: CapacityCase[], id: string) =>
  runOnce(
    cases.find((c) => c.id === id)!,
    1,
    { warmupS: 300, windowS: 300 },
  );

test('circulating cars pass a saturated entry, and the entry still flows', () => {
  const { flow, respawns } = run(roundabout, 'R1@400');
  expect(respawns).toBe(0);
  expect(flow.circulating).toBeGreaterThan(250);
  expect(flow.bottleneck).toBeGreaterThan(500);
});

test('a ring with four saturated arms keeps moving', () => {
  const { flow, respawns } = run(ring, 'R3');
  expect(respawns).toBe(0);
  for (const arm of ['south', 'east', 'north', 'west']) expect(flow[arm], arm).toBeGreaterThan(300);
});

test.each(['J1', 'J2'])('%s: a jammed road still lets its side street in', (id) => {
  const { flow, respawns } = run(jam, id);
  expect(respawns).toBe(0);
  expect(flow.minor).toBeGreaterThan(20);
  expect(flow.major).toBeGreaterThan(flow.minor!);
});
