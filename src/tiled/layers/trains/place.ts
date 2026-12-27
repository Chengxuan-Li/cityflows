import type { Vec2 } from '../../../geo/vec2';
import {
  bareplatformName,
  nameLikeness,
  otherStationPart,
  type GtfsTrip,
  type TrainCategory,
} from '../../../importers/gtfs/gtfs';
import { categoryRuns, STANDING_S, trainLengthM } from './files';
import {
  extend,
  pieceIndex,
  pointOn,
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
  /** That rail platform's outline (the frame), where a train ending or turning back there pulls
   * up to a buffer stop at its end (TASK-592). */
  platform?: readonly (readonly [number, number])[];
}

/** A trip's mode on the network. */
export const runModeOf = (trip: Pick<GtfsTrip, 'mode'>): RunMode => trip.mode;

const PLATFORM_REACH_M = 600;
const TRAM_STOP_REACH_M = 300;
const NEAR_TRACK_M: Record<RunMode, number> = { rail: 200, subway: 120, tram: 80 };
const MAX_CANDIDATES = 40;
/** How near a stop a platform named only by its number (`Bstg. 12/13`) is taken as the stop's. */
const BARE_PLATFORM_REACH_M = 350;
/** Turning back at a call costs as this many metres: only a terminus makes it worth it. */
const REVERSAL_M = 3000;
/** How far a train is run to the network's edge, at most (cost, metres). */
const EDGE_REACH_M = 120_000;
/** The share of a leg a search allows to run against the track's way (at its cost). */
const WRONG_WAY_ALLOWANCE = 2;
/** A train ending or turning back at a platform track that ends in a buffer stop (a terminus such
 * as Frankfurt Hbf) pulls up to the buffer, this far short of it, where the buffer lies within
 * `STUB_PROBE_M` of the candidate and `PLATFORM_END_M` of the platform (TASK-592). */
export const BUFFER_GAP_M = 8;
const STUB_PROBE_M = 450;
const PLATFORM_END_M = 60;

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

  /** Which side of a platform (its outline's long axis) a position lies on: -1 or 1. */
  const axes = new Map<
    readonly (readonly [number, number])[],
    { x: number; y: number; dx: number; dy: number }
  >();
  const sideOf = (c: NetPosition, platform: readonly (readonly [number, number])[]) => {
    let axis = axes.get(platform);
    if (!axis) {
      const n = platform.length;
      const x = platform.reduce((s, q) => s + q[0], 0) / n,
        y = platform.reduce((s, q) => s + q[1], 0) / n;
      let xx = 0,
        xy = 0,
        yy = 0;
      for (const [px, py] of platform) {
        xx += (px - x) ** 2;
        xy += (px - x) * (py - y);
        yy += (py - y) ** 2;
      }
      const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
      axes.set(platform, (axis = { x, y, dx: Math.cos(angle), dy: Math.sin(angle) }));
    }
    const q = pointOn(net.pieces[c.piece]!, c.along);
    return (q.x - axis.x) * axis.dy - (q.y - axis.y) * axis.dx < 0 ? -1 : 1;
  };
  /**
   * The candidates of `stop` for a trip of `mode`, cheapest first. With `perTrack` (a train, not
   * the S-Bahn: TASK-592), one a platform's side (its track's piece nearest the platform's middle), so
   * that each of a large station's platforms is among them; for any train, the platforms (and
   * their tracks) of another part of the station (`otherStationPart`) are not.
   */
  return function candidates(
    stop: PlaceStop,
    mode: RunMode,
    options: { perTrack?: boolean } = {},
  ): Candidate[] {
    const out = new Map<number | string, Candidate>();
    const at = { x: stop.x, y: stop.y };
    const away = (p: Vec2) => Math.hypot(p.x - at.x, p.y - at.y);
    /** The tracks of the platforms near it that belong to another part of the station. */
    const elsewhere = new Set<string>();
    if (mode === 'rail')
      for (const p of platforms)
        if (p.mode === 'rail' && away(p) <= PLATFORM_REACH_M && otherStationPart(stop.name, p.name))
          for (const t of p.tracks) elsewhere.add(`${p.unit}|${t}`);
    const add = (
      c: NetPosition,
      cost: number,
      source?: string,
      platform?: Candidate['platform'],
    ) => {
      const piece = net.pieces[c.piece]!;
      if (!kinds[mode].has(piece.kind)) return;
      if (elsewhere.has(`${piece.unit}|${piece.track}`)) return;
      const key =
        options.perTrack && source && platform ? `${source}|${sideOf(c, platform)}` : c.piece;
      const old = out.get(key);
      if (!old || cost < old.cost)
        out.set(key, platform ? { ...c, cost, source, platform } : { ...c, cost, source });
    };
    if (mode !== 'tram')
      for (const p of platforms) {
        if (p.mode !== 'rail' || away(p) > PLATFORM_REACH_M) continue;
        // A train's stop: a platform named by its number alone near it is the station's too.
        const like =
          options.perTrack && away(p) <= BARE_PLATFORM_REACH_M && bareplatformName(p.name)
            ? 0.55
            : nameLikeness(stop.name, p.name);
        if (like < 0.5) continue;
        for (const t of p.tracks)
          for (const c of onTrack(p.unit, t, p, 40))
            add(c, away(p) * 0.2 + (1 - like) * 300 + c.away, `${p.unit}|${p.id}`, p.points);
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
    // A piece that is two candidates (a platform's and a near track's): the cheaper.
    const unique = new Map<number, Candidate>();
    for (const c of out.values()) {
      const old = unique.get(c.piece);
      if (!old || c.cost < old.cost) unique.set(c.piece, c);
    }
    return [...unique.values()]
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
    /** It stands at a buffer stop (a terminus): ending or turning back there, or starting there
     * with the buffer behind it (TASK-592). */
    buffer?: boolean;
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

/** How far ahead of candidate `c` (running `dir`, 1 forwards) its platform track ends in a buffer
 * stop at the platform's end, or null where it runs on (or ends at the network's edge). */
export function bufferAhead(net: Network, mode: RunMode, c: Candidate, dir: number): number | null {
  if (mode !== 'rail' || !c.platform?.length) return null;
  const spans = extend(net, mode, 2 * c.piece + dir, c.along, STUB_PROBE_M);
  const last = spans.at(-1);
  const length = spans.reduce((s, x) => s + spanLength(x), 0);
  if (!last || length >= STUB_PROBE_M - 1e-3) return null;
  const piece = last.state >> 1;
  if (net.open.has(2 * piece + (last.state & 1))) return null;
  const end = pointOn(net.pieces[piece]!, last.to);
  const pts = c.platform;
  let near = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i]!,
      [bx, by] = pts[(i + 1) % pts.length]!;
    const dx = bx - ax,
      dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((end.x - ax) * dx + (end.y - ay) * dy) / l2)) : 0;
    near = Math.min(near, Math.hypot(ax + t * dx - end.x, ay + t * dy - end.y));
  }
  return near <= PLATFORM_END_M ? length : null;
}

