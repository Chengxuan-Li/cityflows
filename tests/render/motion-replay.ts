// TASK-523 follow-up: the page's vehicle motion replayed in Node. An engine's snapshots go to
// `VehiclePoses` on the page's schedule (`ui/map-view.tsx`: a pull at most every 80 ms of wall
// time, answered a little later; the shown moment moved on by `MotionClock` at the EMA'd rate;
// a fallback correction blended over a mocked wall clock), and the moving cars' drawn positions
// are followed
// 60 frames a second. Reversals and jumps are counted as `bench/motion-smoothness.ts` counts them
// on screen, at about 2.5 px a metre (the cars it follows in its 3D view 1.2 km out).
import type { CompiledCity } from '../../src/network';
import { MotionClock } from '../../src/render/motion-clock';
import { VehiclePoses, type Segment } from '../../src/render/vehicle-pose';
import type { VehicleSnapshot } from '../../src/render/types';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';

interface ReplayEngine {
  readonly timeS: number;
  step(): unknown;
  snapshot(debug?: undefined, options?: { vehiclesOnly?: boolean }): VehicleSnapshot;
}

export interface ReplayOptions {
  /** The simulated seconds a wall second brings (the speed reached). */
  rate: number;
  /** The speed chosen (the page caps the age's rate at it); the reached rate by default. */
  chosen?: number;
  seconds?: number;
  /** How unevenly the worker's steps fall, as a share of a pull's simulated time. */
  jitter?: number;
  /** Most cars followed (moving faster than 3 m/s at the start). */
  cars?: number;
  verbose?: boolean;
  /** Screen pixels a metre: the bench's 1 px and 3 px limits in metres (about 2.5 px a metre
   * for the cars it follows in the 3D view 1.2 km out). */
  pxPerM?: number;
  /** Restart the frame's wall time at a snapshot's arrival (the page before this fix). */
  arrivalResetsFrame?: boolean;
}

export interface ReplayResult {
  cars: number;
  carFrames: number;
  snapshots: number;
  reversals: number;
  jumps: number;
  causes: Record<string, number>;
}

type Internals = {
  segments: Segment[];
  distances: Float64Array;
  glides: Uint8Array;
  u0: Float64Array;
  u1: Float64Array;
  m0: Float32Array;
  m1: Float32Array;
  glideFromS: number;
  glideToS: number;
};

