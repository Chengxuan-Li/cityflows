import { expect, test } from 'vitest';
import { operatingCrossing } from '../../src/fixtures/operating-crossings';
import { compileRail } from '../../src/network/rail';
import { railTimetable } from '../../src/network/trams';
import { createStatefulMover } from '../../src/sim/trains/stateful';

// TASK-480: the stateful trains' hash covers what steers them: when a train first asked for the
// track ahead and was refused (the order of entry, giving way at the edge), and since when it has
// stood (a crossing ahead opens again).
test('T480 the trains hash changes with when a train asked and since when it stood', () => {
  const rail = compileRail(operatingCrossing())!;
  const mover = createStatefulMover(rail, railTimetable(rail), [12], 0.1, 0);
  const { trains } = mover;
  const none = new Uint8Array(rail.facilities!.length);
  while (!trains.active().length) mover.step(trains.timeS, none);
  const run = trains.active()[0]!;
  const hash = trains.hash();
  for (const key of ['askedS', 'stoodS'] as const) {
    const was = run[key];
    run[key] = 12.5;
    expect(trains.hash(), key).not.toBe(hash);
    run[key] = was;
  }
  expect(trains.hash()).toBe(hash);
});
