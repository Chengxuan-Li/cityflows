import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { gunzipSync, gzipSync } from 'node:zlib';
import { lonLatToLocal } from '../src/geo/projection';
import { globalGrid, sizeAt } from '../src/tiled/grid';
import {
  boardKey,
  BRIDGE,
  encodeGeo,
  encodeIndex,
  TUNNEL,
  type TrainsIndexInput,
} from '../src/tiled/layers/trains/files';
import { joinNetwork, type Network, type UnitRail } from '../src/tiled/layers/trains/network';
import {
  placePattern,
  runTimes,
  stopMatcher,
  type Candidate,
  type PlacedPattern,
} from '../src/tiled/layers/trains/place';
import { a2Frame } from './shard-grid';
import {
  categoryOf,
  csvReader,
  gtfsSeconds,
  railModeOf,
  servicesOn,
  trainCategories,
  type GtfsStop,
  type GtfsTrip,
} from '../src/importers/gtfs/gtfs';

// TASK-578: the A2 tiled view's trains from the real timetable (docs/decisions/2026-12-26-trains.md).
//
//   node --max-old-space-size=60000 --experimental-transform-types --import ./bench/register.ts \
//     bench/a2-trains.ts gtfs --feeds <dir with fv/ rv/ nv/> --date 20270119 --out <day.json.gz>
//   ... bench/a2-trains.ts place --rail <dir of units' rail> --day <day.json.gz> --out <dir>
//   ... bench/a2-trains.ts release --from <release root> --trains <place's out dir> --to <new root>
//
// `gtfs`: the rail, underground and tram trips of the service day `--date` that call at least twice
// in the region's box, with their stops (and the stops' parents).

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
/** The region's box (the release frame's bbox, lon/lat). */
export const A2_BOX = [7.3688, 49.6017, 9.5063, 50.5224] as const;

async function lines(file: string, each: (line: string) => void) {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) each(line);
}
async function records(file: string) {
  const out: Record<string, string>[] = [];
  await lines(
    file,
    csvReader((r) => out.push(r)),
  );
  return out;
}

export interface GtfsDay {
  date: string;
  feeds: string[];
  stops: GtfsStop[];
  trips: GtfsTrip[];
}

async function gtfs() {
  const dir = option('feeds')!,
    date = option('date')!,
    out = option('out')!;
  const [w, s, e, n] = A2_BOX;
  const inBox = (lat: number, lon: number) => lon >= w && lon <= e && lat >= s && lat <= n;
  const day: GtfsDay = { date, feeds: [], stops: [], trips: [] };
  const stopsKept = new Map<string, GtfsStop>();
  for (const feed of ['fv', 'rv', 'nv'] as const) {
    const at = `${dir}/${feed}`;
    if (!existsSync(`${at}/stops.txt`)) continue;
    day.feeds.push(feed);
    const t0 = performance.now();
    const id = (raw: string) => `${feed}:${raw}`;
    const stops = new Map<string, GtfsStop>();
    for (const r of await records(`${at}/stops.txt`))
      stops.set(id(r.stop_id!), {
        id: id(r.stop_id!),
        name: r.stop_name!,
        lat: Number(r.stop_lat),
        lon: Number(r.stop_lon),
        parent: r.parent_station ? id(r.parent_station) : null,
      });
    const agencies = new Map((await records(`${at}/agency.txt`)).map((a) => [a.agency_id!, a]));
    const routes = new Map<string, ReturnType<typeof categoryOf> & { mode: string }>();
    for (const r of await records(`${at}/routes.txt`)) {
      const type = Number(r.route_type);
      const c = categoryOf(
        type,
        r.route_short_name ?? '',
        agencies.get(r.agency_id!)?.agency_name ?? '',
        feed,
      );
      if (c) routes.set(r.route_id!, { ...c, mode: railModeOf(type)! });
    }
    const services = servicesOn(
      date,
      await records(`${at}/calendar.txt`),
      await records(`${at}/calendar_dates.txt`),
    );
    const trips = new Map<string, GtfsTrip>();
    for (const r of await records(`${at}/trips.txt`)) {
      const route = routes.get(r.route_id!);
      if (!route || !services.has(r.service_id!)) continue;
      trips.set(r.trip_id!, {
        id: id(r.trip_id!),
        category: route.category,
        line: route.line,
        mode: route.mode as GtfsTrip['mode'],
        calls: [],
      });
    }
    const sequence = new Map<string, number[]>();
    await lines(
      `${at}/stop_times.txt`,
      csvReader((r) => {
        const trip = trips.get(r.trip_id!);
        if (!trip) return;
        trip.calls.push({
          stop: id(r.stop_id!),
          arrivalS: gtfsSeconds(r.arrival_time || r.departure_time!),
          departureS: gtfsSeconds(r.departure_time || r.arrival_time!),
        });
        let seq = sequence.get(r.trip_id!);
        if (!seq) sequence.set(r.trip_id!, (seq = []));
        seq.push(Number(r.stop_sequence));
      }),
    );
    let kept = 0;
    for (const [raw, trip] of trips) {
      const seq = sequence.get(raw) ?? [];
      const order = trip.calls.map((_, i) => i).sort((a, b) => seq[a]! - seq[b]!);
      trip.calls = order.map((i) => trip.calls[i]!);
      const inside = trip.calls.filter((c) => {
        const stop = stops.get(c.stop)!;
        return inBox(stop.lat, stop.lon);
      }).length;
      if (inside < 2) continue;
      kept++;
      day.trips.push(trip);
      for (const c of trip.calls) {
        const stop = stops.get(c.stop)!;
        stopsKept.set(stop.id, stop);
        if (stop.parent && stops.has(stop.parent))
          stopsKept.set(stop.parent, stops.get(stop.parent)!);
      }
    }
    console.info(
      `${feed}: ${stops.size} stops, ${routes.size} rail routes, ${services.size} services on ${date}, ${trips.size} rail trips that day, ${kept} in the region (${Math.round((performance.now() - t0) / 1000)} s)`,
    );
  }
  day.stops = [...stopsKept.values()];
  const by: Record<string, number> = {};
  for (const t of day.trips) by[t.category] = (by[t.category] ?? 0) + 1;
  console.info(`${day.trips.length} trips, ${day.stops.length} stops: ${JSON.stringify(by)}`);
  writeFileSync(out, gzipSync(JSON.stringify(day)));
}

