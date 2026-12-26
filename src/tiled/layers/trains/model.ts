import type { TrainCategory } from '../../../importers/gtfs/gtfs';
import { categoryRuns, DAY_S, legDistance, TUNNEL, type GeoTile, type TrainsIndex } from './files';

/**
 * TASK-578: what the page reads from the trains' files (files.ts): where each train of the day is
 * at a time and how its cars lie, and what a board shows. Pure: the view (view.ts) and the tests
 * use it alike.
 */

/** A point on the network with the rail top's height: x, z the world's (the frame's x, y), y up. */
export interface TrackPoint {
  x: number;
  y: number;
  z: number;
  /** Whether its piece is in a tunnel. */
  tunnel: boolean;
  /** The way the run goes there, world x and z (a unit vector; set by `pointAt` only). */
  hx?: number;
  hz?: number;
}

export interface TrainCarPose {
  /** The car's middle, its front and rear points on the track (0.4 of its length each way). */
  middle: TrackPoint;
  front: TrackPoint;
  rear: TrackPoint;
}

export interface TrainAt {
  trip: number;
  category: TrainCategory;
  /** The head's run and place in it, and its speed. */
  run: number;
  headM: number;
  speedMps: number;
  /** Standing at a call. */
  standing: boolean;
}

export class TrainsModel {
  /** Per run (global): its first state's place in `states`, and each state's start along it. */
  private readonly runCum: Float64Array;
  private readonly runLength: Float64Array;
  /** Per piece: its tile's key index (into `tileKeys`). */
  readonly pieceTile: Int32Array;
  readonly tileKeys: string[];
  /** The loaded geometry tiles by tile index. */
  private readonly tiles: (GeoTile | undefined)[] = [];
  private readonly tileIndex = new Map<string, number>();
  private readonly scratch = { piece: 0, along: 0, forward: true };
  /** Per trip: its first and last times shown (`STANDING_S` included). */
  readonly tripStart: Float64Array;
  readonly tripEnd: Float64Array;

  constructor(readonly index: TrainsIndex) {
    const { runStates, states, pieceLength, runFrom, runTo } = index;
    const runs = runStates.length - 1;
    this.runCum = new Float64Array(states.length + runs);
    this.runLength = new Float64Array(runs);
    for (let r = 0; r < runs; r++) {
      const a = runStates[r]!,
        b = runStates[r + 1]!;
      let s = 0;
      for (let k = a; k < b; k++) {
        this.runCum[k + r] = s;
        const state = states[k]!,
          len = pieceLength[state >> 1]!,
          fwd = (state & 1) === 1;
        const from = k === a ? runFrom[r]! : fwd ? 0 : len;
        const to = k === b - 1 ? runTo[r]! : fwd ? len : 0;
        s += Math.abs(to - from);
      }
      this.runCum[b + r] = s;
      this.runLength[r] = s;
    }
    this.tileKeys = Object.keys(index.meta.tiles);
    this.tileKeys.forEach((key, i) => this.tileIndex.set(key, i));
    this.pieceTile = new Int32Array(pieceLength.length).fill(-1);
    this.tileKeys.forEach((key, t) => {
      const [first, count] = index.meta.tiles[key]!;
      this.pieceTile.fill(t, first, first + count);
    });
    const trips = index.tripPattern.length;
    this.tripStart = new Float64Array(trips);
    this.tripEnd = new Float64Array(trips);
    for (let t = 0; t < trips; t++) {
      this.tripStart[t] = index.times[index.tripTimes[t]!]!;
      this.tripEnd[t] = index.times[index.tripTimes[t + 1]! - 1]!;
    }
  }

  addTile(tile: GeoTile) {
    this.tiles[this.tileIndex.get(tile.key)!] = tile;
  }
  dropTile(key: string) {
    this.tiles[this.tileIndex.get(key)!] = undefined;
  }
  hasTile(key: string) {
    return !!this.tiles[this.tileIndex.get(key) ?? -1];
  }

  /** The service day's times a moment of the day may be: itself and the night's past 24:00. */
  private static moments = (timeS: number) => {
    const t = ((timeS % DAY_S) + DAY_S) % DAY_S;
    return [t, t + DAY_S];
  };

  /** Every train shown at `timeS` (seconds since midnight). */
  trainsAt(timeS: number): TrainAt[] {
    const out: TrainAt[] = [];
    const [t0, t1] = TrainsModel.moments(timeS);
    for (let trip = 0; trip < this.tripStart.length; trip++) {
      const s = this.tripStart[trip]!,
        e = this.tripEnd[trip]!;
      const t = s <= t0! && t0! <= e ? t0! : s <= t1! && t1! <= e ? t1! : NaN;
      if (Number.isNaN(t)) continue;
      out.push(this.trainOf(trip, t));
    }
    return out;
  }

