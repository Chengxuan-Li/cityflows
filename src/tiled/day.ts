import type { Core, CoreInput } from './core';
import type { CoreRecords, CoreRunner } from './core-run';
import { arraysOf, encodeTiled, type TiledFile } from './format';

/**
 * TASK-587 (docs/decisions/2026-12-26-day-traffic.md): the car traffic of a whole day, replayed.
 *
 * The core runner (core-run.ts) runs the day offline, from a warm-up through the next night, and
 * each trip's way along its route is kept as keyframes: the free-flow time it has covered
 * (`coveredS`, as the runner places it) at times, linear between them, flat where it waits. The
 * day's files are a network file (`core.bin.gz`, kind `cityflows-tiled-day`: each road's free-flow
 * time and the cell it drives in as a record, the cells' neighbours and hulls, and the slices'
 * counts) and a slice file a `sliceS` of the clock (`day/<k>.bin.gz`): every trip on the road in
 * the slice, with the part of its route it drives then and its keyframes there. The page's worker
 * reads the slices the clock needs and places the cars from them (`createDayReplay`): any time of
 * the day opens at once, the same whatever the camera does, and the day wraps at midnight with
 * the same trips going on, as a trip's keyframes run on across 24:00.
 */

export const DAY_NETWORK_KIND = 'cityflows-tiled-day';
export const DAY_SLICE_KIND = 'cityflows-tiled-day-slice';
export const DAY_S = 86_400;
const TENTHS = 10;

export const wrapDay = (s: number) => ((s % DAY_S) + DAY_S) % DAY_S;
/** The slice of clock time `s` (wrapped). */
export const sliceAt = (s: number, sliceS: number) => Math.floor(wrapDay(s) / sliceS);

export interface DayMeta {
  /** The car window: the whole day. */
  startS: 0;
  endS: typeof DAY_S;
  sliceS: number;
  slices: number;
  /** The run time the shown day starts at: before it the run warms up (the trips of the night
   * driven a day early), and from there it runs a day and on until the last of them arrives. */
  seamS: number;
  /** The runner's step and the keyframes' sampling and tolerance (free-flow seconds). */
  dtS: number;
  sampleS: number;
  toleranceS: number;
  trips: number;
  /** Trips departed and arrived since midnight before each slice. */
  departedBefore: number[];
  doneBefore: number[];
  source: Record<string, string | number>;
}

export interface DayNetworkInput {
  meta: DayMeta;
  freeFlowS: ArrayLike<number>;
  /** The cell a road is driven in as a record (its cell, not by an airside), -1 for none. */
  recordCell: Int32Array;
  neighbours: readonly (readonly number[])[];
  hulls: readonly (readonly { x: number; y: number }[])[];
  /** TASK-590: the roads a road leads to (the routes' graph, `RoadNet`'s edges), by which the
   * slices name a route's roads after its first as turns. Without, the slices list every road. */
  successors?: Successors;
}

/** The roads each road leads to: road `r`'s are `to[start[r]]` to `to[start[r + 1] - 1]`. */
export interface Successors {
  start: ArrayLike<number>;
  to: ArrayLike<number>;
}

/** TASK-590: a turn that is not one of the road before's successors (none in a routed trip's
 * route): the road follows in full among the slice's `escapes`. */
const ESCAPE = 255;

export function encodeDayNetwork(input: DayNetworkInput) {
  const neighbourOffsets = new Uint32Array(input.neighbours.length + 1);
  input.neighbours.forEach((l, c) => (neighbourOffsets[c + 1] = neighbourOffsets[c]! + l.length));
  const hullOffsets = new Uint32Array(input.hulls.length + 1);
  input.hulls.forEach((ring, c) => (hullOffsets[c + 1] = hullOffsets[c]! + ring.length));
  const successors: Record<string, Uint8Array> = {};
  if (input.successors) {
    // Each road's count, and its successors as zigzag varints from its own index (near, mostly).
    const { start, to } = input.successors;
    const roads = input.freeFlowS.length;
    const count = new Uint8Array(roads);
    const bytes: number[] = [];
    for (let r = 0; r < roads; r++) {
      const n = start[r + 1]! - start[r]!;
      if (n > 255) throw new Error(`Road ${r} leads to ${n} roads`);
      count[r] = n;
      for (let e = start[r]!; e < start[r + 1]!; e++) pushVarint(bytes, zigzag(to[e]! - r));
    }
    successors.successorCount = count;
    successors.successors = Uint8Array.from(bytes);
  }
  return encodeTiled(DAY_NETWORK_KIND, input.meta, {
    roadFreeFlowS: Float32Array.from(input.freeFlowS),
    recordCell: input.recordCell,
    neighbourOffsets,
    neighbours: Int32Array.from(input.neighbours.flat()),
    hullOffsets,
    hullXy: Float32Array.from(input.hulls.flatMap((ring) => ring.flatMap((p) => [p.x, p.y]))),
    ...successors,
  });
}