/** The runs and calls of a chosen sequence of candidates. The head stands half a train beyond each
 * call's candidate (the train's middle at the platform's middle), except where the train ends,
 * starts or turns back at a buffer stop at the platform's end: there it stands `BUFFER_GAP_M`
 * short of the buffer. */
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
  /** Straight on beyond `c` in direction `dir` (1 forwards), at most `reach`. */
  const ahead = (c: NetPosition, dir: number, reach: number) =>
    extend(net, mode, 2 * c.piece + dir, c.along, reach);
  const length = (spans: readonly Span[]) => spans.reduce((s, x) => s + spanLength(x), 0);
  // The first run starts behind the first call: the stretch ahead of it the other way, reversed.
  const behind = bufferAhead(net, mode, at(0), chosen[0]!.dir ^ 1);
  let run: Span[] = reverseSpans(
    ahead(at(0), chosen[0]!.dir ^ 1, behind === null ? room : Math.max(room, behind)),
  );
  let pos = length(run);
  // From a buffer behind it, the train's tail stands the gap from the buffer (the run's start).
  const head0 = behind === null ? pos + half : BUFFER_GAP_M + 2 * half;
  calls.push({
    run: 0,
    at: head0,
    leaveRun: 0,
    leaveAt: head0,
    stop: first,
    candidate: at(0),
    ...(behind === null ? {} : { buffer: true }),
  });
  for (let k = 1; k < chosen.length; k++) {
    const { cell, dir } = chosen[k]!;
    run.push(...cell.spans);
    pos += length(cell.spans);
    const call: Omit<PlacedPattern['calls'][number], 'stop' | 'candidate'> = {
      run: runs.length,
      at: pos + half,
      leaveRun: runs.length,
      leaveAt: pos + half,
    };
    if (dir !== cell.arrive || k === chosen.length - 1) {
      // A turn back (or the end): the run goes on beyond the call; the next starts there, reversed.
      const buffer = bufferAhead(net, mode, at(k), cell.arrive);
      const beyond = ahead(at(k), cell.arrive, buffer === null ? room : Math.max(room, buffer));
      const offset = buffer === null ? half : Math.max(0, buffer - BUFFER_GAP_M);
      run.push(...beyond);
      runs.push(run);
      run = reverseSpans(beyond);
      call.at = pos + offset;
      pos = length(run);
      call.leaveRun = runs.length;
      // The same body seen from the reversed run.
      call.leaveAt = pos - offset + 2 * half;
      if (buffer !== null) call.buffer = true;
    }
    calls.push({ ...call, stop: first + k, candidate: at(k) });
  }
  // The head no further than its run goes, and the tail no further back than the run's start.
  const runLength = runs.map(length);
  const head = (run: number, a: number) =>
    runLength[run] === undefined
      ? a
      : Math.max(Math.min(a, runLength[run]! - 1), Math.min(2 * half, runLength[run]! - 1));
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