  /** Trip `trip` at service time `t` (within its shown times). */
  trainOf(trip: number, t: number): TrainAt {
    const ix = this.index;
    const pattern = ix.tripPattern[trip]!;
    const category = ix.meta.categories[ix.tripCategory[trip]!]!;
    const c0 = ix.patternCalls[pattern]!,
      c1 = ix.patternCalls[pattern + 1]!;
    const r0 = ix.patternRuns[pattern]!;
    const times = ix.tripTimes[trip]!;
    const arr = (k: number) => ix.times[times + 2 * k]!,
      dep = (k: number) => ix.times[times + 2 * k + 1]!;
    const n = c1 - c0;
    let k = 0;
    while (k < n - 1 && t >= arr(k + 1)) k++;
    if (t < dep(k) || k === n - 1)
      return {
        trip,
        category,
        run: r0 + ix.callRun[c0 + k]!,
        headM: ix.callAt[c0 + k]!,
        speedMps: 0,
        standing: true,
      };
    const from = ix.callLeaveAt[c0 + k]!,
      to = ix.callAt[c0 + k + 1]!;
    const duration = arr(k + 1) - dep(k);
    const accel = categoryRuns[category].accel;
    const tau = t - dep(k);
    const d = legDistance(to - from, duration, accel, tau);
    const speed = (legDistance(to - from, duration, accel, tau + 0.5) - d) / 0.5;
    return {
      trip,
      category,
      run: r0 + ix.callRun[c0 + k + 1]!,
      headM: from + d,
      speedMps: speed,
      standing: false,
    };
  }

  runLengthOf(run: number) {
    return this.runLength[run]!;
  }

