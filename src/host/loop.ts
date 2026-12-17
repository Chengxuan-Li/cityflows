import type { Metrics, TrafficEngine } from '../sim/types';
import type { HostEvent, MetricsSample } from './protocol';

const tickMs = 100;
const maxStepsPerTick = 25;
/** TASK-523: a tick steps for at most this long, then lets the worker answer its messages (the
 * page's snapshot request above all) before stepping on. Unbounded, a large place's 25 steps of
 * ~60 ms held every snapshot for 1.5 s: the map showed the city in jumps, seconds apart. */
const workBudgetMs = 40;
const stepEpsilon = 1e-8;

interface LoopOptions {
  dtS: number;
  endS: number;
  now: () => number; // monotonic milliseconds
  emit: (event: HostEvent) => void;
  afterStep?: () => void;
}

type LoopEngine = Pick<TrafficEngine, 'timeS' | 'step'> & {
  metrics(): Pick<Metrics, 'trips' | 'meanDelayS' | 'parking'>;
};

export function createPlayLoop(
  engine: LoopEngine,
  { dtS, endS, now, emit, afterStep }: LoopOptions,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastTickMs = 0;
  let lastEmitMs = 0;
  let stepsSinceEmit = 0;
  let accountedMs = 0;
  let multiplier = 1;
  let budget = 0;
  let stepsPerSecond = 0;
  let finished = false;
  const series: MetricsSample[] = [];
  let nextSampleS = engine.timeS + 60;

  function sample() {
    const { trips, meanDelayS, parking } = engine.metrics();
    series.push({
      timeS: engine.timeS,
      driving: trips.driving,
      queued: trips.queuedOrigin + trips.queuedDestination,
      completed: trips.completed,
      meanDelayS,
      ...(parking.facilities.length
        ? {
            parkingOccupancy: Object.fromEntries(
              parking.facilities.map(({ id, occupied }) => [id, occupied]),
            ),
          }
        : {}),
    });
  }
  sample();

  function pause() {
    clearTimeout(timer);
    timer = undefined;
    stepsPerSecond = 0;
  }

  function accrue(wallMs: number) {
    budget += ((wallMs - accountedMs) * multiplier) / (1000 * dtS);
    accountedMs = wallMs;
  }

  function remainingSteps() {
    // Round up to the first fixed step at or after the end, allowing for clock arithmetic.
    return Math.max(0, Math.ceil((endS - engine.timeS) / dtS - stepEpsilon));
  }

  function advance(steps: number) {
    const count = Math.min(steps, remainingSteps());
    let remaining = count;
    // Split large manual steps too: each sample describes its actual minute, not the final state.
    while (remaining > 0) {
      const untilSample = Math.max(1, Math.ceil((nextSampleS - engine.timeS) / dtS - stepEpsilon));
      const batch = Math.min(remaining, untilSample, afterStep ? 1 : Infinity);
      engine.step(batch);
      afterStep?.();
      remaining -= batch;
      if (engine.timeS + stepEpsilon >= nextSampleS) {
        sample();
        nextSampleS += 60;
      }
    }
    return count;
  }

  function finishIfDone() {
    if (finished || remainingSteps() > 0) return;
    finished = true;
    pause();
    emit({ type: 'finished', timeS: engine.timeS });
  }

  function tick() {
    timer = undefined;
    let busy = false;
    try {
      const wallMs = now();
      lastTickMs = wallMs;
      accrue(wallMs);
      const due = Math.floor(budget + stepEpsilon);
      const limit = Math.min(due, maxStepsPerTick);
      let steps = 0;
      // One step at a time while the tick's work budget lasts (the same steps as a batch).
      while (steps < limit) {
        const done = advance(1);
        if (!done) break;
        steps += done;
        if (now() - wallMs >= workBudgetMs) {
          busy = steps < limit;
          break;
        }
      }
      // Retain fractional steps and, when the work budget cut the tick short, the steps it owed
      // (at most a tick's worth at this speed, so a slow place still drops what it can't keep up
      // with); other whole steps the worker couldn't keep up with are dropped.
      const owed = busy ? Math.min(limit - steps, (tickMs * multiplier) / (1000 * dtS)) : 0;
      budget = Math.max(0, budget - due + owed);
      stepsSinceEmit += steps;
      // Ticks come back to back while the worker is behind; the page hears of them ten a second.
      const sinceEmitMs = wallMs - lastEmitMs;
      if (sinceEmitMs >= tickMs - stepEpsilon) {
        stepsPerSecond = (stepsSinceEmit * 1000) / sinceEmitMs;
        stepsSinceEmit = 0;
        lastEmitMs = wallMs;
        emit({
          type: 'tick',
          timeS: engine.timeS,
          achievedMultiplier: stepsPerSecond * dtS,
          counts: engine.metrics().trips,
        });
      }
      finishIfDone();
    } catch (error) {
      pause();
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (finished) return;
    // Behind: straight on once queued messages are answered. Else at the next tenth of a second.
    timer = setTimeout(tick, busy ? 0 : Math.max(0, lastTickMs + tickMs - now()));
  }

  return {
    play() {
      if (timer !== undefined || finished) return;
      finishIfDone();
      if (finished) return;
      lastTickMs = lastEmitMs = accountedMs = now();
      stepsSinceEmit = 0;
      budget = 0;
      timer = setTimeout(tick, tickMs);
    },
    pause,
    setSpeed(value: number) {
      if (timer !== undefined) accrue(now());
      multiplier = value;
    },
    step(steps: number) {
      advance(steps);
      finishIfDone();
    },
    get stepsPerSecond() {
      return stepsPerSecond;
    },
    metricsSeries: () => series.slice(),
  };
}
