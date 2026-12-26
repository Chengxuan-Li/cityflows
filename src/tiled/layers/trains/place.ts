import type { Vec2 } from '../../../geo/vec2';
import { nameLikeness, type GtfsTrip, type TrainCategory } from '../../../importers/gtfs/gtfs';
import { categoryRuns, STANDING_S, trainLengthM } from './files';
import {
  extend,
  pieceIndex,
  reverseSpans,
  searchFrom,
  spanLength,
  type Network,
  type NetPosition,
  type RunMode,
  type Span,
  type UnitRail,
} from './network';

/**
 * TASK-578: the timetable's trips placed on the region's network (node only; bench/a2-trains.ts).
 * A stop's candidates are the positions on the network a train calling there may stand at: the
 * tracks of the OSM platforms and tram stops of a like name near it, else the tracks near it. A
 * pattern (a sequence of stops, as many trips share) takes the cheapest sequence of candidates and
 * the paths between them (Viterbi over candidates, Dijkstra between them), turning back at a call
 * only where it must (a terminus).
 */

export interface PlaceStop {
  id: string;
  name: string;
  /** In the frame. */
  x: number;
  y: number;
}

export interface Candidate extends NetPosition {
  /** Cost of standing here for the stop: how far from it, and how unlike its name. */
  cost: number;
  /** The OSM platform or tram stop it is from (`<unit>|<id>`), if any. */
  source?: string;
}

/** A trip's mode on the network. */
export const runModeOf = (trip: Pick<GtfsTrip, 'mode'>): RunMode => trip.mode;

const PLATFORM_REACH_M = 600;
const TRAM_STOP_REACH_M = 300;
const NEAR_TRACK_M: Record<RunMode, number> = { rail: 200, subway: 120, tram: 80 };
const MAX_CANDIDATES = 40;
/** Turning back at a call costs as this many metres: only a terminus makes it worth it. */
const REVERSAL_M = 3000;
/** How far a train is run to the network's edge, at most (cost, metres). */
const EDGE_REACH_M = 120_000;
/** The share of a leg a search allows to run against the track's way (at its cost). */
const WRONG_WAY_ALLOWANCE = 2;

export function stopMatcher(net: Network, units: readonly UnitRail[]) {
  const near = pieceIndex(net);
  /** (unit, track) -> pieces. */
  const byTrack = new Map<string, number[]>();
  net.pieces.forEach((p, i) => {
    const key = `${p.unit}|${p.track}`;
    const list = byTrack.get(key) ?? [];
    list.push(i);
    byTrack.set(key, list);
  });
  const platforms = units.flatMap((u, unit) =>
    u.platforms.filter((p) => p.mode !== 'bus').map((p) => ({ ...p, unit })),
  );
  const tramStops = units.flatMap((u, unit) =>
    u.tramStops.map((s) => ({
      ...s,
      unit,
      x: s.halts.reduce((a, h) => a + h.x, 0) / s.halts.length,
      y: s.halts.reduce((a, h) => a + h.y, 0) / s.halts.length,
    })),
  );
  const onTrack = (unit: number, track: string, q: Vec2, reach: number) => {
    const pieces = new Set(byTrack.get(`${unit}|${track}`) ?? []);
    return near(q, reach).filter((c) => pieces.has(c.piece));
  };
  const kinds: Record<RunMode, Set<string>> = {
    rail: new Set(['rail', 'light_rail']),
    subway: new Set(['subway', 'light_rail', 'tram']),
    tram: new Set(['tram', 'light_rail']),
  };

  /** The candidates of `stop` for a trip of `mode`, cheapest first. */
  return function candidates(stop: PlaceStop, mode: RunMode): Candidate[] {
    const out = new Map<number, Candidate>();
    const add = (c: NetPosition, cost: number, source?: string) => {
      const kind = net.pieces[c.piece]!.kind;
      if (!kinds[mode].has(kind)) return;
      const old = out.get(c.piece);
      if (!old || cost < old.cost) out.set(c.piece, { ...c, cost, source });
    };
    const at = { x: stop.x, y: stop.y };
    const away = (p: Vec2) => Math.hypot(p.x - at.x, p.y - at.y);
    if (mode !== 'tram')
      for (const p of platforms) {
        if (p.mode !== 'rail' || away(p) > PLATFORM_REACH_M) continue;
        const like = nameLikeness(stop.name, p.name);
        if (like < 0.5) continue;
        for (const t of p.tracks)
          for (const c of onTrack(p.unit, t, p, 40))
            add(c, away(p) * 0.2 + (1 - like) * 300 + c.away, `${p.unit}|${p.id}`);
      }
    for (const s of tramStops) {
      if (mode === 'rail' || away(s) > TRAM_STOP_REACH_M) continue;
      const like = nameLikeness(stop.name, s.name);
      if (like < 0.5) continue;
      for (const h of s.halts)
        for (const c of onTrack(s.unit, h.track, h, 10))
          add(c, away(s) * 0.2 + (1 - like) * 300 + c.away, `${s.unit}|${s.id}`);
    }
    if (mode === 'tram' || mode === 'subway')
      for (const p of platforms) {
        if (p.mode !== 'tram' && p.mode !== 'rail') continue;
        if (away(p) > TRAM_STOP_REACH_M) continue;
        const like = nameLikeness(stop.name, p.name);
        if (like < 0.5) continue;
        for (const t of p.tracks)
          for (const c of onTrack(p.unit, t, p, 30))
            add(c, away(p) * 0.2 + (1 - like) * 300 + c.away + 20, `${p.unit}|${p.id}`);
      }
    // The tracks near it too, dearer: a platform mapped without the stop's name (a `ref` alone),
    // or the named platform's track out of the line's way.
    for (const c of near(at, NEAR_TRACK_M[mode])) add(c, 300 + c.away * 2);
    return [...out.values()]
      .sort((a, b) => a.cost - b.cost || a.piece - b.piece)
      .slice(0, MAX_CANDIDATES);
  };
}

