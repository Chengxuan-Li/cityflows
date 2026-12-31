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
  slice: DaySlice & { own?: DayPart['own'] },
  network: DayRoads,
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
  const own = slice.own;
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
    // TASK-734: a part's piece places only the cars on its own roads (its context is another's).
    if (own && (r < own.lo[i]! || r > own.hi[i]!)) continue;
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

/**
 * TASK-734: the day by blocks of the traffic's map grid, so that the cars in view come before the
 * rest. A block is `blockTiles` map tiles a side, keyed `<col>-<row>` (map tile `<c>-<r>` lies in
 * block `<c / n>-<r / n>`, rounded down); a road is in its map tile's block. Beside the network and
 * the slices (which stay as they are, read whole after), the join holds:
 * - `parts/head.bin.gz`: the network's meta, the cells' neighbours and hulls, the blocks and which
 *   of them each slice has a part for;
 * - `parts/roads/<block>.bin.gz`: the block's roads with their free-flow time, record cell and
 *   successors (the network's, for the roads of the block);
 * - `parts/<k>/counts.bin.gz`: slice `k`'s departures and arrivals by tenth of a second, from which
 *   the trips departed, done and on the road at any time of the slice are counted as the whole
 *   slice counts them;
 * - `parts/<k>/<block>.bin.gz`: the pieces of slice `k`'s trips in the block. A piece is a run of
 *   a trip's roads in the block (its own roads) with a road of the route before it and two after
 *   (its context, in other blocks), the keyframes about the time it drives them, and the covered
 *   time at its first road as the whole slice sums it. A piece places a car exactly as the whole
 *   slice does while the car is on one of its own roads, and no car else; each road of a sub-route
 *   is one piece's own, so the pieces of all blocks give the whole slice's cars, and those of some
 *   blocks the whole slice's cars on their roads.
 */
export const DAY_HEAD_KIND = 'cityflows-tiled-day-head';
export const DAY_ROADS_KIND = 'cityflows-tiled-day-roads';
export const DAY_COUNTS_KIND = 'cityflows-tiled-day-counts';
export const DAY_PART_KIND = 'cityflows-tiled-day-part';
export const DAY_HEAD_PATH = 'parts/head.bin.gz';
/** The blocks' size the builders take, map tiles a side (8 km of the traffic's 2 km tiles). */
export const DAY_BLOCK_TILES = 4;
export const roadsPath = (block: string) => `parts/roads/${block}.bin.gz`;
export const countsPath = (k: number) => `parts/${k}/counts.bin.gz`;
export const partPath = (k: number, block: string) => `parts/${k}/${block}.bin.gz`;
/** The block of map tile `<col>-<row>`. */
export function blockOfTile(key: string, blockTiles: number) {
  const [c, r] = key.split('-').map(Number) as [number, number];
  return `${Math.floor(c / blockTiles)}-${Math.floor(r / blockTiles)}`;
}

/** What the replay reads of the roads: the network's, or those of the blocks read so far. */
export interface DayRoads {
  roadFreeFlowS: ArrayLike<number>;
  recordCell: ArrayLike<number>;
  successors: Successors | null;
}

export interface DayHeadMeta extends DayMeta {
  roads: number;
  /** The network's successors in all (the roads files' together). */
  edges: number;
  blockTiles: number;
  /** The blocks with roads; `sliceBlocks` names them by index. */
  blocks: string[];
}

/** The pieces' flags beside `FIRST` and `LAST`: a road of context before, and how many after. */
const BEFORE = 16;
const AFTER_SHIFT = 5;

/** Offline: the head, from the network and each slice's blocks with a part (indices). */
export function encodeDayHead(
  network: DayNetwork,
  blockTiles: number,
  blocks: readonly string[],
  sliceBlocks: readonly (readonly number[])[],
) {
  const meta: DayHeadMeta = {
    ...network.meta,
    roads: network.roadFreeFlowS.length,
    edges: network.successors!.to.length,
    blockTiles,
    blocks: [...blocks],
  };
  const stride = Math.ceil(blocks.length / 8);
  const bits = new Uint8Array(sliceBlocks.length * stride);
  sliceBlocks.forEach((list, k) => {
    for (const b of list) bits[k * stride + (b >> 3)]! |= 1 << (b & 7);
  });
  return encodeTiled(DAY_HEAD_KIND, meta, {
    neighbourOffsets: network.neighbourOffsets,
    neighbours: network.neighbours,
    hullOffsets: network.hullOffsets,
    hullXy: network.hullXy,
    sliceBlocks: bits,
  });
}

