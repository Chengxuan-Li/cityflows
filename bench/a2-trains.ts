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
import { decodeIndex, encodeGeo, encodeIndex } from '../src/tiled/layers/trains/files';
import { joinNetwork, type Network, type UnitRail } from '../src/tiled/layers/trains/network';
import { standingClashes, trainsFiles } from '../src/tiled/layers/trains/build';
import { TrainsModel } from '../src/tiled/layers/trains/model';
import {
  edgeCandidate,
  placePattern,
  resolveClashes,
  stopMatcher,
  terminusStands,
  uncouple,
  type Candidate,
  type PatternGroup,
  type PatternStop,
} from '../src/tiled/layers/trains/place';
import { a2Frame } from './shard-grid';
import {
  categoryOf,
  csvReader,
  gtfsSeconds,
  railModeOf,
  servicesOn,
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
// `gtfs`: the rail, underground and tram trips of the service day `--date` that call at least once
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
      // A trip calling once in the region runs through it (an ICE from Fulda to Mannheim calling at
      // Frankfurt Hbf alone): it enters and leaves by the network's edge (TASK-592).
      if (inside < 1 || trip.calls.length < 2) continue;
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
  // Portions running coupled are drawn as one train (TASK-592).
  const allTrips = day.trips;
  const coupled = uncouple(allTrips, (id) => stops.get(id)!.name);
  day.trips = coupled.trips;
  console.info(
    `coupled: ${coupled.cut} trips run ${coupled.legs} legs coupled to another train; ${allTrips.length} trips as ${day.trips.length}`,
  );
  const local = new Map(
    day.stops.map((s) => [s.id, lonLatToLocal(geo, { lon: s.lon, lat: s.lat })]),
  );
  const candidates = stopMatcher(net, units);
  const candidateCache = new Map<string, Candidate[]>();
  /** A train other than the S-Bahn takes one candidate a platform track (TASK-592). */
  const candidatesOf = (stop: string, mode: GtfsTrip['mode'], category: GtfsTrip['category']) => {
    const perTrack = mode === 'rail' && category !== 'S';
    const key = `${mode}|${perTrack}|${stop}`;
    let c = candidateCache.get(key);
    if (!c) {
      const s = stops.get(stop)!,
        p = local.get(stop)!;
      candidateCache.set(
        key,
        (c = candidates({ id: s.id, name: s.name, x: p.x, y: p.y }, mode, { perTrack })),
      );
    }
    return c;
  };
  // Patterns: trips of a category and mode calling at the same stops.
  const patterns = new Map<
    string,
    { trips: GtfsTrip[]; placed?: ReturnType<typeof placePattern>; stops?: PatternStop[] }
  >();
  for (const t of day.trips) {
    const key = `${t.category}|${t.mode}|${t.calls.map((c) => c.stop).join(',')}`;
    const p = patterns.get(key) ?? { trips: [] };
    p.trips.push(t);
    patterns.set(key, p);
  }
  let n = 0;
  const t1 = performance.now();
  const placedGroups: PatternGroup[] = [];
  const edges = new Map<string, Candidate | null>();
  for (const [key, p] of patterns) {
    const trip = p.trips[0]!;
    // The calls, and where the train enters or leaves the network toward a call off it.
    const stopsOf: PatternStop[] = [];
    const off = (i: number) =>
      i >= 0 &&
      i < trip.calls.length &&
      !candidatesOf(trip.calls[i]!.stop, trip.mode, trip.category).length;
    trip.calls.forEach((c, i) => {
      const candidates = candidatesOf(c.stop, trip.mode, trip.category);
      const edge = (call: number, kind: 'in' | 'out') => {
        const toward = local.get(trip.calls[call]!.stop)!;
        const key = `${trip.mode}|${c.stop}|${trip.calls[call]!.stop}`;
        let e = edges.get(key);
        if (e === undefined)
          edges.set(key, (e = edgeCandidate(net, trip.mode, candidates, toward)));
        if (!e) return;
        const p = net.pieces[e.piece]!;
        const at = e.along ? p.xs.length - 1 : 0;
        stopsOf.push({ x: p.xs[at]!, y: p.ys[at]!, candidates: [e], call, edge: kind, toward });
      };
      if (candidates.length && off(i - 1)) edge(i - 1, 'in');
      stopsOf.push({ ...local.get(c.stop)!, candidates, call: i });
      if (candidates.length && off(i + 1)) edge(i + 1, 'out');
    });
    p.placed = placePattern(net, trip.mode, trip.category, stopsOf);
    p.stops = stopsOf;
    placedGroups.push({ trips: p.trips, stops: stopsOf, placed: p.placed });
    if (++n % 400 === 0)
      console.info(
        `placed ${n} of ${patterns.size} patterns (${Math.round((performance.now() - t1) / 1000)} s) ${key.slice(0, 40)}`,
      );
  }
  console.info(
    `placed ${patterns.size} patterns in ${Math.round((performance.now() - t1) / 1000)} s`,
  );
  const t2 = performance.now();
  const resolved = resolveClashes(net, placedGroups);
  console.info(
    `platforms: ${resolved.moved} trips placed again apart, ${resolved.clashes} standing clashes left (${Math.round((performance.now() - t2) / 1000)} s)`,
  );

  // The report: stops and trips placed.
  const report = {
    date: day.date,
    trips: allTrips.length,
    coupled: { trips: coupled.cut, legs: coupled.legs },
    patterns: patterns.size,
    byCategory: {} as Record<
      string,
      {
        trips: number;
        placed: number;
        whole: number;
        calls: number;
        callsPlaced: number;
        inNetworkCalls: number;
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
  // A stop on the network's ground: inside a unit's square.
  const onNetwork = (stop: string) => {
    const q = local.get(stop)!;
    return units.some(
      ({ square: u }) => q.x >= u.minX && q.x < u.maxX && q.y >= u.minY && q.y < u.maxY,
    );
  };
  for (const [, p] of patterns) {
    const trip = p.trips[0]!;
    const row = (report.byCategory[trip.category] ??= {
      trips: 0,
      placed: 0,
      whole: 0,
      calls: 0,
      callsPlaced: 0,
      inNetworkCalls: 0,
    });
    const placedCalls = p.placed!.parts.reduce(
      (s2, part) => s2 + part.placed.calls.filter((c) => !p.stops![c.stop]!.edge).length,
      0,
    );
    const inside = trip.calls.filter((c) => onNetwork(c.stop)).length;
    row.trips += p.trips.length;
    row.placed += placedCalls ? p.trips.length : 0;
    row.whole += placedCalls && placedCalls >= inside ? p.trips.length : 0;
    row.calls += trip.calls.length * p.trips.length;
    row.inNetworkCalls += inside * p.trips.length;
    row.callsPlaced += placedCalls * p.trips.length;
    for (const f of p.placed!.failures) {
      const st = stops.get(trip.calls[p.stops![f.stop]!.call]!.stop)!;
      if (!onNetwork(st.id)) continue;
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

  // Trains stand longer at termini where their platform track is free (TASK-592).
  const stands = terminusStands(resolved.groups);
  console.info(
    `termini: ${stands.size} trips stand longer, ${Math.round([...stands.values()].reduce((s, x) => s + x.before + x.after, 0) / 3600)} h in all`,
  );
  const files_ = trainsFiles(
    net,
    units,
    resolved.groups.map((g) => ({ trips: g.trips, stops: g.stops, parts: g.placed.parts })),
    (id) => stops.get(id)!.name,
    {
      date: day.date,
      source: 'gtfs.de free feeds (DELFI): fv, rv, nv',
      origin: grid.origin,
      tileM: size,
    },
    stands,
  );
  const input = files_.index;
  const raw = encodeIndex(input);
  const clashes = standingClashes(new TrainsModel(decodeIndex(raw)));
  console.info(`${clashes.length} standing clashes`);
  const index = gzipSync(raw, { level: 9 });
  const dir = `${out}/trains`;
  mkdirSync(`${dir}/geo`, { recursive: true });
  writeFileSync(`${dir}/index.bin.gz`, index);
  let geoBytes = 0;
  for (const tile of files_.tiles) {
    const bytes = gzipSync(encodeGeo(tile), { level: 9 });
    geoBytes += bytes.length;
    writeFileSync(`${dir}/geo/${tile.key}.bin.gz`, bytes);
  }
  const tiles = input.meta.tiles;
  console.info(
    `wrote ${input.patterns.length} patterns, ${input.trips.length} trips, ${Object.keys(input.meta.boards).length} boards with calls of ${files_.boards}; index ${Math.round(index.length / 1024)} kB, ${Object.keys(tiles).length} geometry tiles ${Math.round(geoBytes / 1024)} kB (${Math.round((performance.now() - t0) / 1000)} s)`,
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