export function decodeDayNetwork(file: TiledFile) {
  if (file.kind !== DAY_NETWORK_KIND) throw new Error(`Not a day's network: ${file.kind}`);
  const arrays = arraysOf(file, {
    roadFreeFlowS: Float32Array,
    recordCell: Int32Array,
    neighbourOffsets: Uint32Array,
    neighbours: Int32Array,
    hullOffsets: Uint32Array,
    hullXy: Float32Array,
  });
  let successors: { start: Uint32Array; to: Int32Array } | null = null;
  if (file.arrays.successorCount) {
    const { successorCount: count, successors: bytes } = arraysOf(file, {
      successorCount: Uint8Array,
      successors: Uint8Array,
    });
    const start = new Uint32Array(count.length + 1);
    for (let r = 0; r < count.length; r++) start[r + 1] = start[r]! + count[r]!;
    const to = new Int32Array(start[count.length]!);
    const reader = varintReader(bytes);
    for (let r = 0; r < count.length; r++)
      for (let e = start[r]!; e < start[r + 1]!; e++) to[e] = r + unzig(reader.next());
    if (!reader.done()) throw new Error("Day's network: successors' bytes left over");
    successors = { start, to };
  }
  return { meta: file.meta as DayMeta, ...arrays, successors };
}
export type DayNetwork = ReturnType<typeof decodeDayNetwork>;

// Varints: unsigned, 7 bits a byte; signed ones zigzagged.
function pushVarint(out: number[], value: number) {
  let v = value;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}
const zigzag = (v: number) => (v >= 0 ? v * 2 : -v * 2 - 1);
const unzig = (v: number) => (v % 2 ? -(v + 1) / 2 : v / 2);
function varintReader(bytes: Uint8Array) {
  let at = 0;
  return {
    next() {
      let v = 0;
      let scale = 1;
      for (;;) {
        const b = bytes[at++]!;
        v += (b & 0x7f) * scale;
        if (b < 0x80) return v;
        scale *= 0x80;
      }
    },
    done: () => at === bytes.length,
  };
}

/** The route drives from its first road (flag), to its last, departs in the slice, arrives. */
export const FIRST = 1;
export const LAST = 2;
export const BEGINS = 4;
export const ENDS = 8;

/** A trip in a slice, times from the slice's start and covered time from its sub-route's start,
 * seconds. */
export interface SliceEntry {
  id: number;
  flags: number;
  /** Its departure (scheduled) less the slice's start plus the covered time at its sub-route's
   * start: its delay at slice time `s` is `s - lagS - c(s)`. */
  lagS: number;
  roads: ArrayLike<number>;
  t: ArrayLike<number>;
  c: ArrayLike<number>;
}

/** A slice's file. TASK-590: with the network's `successors`, a sub-route is its first road (a
 * zigzag varint from the entry before's first, `firsts`) and a turn a road after it (its index
 * among the road before's successors, `turns`): a sixth of the bytes of every road listed. */