export function decodeDayHead(file: TiledFile) {
  if (file.kind !== DAY_HEAD_KIND) throw new Error(`Not a day's head: ${file.kind}`);
  const meta = file.meta as DayHeadMeta;
  const a = arraysOf(file, {
    neighbourOffsets: Uint32Array,
    neighbours: Int32Array,
    hullOffsets: Uint32Array,
    hullXy: Float32Array,
    sliceBlocks: Uint8Array,
  });
  const stride = Math.ceil(meta.blocks.length / 8);
  /** The blocks slice `k` has a part for. */
  const blocksOf = (k: number) =>
    new Set(meta.blocks.filter((_, b) => a.sliceBlocks[k * stride + (b >> 3)]! & (1 << (b & 7))));
  return { meta, ...a, blocksOf };
}
export type DayHead = ReturnType<typeof decodeDayHead>;

/** Offline: a block's roads (ascending) as the network has them. */
export function encodeDayRoads(block: string, roads: readonly number[], network: DayNetwork) {
  const { start, to } = network.successors!;
  const ids: number[] = [];
  const count = new Uint8Array(roads.length);
  const succ: number[] = [];
  let last = -1;
  roads.forEach((r, i) => {
    if (r <= last) throw new Error("A block's roads ascend");
    pushVarint(ids, r - last - 1);
    last = r;
    count[i] = start[r + 1]! - start[r]!;
    for (let e = start[r]!; e < start[r + 1]!; e++) pushVarint(succ, zigzag(to[e]! - r));
  });
  return encodeTiled(
    DAY_ROADS_KIND,
    { block, count: roads.length },
    {
      roads: Uint8Array.from(ids),
      freeFlowS: Float32Array.from(roads, (r) => network.roadFreeFlowS[r]!),
      recordCell: Int32Array.from(roads, (r) => network.recordCell[r]!),
      successorCount: count,
      successors: Uint8Array.from(succ),
    },
  );
}

/** The roads read so far, by road id: free-flow time, record cell and successors (`to[start[r]]`
 * on, as the network's), filled a block at a time (`addDayRoads`). */
export function createDayRoads(roads: number, edges: number) {
  return {
    roadFreeFlowS: new Float32Array(roads),
    recordCell: new Int32Array(roads).fill(-1),
    successors: { start: new Uint32Array(roads), to: new Int32Array(edges) },
    /** The successors filled so far. */
    edges: 0,
  };
}
export type DayRoadsStore = ReturnType<typeof createDayRoads>;

export function addDayRoads(store: DayRoadsStore, file: TiledFile) {
  if (file.kind !== DAY_ROADS_KIND) throw new Error(`Not a block's roads: ${file.kind}`);
  const a = arraysOf(file, {
    roads: Uint8Array,
    freeFlowS: Float32Array,
    recordCell: Int32Array,
    successorCount: Uint8Array,
    successors: Uint8Array,
  });
  const ids = varintReader(a.roads);
  const succ = varintReader(a.successors);
  const { start, to } = store.successors;
  let r = -1;
  for (let i = 0; i < a.freeFlowS.length; i++) {
    r += ids.next() + 1;
    store.roadFreeFlowS[r] = a.freeFlowS[i]!;
    store.recordCell[r] = a.recordCell[i]!;
    start[r] = store.edges;
    for (let e = 0; e < a.successorCount[i]!; e++) to[store.edges++] = r + unzig(succ.next());
  }
  if (!ids.done() || !succ.done()) throw new Error("A block's roads: bytes left over");
}

/** Offline: slice `k`'s departures and arrivals in it by tenth of a second (those at its end or
 * later are never counted in it), and the trips on the road through its start. */