export function replayMotion(
  engine: ReplayEngine,
  compiled: CompiledCity,
  options: ReplayOptions,
): ReplayResult {
  const { rate, seconds = 15, jitter = 0.25, cars = 40, verbose = false, pxPerM = 2.5 } = options;
  const chosen = options.chosen ?? rate;
  let clock = 0;
  const realNow = performance.now;
  performance.now = () => clock;
  try {
    const poses = new VehiclePoses();
    poses.setGeometry(compiled, DEFAULT_SIM_PARAMS.laneChangeDurationS);
    const internals = poses as unknown as Internals;
    // A small deterministic generator for the worker's and the answer's timing.
    let seed = 12345;
    const random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) as number;
    const startS = engine.timeS;
    let workerS = startS;
    const workerAt = (ms: number) => {
      // The worker's time when it answers: the rate reached, unevenly, never backwards.
      const target = startS + (ms / 1000) * rate + (random() - 0.5) * jitter * rate * 0.08;
      workerS = Math.max(workerS, target);
      while (engine.timeS + 1e-9 < workerS) engine.step();
      return engine.snapshot(undefined, { vehiclesOnly: true });
    };

    const first = workerAt(0);
    poses.update(first);
    const state = { ageS: 0, rate: 0 };
    const motion = new MotionClock();
    motion.arrive(first.timeS, true);
    let snapshotTime = first.timeS,
      snapshotArrival = 0,
      lastFrame = 0,
      pullStarted = 0,
      pending = NaN,
      snapshots = 1;
    const followed: number[] = [];
    for (let i = 0; i < first.count && followed.length < cars; i++)
      if (first.speed[i]! > 3 && first.poseLane![i]! < 0) followed.push(first.id[i]!);
    const tracks = new Map<number, { x: number; y: number; t: number }[]>(
      followed.map((id) => [id, []]),
    );
    // What each frame looked like, for the causes.
    const notes = new Map<number, string[]>(followed.map((id) => [id, []]));
    const pose = { x: 0, y: 0, heading: 0 };
    const frameMs = 1000 / 60;
    let previous: VehicleSnapshot = first;
    let prevSegments = internals.segments.slice();
    let prevDistances = internals.distances.slice();
    let prevAge = 0;
    for (let frame = 1; frame <= seconds * 60; frame++) {
      const now = frame * frameMs;
      let arrived = '';
      if (pending <= now) {
        clock = pending;
        const snapshot = workerAt(pending);
        prevSegments = internals.segments.slice();
        prevDistances = internals.distances.slice();
        previous = poses.snapshot!;
        poses.update(snapshot);
        snapshots++;
        if (snapshot.timeS > snapshotTime && pending > snapshotArrival) {
          const r = Math.min(
            chosen,
            (snapshot.timeS - snapshotTime) / ((pending - snapshotArrival) / 1000),
          );
          state.rate = state.rate > 0 ? state.rate + 0.3 * (r - state.rate) : r;
        }
        snapshotArrival = pending;
        snapshotTime = snapshot.timeS;
        motion.arrive(snapshot.timeS, true);
        if (options.arrivalResetsFrame) lastFrame = pending;
        pending = NaN;
        arrived = 'new';
      }
      clock = now;
      const elapsedS = Math.max(0, now - lastFrame) / 1000;
      lastFrame = now;
      const before = state.ageS;
      // As `ui/map-view.tsx` moves the shown moment on.
      motion.advance(elapsedS, state.rate > 0 ? Math.min(state.rate, chosen) : chosen);
      const snapshot = poses.snapshot!;
      state.ageS = motion.shownS - snapshot.timeS;
      const index = new Map<number, number>();
      // A frame, as the renderers draw one (every car here).
      poses.beginFrame(state.ageS);
      for (let i = 0; i < snapshot.count; i++) {
        poses.at(i, state.ageS, pose);
        index.set(snapshot.id[i]!, i);
      }
      for (const id of followed) {
        const i = index.get(id);
        const track = tracks.get(id)!;
        if (i === undefined) {
          track.push({ x: NaN, y: NaN, t: now });
          notes.get(id)!.push('gone');
          continue;
        }
        poses.at(i, state.ageS, pose);
        track.push({ x: pose.x, y: pose.y, t: now });
        let note = `${arrived ? 'snap' : 'mid'} ${Math.round(now - snapshotArrival)}ms age ${state.ageS.toFixed(2)}`;
        if (arrived) {
          note +=
            ` glide ${internals.glides[i]} u ${internals.u0[i]!.toFixed(1)}->${internals.u1[i]!.toFixed(1)}` +
            ` m ${internals.m0[i]!.toFixed(1)}->${internals.m1[i]!.toFixed(1)} span ${internals.glideFromS.toFixed(2)}..${internals.glideToS.toFixed(2)}`;
          if (verbose && !internals.glides[i]) {
            const seg = (s?: Segment | null) =>
              s
                ? 'fromLane' in s
                  ? `m${s.idx}(${s.fromLane}->${s.toLane})`
                  : `l${s.idx}[out ${s.out.join(',')}]`
                : '-';
            const d = (
              internals as unknown as { drawnSegment: Segment[]; drawnAlong: Float64Array }
            ).drawnSegment[id];
            note += ` FROM ${seg(d)} @${(internals as unknown as { drawnAlong: Float64Array }).drawnAlong[id]!.toFixed(1)}/${d?.lengthM.toFixed(1)} TO ${seg(internals.segments[i])} @${internals.distances[i]!.toFixed(1)}`;
          }
          const j = previous.id.indexOf(id);
          if (j >= 0) {
            const segment = prevSegments[j]!;
            const reach = prevDistances[j]! + previous.speed[j]! * prevAge;
            const clamped = reach >= segment.lengthM;
            const changed = segment !== internals.segments[i];
            // Where the new snapshot has the car against where it was drawn, along its heading.
            const along =
              (snapshot.x[i]! - track.at(-2)!.x) * Math.cos(snapshot.heading[i]!) +
              (snapshot.y[i]! - track.at(-2)!.y) * Math.sin(snapshot.heading[i]!);
            const gap = Math.hypot(
              snapshot.x[i]! - track.at(-2)!.x,
              snapshot.y[i]! - track.at(-2)!.y,
            );
            note +=
              ` ${clamped ? 'clamped' : 'free'} ${changed ? 'next-seg' : 'same-seg'}` +
              ` corr ${along.toFixed(1)}m${gap > 15 ? ' dropped' : ''}` +
              ` v ${previous.speed[j]!.toFixed(1)}->${snapshot.speed[i]!.toFixed(1)}`;
          }
        } else if (before === state.ageS) note += ' capped';
        notes.get(id)!.push(note);
      }
      prevAge = state.ageS;
      if (Number.isNaN(pending) && now - pullStarted >= 80) {
        pullStarted = now;
        pending = now + 2 + random() * 28;
      }
    }

    let carFrames = 0,
      reversals = 0,
      jumps = 0;
    const causes: Record<string, number> = {};
    const cause = (kind: string, note: string) => {
      const key = `${kind} ${note.split(' ')[0]}${note.includes('clamped') ? ' clamped' : ''}${note.includes('next-seg') ? ' next-seg' : ''}${note.includes('dropped') ? ' dropped' : ''}${note.includes('capped') ? ' capped' : ''}${/corr -/.test(note) ? ' back-corr' : ''}`;
      causes[key] = (causes[key] ?? 0) + 1;
    };
    for (const id of followed) {
      const track = tracks.get(id)!;
      const note = notes.get(id)!;
      for (let k = 2; k < track.length; k++) {
        const [a, b, c] = [track[k - 2]!, track[k - 1]!, track[k]!];
        if (!Number.isFinite(a.x + b.x + c.x)) continue;
        carFrames++;
        const ax = b.x - a.x,
          ay = b.y - a.y,
          bx = c.x - b.x,
          by = c.y - b.y;
        const reversed = ax * bx + ay * by < 0 && Math.hypot(bx, by) * pxPerM > 1;
        const va = Math.hypot(ax, ay) / (b.t - a.t),
          vb = Math.hypot(bx, by) / (c.t - b.t);
        const jumped = va * pxPerM > 0.002 && vb > 3 * va && Math.hypot(bx, by) * pxPerM > 3;
        if (reversed) reversals++;
        if (jumped) jumps++;
        // The frame that drew the reversal or jump, and the one before (where a snapshot may
        // have come in).
        if (reversed)
          cause(
            'rev',
            note[k]!.startsWith('snap')
              ? note[k]!
              : note[k - 1]!.startsWith('snap')
                ? note[k - 1]!
                : note[k]!,
          );
        if (jumped)
          cause(
            'jump',
            note[k]!.startsWith('snap')
              ? note[k]!
              : note[k - 1]!.startsWith('snap')
                ? note[k - 1]!
                : note[k]!,
          );
        if (verbose && (reversed || jumped))
          console.log(
            `  car ${id} f${k} ${reversed ? 'REV' : ''}${jumped ? 'JUMP' : ''} ` +
              `step ${Math.hypot(ax, ay).toFixed(2)}->${Math.hypot(bx, by).toFixed(2)} m | ` +
              `${note[k - 1]} | ${note[k]}`,
          );
      }
    }
    return { cars: followed.length, carFrames, snapshots, reversals, jumps, causes };
  } finally {
    performance.now = realNow;
  }
}