export function encodeDaySlice(
  k: number,
  startS: number,
  entries: readonly SliceEntry[],
  successors?: Successors,
) {
  const id = new Uint32Array(entries.length);
  const flags = new Uint8Array(entries.length);
  const lag = new Int32Array(entries.length);
  const roadCount = new Uint32Array(entries.length);
  const keyCount = new Uint32Array(entries.length);
  const roads: number[] = [];
  const turns: number[] = [];
  const escapes: number[] = [];
  const times: number[] = [];
  const covered: number[] = [];
  let lastId = -1;
  let lastRoad = 0;
  const turn = (from: number, to: number) => {
    for (let e = successors!.start[from]!; e < successors!.start[from + 1]!; e++)
      if (successors!.to[e] === to) return e - successors!.start[from]!;
    return -1;
  };
  entries.forEach((e, i) => {
    if (e.id <= lastId) throw new Error('A slice lists its trips by id, ascending');
    id[i] = e.id - lastId - 1;
    lastId = e.id;
    flags[i] = e.flags;
    lag[i] = Math.round(e.lagS * TENTHS);
    roadCount[i] = e.roads.length;
    if (successors && e.roads.length) {
      pushVarint(roads, zigzag(e.roads[0]! - lastRoad));
      lastRoad = e.roads[0]!;
      for (let r = 1; r < e.roads.length; r++) {
        const t = turn(e.roads[r - 1]!, e.roads[r]!);
        if (t >= 0 && t < ESCAPE) turns.push(t);
        else {
          turns.push(ESCAPE);
          pushVarint(escapes, e.roads[r]!);
        }
      }
    } else
      for (let r = 0; r < e.roads.length; r++) {
        pushVarint(roads, zigzag(e.roads[r]! - lastRoad));
        lastRoad = e.roads[r]!;
      }
    keyCount[i] = e.t.length;
    let t = 0;
    let c = 0;
    for (let j = 0; j < e.t.length; j++) {
      const tt = Math.round(e.t[j]! * TENTHS);
      const cc = Math.round(e.c[j]! * TENTHS);
      if (j === 0) {
        pushVarint(times, zigzag(tt));
        pushVarint(covered, zigzag(cc));
      } else {
        if (tt < t || cc < c) throw new Error('Keyframes go back');
        pushVarint(times, tt - t);
        pushVarint(covered, cc - c);
      }
      t = tt;
      c = cc;
    }
  });
  return encodeTiled(
    DAY_SLICE_KIND,
    { slice: k, startS, count: entries.length, ...(successors && { turns: true }) },
    {
      id,
      flags,
      lag,
      roadCount,
      keyCount,
      ...(successors
        ? {
            firsts: Uint8Array.from(roads),
            turns: Uint8Array.from(turns),
            escapes: Uint8Array.from(escapes),
          }
        : { roads: Uint8Array.from(roads) }),
      times: Uint8Array.from(times),
      covered: Uint8Array.from(covered),
    },
  );
}

/** A slice as the replay reads it: each trip's sub-route with its roads' start in covered time
 * (`cum`, from the network's free-flow times), its keyframes in seconds from the slice's start.
 * TASK-590: the times in single precision (a slice's are under a few hours, kept to tenths: off by
 * under a millisecond), half the memory of a slice of the peak at a 15 % share. */