export function encodeDayCounts(slice: DaySlice, sliceS: number) {
  const bins = sliceS * TENTHS;
  const begins = new Uint16Array(bins);
  const ends = new Uint16Array(bins);
  let carried = 0;
  const put = (hist: Uint16Array, s: number) => {
    const tt = Math.round(s * TENTHS);
    if (tt < 0) throw new Error('A departure or arrival before its slice');
    if (tt < bins && ++hist[tt]! === 0xffff) throw new Error('Too many in a tenth');
  };
  for (let i = 0; i < slice.count; i++) {
    const f = slice.flags[i]!;
    if (f & BEGINS) put(begins, slice.t[slice.keyOffsets[i]!]!);
    else carried++;
    if (f & ENDS) put(ends, slice.t[slice.keyOffsets[i + 1]! - 1]!);
  }
  return encodeTiled(
    DAY_COUNTS_KIND,
    { slice: slice.slice, count: slice.count, carried },
    { begins, ends },
  );
}

export function decodeDayCounts(file: TiledFile) {
  if (file.kind !== DAY_COUNTS_KIND) throw new Error(`Not a slice's counts: ${file.kind}`);
  const meta = file.meta as { slice: number; count: number; carried: number };
  const { begins, ends } = arraysOf(file, { begins: Uint16Array, ends: Uint16Array });
  const sum = (hist: Uint16Array) => {
    const out = new Uint32Array(hist.length + 1);
    for (let i = 0; i < hist.length; i++) out[i + 1] = out[i]! + hist[i]!;
    return out;
  };
  return { ...meta, begins: sum(begins), ends: sum(ends) };
}
export type DayCounts = ReturnType<typeof decodeDayCounts>;

/** The counts at `s` seconds into the slice as `sliceRecords` makes them of the whole slice: a
 * time `tt` tenths is the slice's single-precision `tt / 10`, counted at or before `s`. */
export function countsAt(counts: DayCounts, s: number) {
  const upTo = (sums: Uint32Array) => {
    const bins = sums.length - 1;
    let i = Math.min(bins, Math.max(0, Math.floor(s * TENTHS) + 1));
    while (i > 0 && Math.fround((i - 1) / TENTHS) > s) i--;
    while (i < bins && Math.fround(i / TENTHS) <= s) i++;
    return sums[i]!;
  };
  const departed = upTo(counts.begins);
  const done = upTo(counts.ends);
  return { departed, done, onRoad: counts.carried + departed - done };
}

/** A piece of a slice's trip in a block (`cutSlice`). */
export interface DayPiece {
  id: number;
  /** `FIRST`, `LAST` (its roads begin or end the route), and its context (`BEFORE`, after). */
  flags: number;
  lagS: number;
  /** The covered time at its first road, as the whole slice's decoding sums it (double). */
  cum0: number;
  roads: number[];
  t: number[];
  c: number[];
}

/**
 * Offline: slice `slice`'s trips (decoded against `network`) cut into pieces by block
 * (`blockOf[road]`, an index), by block, each ascending by id. A piece that could place no car (its
 * keyframes never reach its own roads) is left out.
 */
export function cutSlice(slice: DaySlice, network: DayNetwork, blockOf: Int32Array) {
  const ff = network.roadFreeFlowS;
  const out = new Map<number, DayPiece[]>();
  const { roadOffsets: ro, roads, cum, keyOffsets: ko, t, c } = slice;
  for (let i = 0; i < slice.count; i++) {
    const n = ro[i + 1]! - ro[i]!;
    const k0 = ko[i]!,
      m = ko[i + 1]! - k0;
    if (!n || m < 2) continue;
    const road = (r: number) => roads[ro[i]! + r]!;
    const cumAt = (r: number) => cum[ro[i]! + i + r]!;
    // The double sums the decoding keeps before each road.
    const sums = new Float64Array(n);
    for (let r = 0, sum = 0; r < n; r++) {
      sums[r] = sum;
      sum += ff[road(r)]!;
    }
    for (let a = 0; a < n;) {
      const block = blockOf[road(a)]!;
      let b = a;
      while (b + 1 < n && blockOf[road(b + 1)] === block) b++;
      const from = Math.max(0, a - 1),
        to = Math.min(n - 1, b + 2);
      // A car is on an own road only while its covered time is from `cumAt(a)` and before
      // `cumAt(b + 2)` (the start of the second road after; none after the route's end).
      const lo = cumAt(a);
      const hi = b + 2 <= n - 1 ? cumAt(b + 2) : Infinity;
      let kLo = 0;
      while (kLo < m - 1 && c[k0 + kLo + 1]! < lo) kLo++;
      let kHi = m - 2;
      while (kHi >= 0 && c[k0 + kHi]! >= hi) kHi--;
      // So only from the first keyframe's segment that reaches `lo` to the last that starts
      // before `hi` (on a segment the covered time is between its keyframes').
      if (kLo <= kHi && kLo < m - 1) {
        const j0 = kLo,
          j1 = kHi + 1;
        const f = slice.flags[i]!;
        let list = out.get(block);
        if (!list) out.set(block, (list = []));
        list.push({
          id: slice.id[i]!,
          flags:
            (f & FIRST && from === 0 ? FIRST : 0) |
            (f & LAST && to === n - 1 ? LAST : 0) |
            (from < a ? BEFORE : 0) |
            ((to - b) << AFTER_SHIFT),
          lagS: slice.lagS[i]!,
          cum0: sums[from]!,
          roads: Array.from({ length: to - from + 1 }, (_, r) => road(from + r)),
          t: Array.from(t.subarray(k0 + j0, k0 + j1 + 1)),
          c: Array.from(c.subarray(k0 + j0, k0 + j1 + 1)),
        });
      }
      a = b + 1;
    }
  }
  return out;
}

