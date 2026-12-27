import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync } from 'node:zlib';
import { lonLatToLocal } from '../src/geo/projection';
import {
  categoryOf,
  csvReader,
  gtfsSeconds,
  nameLikeness,
  servicesOn,
  type TrainCategory,
} from '../src/importers/gtfs/gtfs';
import { standingClashes } from '../src/tiled/layers/trains/build';
import {
  categoryRuns,
  decodeGeo,
  decodeIndex,
  trainLengthM,
  type TrainsIndex,
} from '../src/tiled/layers/trains/files';
import { boardRow, TrainsModel } from '../src/tiled/layers/trains/model';
import { coupledLegs } from '../src/tiled/layers/trains/place';
import type { UnitRail } from '../src/tiled/layers/trains/network';
import { A2_BOX } from './a2-trains';
import { a2Frame } from './shard-grid';

// TASK-592: the long-distance and regional trains of a trains build (`join.trains`) against the
// timetable they are drawn from (docs/decisions/2026-12-27-train-schedules.md).
//
//   node --max-old-space-size=16000 --experimental-transform-types --import ./bench/register.ts \
//     bench/a2-trains-audit.ts --feeds <dir with fv/ rv/> --date 20270119 --rail <units' rail> \
//     --trains <dir with index.bin.gz and geo/> --out <audit.json>
//
// Each trip of the feeds' long-distance and regional routes calling in the region's box is matched
// to the drawn trips (by line, destination, its calls' stops in order and their times); per call:
// the drawn arrival and departure against the timetable's, where the standing train's middle is
// against the stop and the platforms near it; per leg: the speeds the train runs at and the path's
// length against the straight line; per trip: the parts it is drawn in, how it enters and leaves
// the network; per station: the departures its boards list.

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};

const LONG = ['ICE', 'IC', 'EC', 'NJ', 'FLX'] as const;
const AUDITED = new Set<TrainCategory>([...LONG, 'RE', 'RB']);
/** The fastest a category may run, m/s (ICE 300 km/h, other long distance 200, RE and RB 160),
 * with 5 % over for the rounding of the timetable's minutes. */
const TOP_MPS: Partial<Record<TrainCategory, number>> = {
  ICE: (300 / 3.6) * 1.05,
  IC: (200 / 3.6) * 1.05,
  EC: (200 / 3.6) * 1.05,
  NJ: (200 / 3.6) * 1.05,
  FLX: (200 / 3.6) * 1.05,
  RE: (160 / 3.6) * 1.05,
  RB: (160 / 3.6) * 1.05,
};

interface FeedCall {
  name: string;
  stop: string;
  x: number;
  y: number;
  arr: number;
  dep: number;
  inBox: boolean;
  inNet: boolean;
}
interface FeedTrip {
  id: string;
  route: string;
  category: TrainCategory;
  line: string;
  calls: FeedCall[];
}

const readJsonGz = <T>(file: string) =>
  JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as T;

function readCsv(file: string) {
  const out: Record<string, string>[] = [];
  const read = csvReader((r) => out.push(r));
  for (const line of readFileSync(file, 'utf8').split('\n')) read(line);
  return out;
}

