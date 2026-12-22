import { expect, test } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { createEngine } from '../../src/sim/engine';
import { scenario, setup, trips } from './fixtures';

// TASK-523: the showcase gate reads each vehicle's wait every simulated second through
// `waitingS`, which must answer as `inspect` does, queued at an origin, driving or done.
test('waitingS answers as inspect(id)?.waitingS for every trip, every minute', () => {
  const city = grid5x5();
  const engine = createEngine();
  engine.load({ compiled: setup(city), scenario: scenario(), trips: trips(city, 600, 1) });
  let queued = 0;
  let waiting = 0;
  for (let minute = 0; minute < 60; minute++) {
    engine.step(600);
    for (let id = 1; id <= 601; id++) {
      const detail = engine.inspect(id);
      expect(engine.waitingS(id)).toBe(detail?.waitingS ?? null);
      if (detail?.state.startsWith('queued')) queued++;
      if (detail && detail.waitingS > 0) waiting++;
    }
  }
  // The comparison covered queued and waiting vehicles, not only free-flowing ones.
  expect(queued).toBeGreaterThan(0);
  expect(waiting).toBeGreaterThan(0);
});