/** A pattern placed: its runs of spans and where each call's head stands. */
export interface PlacedPattern {
  runs: Span[][];
  calls: {
    /** The run it arrives by and its head's place there; the run it leaves by (the next after a
     * turn back) and its head's place there. */
    run: number;
    at: number;
    leaveRun: number;
    leaveAt: number;
    stop: number;
    candidate: Candidate;
  }[];
}

/** Why a part of a pattern could not be placed. */
export interface PlaceFailure {
  reason: 'no candidates' | 'no path';
  stop: number;
}

/**
 * The cheapest placement of `stops` (each with its candidates, an empty list for one off the
 * network): the parts between stops off the network or without a path are placed apart; a part of
 * fewer than two stops is dropped. `category` sets the train's length: the head stands half a
 * train beyond the candidate (the train's middle at the platform's middle).
 */
export function placePattern(
  net: Network,
  mode: RunMode,
  category: TrainCategory,
  stops: readonly { x: number; y: number; candidates: Candidate[] }[],
): { parts: { first: number; placed: PlacedPattern }[]; failures: PlaceFailure[] } {
  const failures: PlaceFailure[] = [];
  const parts: { first: number; placed: PlacedPattern }[] = [];
  const half = trainLengthM(category) / 2;
  // Viterbi: per stop and candidate and departing direction, the best cost and how it came.
  type Cell = {
    cost: number;
    prev: { cand: number; dir: number } | null;
    spans: Span[];
    arrive: number;
  };
  let first = 0;
  let layer: Cell[][] = [];
  const finish = (last: number) => {
    // Back from the cheapest cell of stop `last` to `first`.
    if (last - first < 1) return;
    let best = Infinity,
      at = -1;
    layer.forEach((cells, c) =>
      cells.forEach((cell, d) => {
        if (cell.cost < best) {
          best = cell.cost;
          at = 2 * c + d;
        }
      }),
    );
    if (at < 0) return;
    const chosen: { cand: number; dir: number; cell: Cell }[] = [];
    let cand = at >> 1,
      dir = at & 1;
    for (let i = last; i >= first; i--) {
      const cell = history[i - first]![cand]![dir]!;
      chosen.push({ cand, dir, cell });
      if (!cell.prev) break;
      ({ cand, dir } = cell.prev);
    }
    chosen.reverse();
    parts.push({ first, placed: buildRuns(net, mode, half, stops, first, chosen) });
  };
  let history: Cell[][][] = [];
  const start = (i: number) => {
    first = i;
    const s = stops[i]!;
    layer = s.candidates.map((c) =>
      [0, 1].map((dir) => ({ cost: c.cost, prev: null, spans: [], arrive: dir })),
    );
    history = [layer];
  };
  let i = 0;
  while (i < stops.length && !stops[i]!.candidates.length) {
    failures.push({ reason: 'no candidates', stop: i });
    i++;
  }
  if (i >= stops.length) return { parts, failures };
  start(i);
  for (i = i + 1; i < stops.length; i++) {
    const from = stops[i - 1]!,
      to = stops[i]!;
    if (!to.candidates.length) {
      failures.push({ reason: 'no candidates', stop: i });
      finish(i - 1);
      while (i + 1 < stops.length && !stops[i + 1]!.candidates.length) {
        i++;
        failures.push({ reason: 'no candidates', stop: i });
      }
      if (i + 1 >= stops.length) return { parts, failures };
      start(i + 1);
      i++;
      continue;
    }
    const crow = Math.hypot(to.x - from.x, to.y - from.y);
    // Beyond the cheapest source: a detour, a stretch against the track's way, a turn back.
    const limit = Math.max(crow * 3, crow + 4000) + crow * WRONG_WAY_ALLOWANCE + REVERSAL_M;
    const next: Cell[][] = to.candidates.map(() => [
      { cost: Infinity, prev: null, spans: [], arrive: 0 },
      { cost: Infinity, prev: null, spans: [], arrive: 1 },
    ]);
    const sources = from.candidates.flatMap((c, ci) =>
      [0, 1].flatMap((dir) => {
        const cost = layer[ci]![dir]!.cost;
        return Number.isFinite(cost) ? [{ ...c, forward: dir === 1, cost, cand: ci, dir }] : [];
      }),
    );
    const found = sources.length ? searchFrom(net, mode, sources, to.candidates, limit) : new Map();
    for (const [key, way] of found) {
      const tc = key >> 1,
        arrive = key & 1;
      const src = sources[way.source]!;
      for (const leave of [0, 1]) {
        const cost = way.cost + to.candidates[tc]!.cost + (leave === arrive ? 0 : REVERSAL_M);
        const cell = next[tc]![leave]!;
        if (cost < cell.cost) {
          cell.cost = cost;
          cell.prev = { cand: src.cand, dir: src.dir };
          cell.spans = way.spans;
          cell.arrive = arrive;
        }
      }
    }
    if (!next.some((cells) => cells.some((c) => Number.isFinite(c.cost)))) {
      failures.push({ reason: 'no path', stop: i });
      finish(i - 1);
      start(i);
      continue;
    }
    layer = next;
    history.push(layer);
  }
  finish(stops.length - 1);
  return { parts, failures };
}