function feedTrips(dir: string, date: string, inNet: (x: number, y: number) => boolean) {
  const geo = a2Frame();
  const [w, s, e, n] = A2_BOX;
  const trips: FeedTrip[] = [];
  for (const feed of ['fv', 'rv'] as const) {
    const at = `${dir}/${feed}`;
    const stops = new Map(readCsv(`${at}/stops.txt`).map((r) => [r.stop_id!, r]));
    const agencies = new Map(readCsv(`${at}/agency.txt`).map((a) => [a.agency_id!, a]));
    const routes = new Map<string, { category: TrainCategory; line: string; name: string }>();
    for (const r of readCsv(`${at}/routes.txt`)) {
      const c = categoryOf(
        Number(r.route_type),
        r.route_short_name ?? '',
        agencies.get(r.agency_id!)?.agency_name ?? '',
        feed,
      );
      if (c && AUDITED.has(c.category))
        routes.set(r.route_id!, { ...c, name: r.route_short_name ?? '' });
    }
    const services = servicesOn(
      date,
      readCsv(`${at}/calendar.txt`),
      readCsv(`${at}/calendar_dates.txt`),
    );
    const byId = new Map<string, FeedTrip & { seq: number[] }>();
    for (const r of readCsv(`${at}/trips.txt`)) {
      const route = routes.get(r.route_id!);
      if (!route || !services.has(r.service_id!)) continue;
      byId.set(r.trip_id!, {
        id: `${feed}:${r.trip_id}`,
        route: route.name,
        category: route.category,
        line: route.line,
        calls: [],
        seq: [],
      });
    }
    const read = csvReader((r) => {
      const trip = byId.get(r.trip_id!);
      if (!trip) return;
      const stop = stops.get(r.stop_id!)!;
      const lat = Number(stop.stop_lat),
        lon = Number(stop.stop_lon);
      const p = lonLatToLocal(geo, { lon, lat });
      trip.calls.push({
        name: stop.stop_name!,
        stop: r.stop_id!,
        x: p.x,
        y: p.y,
        arr: gtfsSeconds(r.arrival_time || r.departure_time!),
        dep: gtfsSeconds(r.departure_time || r.arrival_time!),
        inBox: lon >= w && lon <= e && lat >= s && lat <= n,
        inNet: inNet(p.x, p.y),
      });
      trip.seq.push(Number(r.stop_sequence));
    });
    for (const line of readFileSync(`${at}/stop_times.txt`, 'utf8').split('\n')) read(line);
    for (const t of byId.values()) {
      const order = t.calls.map((_, i) => i).sort((a, b) => t.seq[a]! - t.seq[b]!);
      t.calls = order.map((i) => t.calls[i]!);
      if (t.calls.some((c) => c.inBox) && t.calls.length >= 2) {
        trips.push({
          id: t.id,
          route: t.route,
          category: t.category,
          line: t.line,
          calls: t.calls,
        });
      }
    }
  }
  return trips;
}

/** The drawn trips' calls, as the index holds them. */
function drawnTrips(ix: TrainsIndex) {
  const out: {
    trip: number;
    pattern: number;
    category: TrainCategory;
    line: string;
    dest: string;
    places: string[];
    arr: number[];
    dep: number[];
  }[] = [];
  for (let t = 0; t < ix.tripPattern.length; t++) {
    const category = ix.meta.categories[ix.tripCategory[t]!]!;
    if (!AUDITED.has(category)) continue;
    const pattern = ix.tripPattern[t]!;
    const c0 = ix.patternCalls[pattern]!,
      c1 = ix.patternCalls[pattern + 1]!;
    const tt = ix.tripTimes[t]!;
    const places: string[] = [],
      arr: number[] = [],
      dep: number[] = [];
    for (let k = 0; k < c1 - c0; k++) {
      places.push(ix.meta.places[ix.callPlace[c0 + k]!]!);
      arr.push(ix.times[tt + 2 * k]!);
      dep.push(ix.times[tt + 2 * k + 1]!);
    }
    out.push({
      trip: t,
      pattern,
      category,
      line: ix.meta.lines[ix.tripLine[t]!]!,
      dest: ix.meta.places[ix.tripDest[t]!]!,
      places,
      arr,
      dep,
    });
  }
  return out;
}

const stats = (xs: number[]) => {
  if (!xs.length) return { n: 0 };
  const a = [...xs].sort((p, q) => p - q);
  const abs = xs.map(Math.abs).sort((p, q) => p - q);
  const q = (f: number) => abs[Math.min(abs.length - 1, Math.floor(f * abs.length))]!;
  return {
    n: xs.length,
    mean: Math.round((xs.reduce((s, v) => s + v, 0) / xs.length) * 10) / 10,
    meanAbs: Math.round((abs.reduce((s, v) => s + v, 0) / abs.length) * 10) / 10,
    p50: q(0.5),
    p95: q(0.95),
    max: abs.at(-1)!,
    min: a[0]!,
    within30: Math.round((abs.filter((v) => v <= 30).length / abs.length) * 1000) / 10,
  };
};