/** The least time a leg of `d` metres takes from a stand to a stand: accelerating and braking at
 * `accel`, at most `topMps` between. */
export function leastTime(d: number, accel: number, topMps: number) {
  if (d <= 0) return 0;
  if (d <= (topMps * topMps) / accel) return 2 * Math.sqrt(d / accel);
  return d / topMps + topMps / accel;
}

/** How late a train may arrive (and leave) against the timetable's minute where the minute leaves
 * a leg too short for the category's acceleration and top speed (TASK-592). */
export const LATE_S = 30;

/** A trip's times as the train runs them: each call's dwell at least the category's (taken from
 * the legs either side where the timetable gives less, never below what the leg needs at the
 * category's acceleration and top speed), standing `STANDING_S` before the first departure and
 * after the last arrival. A leg the timetable's minutes leave too short for the category's
 * acceleration and top speed leaves no later than the timetable says but no earlier either, and
 * arrives up to `LATE_S` late, keeping a third of the category's dwell at the next call (TASK-592).
 * Returns arrival and departure per call. */
export function runTimes(
  category: TrainCategory,
  calls: readonly { arrivalS: number; departureS: number }[],
  distances: readonly number[],
  stand = { first: true, last: true },
): number[] {
  const { accel, dwellS, topMps } = categoryRuns[category];
  const n = calls.length;
  const arr = calls.map((c) => c.arrivalS),
    dep = calls.map((c) => Math.max(c.departureS, c.arrivalS));
  if (stand.first) arr[0] = dep[0]! - STANDING_S;
  if (stand.last) dep[n - 1] = arr[n - 1]! + STANDING_S;
  const least = (d: number) => leastTime(d, accel, topMps);
  for (let k = stand.first ? 1 : 0; k < (stand.last ? n - 1 : n); k++) {
    const want = dwellS - (dep[k]! - arr[k]!);
    if (want <= 0) continue;
    const spareBefore =
      k > 0 ? Math.max(0, arr[k]! - dep[k - 1]! - least(distances[k - 1] ?? 0)) : 0;
    const spareAfter =
      k < n - 1 ? Math.max(0, arr[k + 1]! - dep[k]! - least(distances[k] ?? 0)) : 0;
    // No more than `LATE_S` either way of the timetable's minute (TASK-592).
    const early = Math.min(
      spareBefore,
      LATE_S,
      want / 2 + Math.max(0, want / 2 - Math.min(spareAfter, LATE_S)),
    );
    const late = Math.min(spareAfter, LATE_S, want - early);
    arr[k] = arr[k]! - early;
    dep[k] = dep[k]! + late;
  }
  // Legs too short for the train: leave as early as the timetable allows, arrive a little late.
  const minDwell = dwellS / 3;
  for (let k = 0; k + 1 < n; k++) {
    let need = least(distances[k] ?? 0) - (arr[k + 1]! - dep[k]!);
    if (need <= 0) continue;
    const sooner = Math.min(
      need,
      Math.max(0, dep[k]! - Math.max(calls[k]!.departureS, arr[k]! + (k ? minDwell : 0))),
    );
    dep[k] = dep[k]! - sooner;
    need -= sooner;
    const later = Math.min(need, Math.max(0, calls[k + 1]!.arrivalS + LATE_S - arr[k + 1]!));
    if (later <= 0) continue;
    arr[k + 1] = arr[k + 1]! + later;
    if (k + 1 === n - 1 && stand.last) dep[k + 1] = arr[k + 1]! + STANDING_S;
    else
      dep[k + 1] = Math.max(
        dep[k + 1]!,
        arr[k + 1]!,
        Math.min(
          arr[k + 1]! + minDwell,
          Math.max(calls[k + 1]!.departureS, calls[k + 1]!.arrivalS) + LATE_S,
        ),
      );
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

/** Legs a train runs coupled to another: at least this many in a row with the same stops and
 * times (two portions of one train; trams and Stadtbahn of two lines due at the same minutes run
 * one behind the other and are left apart). */
export const COUPLED_LEGS = 2;

/**
 * Per trip, which of its legs (call k to k + 1) run coupled to a trip before it (TASK-592): rail
 * trips in order (the long distance first, then the longer, then by id) keep their legs; a later
 * trip's run of at least `COUPLED_LEGS` legs with the same stops (by `stopKey`) and times as legs
 * kept is the same train. Trams and the U-Bahn are never coupled.
 */
export function coupledLegs<
  T extends {
    id: string;
    category: TrainCategory;
    mode: GtfsTrip['mode'];
    calls: readonly { arrivalS: number; departureS: number }[];
  },
>(trips: readonly T[], stopKey: (trip: T, call: number) => string): boolean[][] {
  const out = trips.map((t) => t.calls.slice(1).map(() => false));
  const kept = new Set<string>();
  const order = trips
    .map((_, i) => i)
    .filter((i) => trips[i]!.mode === 'rail')
    .sort(
      (a, b) =>
        priority[trips[a]!.category] - priority[trips[b]!.category] ||
        trips[b]!.calls.length - trips[a]!.calls.length ||
        (trips[a]!.id < trips[b]!.id ? -1 : trips[a]!.id > trips[b]!.id ? 1 : 0),
    );
  for (const i of order) {
    const t = trips[i]!;
    // A leg: where and when it leaves, where and when it arrives (a portion ending where the
    // train splits arrives with the other, whatever either does next).
    const legs = t.calls
      .slice(1)
      .map(
        (_, k) =>
          `${stopKey(t, k)}@${t.calls[k]!.departureS}>${stopKey(t, k + 1)}@${t.calls[k + 1]!.arrivalS}`,
      );
    const shared = legs.map((l) => kept.has(l));
    const coupled = out[i]!;
    for (let k = 0; k < shared.length;) {
      if (!shared[k]) {
        k++;
        continue;
      }
      let e = k;
      while (e < shared.length && shared[e]) e++;
      if (e - k >= COUPLED_LEGS) for (let j = k; j < e; j++) coupled[j] = true;
      k = e;
    }
    legs.forEach((l, k) => {
      if (!coupled[k]) kept.add(l);
    });
  }
  return out;
}

/** The trips with the legs they run coupled to another train left out (`coupledLegs`): a trip is
 * cut into its parts between, each with the trip's destination, the junction's call in both. */
export function uncouple(
  trips: readonly GtfsTrip[],
  stopName: (id: string) => string,
): { trips: GtfsTrip[]; cut: number; legs: number } {
  const coupled = coupledLegs(trips, (t, k) => stopName(t.calls[k]!.stop));
  const out: GtfsTrip[] = [];
  let cut = 0,
    legs = 0;
  trips.forEach((t, i) => {
    const c = coupled[i]!;
    if (!c.some(Boolean)) {
      out.push(t);
      return;
    }
    cut++;
    let part = 0;
    for (let k = 0; k < c.length;) {
      if (c[k]) {
        legs++;
        k++;
        continue;
      }
      let e = k;
      while (e < c.length && !c[e]) e++;
      out.push({
        ...t,
        id: `${t.id}#${part++}`,
        calls: t.calls.slice(k, e + 1),
        dest: t.dest ?? t.calls.at(-1)!.stop,
      });
      k = e;
    }
  });
  return { trips: out, cut, legs };
}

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
  /** The pieces of a candidate's track either way, as far as a train may stand from it (to a
   * buffer stop at the platform's end): a train standing there takes the track (TASK-592). */
  const around = new Map<string, Set<number>>();
  const trackAround = (c: Candidate) => {
    const key = `${c.piece}|${c.along}`;
    let set = around.get(key);
    if (!set) {
      set = new Set([c.piece]);
      for (const dir of [0, 1])
        for (const span of extend(net, 'rail', 2 * c.piece + dir, c.along, STUB_PROBE_M))
          set.add(span.state >> 1);
      around.set(key, set);
    }
    return set;
  };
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
    // Without the candidates taken while it would stand there: for a train (which may stand at
    // the buffer, away from the candidate) the platform track's piece taken at all (TASK-592); for
    // a tram or Stadtbahn the stretch near the candidate.
    const rail = trip.mode === 'rail';
    const busy = (stop: number, c: Candidate) => {
      const s = bad.find((x) => x.stop === stop);
      if (!s) return false;
      const overlaps = (piece: number, near: (t: Taken) => boolean) =>
        (taken.get(piece) ?? []).some((t) => t.t0 < s.t1 && s.t0 < t.t1 && near(t));
      if (!rail)
        return overlaps(
          c.piece,
          (t) => Math.abs(c.along - (t.from + t.to) / 2) < (t.to - t.from) / 2 + 20,
        );
      return [...trackAround(c)].some((piece) => overlaps(piece, () => true));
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

/** How long a train stands at a terminus at most before it leaves (provided early) or after it
 * arrives (TASK-592), where the platform track is free that long. */
export const TERMINUS_STAND_S = 480;
/** The least time between one train leaving a platform track and the next appearing there. */
const TRACK_FREE_S = 60;

/**
 * How much longer than `STANDING_S` each trip stands at a buffer stop where it starts (`before`)
 * and where it ends (`after`), up to `TERMINUS_STAND_S`, while no other train stands on its
 * platform track (TASK-592): a terminus such as Frankfurt Hbf shows its trains provided and
 * standing as they are, not for a minute each. Trips in order (the long distance first, then by
 * time) take their time; a buffer stop has no train running through it.
 */
export function terminusStands(
  groups: readonly PatternGroup[],
): Map<GtfsTrip, { before: number; after: number }> {
  type Entry = { from: number; to: number; t0: number; t1: number };
  const byPiece = new Map<number, Entry[]>();
  const ends: {
    trip: GtfsTrip;
    first?: { entries: Entry[]; body: ReturnType<typeof bodyOf> };
    last?: { entries: Entry[]; body: ReturnType<typeof bodyOf> };
  }[] = [];
  for (const g of groups)
    for (const trip of g.trips) {
      const length = trainLengthM(trip.category);
      const end: (typeof ends)[number] = { trip };
      g.placed.parts.forEach((part, pi) => {
        const placed = part.placed;
        const times = partTimes(trip, g.stops, placed);
        const n = placed.calls.length;
        placed.calls.forEach((c, k) => {
          const body = bodyOf(placed, k, length);
          const entries = body.map((b) => {
            const e = { from: b.from, to: b.to, t0: times[2 * k]!, t1: times[2 * k + 1]! };
            const l = byPiece.get(b.piece) ?? [];
            l.push(e);
            byPiece.set(b.piece, l);
            return e;
          });
          const stop = g.stops[c.stop]!;
          if (!c.buffer || stop.edge || trip.category === 'S') return;
          if (pi === 0 && k === 0 && stop.call === 0) end.first = { entries, body };
          if (
            pi === g.placed.parts.length - 1 &&
            k === n - 1 &&
            stop.call === trip.calls.length - 1
          )
            end.last = { entries, body };
        });
      });
      if (end.first || end.last) ends.push(end);
    }
  ends.sort(
    (a, b) =>
      priority[a.trip.category] - priority[b.trip.category] ||
      a.trip.calls[0]!.departureS - b.trip.calls[0]!.departureS ||
      a.trip.id.localeCompare(b.trip.id),
  );
  const out = new Map<GtfsTrip, { before: number; after: number }>();
  const reach = TERMINUS_STAND_S - STANDING_S;
  for (const { trip, first, last } of ends) {
    const others = (stand: NonNullable<typeof first>) =>
      stand.body.flatMap((b) =>
        (byPiece.get(b.piece) ?? []).filter(
          (e) => !stand.entries.includes(e) && e.from < b.to - 2 && b.from < e.to - 2,
        ),
      );
    let before = 0,
      after = 0;
    if (first) {
      const t0 = first.entries[0]!.t0;
      const near = others(first);
      // Not where it already shares the track at the moment it appears.
      if (!near.some((e) => e.t0 < t0 && t0 < e.t1)) {
        const free = Math.max(
          t0 - reach,
          ...near.filter((e) => e.t1 <= t0).map((e) => e.t1 + TRACK_FREE_S),
        );
        before = Math.max(0, t0 - free);
        for (const e of first.entries) e.t0 -= before;
      }
    }
    if (last) {
      const t1 = last.entries[0]!.t1;
      const near = others(last);
      if (!near.some((e) => e.t0 < t1 && t1 < e.t1)) {
        const free = Math.min(
          t1 + reach,
          ...near.filter((e) => e.t0 >= t1).map((e) => e.t0 - TRACK_FREE_S),
        );
        after = Math.max(0, free - t1);
        for (const e of last.entries) e.t1 += after;
      }
    }
    if (before || after) out.set(trip, { before, after });
  }
  return out;
}