export function decodeDaySlice(file: TiledFile, network: DayNetwork) {
  const steps = decodeDaySliceSteps(file, network);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * TASK-590: `decodeDaySlice` a part at a time, yielding after each `entries` trips: a slice of the
 * morning at a 15 % share (some 115,000 trips, 7 million roads) takes a third of a second to
 * decode, which the worker spreads over its ticks for the slice it reads ahead.
 */
export function* decodeDaySliceSteps(file: TiledFile, network: DayNetwork, entries = 8000) {
  if (file.kind !== DAY_SLICE_KIND) throw new Error(`Not a day's slice: ${file.kind}`);
  const meta = file.meta as { slice: number; startS: number; count: number; turns?: boolean };
  const a = arraysOf(file, {
    id: Uint32Array,
    flags: Uint8Array,
    lag: Int32Array,
    roadCount: Uint32Array,
    keyCount: Uint32Array,
    times: Uint8Array,
    covered: Uint8Array,
  });
  const turned = meta.turns
    ? arraysOf(file, { firsts: Uint8Array, turns: Uint8Array, escapes: Uint8Array })
    : null;
  const succ = network.successors;
  if (turned && !succ) throw new Error('Day slice in turns, the network without successors');
  const n = meta.count;
  const ff = network.roadFreeFlowS;
  const id = new Int32Array(n);
  const lagS = new Float32Array(n);
  const roadOffsets = new Uint32Array(n + 1);
  const keyOffsets = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) {
    id[i] = (i ? id[i - 1]! : -1) + a.id[i]! + 1;
    lagS[i] = a.lag[i]! / TENTHS;
    roadOffsets[i + 1] = roadOffsets[i]! + a.roadCount[i]!;
    keyOffsets[i + 1] = keyOffsets[i]! + a.keyCount[i]!;
  }
  const roads = new Int32Array(roadOffsets[n]!);
  /** Each road's start in covered time from its sub-route's start; one more a trip (its end). */
  const cum = new Float32Array(roadOffsets[n]! + n);
  const rr = varintReader(turned ? turned.firsts : arraysOf(file, { roads: Uint8Array }).roads);
  const er = turned && varintReader(turned.escapes);
  let lastRoad = 0;
  let lastFirst = 0;
  let k = 0;
  const turns = turned?.turns;
  const start = succ?.start;
  const to = succ?.to;
  for (let i = 0; i < n; i++) {
    if (i % entries === entries - 1) yield;
    let sum = 0;
    const r0 = roadOffsets[i]!,
      r1 = roadOffsets[i + 1]!;
    if (!turns) {
      for (let r = r0; r < r1; r++) {
        lastRoad += unzig(rr.next());
        roads[r] = lastRoad;
        cum[r + i] = sum;
        sum += ff[lastRoad]!;
      }
    } else if (r1 > r0) {
      // The first road, then each turn (the loop the slices of a 15 % share spend their time in).
      lastRoad = lastFirst += unzig(rr.next());
      roads[r0] = lastRoad;
      cum[r0 + i] = 0;
      sum = ff[lastRoad]!;
      for (let r = r0 + 1; r < r1; r++) {
        const t = turns[k++]!;
        lastRoad = t === ESCAPE ? er!.next() : to![start![lastRoad]! + t]!;
        roads[r] = lastRoad;
        cum[r + i] = sum;
        sum += ff[lastRoad]!;
      }
    }
    cum[r1 + i] = sum;
  }
  if (turned && (k !== turned.turns.length || !er!.done()))
    throw new Error('Day slice: turns left over');
  const t = new Float32Array(keyOffsets[n]!);
  const c = new Float32Array(keyOffsets[n]!);
  const tr = varintReader(a.times);
  const cr = varintReader(a.covered);
  for (let i = 0; i < n; i++) {
    if (i % (4 * entries) === 4 * entries - 1) yield;
    let tt = 0;
    let cc = 0;
    for (let k = keyOffsets[i]!; k < keyOffsets[i + 1]!; k++) {
      tt = k === keyOffsets[i] ? unzig(tr.next()) : tt + tr.next();
      cc = k === keyOffsets[i] ? unzig(cr.next()) : cc + cr.next();
      t[k] = tt / TENTHS;
      c[k] = cc / TENTHS;
    }
  }
  if (!rr.done() || !tr.done() || !cr.done()) throw new Error('Day slice: bytes left over');
  return {
    slice: meta.slice,
    startS: meta.startS,
    count: n,
    id,
    flags: a.flags,
    lagS,
    roadOffsets,
    roads,
    cum,
    keyOffsets,
    t,
    c,
  };
}
export type DaySlice = ReturnType<typeof decodeDaySlice>;

/**
 * The cars at clock time `timeS` from its slice: each trip on the road then (from its first
 * keyframe to before its last), ascending by id, placed on its sub-route by its covered time.
 * `cursor` keeps each trip's keyframe and road from the call before (a slice is read forward).
 */