/** The runs and calls of a chosen sequence of candidates. */
function buildRuns(
  net: Network,
  mode: RunMode,
  half: number,
  stops: readonly { candidates: Candidate[] }[],
  first: number,
  chosen: { cand: number; dir: number; cell: { spans: Span[]; arrive: number } }[],
): PlacedPattern {
  const runs: Span[][] = [];
  const calls: PlacedPattern['calls'] = [];
  const at = (k: number) => stops[first + k]!.candidates[chosen[k]!.cand]!;
  const room = half + 30;
  /** Straight on beyond `c` in direction `dir` (1 forwards), at most `room`. */
  const ahead = (c: NetPosition, dir: number) =>
    extend(net, mode, 2 * c.piece + dir, c.along, room);
  const length = (spans: readonly Span[]) => spans.reduce((s, x) => s + spanLength(x), 0);
  // The first run starts behind the first call: the stretch ahead of it the other way, reversed.
  let run: Span[] = reverseSpans(ahead(at(0), chosen[0]!.dir ^ 1));
  let pos = length(run);
  calls.push({ run: 0, at: pos, leaveRun: 0, leaveAt: pos, stop: first, candidate: at(0) });
  for (let k = 1; k < chosen.length; k++) {
    const { cell, dir } = chosen[k]!;
    run.push(...cell.spans);
    pos += length(cell.spans);
    const call = { run: runs.length, at: pos, leaveRun: runs.length, leaveAt: pos };
    if (dir !== cell.arrive || k === chosen.length - 1) {
      // A turn back (or the end): the run goes on beyond the call; the next starts there, reversed.
      const beyond = ahead(at(k), cell.arrive);
      run.push(...beyond);
      runs.push(run);
      run = reverseSpans(beyond);
      pos = length(run);
      call.leaveRun = runs.length;
      call.leaveAt = pos;
    }
    calls.push({ ...call, stop: first + k, candidate: at(k) });
  }
  // The head stands half a train beyond each call's candidate, as far as its run goes, and the
  // tail no further back than the run's start.
  const runLength = runs.map(length);
  const head = (run: number, a: number) =>
    runLength[run] === undefined
      ? a
      : Math.max(Math.min(a + half, runLength[run]! - 1), Math.min(2 * half, runLength[run]! - 1));
  for (const c of calls) {
    c.at = head(c.run, c.at);
    c.leaveAt = head(c.leaveRun, c.leaveAt);
  }
  return { runs: runs.map(merge), calls };
}