/** Offline: a block's pieces of slice `k`. A turn from a road of the block is its index among the
 * road's successors (`network`'s), else the road follows in full; the free-flow times of the
 * pieces' roads in other blocks come along. */
export function encodeDayPart(
  k: number,
  startS: number,
  block: string,
  pieces: readonly DayPiece[],
  inBlock: (road: number) => boolean,
  network: DayNetwork,
) {
  const { start, to } = network.successors!;
  const n = pieces.length;
  const id = new Uint32Array(n);
  const flags = new Uint8Array(n);
  const lag = new Int32Array(n);
  const cum0 = new Float64Array(n);
  const roadCount = new Uint16Array(n);
  const keyCount = new Uint16Array(n);
  const firsts: number[] = [];
  const turns: number[] = [];
  const escapes: number[] = [];
  const times: number[] = [];
  const covered: number[] = [];
  const foreign = new Set<number>();
  let lastId = 0;
  let lastFirst = 0;
  pieces.forEach((p, i) => {
    if (p.id < lastId) throw new Error('A part lists its pieces by id, ascending');
    if (p.roads.length > 0xffff || p.t.length > 0xffff) throw new Error('A piece too long');
    id[i] = p.id - lastId;
    lastId = p.id;
    flags[i] = p.flags;
    lag[i] = Math.round(p.lagS * TENTHS);
    cum0[i] = p.cum0;
    roadCount[i] = p.roads.length;
    keyCount[i] = p.t.length;
    pushVarint(firsts, zigzag(p.roads[0]! - lastFirst));
    lastFirst = p.roads[0]!;
    for (let r = 0; r < p.roads.length; r++) {
      if (!inBlock(p.roads[r]!)) foreign.add(p.roads[r]!);
      if (!r) continue;
      const from = p.roads[r - 1]!;
      let turn = -1;
      if (inBlock(from))
        for (let e = start[from]!; e < start[from + 1]!; e++)
          if (to[e] === p.roads[r]) {
            turn = e - start[from]!;
            break;
          }
      if (turn >= 0 && turn < ESCAPE) turns.push(turn);
      else {
        turns.push(ESCAPE);
        pushVarint(escapes, p.roads[r]!);
      }
    }
    let tt0 = 0;
    let cc0 = 0;
    for (let j = 0; j < p.t.length; j++) {
      const tt = Math.round(p.t[j]! * TENTHS);
      const cc = Math.round(p.c[j]! * TENTHS);
      if (j === 0) {
        // The first covered time from the piece's start, and its time from that covered time
        // after the departure (its delay then): both small.
        pushVarint(times, zigzag(tt - lag[i]! - cc));
        pushVarint(covered, zigzag(cc - Math.round(p.cum0 * TENTHS)));
      } else {
        if (tt < tt0 || cc < cc0) throw new Error('Keyframes go back');
        pushVarint(times, tt - tt0);
        pushVarint(covered, cc - cc0);
      }
      tt0 = tt;
      cc0 = cc;
    }
  });
  const others = [...foreign].sort((a, b) => a - b);
  const otherIds: number[] = [];
  others.forEach((r, i) => pushVarint(otherIds, r - (i ? others[i - 1]! : -1) - 1));
  return encodeTiled(
    DAY_PART_KIND,
    { slice: k, startS, block, count: n },
    {
      id,
      flags,
      lag,
      cum0,
      roadCount,
      keyCount,
      firsts: Uint8Array.from(firsts),
      turns: Uint8Array.from(turns),
      escapes: Uint8Array.from(escapes),
      times: Uint8Array.from(times),
      covered: Uint8Array.from(covered),
      others: Uint8Array.from(otherIds),
      othersFreeFlowS: Float32Array.from(others, (r) => network.roadFreeFlowS[r]!),
    },
  );
}