/** The geometry grid: z13 on the release's global grid (3.1 km in A2's frame). */
export const GEO_ZOOM = 13;

/** A polyline with its heights thinned (Douglas-Peucker in 3D, `tolerance` metres). */
function thin(xs: number[], ys: number[], zs: number[], tolerance: number) {
  const keep = new Uint8Array(xs.length);
  keep[0] = keep[xs.length - 1] = 1;
  const stack: [number, number][] = [[0, xs.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = xs[b]! - xs[a]!,
      dy = ys[b]! - ys[a]!,
      dz = zs[b]! - zs[a]!;
    const l2 = dx * dx + dy * dy + dz * dz;
    let worst = -1,
      at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = xs[i]! - xs[a]!,
        py = ys[i]! - ys[a]!,
        pz = zs[i]! - zs[a]!;
      const t = l2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / l2)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy, pz - t * dz);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const idx = [...keep.keys()].filter((i) => keep[i]);
  return { xs: idx.map((i) => xs[i]!), ys: idx.map((i) => ys[i]!), zs: idx.map((i) => zs[i]!) };
}

function place() {
  const railDir = option('rail')!,
    dayFile = option('day')!,
    out = option('out')!;
  const t0 = performance.now();
  const geo = a2Frame();
  const grid = globalGrid(geo);
  const size = sizeAt(grid, GEO_ZOOM);
  const files = readdirSync(railDir)
    .filter((f) => f.endsWith('.json.gz'))
    .sort();
  const units = files.map((f) => readJsonGz<UnitRail>(`${railDir}/${f}`));
  const net: Network = joinNetwork(units, grid.origin, size);
  const ends = net.pieces.length * 2;
  const linked = net.next.filter((n) => n?.length).length;
  console.info(
    `network: ${units.length} units, ${net.pieces.length} pieces, ${Math.round(net.pieces.reduce((s, p) => s + p.lengthM, 0) / 1000)} km, ${linked} of ${ends} ends linked, ${net.open.size} open (${Math.round((performance.now() - t0) / 1000)} s)`,
  );
  const day = readJsonGz<GtfsDay>(dayFile);
  const stops = new Map(day.stops.map((s) => [s.id, s]));
  const local = new Map(
    day.stops.map((s) => [s.id, lonLatToLocal(geo, { lon: s.lon, lat: s.lat })]),
  );
  const candidates = stopMatcher(net, units);
  const candidateCache = new Map<string, Candidate[]>();
  const candidatesOf = (stop: string, mode: GtfsTrip['mode']) => {
    const key = `${mode}|${stop}`;
    let c = candidateCache.get(key);
    if (!c) {
      const s = stops.get(stop)!,
        p = local.get(stop)!;
      candidateCache.set(key, (c = candidates({ id: s.id, name: s.name, x: p.x, y: p.y }, mode)));
    }
    return c;
  };
  // Patterns: trips of a category and mode calling at the same stops.
  const patterns = new Map<
    string,
    { trips: GtfsTrip[]; placed?: ReturnType<typeof placePattern> }
  >();
  for (const t of day.trips) {
    const key = `${t.category}|${t.mode}|${t.calls.map((c) => c.stop).join(',')}`;
    const p = patterns.get(key) ?? { trips: [] };
    p.trips.push(t);
    patterns.set(key, p);
  }
  let n = 0;
  const t1 = performance.now();
  for (const [key, p] of patterns) {
    const trip = p.trips[0]!;
    p.placed = placePattern(
      net,
      trip.mode,
      trip.category,
      trip.calls.map((c) => ({
        ...local.get(c.stop)!,
        candidates: candidatesOf(c.stop, trip.mode),
      })),
    );
    if (++n % 200 === 0)
      console.info(
        `placed ${n} of ${patterns.size} patterns (${Math.round((performance.now() - t1) / 1000)} s) ${key.slice(0, 40)}`,
      );
  }
  console.info(
    `placed ${patterns.size} patterns in ${Math.round((performance.now() - t1) / 1000)} s`,
  );

  // The report: stops and trips placed.
  const report = {
    date: day.date,
    trips: day.trips.length,
    patterns: patterns.size,
    byCategory: {} as Record<
      string,
      {
        trips: number;
        placed: number;
        whole: number;
        calls: number;
        callsPlaced: number;
        inBoxCalls: number;
      }
    >,
    failures: [] as {
      category: string;
      line: string;
      from: string;
      to: string;
      reason: string;
      stop: string;
    }[],
    unmatched: new Map<string, number>(),
  };
  const [w, s, e, nn] = A2_BOX;
  for (const [, p] of patterns) {
    const trip = p.trips[0]!;
    const row = (report.byCategory[trip.category] ??= {
      trips: 0,
      placed: 0,
      whole: 0,
      calls: 0,
      callsPlaced: 0,
      inBoxCalls: 0,
    });
    const placedCalls = p.placed!.parts.reduce((s2, part) => s2 + part.placed.calls.length, 0);
    const inBox = trip.calls.filter((c) => {
      const st = stops.get(c.stop)!;
      return st.lon >= w && st.lon <= e && st.lat >= s && st.lat <= nn;
    }).length;
    row.trips += p.trips.length;
    row.placed += placedCalls ? p.trips.length : 0;
    row.whole += placedCalls >= inBox ? p.trips.length : 0;
    row.calls += trip.calls.length * p.trips.length;
    row.inBoxCalls += inBox * p.trips.length;
    row.callsPlaced += placedCalls * p.trips.length;
    for (const f of p.placed!.failures) {
      const st = stops.get(trip.calls[f.stop]!.stop)!;
      const inside = st.lon >= w && st.lon <= e && st.lat >= s && st.lat <= nn;
      if (!inside) continue;
      if (f.reason === 'no candidates')
        report.unmatched.set(
          `${trip.mode} ${st.name}`,
          (report.unmatched.get(`${trip.mode} ${st.name}`) ?? 0) + p.trips.length,
        );
      report.failures.push({
        category: trip.category,
        line: trip.line,
        from: stops.get(trip.calls[0]!.stop)!.name,
        to: stops.get(trip.calls.at(-1)!.stop)!.name,
        reason: f.reason,
        stop: st.name,
      });
    }
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(
    `${out}/report.json`,
    JSON.stringify(
      {
        ...report,
        unmatched: [...report.unmatched].sort((a, b) => b[1] - a[1]),
        failures: report.failures.slice(0, 2000),
      },
      null,
      1,
    ),
  );
  console.info(JSON.stringify(report.byCategory));

  // Pieces by tile, so that each tile's pieces are numbered together.
  const order = net.pieces
    .map((_, i) => i)
    .sort((a, b) =>
      net.pieces[a]!.tile < net.pieces[b]!.tile
        ? -1
        : net.pieces[a]!.tile > net.pieces[b]!.tile
          ? 1
          : a - b,
    );
  const renumber = new Int32Array(net.pieces.length);
  order.forEach((old, i) => (renumber[old] = i));
  const thinned = order.map((i) => {
    const p = net.pieces[i]!;
    return thin(p.xs, p.ys, p.zs, 0.05);
  });
  const tiles: Record<string, [number, number]> = {};
  order.forEach((old, i) => {
    const t = net.pieces[old]!.tile;
    const entry = (tiles[t] ??= [i, 0]);
    entry[1]++;
  });
  const places: string[] = [],
    placeIndex = new Map<string, number>();
  const placeOf = (name: string) => {
    let i = placeIndex.get(name);
    if (i === undefined) {
      placeIndex.set(name, (i = places.length));
      places.push(name);
    }
    return i;
  };
  const lines: string[] = [],
    lineIndex = new Map<string, number>();
  const lineOf = (name: string) => {
    let i = lineIndex.get(name);
    if (i === undefined) {
      lineIndex.set(name, (i = lines.length));
      lines.push(name);
    }
    return i;
  };
  const input: TrainsIndexInput = {
    meta: {
      date: day.date,
      source: 'gtfs.de free feeds (DELFI): fv, rv, nv',
      origin: grid.origin,
      tileM: size,
      tiles,
      categories: [...trainCategories],
      lines,
      places,
      boards: {},
    },
    pieces: order.map((i) => {
      const p = net.pieces[i]!;
      return {
        lengthM: p.lengthM,
        flags: (p.grade === 'tunnel' ? TUNNEL : 0) | (p.grade === 'bridge' ? BRIDGE : 0),
      };
    }),
    patterns: [],
    trips: [],
  };
  // Boards: each unit's displays, with the calls at their platform's tracks near it.
  const boardsByPlatform = new Map<
    string,
    {
      key: string;
      header: string;
      calls: [number, number][];
      x: number;
      y: number;
      tracks: Set<number>;
    }
  >();
  const piecesOfTrack = new Map<string, number[]>();
  net.pieces.forEach((p, i) => {
    const k = `${p.unit}|${p.track}`;
    const l = piecesOfTrack.get(k) ?? [];
    l.push(i);
    piecesOfTrack.set(k, l);
  });
  units.forEach((u, unit) => {
    const platforms = new Map(u.platforms.map((p) => [p.id, p]));
    for (const b of u.boards) {
      const p = platforms.get(b.platform);
      const tracks = new Set(
        (p?.tracks ?? []).flatMap((t) => piecesOfTrack.get(`${unit}|${t}`) ?? []),
      );
      const entry = {
        key: boardKey(b.x, b.y),
        header: b.ref ? `Platform ${b.ref.replaceAll(';', '/')}` : 'Departures',
        calls: [] as [number, number][],
        x: p?.x ?? b.x,
        y: p?.y ?? b.y,
        tracks,
      };
      boardsByPlatform.set(`${unit}|${b.platform}`, entry);
    }
  });
  const boardsByPiece = new Map<
    number,
    (typeof boardsByPlatform extends Map<string, infer V> ? V : never)[]
  >();
  for (const b of boardsByPlatform.values())
    for (const t of b.tracks) {
      const l = boardsByPiece.get(t) ?? [];
      l.push(b);
      boardsByPiece.set(t, l);
    }
  const remap = (spans: PlacedPattern['runs'][number]) =>
    spans.map((x) => 2 * renumber[x.state >> 1]! + (x.state & 1));
  let tripsOut = 0;
  for (const [, p] of patterns) {
    for (const part of p.placed!.parts) {
      const pattern = input.patterns.length;
      const placed = part.placed;
      input.patterns.push({
        runs: placed.runs.map((r) => ({
          states: remap(r),
          from: r[0]!.from,
          to: r.at(-1)!.to,
        })),
        calls: placed.calls.map((c) => ({
          run: c.run,
          at: c.at,
          leaveRun: c.leaveRun,
          leaveAt: c.leaveAt,
          place: placeOf(stops.get(p.trips[0]!.calls[c.stop]!.stop)!.name),
        })),
      });
      placed.calls.forEach((c, k) => {
        if (k === placed.calls.length - 1) return;
        const seen = new Set<string>();
        const add = (b: { key: string; calls: [number, number][] }) => {
          if (seen.has(b.key)) return;
          seen.add(b.key);
          b.calls.push([pattern, k]);
        };
        if (c.candidate.source && boardsByPlatform.has(c.candidate.source))
          add(boardsByPlatform.get(c.candidate.source)!);
        for (const b of boardsByPiece.get(c.candidate.piece) ?? []) {
          const at = net.pieces[c.candidate.piece]!;
          const m = Math.floor(at.xs.length / 2);
          if (Math.hypot(at.xs[m]! - b.x, at.ys[m]! - b.y) < 250) add(b);
        }
      });
      const distances = placed.calls.slice(1).map((c, k) => c.at - placed.calls[k]!.leaveAt);
      for (const trip of p.trips) {
        const calls = placed.calls.map((c) => trip.calls[c.stop]!);
        input.trips.push({
          pattern,
          category: trainCategories.indexOf(trip.category),
          line: lineOf(trip.line),
          dest: placeOf(stops.get(trip.calls.at(-1)!.stop)!.name),
          times: runTimes(trip.category, calls, distances),
        });
        tripsOut++;
      }
    }
  }
  for (const b of boardsByPlatform.values())
    if (b.calls.length) input.meta.boards[b.key] = { header: b.header, calls: b.calls };
  const index = gzipSync(encodeIndex(input), { level: 9 });
  const dir = `${out}/trains`;
  mkdirSync(`${dir}/geo`, { recursive: true });
  writeFileSync(`${dir}/index.bin.gz`, index);
  let geoBytes = 0;
  for (const [key, [first, count]] of Object.entries(tiles)) {
    const [c, r] = key.split('_').map(Number) as [number, number];
    const bytes = gzipSync(
      encodeGeo({
        key,
        corner: { x: grid.origin.x + c * size, y: grid.origin.y + r * size },
        size,
        first,
        pieces: thinned.slice(first, first + count),
      }),
      { level: 9 },
    );
    geoBytes += bytes.length;
    writeFileSync(`${dir}/geo/${key}.bin.gz`, bytes);
  }
  console.info(
    `wrote ${input.patterns.length} patterns, ${tripsOut} trips, ${Object.keys(input.meta.boards).length} boards with calls of ${boardsByPlatform.size}; index ${Math.round(index.length / 1024)} kB, ${Object.keys(tiles).length} geometry tiles ${Math.round(geoBytes / 1024)} kB (${Math.round((performance.now() - t0) / 1000)} s)`,
  );
  const hash = createHash('sha256').update(index).digest('hex').slice(0, 16);
  writeFileSync(
    `${dir}/build.json`,
    JSON.stringify({ hash, tiles: Object.keys(tiles).length, indexBytes: index.length, geoBytes }),
  );
}

/** The feed's notice, as the page's credits show it. */
export const GTFS_CREDIT = {
  text: 'Timetable: DELFI e.V. via GTFS.de, CC BY 4.0 (gtfs.de; times as the trains run, paths placed on OSM rail)',
  url: 'https://gtfs.de/de/feeds/',
};

/** A test release root: the release at `--from` (its packs, join and traffic as junctions) with
 * the trains of `--trains` in its join and the feed's credit, as its current release. */
function release() {
  const from = option('from')!,
    trainsDir = `${option('trains')!}/trains`,
    to = option('to')!;
  mkdirSync(`${to}/releases`, { recursive: true });
  for (const dir of ['packs', 'join', 'traffic'])
    if (!existsSync(`${to}/${dir}`))
      execFileSync('cmd', [
        '/c',
        'mklink',
        '/J',
        `${to}/${dir}`.replaceAll('/', '\\'),
        `${from}/${dir}`.replaceAll('/', '\\'),
      ]);
  const current = JSON.parse(readFileSync(`${from}/current.json`, 'utf8')) as { release: string };
  const base = JSON.parse(readFileSync(`${from}/${current.release}`, 'utf8')) as {
    credits?: { text: string; url: string }[];
    join: Record<string, unknown>;
  };
  const build = JSON.parse(readFileSync(`${trainsDir}/build.json`, 'utf8')) as {
    hash: string;
    tiles: number;
  };
  const path = `trains/${build.hash}/`;
  mkdirSync(`${to}/${path}geo`, { recursive: true });
  const files = ['index.bin.gz', ...readdirSync(`${trainsDir}/geo`).map((f) => `geo/${f}`)];
  const sums = createHash('sha256');
  for (const f of files) {
    const bytes = readFileSync(`${trainsDir}/${f}`);
    sums.update(bytes);
    writeFileSync(`${to}/${path}${f}`, bytes);
  }
  const next = {
    ...base,
    credits: [...(base.credits ?? []).filter((c) => c.url !== GTFS_CREDIT.url), GTFS_CREDIT],
    join: { ...base.join, trains: { path, sha256: sums.digest('hex'), files: files.length } },
  };
  const text = JSON.stringify(next, null, 1);
  const name = `releases/${createHash('sha256').update(text).digest('hex').slice(0, 16)}.json`;
  writeFileSync(`${to}/${name}`, text);
  writeFileSync(`${to}/current.json`, JSON.stringify({ release: name }));
  console.info(`${to}: ${name} with ${path} (${files.length} files)`);
}

export const readJsonGz = <T>(file: string) =>
  JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as T;

async function main() {
  const command = args[0];
  if (command === 'gtfs') await gtfs();
  else if (command === 'place') place();
  else if (command === 'release') release();
  else throw new Error(`unknown command ${command}`);
}

if (process.argv[1]?.endsWith('a2-trains.ts')) await main();