  /** The piece and the distance along it at `m` along run `run` (clamped to the run). */
  locate(
    run: number,
    m: number,
    out: { piece: number; along: number; forward: boolean } = { piece: 0, along: 0, forward: true },
  ): { piece: number; along: number; forward: boolean } {
    const ix = this.index;
    const a = ix.runStates[run]!,
      b = ix.runStates[run + 1]!;
    const at = Math.max(0, Math.min(this.runLength[run]!, m));
    let lo = a,
      hi = b - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.runCum[mid + run]! <= at) lo = mid;
      else hi = mid - 1;
    }
    const state = ix.states[lo]!,
      piece = state >> 1,
      forward = (state & 1) === 1,
      len = ix.pieceLength[piece]!;
    const from = lo === a ? ix.runFrom[run]! : forward ? 0 : len;
    const into = at - this.runCum[lo + run]!;
    out.piece = piece;
    out.along = forward ? from + into : from - into;
    out.forward = forward;
    return out;
  }

  /** The tile index of the piece at `m` along `run`. */
  tileAt(run: number, m: number) {
    return this.pieceTile[this.locate(run, m).piece]!;
  }

  /** The point at `m` along `run`, or null where its tile is not loaded. */
  pointAt(run: number, m: number, out?: TrackPoint): TrackPoint | null {
    const { piece, along } = this.locate(run, m, this.scratch);
    const tile = this.tiles[this.pieceTile[piece]!];
    if (!tile) return null;
    const p = piece - tile.first;
    const a = tile.pointStart[p]!,
      b = tile.pointStart[p + 1]! - 1;
    // The geometry's length differs from the index's by its rounding: along it by share.
    const len = this.index.pieceLength[piece]!;
    const geo = tile.along[b]!;
    const s = len > 0 ? (along / len) * geo : 0;
    let lo = a,
      hi = b;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (tile.along[mid]! <= s) lo = mid;
      else hi = mid;
    }
    const span = tile.along[hi]! - tile.along[lo]!;
    const f = span > 0 ? Math.max(0, Math.min(1, (s - tile.along[lo]!) / span)) : 0;
    const result = out ?? { x: 0, y: 0, z: 0, tunnel: false };
    result.x = tile.x[lo]! + (tile.x[hi]! - tile.x[lo]!) * f;
    result.z = tile.y[lo]! + (tile.y[hi]! - tile.y[lo]!) * f;
    result.y = tile.z[lo]! + (tile.z[hi]! - tile.z[lo]!) * f;
    result.tunnel = (this.index.pieceFlags[piece]! & TUNNEL) !== 0;
    const dx = (tile.x[hi]! - tile.x[lo]!) * (this.scratch.forward ? 1 : -1),
      dz = (tile.y[hi]! - tile.y[lo]!) * (this.scratch.forward ? 1 : -1);
    const d = Math.hypot(dx, dz) || 1;
    result.hx = dx / d;
    result.hz = dz / d;
    return result;
  }

  /** The cars of a train into `out` (grown as needed, its points reused): car 0 at the head,
   * each its pitch behind the one before; `ok[i]` whether car i's points are all loaded. */
  carsInto(train: TrainAt, out: TrainCarPose[], ok: boolean[]): number {
    const { cars, pitchM } = categoryRuns[train.category];
    const half = (pitchM - 0.7) * 0.4;
    const point = (): TrackPoint => ({ x: 0, y: 0, z: 0, tunnel: false });
    for (let i = 0; i < cars; i++) {
      const car = (out[i] ??= { middle: point(), front: point(), rear: point() });
      const m = train.headM - pitchM * (i + 0.5);
      ok[i] =
        !!this.pointAt(train.run, m, car.middle) &&
        !!this.pointAt(train.run, m + half, car.front) &&
        !!this.pointAt(train.run, m - half, car.rear);
    }
    return cars;
  }

  /** The cars of a train: car 0 at the head, each its pitch behind the one before. */
  carsOf(train: TrainAt): (TrainCarPose | null)[] {
    const { cars, pitchM } = categoryRuns[train.category];
    const out: (TrainCarPose | null)[] = [];
    const half = (pitchM - 0.7) * 0.4;
    for (let i = 0; i < cars; i++) {
      const m = train.headM - pitchM * (i + 0.5);
      const middle = this.pointAt(train.run, m),
        front = this.pointAt(train.run, m + half),
        rear = this.pointAt(train.run, m - half);
      out.push(middle && front && rear ? { middle, front, rear } : null);
    }
    return out;
  }

  /** The next departures from a board (`files.ts` `boardKey`) after `timeS`: line, category,
   * destination, and when (seconds of the day). */
  departures(key: string, timeS: number, count = 3) {
    const board = this.index.meta.boards[key];
    if (!board) return null;
    const ix = this.index;
    const [t0] = TrainsModel.moments(timeS);
    const rows: { line: string; category: TrainCategory; dest: string; departureS: number }[] = [];
    const byPattern = this.tripsByPattern();
    for (const [pattern, call] of board.calls)
      for (const trip of byPattern.get(pattern) ?? []) {
        const dep = ix.times[ix.tripTimes[trip]! + 2 * call + 1]!;
        // A departure past 24:00 shows the night after; one before the moment, tomorrow's.
        let when = dep % DAY_S;
        if (when < t0!) when += DAY_S;
        rows.push({
          line: ix.meta.lines[ix.tripLine[trip]!]!,
          category: ix.meta.categories[ix.tripCategory[trip]!]!,
          dest: ix.meta.places[ix.tripDest[trip]!]!,
          departureS: when,
        });
      }
    rows.sort((a, b) => a.departureS - b.departureS || a.line.localeCompare(b.line));
    return { header: board.header, rows: rows.slice(0, count) };
  }

  private byPattern: Map<number, number[]> | null = null;
  private tripsByPattern() {
    if (!this.byPattern) {
      this.byPattern = new Map();
      for (let t = 0; t < this.index.tripPattern.length; t++) {
        const p = this.index.tripPattern[t]!;
        const list = this.byPattern.get(p) ?? [];
        list.push(t);
        this.byPattern.set(p, list);
      }
    }
    return this.byPattern;
  }
}

/** A board's row as the display draws it (render3d/stations.ts: 54 px monospace, about 23
 * characters): time, line, destination. */
export function boardRow(row: { line: string; departureS: number; dest: string }) {
  const s = Math.floor(row.departureS) % DAY_S;
  const hh = String(Math.floor(s / 3600)).padStart(2, '0'),
    mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const line = row.line.replace(/\s+/g, '').slice(0, 6);
  return `${hh}:${mm} ${line.padEnd(5)} ${shortPlace(row.dest)}`.slice(0, 24);
}

/** A destination as a board writes it: Frankfurt as `F` (as the local feed names its stops),
 * `Hauptbahnhof` as `Hbf`. */
export function shortPlace(name: string) {
  return name
    .replace(/^Frankfurt(\s*\((Main|M)\)|\s+am Main|\s)\s*/, 'F ')
    .replace(/Hauptbahnhof/g, 'Hbf')
    .replace(/\s+/g, ' ')
    .trim();
}
