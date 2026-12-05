import { expect, test } from 'vitest';
import { cases as jam } from '../../bench/capacity/jam';
import { runOnce } from '../../bench/capacity/harness';
import { limit } from '../timeouts';

// TASK-490: with `driver.letWaitingHeadIn` a driver who can still stop lets in the head of a
// conflicting movement that has stood at its line for a minute, waiting for its traffic or for room
// on the lane both want. J1 (give way) and J2 (no sign): the minor road turns into a jammed major
// road whose cars take every gap; without the option its heads are respawned (TASK-434).
const run = (id: string, letWaitingHeadIn: boolean) =>
  runOnce(
    jam.find((c) => c.id === id)!,
    1,
    {
      warmupS: 300,
      windowS: 300,
      driver: { letWaitingHeadIn },
    },
  );

test.each(['J1', 'J2'])(
  '%s: a jammed road lets in a side street that has waited',
  (id) => {
    const off = run(id, false);
    expect(off.respawns).toBeGreaterThan(0);
    const on = run(id, true);
    expect(on.respawns).toBe(0);
    expect(on.overlaps).toBe(0);
    expect(on.flow.minor).toBeGreaterThan(off.flow.minor!);
    expect(on.flow.major).toBeGreaterThan(on.flow.minor!);
    expect(run(id, true).hash).toBe(on.hash);
  },
  limit(120_000),
);
