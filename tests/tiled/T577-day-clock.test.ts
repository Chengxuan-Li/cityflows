import { describe, expect, it } from 'vitest';
import { createDayClock, type CarClock, type CarWindow } from '../../src/tiled/day-clock';

// TASK-577: the tiled page's day clock against a stand-in car run: a worker that plays at the
// speed it is told, stops at the window's end and moves where it is sought, as worker.ts does.

const H = 3600;
const window: CarWindow = { startS: 7 * H, endS: 10 * H };

/** A car run as the worker runs it, a snapshot every 100 ms. */
function carRun(atS: number) {
  const run = { timeS: atS, playing: true, speed: 1, seek: 0, sentMs: 0 };
  return {
    run,
    /** The worker's tick to `nowMs`; returns the snapshot as the page sees it at `nowMs`. */
    tick(nowMs: number, lastMs: number): CarClock {
      if (run.playing) {
        run.timeS = Math.min(run.timeS + (run.speed * (nowMs - lastMs)) / 1000, window.endS);
        if (run.timeS >= window.endS) run.playing = false;
      }
      return { timeS: run.timeS, playing: run.playing, speed: run.speed, ageMs: 0, seek: run.seek };
    },
  };
}

/** The page's loop (view.ts `syncDay`) for `ms` of wall time in 16 ms frames, the worker's
 * ticks every 100 ms. Returns the day times seen. */
function drive(
  clock: ReturnType<typeof createDayClock>,
  car: ReturnType<typeof carRun>,
  from: number,
  ms: number,
) {
  const seen: { t: number; cars: boolean }[] = [];
  let snapshot: CarClock | null = null;
  let snapMs = from;
  for (let now = from; now <= from + ms; now += 16) {
    if (!snapshot || now - snapMs >= 100) {
      snapshot = car.tick(now, snapMs);
      snapMs = now;
    }
    const step = clock.step(now, window, { ...snapshot, ageMs: now - snapMs }, true);
    if (step.seek) {
      car.run.timeS = step.seek.timeS;
      car.run.seek = step.seek.id;
      snapshot = null;
    }
    car.run.playing = step.carPlaying && car.run.timeS < window.endS;
    seen.push({ t: step.timeS, cars: step.cars });
  }
  return seen;
}

describe('TASK-577 the day clock', () => {
  it('T577-day-clock holds before the traffic is in, then follows the car run inside its window', () => {
    const clock = createDayClock(7.5 * H, 0);
    expect(clock.step(5000, null, null, null).timeS).toBe(7.5 * H);
    expect(clock.step(9000, window, null, true).timeS).toBe(7.5 * H);
    const car = carRun(7.5 * H);
    const seen = drive(clock, car, 9000, 10_000);
    expect(seen.every((s) => s.cars)).toBe(true);
    // It moves every frame and never back, and stays within a snapshot of the cars' time.
    for (let k = 1; k < seen.length; k++) expect(seen[k]!.t).toBeGreaterThan(seen[k - 1]!.t);
    expect(Math.abs(seen.at(-1)!.t - car.run.timeS)).toBeLessThan(0.2);
    expect(seen.at(-1)!.t).toBeCloseTo(7.5 * H + 10, 0);
  });

  it('T577-day-clock runs on alone past the window, hides the cars, and pauses the car run', () => {
    const clock = createDayClock(10 * H - 2, 0);
    clock.setSpeed(10, 0);
    const car = carRun(10 * H - 2);
    car.run.speed = 10;
    const seen = drive(clock, car, 0, 3000);
    const after = seen.filter((s) => s.t >= 10 * H);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((s) => !s.cars)).toBe(true);
    expect(seen.filter((s) => s.t < 10 * H).every((s) => s.cars)).toBe(true);
    // 3 s at ×10: 28 s past the end.
    expect(seen.at(-1)!.t).toBeCloseTo(10 * H + 28, 0);
    expect(car.run.playing).toBe(false);
  });

  it('T577-day-clock pauses and plays, and its speed applies outside the window', () => {
    const clock = createDayClock(12 * H, 0);
    const car = carRun(7 * H);
    clock.setSpeed(60, 0);
    let seen = drive(clock, car, 0, 1000);
    expect(seen.at(-1)!.t).toBeCloseTo(12 * H + 60, 0);
    expect(seen.every((s) => !s.cars)).toBe(true);
    clock.pause(1000, window);
    seen = drive(clock, car, 1000, 2000);
    expect(seen.every((s) => Math.abs(s.t - (12 * H + 60)) < 1.5)).toBe(true);
    clock.play(3000);
    seen = drive(clock, car, 3000, 1000);
    expect(seen.at(-1)!.t).toBeCloseTo(12 * H + 120, -1);
  });

  it('T577-day-clock wraps at 24:00 and meets the next morning at the window start', () => {
    const clock = createDayClock(23.99 * H, 0);
    clock.setSpeed(3600, 0);
    // The car run ended the day before.
    const car = carRun(10 * H);
    car.run.playing = false;
    const seen = drive(clock, car, 0, 8000);
    // Past midnight: small times.
    const wrapped = seen.findIndex((s) => s.t < H);
    expect(wrapped).toBeGreaterThan(0);
    // It stopped at 07:00 exactly, the car run was sought there, then the cars show from 07:00.
    const first = seen.find((s) => s.cars)!;
    expect(first.t).toBeGreaterThanOrEqual(7 * H);
    expect(first.t).toBeLessThan(7 * H + 400);
    expect(seen.some((s) => s.t === 7 * H && !s.cars)).toBe(true);
    expect(car.run.seek).toBe(1);
    // The first time at or past 07:00 after midnight is 07:00 itself: the clock stopped there.
    expect(seen.slice(wrapped).find((s) => s.t >= 7 * H)!.t).toBe(7 * H);
    expect(seen.filter((s) => s.t > 7 * H && s.t < 10 * H).every((s) => s.cars)).toBe(true);
  });

  it('T577-day-clock set inside the window seeks the car run there and waits for it', () => {
    const clock = createDayClock(7.5 * H, 0);
    const car = carRun(7.5 * H);
    drive(clock, car, 0, 500);
    clock.set(9 * H, 600);
    const step = clock.step(600, window, { ...car.tick(600, 500), ageMs: 0 }, true);
    expect(step.seek).toEqual({ id: 1, timeS: 9 * H });
    expect(step.cars).toBe(false);
    // An old snapshot (before the seek) is not the new time: it holds there.
    const held = clock.step(700, window, { ...car.tick(700, 600), ageMs: 0, seek: 0 }, true);
    expect(held.timeS).toBe(9 * H);
    expect(held.cars).toBe(false);
    car.run.timeS = 9 * H;
    car.run.seek = 1;
    const seen = drive(clock, car, 800, 1000);
    expect(seen.every((s) => s.cars)).toBe(true);
    expect(seen.at(-1)!.t).toBeCloseTo(9 * H + 1, 0);
    // Set outside it: the cars go, the clock runs alone from there.
    clock.set(23 * H, 2000);
    expect(clock.step(2000, window, null, false).cars).toBe(false);
    expect(clock.step(3000, window, null, false).timeS).toBeCloseTo(23 * H + 1, 5);
  });

  it('T577-day-clock without traffic runs its own clock', () => {
    const clock = createDayClock(8 * H, 0);
    expect(clock.step(2000, null, null, false).timeS).toBeCloseTo(8 * H + 2, 5);
  });
});