/** A block's part of a slice, as `sliceRecords` reads it: its pieces as a slice's trips, with the
 * local indices of each one's own roads (`own.lo` to `own.hi`). Its roads in other blocks' free-flow
 * times go into `store` (the network's, so the same); a turn from a road of the block reads its
 * successors there, so the block's roads are read first. */
export function decodeDayPart(file: TiledFile, store: DayRoadsStore | DayNetwork) {
  if (file.kind !== DAY_PART_KIND) throw new Error(`Not a day's part: ${file.kind}`);
  const meta = file.meta as { slice: number; startS: number; block: string; count: number };
  const a = arraysOf(file, {
    id: Uint32Array,
    flags: Uint8Array,
    lag: Int32Array,
    cum0: Float64Array,
    roadCount: Uint16Array,
    keyCount: Uint16Array,
    firsts: Uint8Array,
    turns: Uint8Array,
    escapes: Uint8Array,
    times: Uint8Array,
    covered: Uint8Array,
    others: Uint8Array,
    othersFreeFlowS: Float32Array,
  });
  const ff = store.roadFreeFlowS;
  const or = varintReader(a.others);
  for (let i = 0, r = -1; i < a.othersFreeFlowS.length; i++) {
    r += or.next() + 1;
    ff[r] = a.othersFreeFlowS[i]!;
  }
  const { start, to } = store.successors!;
  const n = meta.count;
  const id = new Int32Array(n);
  const lagS = new Float32Array(n);
  const roadOffsets = new Uint32Array(n + 1);
  const keyOffsets = new Uint32Array(n + 1);
  const lo = new Uint16Array(n);
  const hi = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    id[i] = (i ? id[i - 1]! : 0) + a.id[i]!;
    lagS[i] = a.lag[i]! / TENTHS;
    roadOffsets[i + 1] = roadOffsets[i]! + a.roadCount[i]!;
    keyOffsets[i + 1] = keyOffsets[i]! + a.keyCount[i]!;
    lo[i] = a.flags[i]! & BEFORE ? 1 : 0;
    hi[i] = a.roadCount[i]! - 1 - (a.flags[i]! >> AFTER_SHIFT);
  }
  const roads = new Int32Array(roadOffsets[n]!);
  const cum = new Float32Array(roadOffsets[n]! + n);
  const fr = varintReader(a.firsts);
  const er = varintReader(a.escapes);
  let first = 0;
  let k = 0;
  for (let i = 0; i < n; i++) {
    const r0 = roadOffsets[i]!,
      r1 = roadOffsets[i + 1]!;
    let road = (first += unzig(fr.next()));
    let sum = a.cum0[i]!;
    for (let r = r0; r < r1; r++) {
      if (r > r0) {
        const turn = a.turns[k++]!;
        road = turn === ESCAPE ? er.next() : to[start[road]! + turn]!;
      }
      roads[r] = road;
      cum[r + i] = sum;
      sum += ff[road]!;
    }
    cum[r1 + i] = sum;
  }
  if (!fr.done() || !er.done() || k !== a.turns.length || !or.done())
    throw new Error("Day's part: bytes left over");
  const t = new Float32Array(keyOffsets[n]!);
  const c = new Float32Array(keyOffsets[n]!);
  const tr = varintReader(a.times);
  const cr = varintReader(a.covered);
  for (let i = 0; i < n; i++) {
    let tt = 0;
    let cc = 0;
    for (let j = keyOffsets[i]!; j < keyOffsets[i + 1]!; j++) {
      if (j === keyOffsets[i]) {
        cc = unzig(cr.next()) + Math.round(a.cum0[i]! * TENTHS);
        tt = unzig(tr.next()) + a.lag[i]! + cc;
      } else {
        tt += tr.next();
        cc += cr.next();
      }
      t[j] = tt / TENTHS;
      c[j] = cc / TENTHS;
    }
  }
  if (!tr.done() || !cr.done()) throw new Error("Day's part: keyframes' bytes left over");
  return {
    slice: meta.slice,
    startS: meta.startS,
    block: meta.block,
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
    own: { lo, hi },
  };
}
export type DayPart = ReturnType<typeof decodeDayPart>;