function main() {
  const feeds = option('feeds')!,
    date = option('date') ?? '20270119',
    railDir = option('rail')!,
    trainsDir = option('trains')!,
    out = option('out')!;
  const t0 = performance.now();
  const units = readdirSync(railDir)
    .filter((f) => f.endsWith('.json.gz'))
    .sort()
    .map((f) => readJsonGz<UnitRail>(`${railDir}/${f}`));
  const inNet = (x: number, y: number) =>
    units.some(({ square: u }) => x >= u.minX && x < u.maxX && y >= u.minY && y < u.maxY);
  const feed = feedTrips(feeds, date, inNet);
  console.info(`feed: ${feed.length} trips (${Math.round(performance.now() - t0)} ms)`);

  const ix = decodeIndex(gunzipSync(readFileSync(`${trainsDir}/index.bin.gz`)));
  const model = new TrainsModel(ix);
  for (const f of readdirSync(`${trainsDir}/geo`))
    model.addTile(decodeGeo(gunzipSync(readFileSync(`${trainsDir}/geo/${f}`))));
  const drawn = drawnTrips(ix);
  console.info(`drawn: ${drawn.length} long-distance and regional trips or parts`);

  // Match each drawn trip (or part) to the feed's trip: same line and destination, its places a
  // run of the trip's stops, the times nearest.
  const byKey = new Map<string, FeedTrip[]>();
  for (const f of feed) {
    const key = `${f.line}|${f.calls.at(-1)!.name}`;
    const l = byKey.get(key) ?? [];
    l.push(f);
    byKey.set(key, l);
  }
  type Match = {
    d: (typeof drawn)[number];
    offset: number;
    edgeIn: boolean;
    edgeOut: boolean;
    error: number;
  };
  const parts = new Map<FeedTrip, Match[]>();
  const unmatched: (typeof drawn)[number][] = [];
  for (const d of drawn) {
    let best: (Match & { f: FeedTrip }) | null = null;
    for (const f of byKey.get(`${d.line}|${d.dest}`) ?? [])
      for (let o = 0; o + d.places.length <= f.calls.length; o++) {
        if (!d.places.every((p, k) => f.calls[o + k]!.name === p)) continue;
        const n = d.places.length;
        const edgeIn = !f.calls[o]!.inNet,
          edgeOut = !f.calls[o + n - 1]!.inNet;
        let error = 0,
          m = 0;
        for (let k = edgeIn ? 1 : 0; k < (edgeOut ? n - 1 : n); k++) {
          const c = f.calls[o + k]!;
          if (k < n - 1) error += Math.abs(d.dep[k]! - c.dep);
          else error += Math.abs(d.arr[k]! - c.arr);
          m++;
        }
        if (!m) error = Math.abs(d.arr[0]! - f.calls[o]!.dep);
        if (!best || error < best.error) best = { f, d, offset: o, edgeIn, edgeOut, error };
      }
    if (!best || best.error > 1800 * Math.max(1, d.places.length)) {
      unmatched.push(d);
      continue;
    }
    const l = parts.get(best.f) ?? [];
    l.push(best);
    parts.set(best.f, l);
  }

  // Per category.
  // Portions running coupled to another train: drawn as that train.
  const coupled = coupledLegs(
    feed.map((f) => ({
      ...f,
      mode: 'rail' as const,
      calls: f.calls.map((c) => ({ ...c, arrivalS: c.arr, departureS: c.dep })),
    })),
    (t, k) => t.calls[k]!.name,
  );
  const coupledOf = new Map(feed.map((f, i) => [f, coupled[i]!]));
  type Row = {
    feed: number;
    coupled: number;
    feedOneCallInBox: number;
    onNetwork: number;
    placed: number;
    whole: number;
    split: number;
    dropped: number;
    netCalls: number;
    netCallsDrawn: number;
    edgeIn: number;
    edgeOut: number;
    appearMidRoute: number;
    vanishMidRoute: number;
    arrErr: number[];
    depErr: number[];
    boardMinuteOff: number;
    standOff: number[];
    nearPlatform: number;
    likePlatform: number;
    standCalls: number;
    peak: number[];
    overTop: number;
    slowLegs: number;
    detours: number;
    teleports: number;
    reversals: Record<string, number>;
    through: Record<string, number>;
  };
  const rows = new Map<string, Row>();
  const rowOf = (c: TrainCategory) => {
    let r = rows.get(c);
    if (!r)
      rows.set(
        c,
        (r = {
          feed: 0,
          coupled: 0,
          feedOneCallInBox: 0,
          onNetwork: 0,
          placed: 0,
          whole: 0,
          split: 0,
          dropped: 0,
          netCalls: 0,
          netCallsDrawn: 0,
          edgeIn: 0,
          edgeOut: 0,
          appearMidRoute: 0,
          vanishMidRoute: 0,
          arrErr: [],
          depErr: [],
          boardMinuteOff: 0,
          standOff: [],
          nearPlatform: 0,
          likePlatform: 0,
          standCalls: 0,
          peak: [],
          overTop: 0,
          slowLegs: 0,
          detours: 0,
          teleports: 0,
          reversals: {},
          through: {},
        }),
      );
    return r;
  };
  const worst = {
    timing: [] as { err: number; trip: string; line: string; stop: string; what: string }[],
    stand: [] as { off: number; trip: string; line: string; stop: string }[],
    speed: [] as {
      kmh: number;
      category: string;
      trip: string;
      line: string;
      from: string;
      to: string;
    }[],
    slow: [] as { kmh: number; trip: string; line: string; from: string; to: string; km: number }[],
    detour: [] as {
      category: string;
      ratio: number;
      trip: string;
      line: string;
      from: string;
      to: string;
    }[],
    teleport: [] as { m: number; trip: string; line: string; at: number }[],
    dropped: [] as { trip: string; line: string; route: string; calls: string; why: string }[],
    split: [] as { trip: string; line: string; parts: string[] }[],
  };
  const standAt: Record<
    string,
    { off: number[]; platform: number; named: number; byCategory: Record<string, number> }
  > = {};
  const platforms = units.flatMap((u) => u.platforms.filter((p) => p.mode === 'rail'));
  const platformsNear = (x: number, y: number, r: number) =>
    platforms.filter((p) => {
      if (Math.hypot(p.x - x, p.y - y) > 600) return false;
      const pts = p.points.length ? p.points : [[p.x, p.y] as [number, number]];
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i]!,
          [bx, by] = pts[(i + 1) % pts.length]!;
        const dx = bx - ax,
          dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
        if (Math.hypot(ax + t * dx - x, ay + t * dy - y) <= r) return true;
      }
      return false;
    });
  const point = { x: 0, y: 0, z: 0, tunnel: false };
  const middleAt = (run: number, headM: number, category: TrainCategory) =>
    model.pointAt(run, headM - trainLengthM(category) / 2, point)
      ? { x: point.x, y: point.z }
      : null;

  for (const f of feed) {
    const r = rowOf(f.category);
    r.feed++;
    const inBox = f.calls.filter((c) => c.inBox).length;
    if (inBox === 1) r.feedOneCallInBox++;
    const net = f.calls.filter((c) => c.inNet).length;
    if (!net) continue;
    r.onNetwork++;
    r.netCalls += net;
    const ps = (parts.get(f) ?? []).sort((a, b) => a.offset - b.offset);
    const coupledCalls = new Set<number>();
    coupledOf.get(f)!.forEach((c, k) => {
      if (c) coupledCalls.add(k).add(k + 1);
    });
    if (coupledCalls.size) r.coupled++;
    const netCoupled = [...coupledCalls].filter((i) => f.calls[i]!.inNet).length;
    if (!ps.length && netCoupled >= net) {
      r.placed++;
      r.whole++;
      r.netCallsDrawn += net;
      continue;
    }
    if (!ps.length) {
      r.dropped++;
      worst.dropped.push({
        trip: f.id,
        line: f.line,
        route: `${f.calls[0]!.name} - ${f.calls.at(-1)!.name}`,
        calls: f.calls
          .filter((c) => c.inNet)
          .map((c) => c.name)
          .join(', '),
        why: inBox === 1 ? 'one call in the box' : 'not drawn',
      });
      continue;
    }
    r.placed++;
    if (ps.length > 1) {
      r.split++;
      worst.split.push({
        trip: f.id,
        line: f.line,
        parts: ps.map((p) => `${p.d.places[0]} - ${p.d.places.at(-1)}`),
      });
    }
    const covered = new Set<number>(coupledCalls);
    for (const p of ps) {
      const n = p.d.places.length;
      for (let k = p.edgeIn ? 1 : 0; k < (p.edgeOut ? n - 1 : n); k++) covered.add(p.offset + k);
    }
    const netCovered = [...covered].filter((i) => f.calls[i]!.inNet).length;
    r.netCallsDrawn += netCovered;
    if (netCovered >= net) r.whole++;
    for (const p of ps) {
      const { d } = p;
      const n = d.places.length;
      if (p.edgeIn) r.edgeIn++;
      else if (p.offset > 0) r.appearMidRoute++;
      if (p.edgeOut) r.edgeOut++;
      else if (p.offset + n < f.calls.length) r.vanishMidRoute++;
      const c0 = ix.patternCalls[d.pattern]!,
        r0 = ix.patternRuns[d.pattern]!;
      for (let k = 0; k < n; k++) {
        const c = f.calls[p.offset + k]!;
        const edge = (k === 0 && p.edgeIn) || (k === n - 1 && p.edgeOut);
        if (edge) continue;
        const first = k === 0,
          last = k === n - 1;
        // The part's first call: the train appears a minute before it leaves (by design).
        if (!first || p.offset > 0) {
          const e = d.arr[k]! - c.arr;
          r.arrErr.push(e);
          worst.timing.push({ err: e, trip: f.id, line: f.line, stop: c.name, what: 'arr' });
        }
        if (!last) {
          const e = d.dep[k]! - c.dep;
          r.depErr.push(e);
          worst.timing.push({ err: e, trip: f.id, line: f.line, stop: c.name, what: 'dep' });
          if (Math.floor(d.dep[k]! / 60) !== Math.floor(c.dep / 60)) r.boardMinuteOff++;
        }
        // Where it stands.
        const m = middleAt(r0 + ix.callRun[c0 + k]!, ix.callAt[c0 + k]!, f.category);
        if (m) {
          r.standCalls++;
          const off = Math.hypot(m.x - c.x, m.y - c.y);
          r.standOff.push(off);
          worst.stand.push({ off: Math.round(off), trip: f.id, line: f.line, stop: c.name });
          const near = platformsNear(m.x, m.y, 12);
          const ss = (standAt[c.name] ??= { off: [], platform: 0, named: 0, byCategory: {} });
          ss.off.push(off);
          ss.byCategory[f.category] = (ss.byCategory[f.category] ?? 0) + 1;
          if (near.length) ss.platform++;
          if (near.some((q) => nameLikeness(q.name, c.name) >= 0.5)) ss.named++;
          if (near.length) r.nearPlatform++;
          if (near.some((q) => nameLikeness(q.name, c.name) >= 0.5)) r.likePlatform++;
        }
        if (!first && !last) {
          r.through[c.name] = (r.through[c.name] ?? 0) + 1;
          if (ix.callLeaveRun[c0 + k] !== ix.callRun[c0 + k])
            r.reversals[c.name] = (r.reversals[c.name] ?? 0) + 1;
        }
      }
      // Legs.
      for (let k = 0; k + 1 < n; k++) {
        const dist = ix.callAt[c0 + k + 1]! - ix.callLeaveAt[c0 + k]!;
        const T = d.arr[k + 1]! - d.dep[k]!;
        if (T <= 0) continue;
        const a = categoryRuns[f.category].accel;
        const disc = a * a * T * T - 4 * a * dist;
        const v = disc < 0 ? (2 * dist) / T : (a * T - Math.sqrt(disc)) / 2;
        r.peak.push(v);
        const from = f.calls[p.offset + k]!,
          to = f.calls[p.offset + k + 1]!;
        if (v > (TOP_MPS[f.category] ?? 99)) {
          r.overTop++;
        }
        worst.speed.push({
          kmh: Math.round(v * 3.6),
          category: f.category,
          trip: f.id,
          line: f.line,
          from: from.name,
          to: to.name,
        });
        const edge = (k === 0 && p.edgeIn) || (k + 1 === n - 1 && p.edgeOut);
        if (!edge) {
          const crow = Math.hypot(to.x - from.x, to.y - from.y);
          if (
            (LONG as readonly string[]).includes(f.category) &&
            crow > 3000 &&
            dist / T < 40 / 3.6
          ) {
            r.slowLegs++;
            worst.slow.push({
              kmh: Math.round((dist / T) * 3.6),
              trip: f.id,
              line: f.line,
              from: from.name,
              to: to.name,
              km: Math.round(dist / 100) / 10,
            });
          }
          if (crow > 2000 && dist / crow > 1.6) {
            r.detours++;
            worst.detour.push({
              category: f.category,
              ratio: Math.round((dist / crow) * 100) / 100,
              trip: f.id,
              line: f.line,
              from: from.name,
              to: to.name,
            });
          }
        }
      }
      // Sampled every 4 s: the middle's jumps.
      const s = model.tripStart[d.trip]!,
        e = model.tripEnd[d.trip]!;
      let last: { x: number; y: number } | null = null;
      let worstJump = 0,
        at = 0;
      for (let t = s; t <= e; t += 4) {
        const tr = model.trainOf(d.trip, t);
        const m = middleAt(tr.run, tr.headM, f.category);
        if (!m) {
          last = null;
          continue;
        }
        if (last) {
          const jump = Math.hypot(m.x - last.x, m.y - last.y) / 4;
          if (jump > worstJump) [worstJump, at] = [jump, t];
        }
        last = m;
      }
      if (worstJump > 100) {
        r.teleports++;
        worst.teleport.push({ m: Math.round(worstJump * 4), trip: f.id, line: f.line, at });
      }
    }
  }

  // Every category's legs as drawn (S, U and trams too): the top speed the train reaches and the
  // legs with no time at all (a jump).
  const legs: Record<string, { peak: number[]; over: number; instant: number }> = {};
  for (let t = 0; t < ix.tripPattern.length; t++) {
    const category = ix.meta.categories[ix.tripCategory[t]!]!;
    const l = (legs[category] ??= { peak: [], over: 0, instant: 0 });
    const pattern = ix.tripPattern[t]!;
    const c0 = ix.patternCalls[pattern]!,
      c1 = ix.patternCalls[pattern + 1]!;
    const tt = ix.tripTimes[t]!;
    const { accel, topMps } = categoryRuns[category];
    for (let k = 0; k + 1 < c1 - c0; k++) {
      const dist = ix.callAt[c0 + k + 1]! - ix.callLeaveAt[c0 + k]!;
      const T = ix.times[tt + 2 * (k + 1)]! - ix.times[tt + 2 * k + 1]!;
      if (T <= 0) {
        if (dist > 1) l.instant++;
        continue;
      }
      const disc = accel * accel * T * T - 4 * accel * dist;
      const v = disc < 0 ? (2 * dist) / T : (accel * T - Math.sqrt(disc)) / 2;
      l.peak.push(Math.round(v * 3.6));
      if (v > topMps * 1.05) l.over++;
    }
  }
  const legsAll = Object.fromEntries(
    Object.entries(legs).map(([c, l]) => [
      c,
      { legs: l.peak.length, over: l.over, instant: l.instant, peakKmh: stats(l.peak) },
    ]),
  );

  // Boards at the stations: the departures (calls drawn, not the last) listed on a board within
  // 600 m of the stop (a large station's boards stand along its platforms).
  const boardAt = new Map<string, { x: number; y: number; calls: Set<string> }>();
  for (const [key, b] of Object.entries(ix.meta.boards)) {
    const [x, y] = key.split(',').map(Number) as [number, number];
    boardAt.set(key, { x, y, calls: new Set(b.calls.map(([p, c]) => `${p}|${c}`)) });
  }
  const stations = new Map<
    string,
    { departures: number; listed: number; boards: number; categories: Set<string> }
  >();
  for (const [f, ps] of parts)
    for (const p of ps) {
      const n = p.d.places.length;
      for (let k = p.edgeIn ? 1 : 0; k < (p.edgeOut ? n - 1 : n - 1); k++) {
        const c = f.calls[p.offset + k]!;
        const st = stations.get(c.name) ?? {
          departures: 0,
          listed: 0,
          boards: 0,
          categories: new Set(),
        };
        stations.set(c.name, st);
        st.departures++;
        const near = [...boardAt.values()].filter((b) => Math.hypot(b.x - c.x, b.y - c.y) < 600);
        st.boards = Math.max(st.boards, near.length);
        if (near.some((b) => b.calls.has(`${p.d.pattern}|${k}`))) {
          st.listed++;
          st.categories.add(f.category);
        }
      }
    }
  const keyStations = [
    'Frankfurt(Main)Hbf',
    'Frankfurt(M) Flughafen Fernbf',
    'Frankfurt(M) Flughafen Regionalbf',
    'Frankfurt(Main)Süd',
    'Frankfurt(Main)West',
    'Mainz Hbf',
    'Wiesbaden Hbf',
    'Darmstadt Hbf',
    'Hanau Hbf',
    'Offenbach(Main)Hbf',
    'Friedberg(Hess)',
    'Frankfurt-Höchst',
    'Bad Vilbel',
    'Rüsselsheim',
  ];
  const boards = Object.fromEntries(
    keyStations.map((n) => {
      const s = stations.get(n);
      return [
        n,
        s
          ? {
              departures: s.departures,
              listed: s.listed,
              boards: s.boards,
              categories: [...s.categories],
            }
          : null,
      ];
    }),
  );
  let allDep = 0,
    allListed = 0;
  for (const s of stations.values()) {
    allDep += s.departures;
    allListed += s.listed;
  }

  // Trains on top of each other at platforms: clashes of a long-distance or regional train.
  const clashes = standingClashes(model).filter(
    ({ a, b }) =>
      AUDITED.has(ix.meta.categories[ix.tripCategory[a[0]]!]!) ||
      AUDITED.has(ix.meta.categories[ix.tripCategory[b[0]]!]!),
  );
  const clashPairs = new Set(clashes.map(({ a, b }) => `${a.join('.')}|${b.join('.')}`));
  const clashAt: Record<string, number> = {};
  const seenPair = new Set<string>();
  for (const { a, b } of clashes) {
    const key = `${a.join('.')}|${b.join('.')}`;
    if (seenPair.has(key)) continue;
    seenPair.add(key);
    const place = (tc: [number, number]) =>
      ix.meta.places[ix.callPlace[ix.patternCalls[ix.tripPattern[tc[0]]!]! + tc[1]]!]!;
    const cat = (tc: [number, number]) => ix.meta.categories[ix.tripCategory[tc[0]]!]!;
    const k = `${place(a)} ${[cat(a), cat(b)].sort().join('+')}`;
    clashAt[k] = (clashAt[k] ?? 0) + 1;
  }

  // A sample of the boards' text at Frankfurt Hbf at 08:00.
  const sample: Record<string, string[]> = {};
  const hbf = feed.flatMap((f) => f.calls).find((c) => c.name === 'Frankfurt(Main)Hbf');
  if (hbf)
    for (const [key, b] of boardAt)
      if (Math.hypot(b.x - hbf.x, b.y - hbf.y) < 400) {
        const d = model.departures(key, 8 * 3600, 3);
        if (d) sample[`${d.header} @${key}`] = d.rows.map(boardRow);
      }

  const table = [...rows].map(([category, r]) => ({
    category,
    feed: r.feed,
    coupled: r.coupled,
    feedOneCallInBox: r.feedOneCallInBox,
    onNetwork: r.onNetwork,
    placed: r.placed,
    whole: r.whole,
    split: r.split,
    dropped: r.dropped,
    netCalls: r.netCalls,
    netCallsDrawn: r.netCallsDrawn,
    edgeIn: r.edgeIn,
    edgeOut: r.edgeOut,
    appearMidRoute: r.appearMidRoute,
    vanishMidRoute: r.vanishMidRoute,
    arrival: stats(r.arrErr),
    departure: stats(r.depErr),
    boardMinuteOff: r.boardMinuteOff,
    standOffM: stats(r.standOff),
    standCalls: r.standCalls,
    nearPlatform: r.nearPlatform,
    likePlatform: r.likePlatform,
    peakKmh: stats(r.peak.map((v) => Math.round(v * 3.6))),
    overTop: r.overTop,
    slowLegs: r.slowLegs,
    detours: r.detours,
    teleports: r.teleports,
    throughHbf: r.through['Frankfurt(Main)Hbf'] ?? 0,
    reversedHbf: r.reversals['Frankfurt(Main)Hbf'] ?? 0,
    reversals: Object.fromEntries(
      Object.entries(r.reversals)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12),
    ),
    model: {
      variant: categoryRuns[category as TrainCategory].variant,
      lengthM: trainLengthM(category as TrainCategory),
    },
  }));
  const sortDesc = <T>(l: T[], by: (x: T) => number, n = 15) =>
    [...l].sort((a, b) => by(b) - by(a)).slice(0, n);
  const report = {
    trains: trainsDir,
    date,
    unmatchedDrawn: unmatched.length,
    unmatchedSample: unmatched.slice(0, 10).map((d) => `${d.line} ${d.places[0]} - ${d.dest}`),
    table,
    boards,
    standAt: Object.fromEntries(
      keyStations.map((n) => {
        const s = standAt[n];
        if (!s) return [n, null];
        const o = stats(s.off);
        return [
          n,
          {
            calls: s.off.length,
            offP50: o.p50,
            offP95: o.p95,
            offMax: o.max,
            platform: s.platform,
            named: s.named,
            byCategory: s.byCategory,
          },
        ];
      }),
    ),
    boardsAll: { departures: allDep, listed: allListed },
    clashes: clashPairs.size,
    clashAt: Object.fromEntries(
      Object.entries(clashAt)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 40),
    ),
    legsAll,
    sampleHbf0800: sample,
    worst: {
      timing: sortDesc(worst.timing, (x) => Math.abs(x.err)),
      stand: sortDesc(worst.stand, (x) => x.off),
      speed: Object.fromEntries(
        [...rows.keys()].map((c) => [
          c,
          sortDesc(
            worst.speed.filter((x) => x.category === c),
            (x) => x.kmh,
            8,
          ),
        ]),
      ),
      slow: sortDesc(worst.slow, (x) => -x.kmh),
      detour: Object.fromEntries(
        [...rows.keys()].map((c) => {
          const seen = new Set<string>();
          return [
            c,
            sortDesc(
              worst.detour.filter((x) => x.category === c),
              (x) => x.ratio,
              200,
            )
              .filter((x) => {
                const k = `${x.line}|${x.from}|${x.to}`;
                if (seen.has(k)) return false;
                seen.add(k);
                return true;
              })
              .slice(0, 12),
          ];
        }),
      ),
      teleport: sortDesc(worst.teleport, (x) => x.m),
      dropped: worst.dropped.slice(0, 40),
      droppedByWhy: worst.dropped.reduce<Record<string, number>>(
        (m, d) => ((m[d.why] = (m[d.why] ?? 0) + 1), m),
        {},
      ),
      droppedLines: worst.dropped.reduce<Record<string, number>>(
        (m, d) => ((m[d.line] = (m[d.line] ?? 0) + 1), m),
        {},
      ),
      split: worst.split.slice(0, 20),
    },
  };
  writeFileSync(out, JSON.stringify(report, null, 1));
  for (const r of table)
    console.info(
      `${r.category.padEnd(4)} feed ${r.feed} (coupled ${r.coupled}, 1 call in box ${r.feedOneCallInBox}) on net ${r.onNetwork} placed ${r.placed} whole ${r.whole} split ${r.split} dropped ${r.dropped} | calls ${r.netCallsDrawn}/${r.netCalls} | dep err |mean| ${r.departure.meanAbs} p95 ${r.departure.p95} max ${r.departure.max} <=30s ${r.departure.within30}% | arr p95 ${r.arrival.p95} max ${r.arrival.max} | stand off p50 ${r.standOffM.p50} p95 ${r.standOffM.p95} platform ${r.nearPlatform}/${r.standCalls} named ${r.likePlatform} | peak p95 ${r.peakKmh.p95} max ${r.peakKmh.max} over ${r.overTop} slow ${r.slowLegs} detour ${r.detours} jumps ${r.teleports}`,
    );
  for (const [c, l] of Object.entries(legsAll))
    console.info(
      `legs ${c}: ${l.legs}, over the top speed ${l.over}, instant ${l.instant}, peak p50 ${l.peakKmh.p50} p95 ${l.peakKmh.p95} max ${l.peakKmh.max} km/h`,
    );
  console.info(`boards: ${allListed} of ${allDep} departures listed; ${JSON.stringify(boards)}`);
  console.info(
    `clashes with long-distance or regional trains: ${clashPairs.size}; unmatched drawn ${unmatched.length}`,
  );
  console.info(`done in ${Math.round((performance.now() - t0) / 1000)} s`);
}

main();
