/**
 * TASK-577: the tiled page's day clock, seconds since local midnight, for what runs the whole day
 * (trains, trams, aircraft, the light) while the car traffic runs a window of it (the core's
 * `startS` to `endS`, the morning peak). See docs/decisions/2026-12-26-day-clock.md.
 *
 * - Inside the window the clock is the car run's: the latest snapshot's time, run on at the
 *   snapshot's speed for at most `LEAD_MS` after it came (a snapshot comes every 100 ms), so it
 *   moves every frame; never back by less than a snapshot's worth while the cars play; exactly the
 *   car time while they are paused.
 * - Outside it the clock runs itself at the same speed, under the same play and pause, and wraps
 *   at 24:00. Running into the window it stops at its start and waits for the car run there.
 * - Entering the window at a time the car run is not at (set there, or a new morning after the
 *   run has ended), the clock holds while the car run is moved there (`seek`), then follows it.
 *   Within `sameS` of the car run's time it takes that time instead.
 * - Before the traffic is in (no window or no snapshot yet) it holds; without traffic it runs.
 * - TASK-587: a window of the whole day (a day's replay, day.ts) is the car run's at every time:
 *   the clock follows it across midnight, where both wrap.
 */

export const DAY_S = 86_400;
export const wrapDay = (s: number) => ((s % DAY_S) + DAY_S) % DAY_S;

/** The car run's window, seconds of the day (the core's meta). */
export interface CarWindow {
  startS: number;
  endS: number;
}

/** The car run as its latest snapshot gives it. */
export interface CarClock {
  timeS: number;
  playing: boolean;
  speed: number;
  /** Wall ms since the snapshot came. */
  ageMs: number;
  /** The last seek the worker had made when it sent the snapshot (0: none). */
  seek: number;
}

/** TASK-587: the window is the whole day (the car run wraps at midnight with the clock). */
export const wholeDay = (w: CarWindow | null) => !!w && w.endS - w.startS >= DAY_S;

export const inWindow = (w: CarWindow | null, timeS: number) =>
  wholeDay(w) || (!!w && timeS >= w.startS && timeS < w.endS);

/** How far `a` is from `b` on the clock: the shorter way round in a whole day's window. */
const apart = (w: CarWindow | null, a: number, b: number) =>
  wholeDay(w) ? Math.min(wrapDay(a - b), wrapDay(b - a)) : Math.abs(a - b);

/** How far past the latest snapshot the clock runs while the cars play, wall ms. */
const LEAD_MS = 150;
/** Entering the window, car time this close to the day's is taken as it: half a second of wall
 * time at the speed, at least 0.5 s (the car run played on a few ticks before it was paused, or
 * a slow frame moved the clock past the first snapshot). */
const sameS = (speed: number) => Math.max(0.5, speed * 0.5);

export interface DayStep {
  timeS: number;
  /** The cars are shown: the clock is the car run's. */
  cars: boolean;
  /** Whether the car run should play. */
  carPlaying: boolean;
  /** A seek to send to the worker, on the step that asks for it. */
  seek: { id: number; timeS: number } | null;
}

export function createDayClock(startS: number, nowMs: number) {
  let timeS = wrapDay(startS);
  let atMs = nowMs;
  let playing = true;
  let speed = 1;
  let mode: 'own' | 'car' | 'seek' = 'own';
  let seekId = 0;

  /** The own clock to `nowMs`, stopping at the window's start when it runs into it. */
  function advance(nowMs: number, window: CarWindow | null) {
    const runS = playing ? (speed * Math.max(0, nowMs - atMs)) / 1000 : 0;
    atMs = nowMs;
    if (runS <= 0) return;
    const toStart = window && !wholeDay(window) ? wrapDay(window.startS - timeS) : Infinity;
    timeS = toStart > 0 && toStart <= runS ? window!.startS : wrapDay(timeS + runS);
  }

  return {
    get playing() {
      return playing;
    },
    get speed() {
      return speed;
    },
    /** The car run is being moved to the clock's time (it holds meanwhile). */
    get seeking() {
      return mode === 'seek';
    },
    play(nowMs: number) {
      if (mode === 'own') atMs = nowMs;
      playing = true;
    },
    pause(nowMs: number, window: CarWindow | null = null) {
      if (mode === 'own') advance(nowMs, window);
      playing = false;
    },
    setSpeed(next: number, nowMs: number, window: CarWindow | null = null) {
      if (mode === 'own') advance(nowMs, window);
      speed = next;
    },
    /** The clock to `s` (wrapped); the car run is moved there if it lies in the window. */
    set(s: number, nowMs: number) {
      timeS = wrapDay(s);
      atMs = nowMs;
      mode = 'own';
    },
    /** The clock at `nowMs`, and what the car run should do. `traffic`: the tiles carry traffic
     * (null while not known). */
    step(
      nowMs: number,
      window: CarWindow | null,
      car: CarClock | null,
      traffic: boolean | null,
    ): DayStep {
      if (traffic !== false && (!window || !car)) {
        atMs = nowMs;
        return { timeS, cars: false, carPlaying: playing, seek: null };
      }
      if (mode === 'seek') {
        atMs = nowMs;
        if (car!.seek < seekId) return { timeS, cars: false, carPlaying: playing, seek: null };
        mode = 'car';
      }
      if (mode === 'car') {
        let t = car!.timeS;
        const whole = wholeDay(window);
        if (car!.playing) {
          t += (car!.speed * Math.min(Math.max(0, car!.ageMs), LEAD_MS)) / 1000;
          const behind = whole ? wrapDay(timeS - t) : timeS - t;
          if (behind > 0 && behind < car!.speed * 0.3) t = timeS;
        }
        timeS = whole ? wrapDay(t) : Math.min(t, window!.endS);
        atMs = nowMs;
        if (inWindow(window, timeS)) return { timeS, cars: true, carPlaying: playing, seek: null };
        // The run's end: on alone from here.
        mode = 'own';
        return { timeS, cars: false, carPlaying: false, seek: null };
      }
      advance(nowMs, window);
      if (!inWindow(window, timeS)) return { timeS, cars: false, carPlaying: false, seek: null };
      if (apart(window, car!.timeS, timeS) <= sameS(speed)) {
        mode = 'car';
        timeS = car!.timeS;
        return { timeS, cars: true, carPlaying: playing, seek: null };
      }
      mode = 'seek';
      return { timeS, cars: false, carPlaying: playing, seek: { id: ++seekId, timeS } };
    },
  };
}
export type DayClock = ReturnType<typeof createDayClock>;