/** Neighbouring spans of the same state joined. */
function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && last.state === s.state && Math.abs(last.to - s.from) < 1e-6) last.to = s.to;
    else if (spanLength(s) > 1e-6) out.push({ ...s });
  }
  return out;
}

/** A trip's times as the train runs them: each call's dwell at least the category's (taken from
 * the legs either side where the timetable gives less, never below what the leg needs at the
 * category's acceleration), standing `STANDING_S` before the first departure and after the last
 * arrival. Returns arrival and departure per call. */
export function runTimes(
  category: TrainCategory,
  calls: readonly { arrivalS: number; departureS: number }[],
  distances: readonly number[],
  stand = { first: true, last: true },
): number[] {
  const { accel, dwellS } = categoryRuns[category];
  const n = calls.length;
  const arr = calls.map((c) => c.arrivalS),
    dep = calls.map((c) => Math.max(c.departureS, c.arrivalS));
  if (stand.first) arr[0] = dep[0]! - STANDING_S;
  if (stand.last) dep[n - 1] = arr[n - 1]! + STANDING_S;
  /** The least time a leg of `d` metres takes: accelerating and braking at `accel`, at most
   * 80 m/s. */
  const least = (d: number) => {
    const v = Math.min(80, Math.sqrt(accel * d));
    return v / accel + d / v;
  };
  for (let k = stand.first ? 1 : 0; k < (stand.last ? n - 1 : n); k++) {
    const want = dwellS - (dep[k]! - arr[k]!);
    if (want <= 0) continue;
    const spareBefore =
      k > 0 ? Math.max(0, arr[k]! - dep[k - 1]! - least(distances[k - 1] ?? 0)) : 0;
    const spareAfter =
      k < n - 1 ? Math.max(0, arr[k + 1]! - dep[k]! - least(distances[k] ?? 0)) : 0;
    const early = Math.min(spareBefore, want / 2 + Math.max(0, want / 2 - spareAfter));
    const late = Math.min(spareAfter, want - early);
    arr[k] = arr[k]! - early;
    dep[k] = dep[k]! + late;
  }
  return calls.flatMap((_, k) => [arr[k]!, dep[k]!]);
}

/** Where a standing train's body lies: per piece, the stretch along it (from <= to). */
export function bodyOf(placed: PlacedPattern, call: number, lengthM: number) {
  const c = placed.calls[call]!;
  const run = placed.runs[c.run]!;
  const out: { piece: number; from: number; to: number }[] = [];
  let m = 0;
  const lo = c.at - lengthM,
    hi = c.at;
  for (const s of run) {
    const len = spanLength(s);
    const a = Math.max(lo, m),
      b = Math.min(hi, m + len);
    if (b > a) {
      const dir = s.to >= s.from ? 1 : -1;
      const p = s.from + dir * (a - m),
        q = s.from + dir * (b - m);
      out.push({ piece: s.state >> 1, from: Math.min(p, q), to: Math.max(p, q) });
    }
    m += len;
    if (m >= hi) break;
  }
  return out;
}

const priority: Record<TrainCategory, number> = {
  ICE: 0,
  IC: 1,
  EC: 1,
  NJ: 1,
  FLX: 2,
  RE: 3,
  RB: 4,
  S: 5,
  U: 6,
  Tram: 7,
};

/** A pattern as placed, with the stops (and their candidates) it was placed from. */
export interface PatternGroup {
  trips: GtfsTrip[];
  stops: PatternStop[];
  placed: ReturnType<typeof placePattern>;
}

/** A stop of a pattern as placed: a call of its trips (`call`, their call's index), or where the
 * train enters or leaves the network (`edge`) toward the call off the network (`call`, at
 * `toward`). */
export interface PatternStop {
  x: number;
  y: number;
  candidates: Candidate[];
  call: number;
  edge?: 'in' | 'out';
  toward?: Vec2;
}