/** The cars of a slice's parts read so far at clock time `timeS` (`sliceRecords` of each, a cursor
 * each), ascending by id as the whole slice gives them. */
export function partsRecords(
  parts: Iterable<{ part: DayPart; cursor: Parameters<typeof sliceRecords>[3] }>,
  roads: DayRoads,
  timeS: number,
): CoreRecords {
  const each = [...parts].map(({ part, cursor }) => sliceRecords(part, roads, timeS, cursor));
  const count = each.reduce((s, r) => s + r.count, 0);
  const out: CoreRecords = {
    count,
    id: new Int32Array(count),
    road: new Int32Array(count),
    along: new Float32Array(count),
    next: new Int32Array(count),
    cell: new Int32Array(count),
    waiting: new Uint8Array(count),
    delayS: new Float32Array(count),
  };
  // Each part's cars ascend by id (and a trip is on one part's roads at a time): merged.
  const at = new Int32Array(each.length);
  for (let j = 0; j < count; j++) {
    let p = -1;
    for (let q = 0; q < each.length; q++)
      if (at[q]! < each[q]!.count && (p < 0 || each[q]!.id[at[q]!]! < each[p]!.id[at[p]!]!)) p = q;
    const r = each[p]!,
      i = at[p]!++;
    out.id[j] = r.id[i]!;
    out.road[j] = r.road[i]!;
    out.along[j] = r.along[i]!;
    out.next[j] = r.next[i]!;
    out.cell[j] = r.cell[i]!;
    out.waiting[j] = r.waiting[i]!;
    out.delayS[j] = r.delayS[i]!;
  }
  return out;
}

/** Offline: each road's block (an index into `blocks`, sorted) from its map tile's key. */
export function roadBlocks(tileOfRoad: readonly string[], blockTiles: number) {
  const keys = tileOfRoad.map((t) => blockOfTile(t, blockTiles));
  const blocks = [...new Set(keys)].sort();
  const index = new Map(blocks.map((b, i) => [b, i]));
  return { blocks, blockOf: Int32Array.from(keys, (k) => index.get(k)!) };
}

/** Offline: the parts' files (path and raw bytes, to be gzipped) of a day from its network and its
 * slices (decoded against it, in order), the roads' blocks as `roadBlocks` gives them. */
export function* dayPartFiles(
  network: DayNetwork,
  slices: Iterable<DaySlice>,
  blocks: readonly string[],
  blockOf: Int32Array,
  blockTiles: number,
) {
  const members: number[][] = blocks.map(() => []);
  blockOf.forEach((b, r) => members[b]!.push(r));
  for (let b = 0; b < blocks.length; b++)
    yield { path: roadsPath(blocks[b]!), raw: encodeDayRoads(blocks[b]!, members[b]!, network) };
  const sliceBlocks: number[][] = [];
  for (const slice of slices) {
    const k = slice.slice;
    yield { path: countsPath(k), raw: encodeDayCounts(slice, network.meta.sliceS) };
    const cut = cutSlice(slice, network, blockOf);
    const present = [...cut.keys()].sort((a, b) => a - b);
    sliceBlocks[k] = present;
    for (const b of present)
      yield {
        path: partPath(k, blocks[b]!),
        raw: encodeDayPart(
          k,
          slice.startS,
          blocks[b]!,
          cut.get(b)!,
          (r) => blockOf[r] === b,
          network,
        ),
      };
  }
  yield { path: DAY_HEAD_PATH, raw: encodeDayHead(network, blockTiles, blocks, sliceBlocks) };
}