export function sliceRecords(
  slice: DaySlice,
  network: DayNetwork,
  timeS: number,
  cursor: { key: Int32Array; road: Int32Array; atS: number },
): CoreRecords & { departed: number; done: number } {
  const s = timeS - slice.startS;
  const { count: n, keyOffsets: ko, t, c, roadOffsets: ro, roads, cum, flags } = slice;
  if (s < cursor.atS) {
    cursor.key.fill(0);
    cursor.road.fill(0);
  }
  cursor.atS = s;
  const ids: number[] = [];
  const road: number[] = [];
  const along: number[] = [];
  const next: number[] = [];
  const cell: number[] = [];
  const waiting: number[] = [];
  const delay: number[] = [];
  let departed = 0;
  let done = 0;
  const ff = network.roadFreeFlowS;
  for (let i = 0; i < n; i++) {
    const first = ko[i]!,
      last = ko[i + 1]! - 1;
    if (flags[i]! & BEGINS && t[first]! <= s) departed++;
    if (flags[i]! & ENDS && t[last]! <= s) done++;
    if (s < t[first]! || s >= t[last]!) continue;
    let k = Math.max(first, cursor.key[i]!);
    while (k + 1 < last && t[k + 1]! <= s) k++;
    cursor.key[i] = k;
    const dt = t[k + 1]! - t[k]!;
    const dc = c[k + 1]! - c[k]!;
    const covered = dt > 0 ? c[k]! + (dc * (s - t[k]!)) / dt : c[k]!;
    // The road: the last whose start the covered time has passed.
    const base = ro[i]! + i;
    const roadsIn = ro[i + 1]! - ro[i]!;
    let r = Math.min(Math.max(0, cursor.road[i]!), roadsIn - 1);
    while (r + 1 < roadsIn && cum[base + r + 1]! <= covered) r++;
    while (r > 0 && cum[base + r]! > covered) r--;
    cursor.road[i] = r;
    // A wait (a flat stretch) stands at the end of the road it waits on, as the runner has it: at
    // an exit, or before a cell it is to enter (the keyframes are kept to tenths).
    let at = -1;
    const flat = dt > 0 && dc === 0;
    if (flat && r > 0 && covered - cum[base + r]! < SNAP_S) {
      r--;
      at = 1;
    } else if (flat && cum[base + r + 1]! - covered < SNAP_S) at = 1;
    const id = roads[ro[i]! + r]!;
    const length = ff[id]!;
    if (at < 0) at = length > 0 ? Math.min(1, Math.max(0, (covered - cum[base + r]!) / length)) : 1;
    ids.push(slice.id[i]!);
    road.push(id);
    along.push(at);
    next.push(r + 1 < roadsIn ? roads[ro[i]! + r + 1]! : -1);
    // A route's first and last road go at free flow, not as a cell's record (core-run.ts).
    const free = (r === 0 && flags[i]! & FIRST) || (r === roadsIn - 1 && flags[i]! & LAST);
    cell.push(free ? -1 : network.recordCell[id]!);
    waiting.push(flat && at === 1 ? 1 : 0);
    delay.push(s - slice.lagS[i]! - covered);
  }
  return {
    count: ids.length,
    id: Int32Array.from(ids),
    road: Int32Array.from(road),
    along: Float32Array.from(along),
    next: Int32Array.from(next),
    cell: Int32Array.from(cell),
    waiting: Uint8Array.from(waiting),
    delayS: Float32Array.from(delay),
    departed,
    done,
  };
}

/** A wait's covered time this close to a road's end stands at that end (tenths kept). */
const SNAP_S = 0.06;