/** Where a train calling at a stop of these candidates leaves the network toward `toward` (a stop
 * off it): the open end it reaches cheapest, with its distance to `toward` counted twice; null
 * where none is within reach. A train coming from there enters by the same end. */
export function edgeCandidate(
  net: Network,
  mode: RunMode,
  from: readonly Candidate[],
  toward: Vec2,
): Candidate | null {
  if (!from.length || !net.open.size) return null;
  const ends = [...net.open].sort((a, b) => a - b);
  const targets = ends.map((e) => ({
    piece: e >> 1,
    along: e & 1 ? net.pieces[e >> 1]!.lengthM : 0,
  }));
  const sources = from.flatMap((c) => [true, false].map((forward) => ({ ...c, forward })));
  const found = searchFrom(net, mode, sources, targets, EDGE_REACH_M);
  let best: Candidate | null = null,
    bestCost = Infinity;
  for (const [key, way] of found) {
    const i = key >> 1;
    // Arriving at the end running out of the network.
    if ((key & 1) !== (ends[i]! & 1)) continue;
    const p = net.pieces[targets[i]!.piece]!;
    const at = targets[i]!.along ? p.xs.length - 1 : 0;
    const cost = way.cost + 2 * Math.hypot(p.xs[at]! - toward.x, p.ys[at]! - toward.y);
    if (cost < bestCost) {
      bestCost = cost;
      best = { ...targets[i]!, cost: 0 };
    }
  }
  return best;
}

/** The times of a placed part's calls as the train runs them (`runTimes` for the calls of the
 * trip; no standing where it enters or leaves the network): it reaches the edge, or leaves it, at
 * the pace the timetable's leg to the stop off the network implies. */
export function partTimes(
  trip: GtfsTrip,
  stops: readonly PatternStop[],
  placed: PlacedPattern,
): number[] {
  const calls = placed.calls;
  const n = calls.length;
  const into = stops[calls[0]!.stop]!.edge === 'in',
    out = stops[calls[n - 1]!.stop]!.edge === 'out';
  const real = calls.slice(into ? 1 : 0, out ? n - 1 : n);
  const distances = real.slice(1).map((c, k) => c.at - real[k]!.leaveAt);
  const times = runTimes(
    trip.category,
    real.map((c) => trip.calls[stops[c.stop]!.call]!),
    distances,
    { first: !into, last: !out },
  );
  const { accel } = categoryRuns[trip.category];
  /** The time to run `d` metres at the leg's pace, from or to a stand. */
  const leg = (edge: PatternStop, near: PatternStop, d: number, seconds: number) => {
    const crow = Math.hypot(edge.toward!.x - near.x, edge.toward!.y - near.y);
    const v = Math.max(8, Math.min(70, (1.3 * crow) / Math.max(60, seconds)));
    return d / v + v / (2 * accel);
  };
  if (into) {
    const edge = stops[calls[0]!.stop]!,
      first = stops[real[0]!.stop]!;
    const seconds = trip.calls[first.call]!.arrivalS - trip.calls[edge.call]!.departureS;
    const t = times[0]! - leg(edge, first, real[0]!.at - calls[0]!.leaveAt, seconds);
    times.unshift(t, t);
  }
  if (out) {
    const edge = stops[calls[n - 1]!.stop]!,
      last = stops[real.at(-1)!.stop]!;
    const seconds = trip.calls[edge.call]!.arrivalS - trip.calls[last.call]!.departureS;
    const t = times.at(-1)! + leg(edge, last, calls[n - 1]!.at - real.at(-1)!.leaveAt, seconds);
    times.push(t, t);
  }
  return times;
}

/**
 * Trains standing at a platform the timetable gives two at once: trips in order (the long
 * distance first, then by time) take their places; a trip whose standing train would share a
 * stretch of track with one already placed is placed again alone, without the candidates taken
 * while it stands there, and keeps the new placement where it clashes less. Returns the groups,
 * the re-placed trips each in a group of its own, and the clashes left.
 */
