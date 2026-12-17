import { expect, test } from 'vitest';
import { workload } from '../../bench/workloads';
import { compile } from '../../src/network';
import { MotionClock } from '../../src/render/motion-clock';
import { createEngine } from '../../src/sim/engine';
import { limit } from '../timeouts';
import { replayMotion } from './motion-replay';

// TASK-523 follow-up: at x20 the full Lübeck region reached x10, and the 3D bench counted 4% of
// car-frames running back and 3.5% jumping. Carried on from the newest snapshot at a steady rate,
// a car ran past where the next (unevenly timed) snapshot put it, or stopped short at its lane's
// end, and each correction showed. Replayed here on the page's schedule (`motion-replay.ts`).
function town() {
  const { city, scenario, trips } = workload('town');
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const engine = createEngine();
  engine.load({ compiled: result.compiled, trips, scenario });
  while (engine.timeS < scenario.startS + 1200) engine.step();
  return { engine, compiled: result.compiled };
}

test(
  'TASK-523: at x10 reached, with snapshots unevenly timed, no car runs back or jumps',
  () => {
    const { engine, compiled } = town();
    // As uneven as the page measured at x20 on the full region (a snapshot's moment off the
    // steady rate by 0.6 of a pull, rms). Before: 0.7% of car-frames ran back; and with the
    // frame stunted at each snapshot's arrival, 4.8% jumped.
    const r = replayMotion(engine, compiled, { rate: 9.8, chosen: 20, jitter: 1.5 });
    expect(r.cars).toBeGreaterThan(20);
    expect(r.carFrames).toBeGreaterThan(10_000);
    expect(r.reversals / r.carFrames).toBeLessThan(0.001);
    expect(r.jumps / r.carFrames).toBeLessThan(0.001);
  },
  limit(60_000),
);

test(
  'TASK-523: at x1 the motion stays smooth',
  () => {
    const { engine, compiled } = town();
    const r = replayMotion(engine, compiled, { rate: 1, jitter: 1.5 });
    expect(r.carFrames).toBeGreaterThan(10_000);
    expect(r.reversals).toBe(0);
    expect(r.jumps).toBe(0);
  },
  limit(60_000),
);

test('TASK-523: the shown moment never runs back and settles behind the newest snapshot', () => {
  const clock = new MotionClock();
  let wallMs = 0,
    workerS = 1000,
    seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  const rate = 10;
  const lags: number[] = [];
  let lastStep = NaN;
  let steepest = 0;
  for (let frame = 0; frame < 600; frame++) {
    wallMs += 1000 / 60;
    if (frame % 5 === 0) {
      // A snapshot about every 80 ms, its moment uneven by up to half an interval.
      workerS = Math.max(workerS, 1000 + (wallMs / 1000) * rate + (random() - 0.5) * 0.4);
      clock.arrive(Math.round(workerS * 10) / 10, true);
    }
    const before = clock.shownS;
    const shown = clock.advance(1 / 60, rate);
    if (Number.isFinite(before)) {
      expect(shown).toBeGreaterThanOrEqual(before);
      const step = shown - before;
      if (frame > 120 && Number.isFinite(lastStep)) steepest = Math.max(steepest, step / lastStep);
      lastStep = step;
    }
    if (frame > 300) lags.push(workerS - shown);
  }
  const mean = lags.reduce((a, b) => a + b, 0) / lags.length;
  // About one and a half snapshot intervals (0.8 s of the run each) behind.
  expect(mean).toBeGreaterThan(0.8);
  expect(mean).toBeLessThan(2);
  // The pace changes gradually: no frame moves on much more than the one before.
  expect(steepest).toBeLessThan(1.2);
});