/** FNV-1a over the cars as drawn (id, road, along to 1/1000), the replay's identity. */
export function recordsHash(records: CoreRecords) {
  let h = 0x811c9dc5;
  const word = (value: number) => {
    for (let shift = 0; shift < 32; shift += 8) {
      h ^= (value >>> shift) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
  };
  for (let i = 0; i < records.count; i++) {
    word(records.id[i]!);
    word(records.road[i]!);
    word(Math.round(records.along[i]! * 1000));
  }
  return h >>> 0;
}

/**
 * Offline: a trip's covered time as keyframes from samples (time ascending): within
 * `toleranceS` of every sample, linear between keyframes and never going back; a wait (the runner
 * says it waits) is a flat stretch between two exact keyframes.
 */
export function createKeyframes(toleranceS: number) {
  const t: number[] = [];
  const c: number[] = [];
  let aT = 0,
    aC = 0,
    lastT = 0,
    lastC = 0,
    lastWait = false,
    lo = 0,
    hi = Infinity,
    started = false;
  const emit = (tt: number, cc: number) => {
    const v = Math.max(cc, c.at(-1) ?? -Infinity);
    if (t.length && tt <= t.at(-1)!) c[c.length - 1] = Math.max(c.at(-1)!, v);
    else {
      t.push(tt);
      c.push(v);
    }
    aT = tt;
    aC = c.at(-1)!;
    lo = 0;
    hi = Infinity;
  };
  /** The line from the anchor through the cone, at `tt`. */
  const onLine = (tt: number, value: number) => {
    if (tt <= aT) return aC;
    const slope = Math.min(hi, Math.max(lo, (value - aC) / (tt - aT)));
    return aC + slope * (tt - aT);
  };
  return {
    sample(tt: number, cc: number, wait: boolean) {
      if (!started) {
        started = true;
        emit(tt, cc);
      } else if (wait !== lastWait) {
        if (lastWait) emit(lastT, aC);
        else {
          if (lastT > aT) emit(lastT, onLine(lastT, lastC));
          emit(tt, cc);
        }
        if (lastWait) {
          const dt = tt - aT;
          lo = Math.max(0, (cc - toleranceS - aC) / dt);
          hi = (cc + toleranceS - aC) / dt;
        }
      } else if (!wait && tt > aT) {
        const dt = tt - aT;
        const nextLo = Math.max(lo, 0, (cc - toleranceS - aC) / dt);
        const nextHi = Math.min(hi, (cc + toleranceS - aC) / dt);
        if (nextLo > nextHi) {
          emit(lastT, onLine(lastT, lastC));
          const d = tt - aT;
          lo = Math.max(0, (cc - toleranceS - aC) / d);
          hi = (cc + toleranceS - aC) / d;
        } else {
          lo = nextLo;
          hi = nextHi;
        }
      }
      lastT = tt;
      lastC = cc;
      lastWait = wait;
    },
    /** The trip's end (its arrival, exact). */
    end(tt: number, cc: number) {
      if (started && lastWait) emit(lastT, aC);
      else if (started && lastT > aT) emit(lastT, onLine(lastT, lastC));
      emit(tt, cc);
      return { t, c };
    },
  };
}

/** A trip of the shown day for `sliceDay`: its route, its scheduled departure and its keyframes
 * (covered time from the route's start), in run time. */
export interface DayTripPath {
  roads: ArrayLike<number>;
  departS: number;
  t: ArrayLike<number>;
  c: ArrayLike<number>;
}

/** The last index of ascending `values` at or before `x` (0 if none). */
function atOrBefore(values: ArrayLike<number>, x: number) {
  let low = 0,
    high = values.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (values[mid]! <= x) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * Offline: the trips of the shown day (`trips`, id their index) cut into the clock's slices. Run
 * time `r` is clock time `r mod 24 h`; a slice holds every trip on the road in it, with its
 * keyframes from the last at or before the slice's start to the first at or after its end, and its
 * route from the road it is on at the start to the one after the road it is on at the end.
 */
export function sliceDay(trips: readonly DayTripPath[], ff: ArrayLike<number>, sliceS: number) {
  const slices = Math.ceil(DAY_S / sliceS);
  const entries: SliceEntry[][] = Array.from({ length: slices }, () => []);
  const departs = new Array<number>(slices + 1).fill(0);
  const arrives = new Array<number>(slices + 1).fill(0);
  trips.forEach((trip, id) => {
    const { t, c, roads } = trip;
    const n = t.length;
    const t0 = t[0]!,
      t1 = t[n - 1]!;
    departs[sliceAt(t0, sliceS) + 1]!++;
    arrives[sliceAt(t1, sliceS) + 1]!++;
    const cum = new Float64Array(roads.length + 1);
    for (let r = 0; r < roads.length; r++) cum[r + 1] = cum[r]! + ff[roads[r]!]!;
    const roadAt = (covered: number) => Math.min(roads.length - 1, atOrBefore(cum, covered));
    const coveredAt = (s: number) => {
      const k = atOrBefore(t, s);
      if (k + 1 >= n || s <= t[k]!) return c[k]!;
      return c[k]! + ((c[k + 1]! - c[k]!) * (s - t[k]!)) / (t[k + 1]! - t[k]!);
    };
    for (let day = Math.floor(t0 / DAY_S); day * DAY_S <= t1; day++)
      for (let k = 0; k < slices; k++) {
        const S = day * DAY_S + k * sliceS,
          E = S + sliceS;
        if (t0 >= E || t1 < S) continue;
        const a = t0 > S ? 0 : atOrBefore(t, S);
        let b = a;
        while (b < n - 1 && t[b]! < E) b++;
        const s0 = t0 >= S ? 0 : roadAt(coveredAt(S));
        const s1 = Math.min(roads.length - 1, roadAt(coveredAt(Math.min(E, t1))) + 1);
        const base = cum[s0]!;
        const tt: number[] = [];
        const cc: number[] = [];
        for (let j = a; j <= b; j++) {
          tt.push(t[j]! - S);
          cc.push(c[j]! - base);
        }
        entries[k]!.push({
          id,
          flags:
            (s0 === 0 ? FIRST : 0) |
            (s1 === roads.length - 1 ? LAST : 0) |
            (t0 >= S ? BEGINS : 0) |
            (t1 < E ? ENDS : 0),
          lagS: trip.departS - S + base,
          roads: Array.prototype.slice.call(roads, s0, s1 + 1) as number[],
          t: tt,
          c: cc,
        });
      }
  });
  for (let k = 0; k < slices; k++) {
    departs[k + 1]! += departs[k]!;
    arrives[k + 1]! += arrives[k]!;
  }
  return {
    entries,
    departedBefore: departs.slice(0, slices),
    doneBefore: arrives.slice(0, slices),
  };
}

/**
 * Offline: runs `runner` (on `core`, at its start) to `untilS`, sampling the trips on the road
 * every `sampleS` (after each, `each(timeS)`), and returns the path of each trip `shown` keeps (by
 * its scheduled departure), in core order: its route, its departure and its keyframes from its
 * start (its first road's share driven at its departure) to its arrival. A trip still on the road
 * at `untilS` ends there (`stuck`).
 */
export function dayPaths(
  core: Core,
  runner: CoreRunner,
  untilS: number,
  keep: { sampleS: number; toleranceS: number; shown: (departS: number) => boolean },
  each: (timeS: number) => void = () => {},
) {
  const { trips } = core;
  const ff = core.roadFreeFlowS;
  const frames: (ReturnType<typeof createKeyframes> | undefined)[] = new Array(trips.count);
  const frame = (id: number) => {
    let f = frames[id];
    if (!f) {
      f = frames[id] = createKeyframes(keep.toleranceS);
      const first = ff[trips.roads[trips.offsets[id]!]!]! * trips.startFrac[id]!;
      f.sample(trips.startS[id]!, first, false);
    }
    return f;
  };
  for (let s = runner.timeS + keep.sampleS; s <= untilS + 1e-9; s += keep.sampleS) {
    runner.warmUp(s);
    runner.sample((id, coveredS, waiting) => {
      if (keep.shown(trips.departS[id]!)) frame(id).sample(s, coveredS, waiting);
    });
    each(s);
  }
  const still = new Map<number, number>();
  runner.sample((id, coveredS) => still.set(id, coveredS));
  const paths: DayTripPath[] = [];
  let stuck = 0;
  for (let id = 0; id < trips.count; id++) {
    if (!keep.shown(trips.departS[id]!)) continue;
    const roads = trips.roads.subarray(trips.offsets[id]!, trips.offsets[id + 1]!);
    let total = 0;
    for (const r of roads) total += ff[r]!;
    total -= ff[roads.at(-1)!]! * (1 - trips.endFrac[id]!);
    const arrivalS = runner.arrivals[id]!;
    const arrived = Number.isFinite(arrivalS);
    if (!arrived) stuck++;
    const { t, c } = arrived
      ? frame(id).end(arrivalS, total)
      : frame(id).end(runner.timeS, still.get(id) ?? total);
    paths.push({ roads, departS: trips.departS[id]!, t, c });
    frames[id] = undefined;
  }
  return { paths, stuck };
}

/** Offline: a day's core trips from the routed ones (by start, then source): each at its
 * departure, and those leaving before `seamS` once more a day later. The first warm the network
 * up; the shown day's trips are those leaving from `seamS` on. */
export function dayCoreTrips(trips: readonly CoreInput['trips'][number][], seamS: number) {
  const again = trips
    .filter((t) => t.departS < seamS)
    .map((t) => ({ ...t, departS: t.departS + DAY_S, startS: t.startS + DAY_S }));
  return [...trips, ...again].sort((a, b) => a.startS - b.startS || a.source - b.source);
}