export function resolveClashes(net: Network, groups: readonly PatternGroup[]) {
  type Taken = { from: number; to: number; t0: number; t1: number };
  const taken = new Map<number, Taken[]>();
  const stands = (
    trip: GtfsTrip,
    stops: readonly PatternStop[],
    parts: ReturnType<typeof placePattern>['parts'],
  ): {
    call: number;
    part: number;
    stop: number;
    t0: number;
    t1: number;
    body: ReturnType<typeof bodyOf>;
  }[] => {
    const length = trainLengthM(trip.category);
    return parts.flatMap((part, pi) => {
      const p = part.placed;
      const times = partTimes(trip, stops, p);
      return p.calls.map((c, k) => ({
        call: k,
        part: pi,
        stop: c.stop,
        t0: times[2 * k]!,
        t1: times[2 * k + 1]!,
        body: bodyOf(p, k, length),
      }));
    });
  };
  const clashOf = (s: ReturnType<typeof stands>[number]) =>
    s.body.some((b) =>
      (taken.get(b.piece) ?? []).some(
        (t) => t.t0 < s.t1 && s.t0 < t.t1 && t.from < b.to - 2 && b.from < t.to - 2,
      ),
    );
  const take = (list: ReturnType<typeof stands>) => {
    for (const s of list)
      for (const b of s.body) {
        const l = taken.get(b.piece) ?? [];
        l.push({ from: b.from, to: b.to, t0: s.t0, t1: s.t1 });
        taken.set(b.piece, l);
      }
  };
  const order = groups
    .flatMap((g, gi) => g.trips.map((trip) => ({ gi, trip })))
    .sort(
      (a, b) =>
        priority[a.trip.category] - priority[b.trip.category] ||
        a.trip.calls[0]!.departureS - b.trip.calls[0]!.departureS ||
        a.trip.id.localeCompare(b.trip.id),
    );
  const kept = groups.map(() => [] as GtfsTrip[]);
  const alone: PatternGroup[] = [];
  let clashes = 0,
    moved = 0;
  for (const { gi, trip } of order) {
    const g = groups[gi]!;
    const list = stands(trip, g.stops, g.placed.parts);
    const bad = list.filter(clashOf);
    if (!bad.length) {
      take(list);
      kept[gi]!.push(trip);
      continue;
    }
    // Without the candidates taken while it would stand there.
    const busy = (stop: number, c: Candidate) => {
      const s = bad.find((x) => x.stop === stop);
      return (
        !!s &&
        (taken.get(c.piece) ?? []).some(
          (t) =>
            t.t0 < s.t1 &&
            s.t0 < t.t1 &&
            Math.abs(c.along - (t.from + t.to) / 2) < (t.to - t.from) / 2 + 20,
        )
      );
    };
    const stops = g.stops.map((s, i) => {
      const free = s.candidates.filter((c) => !busy(i, c));
      return free.length ? { ...s, candidates: free } : s;
    });
    let again = placePattern(net, trip.mode, trip.category, stops);
    let list2 = stands(trip, stops, again.parts);
    let bad2 = list2.filter(clashOf);
    if (bad2.length && (trip.category === 'Tram' || trip.category === 'U')) {
      // A tram or Stadtbahn with no other track there waits behind the one at the stop.
      const length = trainLengthM(trip.category);
      const queued = {
        ...again,
        parts: again.parts.map((part, pi) => ({
          ...part,
          placed: {
            ...part.placed,
            calls: part.placed.calls.map((c, k) =>
              bad2.some((b) => b.part === pi && b.call === k) && c.at - length - 3 >= length
                ? {
                    ...c,
                    at: c.at - length - 3,
                    leaveAt: c.leaveRun === c.run ? c.leaveAt - length - 3 : c.leaveAt,
                  }
                : c,
            ),
          },
        })),
      };
      const list3 = stands(trip, stops, queued.parts);
      const bad3 = list3.filter(clashOf);
      if (bad3.length < bad2.length) [again, list2, bad2] = [queued, list3, bad3];
    }
    const callsOf = (r: ReturnType<typeof placePattern>) =>
      r.parts.reduce((n, part) => n + part.placed.calls.length, 0);
    if (bad2.length < bad.length && callsOf(again) >= callsOf(g.placed)) {
      take(list2);
      alone.push({ trips: [trip], stops, placed: again });
      moved++;
      clashes += bad2.length;
    } else {
      take(list);
      kept[gi]!.push(trip);
      clashes += bad.length;
    }
  }
  return {
    groups: [
      ...groups.map((g, gi) => ({ ...g, trips: kept[gi]! })).filter((g) => g.trips.length),
      ...alone,
    ],
    moved,
    clashes,
  };
}
