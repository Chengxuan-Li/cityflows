import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import process from 'node:process';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { gunzipSync, gzipSync } from 'node:zlib';
import Flatbush from 'flatbush';
import { scheduleTrips } from '../src/demand';
import {
  DAY_S,
  dayTripRequests,
  dayTrips,
  hourlyShares,
  MID_CAR_WEEKDAY,
  WEEKDAY_PROFILE,
  type DayTrip,
} from '../src/demand/day';
import {
  DEFAULT_REGIONAL,
  demandPlaces,
  regionalPopulation,
  zonesOf,
  type DemandPlace,
  type DemandZone,
  type RegionalDemand,
} from '../src/demand/regional';
import { servedTrips } from '../src/demand/served';
import { lonLatToLocal } from '../src/geo/projection';
import type { Vec2 } from '../src/geo/vec2';
import { compile, type CompiledCity } from '../src/network';
import { dropDanglingPortals } from './joined-place';
import { compileParallel } from './parallel-compile';
import { readState, writeState } from './state-cache';
import { openProject } from '../src/project/open';
import type { Project } from '../src/project/types';
import type { City, Person, Scenario, TripRequest } from '../src/schema';
import {
  cellLayout,
  DEFAULT_CELL_PARAMS,
  GENERIC_G,
  type CellLayout,
  type CellsCalibration,
} from '../src/sim/cells';
import { DEFAULT_SIM_PARAMS } from '../src/sim/params';
import {
  averageCosts,
  cellTimes,
  createTreeRouter,
  reroutes,
  roadNet,
  roadWeights,
  routeBatch,
  routedTrips,
  transferCalibration,
  tripEnds,
  type CellsShape,
  type RoadNet,
} from '../src/tiled/assign';
import {
  buildCellDetail,
  buildMapTiles,
  cellMembers,
  coreInput,
  ROAD_CLASSES,
  runSignals,
} from '../src/tiled/build';
import { decodeCore, encodeCore, type CoreInput } from '../src/tiled/core';
import { createCoreRunner, type CoreObserver } from '../src/tiled/core-run';
import {
  DAY_BLOCK_TILES,
  dayCoreTrips,
  dayPartFiles,
  dayPaths,
  decodeDayNetwork,
  decodeDaySlice,
  encodeDayNetwork,
  encodeDaySlice,
  roadBlocks,
  sliceDay,
  wrapDay,
  type DayMeta,
  type DayTripPath,
} from '../src/tiled/day';
import { arraysOf, decodeTiled, TILED_FORMAT_VERSION } from '../src/tiled/format';
import { globalGrid, keyOf, SHARD_ZOOM, tileAt } from '../src/tiled/grid';

// Large regions (docs/decisions/2026-12-20-large-regions-plan.md, "The pilot's traffic"): a
// region's morning traffic pack, built offline without today's engine. The place opened and
// compiled (no walk graph); the hierarchical demand (src/demand/regional.ts: zones from a GeoJSON
// of boundaries, or squares of --zone-grid metres) or the place's own population (--demand app);
// the trips as `scheduleTrips` makes them, the car trips departing before --until kept; routes by
// least-time trees from each origin road on a pool of --workers threads, then --passes - 1
// congestion passes (src/tiled/assign.ts) with the core runner as the simulation; written as
// bench/tiles-build.ts writes a pack (core.bin.gz, map/, cells/, manifest.json), the tiles
// gzipped on the same pool, with the demand's summary and the build's timings in the manifest.
// Usage:
//   node --max-old-space-size=32000 --experimental-strip-types --import ./bench/register.ts \
//     bench/region-traffic.ts --place luebeck-region [--project-dir fixtures/projects]
//     [--zones boundaries.geojson | --zone-grid 5000] [--demand regional|app]
//     [--persons-per-resident 0.054 | --real-population 4000000 --share 0.15]
//     [--until 10] [--passes 4] [--workers 8] [--batch 1000] [--check-serial] [--out dist-tiles]
//     [--calibration cells-calibration.json | --calibration-from <engine pack>/core.bin.gz]
//     [--name <pack name>] [--no-write] [--parallel-compile [workers]] [--state-cache <file>]
//     [--day [--seam 3] [--tail 4] [--slice 900] [--sample 1] [--tolerance 0.25]] [--lean]
// --day (TASK-587, docs/decisions/2026-12-26-day-traffic.md): a whole weekday (src/demand/day.ts)
// in place of the morning. The run starts at 00:00 and the trips leaving before --seam hours run
// twice, then and a day later: the first warm the network up, the shown day is from the seam a day
// on, and the run goes --tail hours past it for the night's last trips to arrive. The congestion
// passes weigh each cell and exit by the clock's hour. The last run keeps each shown trip's covered
// time as keyframes (sampled every --sample s, within --tolerance free-flow s), written as the day's
// network (core.bin.gz) and a file a --slice of the clock (day/<k>.bin.gz). TASK-734: and the day
// by blocks of DAY_BLOCK_TILES map tiles a side (parts/, src/tiled/day.ts `dayPartFiles`), which
// the manifest counts (`day.parts`) but does not list.
// --state-cache (for iterating on the steps after the compile): the opened project and the
// compiled city are written to the file after the compile, V8-serialized, and read from it
// instead of opening and compiling when it exists; the pack is the same either way. TASK-590: in
// parts (bench/state-cache.ts), as the whole of A2's state no longer fits the V8 serializer.

type ToWorker =
  | { type: 'route'; id: number; origins: Int32Array; destinations: Int32Array }
  | { type: 'gzip'; id: number; raw: Uint8Array };
type FromWorker =
  | { type: 'route'; id: number; offsets: Uint32Array; roads: Int32Array }
  | { type: 'gzip'; id: number; gz: Uint8Array };

if (!isMainThread) {
  const { net, weightS } = workerData as { net: RoadNet; weightS: Float64Array };
  const router = createTreeRouter(net);
  parentPort!.on('message', (m: ToWorker) => {
    if (m.type === 'route') {
      const { offsets, roads } = routeBatch(router, m.origins, m.destinations, weightS);
      parentPort!.postMessage({ type: 'route', id: m.id, offsets, roads } satisfies FromWorker, [
        offsets.buffer,
        roads.buffer,
      ]);
    } else {
      // A copy on its own buffer: Node's may share a pooled one, which cannot be transferred.
      const gz = new Uint8Array(gzipSync(m.raw, { level: 9 }));
      parentPort!.postMessage({ type: 'gzip', id: m.id, gz } satisfies FromWorker, [gz.buffer]);
    }
  });
}

const seconds = (from: number) => (performance.now() - from) / 1000;
const gb = (bytes: number) => Number((bytes / 1e9).toFixed(2));
let peakRss = 0;
/** TASK-590: the peak since the last lap, logged with it. */
let lapPeakRss = 0;
const sampleRss = () => {
  const rss = process.memoryUsage().rss;
  peakRss = Math.max(peakRss, rss);
  lapPeakRss = Math.max(lapPeakRss, rss);
};

/** A typed array's copy on shared memory. */
function shared<T extends Int32Array | Float64Array | Uint8Array>(array: T): T {
  const Type = array.constructor as new (buffer: SharedArrayBuffer) => T;
  const out = new Type(new SharedArrayBuffer(array.byteLength));
  out.set(array as never);
  return out;
}

/** `n` worker threads over the road net and one shared weight array; jobs go to the first free
 * worker in the order given (continuous batching), results by job. */
function createPool(n: number, net: RoadNet) {
  const weightS = shared(new Float64Array(net.roadCount));
  const sharedNet: RoadNet = {
    roadCount: net.roadCount,
    edgeStart: shared(net.edgeStart),
    edgeTo: shared(net.edgeTo),
    edgePenaltyS: shared(net.edgePenaltyS),
    open: shared(net.open),
    zone: shared(net.zone),
  };
  const workers = Array.from(
    { length: n },
    () =>
      new Worker(new URL(import.meta.url), {
        workerData: { net: sharedNet, weightS },
        // The heap limit is the coordinator's; a worker holds its search's arrays alone.
        // (Nor its young generation's size: a worker refuses --max-semi-space-size.)
        execArgv: process.execArgv.filter(
          (a) => !a.startsWith('--max-old-space-size') && !a.startsWith('--max-semi-space-size'),
        ),
      }),
  );
  function run<T extends ToWorker>(jobs: T[], take: (m: FromWorker) => void) {
    return new Promise<void>((resolve, reject) => {
      let next = 0;
      let done = 0;
      if (!jobs.length) return resolve();
      const feed = (worker: Worker) => {
        if (next < jobs.length) {
          const job = jobs[next++]!;
          worker.postMessage(job);
        }
      };
      for (const worker of workers) {
        worker.removeAllListeners('message');
        worker.removeAllListeners('error');
        worker.on('error', reject);
        worker.on('message', (m: FromWorker) => {
          take(m);
          sampleRss();
          if (++done === jobs.length) resolve();
          else feed(worker);
        });
        feed(worker);
      }
    });
  }
  return {
    weightS,
    run,
    close: () => Promise.all(workers.map((w) => w.terminate())),
  };
}

type Pool = ReturnType<typeof createPool>;

/** Routes trips `ks` (indices into `ends`) under `weightS`: sorted by origin road, then
 * destination, cut into batches at origin boundaries, on the pool (or here with none). */
async function routeTrips(
  pool: Pool | null,
  ends: ReturnType<typeof tripEnds>,
  ks: number[],
  weightS: Float64Array,
  batch: number,
  routes: (Int32Array | null)[],
  serialRouter?: ReturnType<typeof createTreeRouter>,
) {
  const order = ks
    .slice()
    .sort(
      (a, b) =>
        ends.origin[a]! - ends.origin[b]! || ends.destination[a]! - ends.destination[b]! || a - b,
    );
  const jobs: { type: 'route'; id: number; origins: Int32Array; destinations: Int32Array }[] = [];
  const slices: number[][] = [];
  for (let a = 0; a < order.length;) {
    let b = Math.min(order.length, a + batch);
    while (b < order.length && ends.origin[order[b]!] === ends.origin[order[b - 1]!]) b++;
    const slice = order.slice(a, b);
    slices.push(slice);
    jobs.push({
      type: 'route',
      id: jobs.length,
      origins: Int32Array.from(slice, (k) => ends.origin[k]!),
      destinations: Int32Array.from(slice, (k) => ends.destination[k]!),
    });
    a = b;
  }
  const take = (id: number, offsets: Uint32Array, roads: Int32Array) =>
    slices[id]!.forEach((k, i) => {
      routes[k] = offsets[i + 1]! > offsets[i]! ? roads.slice(offsets[i]!, offsets[i + 1]!) : null;
    });
  if (!pool) {
    const router = serialRouter!;
    for (const job of jobs) {
      const { offsets, roads } = routeBatch(router, job.origins, job.destinations, weightS);
      take(job.id, offsets, roads);
    }
  } else {
    pool.weightS.set(weightS);
    await pool.run(jobs, (m) => m.type === 'route' && take(m.id, m.offsets, m.roads));
  }
  return { searches: jobs.length };
}

/** Runs the core of `input` from its start to `untilS` as the page would (encoded and decoded),
 * with the cells' times observed, by `bins` of the time a record asked to enter (`binOf`). With
 * `keep` (TASK-587), each shown trip's covered time is kept as keyframes, sampled every
 * `sampleS`: its path for the day's slices, in core order. */
function runCore(
  input: CoreInput,
  untilS: number,
  cellCount: number,
  bins = 1,
  binOf: (timeS: number) => number = () => 0,
  keep?: { sampleS: number; toleranceS: number; shown: (departS: number) => boolean },
) {
  const core = decodeCore(decodeTiled(encodeCore(input)));
  const roadCount = input.roads.from.length;
  const times = cellTimes(cellCount * bins, roadCount * bins);
  const observer: CoreObserver =
    bins === 1
      ? times.observer
      : {
          cellLeft(cell, exit, sinceS, dueS, outS, freeFlowS) {
            const b = binOf(sinceS);
            times.observer.cellLeft(
              b * cellCount + cell,
              b * roadCount + exit,
              sinceS,
              dueS,
              outS,
              freeFlowS,
            );
          },
        };
  const runner = createCoreRunner(core, observer);
  const t0 = performance.now();
  const doneBy: number[] = [];
  // TASK-590: the cars on the road, and those waiting at an exit or to enter a cell, each quarter
  // hour (the peak, gridlock).
  const onRoadBy: number[] = [];
  const waitingBy: number[] = [];
  const quarter = () => {
    const m = runner.metrics();
    doneBy.push(m.done);
    onRoadBy.push(m.onRoad);
    waitingBy.push(m.waitingAtExits + m.entering);
    sampleRss();
  };
  let paths: DayTripPath[] | null = null;
  let stuck = 0;
  if (keep)
    ({ paths, stuck } = dayPaths(core, runner, untilS, keep, (s) => {
      if (Math.abs(s / 900 - Math.round(s / 900)) < 1e-9) quarter();
    }));
  else
    for (let s = input.meta.startS + 900; s <= untilS + 1e-9; s += 900) {
      runner.warmUp(s);
      quarter();
    }
  const metrics = runner.metrics();
  return {
    times,
    paths,
    stuck,
    runS: seconds(t0),
    doneBy,
    onRoadBy,
    waitingBy,
    metrics: {
      trips: metrics.trips,
      departed: metrics.departed,
      done: metrics.done,
      onRoad: metrics.onRoad,
      meanTravelS: Math.round(metrics.meanTravelS),
      p90TravelS: Math.round(metrics.p90TravelS),
      waitingAtExits: metrics.waitingAtExits,
      entering: metrics.entering,
    },
  };
}

/** Zones from a GeoJSON of (multi)polygons in longitude and latitude, in the city's frame; a
 * feature's id is its `osm_relation` (or index) and its name its `name`. */
function geojsonZones(path: string, city: City): DemandZone[] {
  const geo = city.geo;
  if (!geo) throw new Error('Zones from a GeoJSON need a place with a geo reference');
  const json = JSON.parse(readFileSync(path, 'utf8')) as {
    features: {
      properties: Record<string, unknown>;
      geometry: { type: string; coordinates: unknown };
    }[];
  };
  return json.features.map((f, i) => {
    const polygons = (
      f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
    ) as [number, number][][][];
    return {
      id: String(f.properties.osm_relation ?? i),
      name: String(f.properties.name ?? i),
      rings: polygons.flatMap((rings) =>
        rings.map((ring) => ring.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }))),
      ),
    };
  });
}

/** Squares of `sizeM` over the roads' extent, as zones (for a place without boundaries). */
function gridZones(compiled: CompiledCity, sizeM: number): DemandZone[] {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const node of compiled.nodes) {
    minX = Math.min(minX, node.pos.x);
    minY = Math.min(minY, node.pos.y);
    maxX = Math.max(maxX, node.pos.x);
    maxY = Math.max(maxY, node.pos.y);
  }
  const zones: DemandZone[] = [];
  for (let y = Math.floor(minY / sizeM) * sizeM; y <= maxY; y += sizeM)
    for (let x = Math.floor(minX / sizeM) * sizeM; x <= maxX; x += sizeM) {
      const ring: Vec2[] = [
        { x, y },
        { x: x + sizeM, y },
        { x: x + sizeM, y: y + sizeM },
        { x, y: y + sizeM },
      ];
      zones.push({
        id: `${x / sizeM}:${y / sizeM}`,
        name: `${x / 1000},${y / 1000} km`,
        rings: [ring],
      });
    }
  return zones;
}

/** The demand's summary for the manifest: by zone (persons, jobs, the car trips kept from and to
 * it), the zone-to-zone car trips, the share staying in their zone, the mean straight distance,
 * and the trips by origin and destination shard (z10, `grid.ts`). */
function demandSummary(
  city: City,
  compiled: CompiledCity,
  zones: readonly DemandZone[],
  demand: RegionalDemand | null,
  trips: readonly TripRequest[],
  kept: Int32Array,
) {
  const centroid = new Map(compiled.places.map((p) => [p.id, p.centroid]));
  const placeZone = demand
    ? new Map(compiled.places.map((p, i) => [p.id, demand.zoneOfPlace[i]!]))
    : (() => {
        const of = zonesOf(
          zones,
          compiled.places.map((p) => p.centroid),
        );
        return new Map(compiled.places.map((p, i) => [p.id, of[i]!]));
      })();
  const n = zones.length + 1;
  const od = new Array(n * n).fill(0);
  let distanceM = 0;
  const grid = city.geo && globalGrid(city.geo);
  const shardOf = (p: Vec2) => {
    const t = tileAt(grid!, SHARD_ZOOM, p.x, p.y);
    return keyOf({ z: SHARD_ZOOM, ...t });
  };
  const shards: Record<string, { from: number; to: number }> = {};
  for (const k of kept) {
    const trip = trips[k]!;
    const a = placeZone.get(trip.originPlaceId) ?? -1;
    const b = placeZone.get(trip.destinationPlaceId) ?? -1;
    const za = a < 0 ? n - 1 : a;
    const zb = b < 0 ? n - 1 : b;
    od[za * n + zb]++;
    const pa = centroid.get(trip.originPlaceId)!;
    const pb = centroid.get(trip.destinationPlaceId)!;
    distanceM += Math.hypot(pa.x - pb.x, pa.y - pb.y);
    if (grid) {
      (shards[shardOf(pa)] ??= { from: 0, to: 0 }).from++;
      (shards[shardOf(pb)] ??= { from: 0, to: 0 }).to++;
    }
  }
  const names = [...zones.map((z) => z.name), 'outside'];
  const same = names.reduce((s, _, z) => s + od[z * n + z], 0);
  return {
    zones: names.map((name, z) => ({
      id: z < zones.length ? zones[z]!.id : 'outside',
      name,
      persons: demand ? Math.round(demand.persons[z]!) : null,
      jobs: demand ? Math.round(demand.jobs[z]!) : null,
      tripsFrom: od.slice(z * n, (z + 1) * n).reduce((s: number, v: number) => s + v, 0),
      tripsTo: names.reduce((s, _, y) => s + od[y * n + z], 0),
      stay: od[z * n + z],
    })),
    odTrips: od,
    sameZoneShare: Number((same / Math.max(1, kept.length)).toFixed(4)),
    meanStraightKm: Number((distanceM / Math.max(1, kept.length) / 1000).toFixed(2)),
    shards,
  };
}

function option(args: string[], name: string) {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
}

async function main() {
  const args = process.argv.slice(2);
  const place = option(args, 'place') ?? 'luebeck-region';
  const dir = `${option(args, 'project-dir') ?? 'fixtures/projects'}/${place}`;
  // TASK-587: --day, the whole day (seam, tail and slices: the usage above).
  const day = args.includes('--day');
  const seamS = Number(option(args, 'seam') ?? 3) * 3600;
  const tailS = Number(option(args, 'tail') ?? 4) * 3600;
  const sliceS = Number(option(args, 'slice') ?? 900);
  const sampleS = Number(option(args, 'sample') ?? 1);
  const toleranceS = Number(option(args, 'tolerance') ?? 0.25);
  const untilS = day ? DAY_S + seamS + tailS : Number(option(args, 'until') ?? 10) * 3600;
  const passes = Number(option(args, 'passes') ?? 4);
  // Routing workers: 8 unless asked, at most the machine's cores (each shares the network).
  const workerCount = Math.min(os.availableParallelism(), Number(option(args, 'workers') ?? 8));
  const batch = Number(option(args, 'batch') ?? 1000);
  const demandKind = option(args, 'demand') ?? 'regional';
  const name = option(args, 'name') ?? `${place}-traffic`;
  const outDir = `${option(args, 'out') ?? 'dist-tiles'}/${name}`;
  const timings: Record<string, number> = {};
  const t0 = performance.now();
  let t = t0;
  const lap = (what: string) => {
    timings[what] = Number(seconds(t).toFixed(2));
    sampleRss();
    console.info(
      `${what}: ${timings[what]} s; rss ${gb(process.memoryUsage().rss)} GB (peak ${gb(lapPeakRss)} GB), heap ${gb(process.memoryUsage().heapUsed)} GB`,
    );
    lapPeakRss = 0;
    t = performance.now();
  };

  const coreGz = readFileSync(`${dir}/core.cityflows.json.gz`);
  const stateCache = option(args, 'state-cache');
  const cached =
    stateCache && existsSync(stateCache)
      ? (readState(stateCache) as { project: Project; compiled: CompiledCity })
      : null;
  if (cached) {
    // A class instance comes back as its fields.
    const spatial = cached.compiled.laneSpatial as unknown as { data: ArrayBuffer };
    cached.compiled.laneSpatial = Flatbush.from(spatial.data);
    lap(`open and compile from ${stateCache}`);
  }
  const opened = cached
    ? { project: cached.project }
    : await (async () => {
        const read = (file: string) =>
          gunzipSync(readFileSync(`${dir}/${file}.gz`)).toString('utf8');
        const result = await openProject(gunzipSync(coreGz).toString('utf8'), {
          tile: async (f) => read(f),
        });
        if (!result.ok) throw new Error(`${result.file}: ${result.error}`);
        const portals = dropDanglingPortals(result.project.city);
        if (portals)
          console.info(
            `dropped ${portals} mapped parking portals whose connector the join dropped`,
          );
        lap('open');
        return result;
      })();
  const { city } = opened.project;
  // --parallel-compile [workers]: the lane network by cells on a pool (bench/parallel-compile.ts).
  const at = args.indexOf('--parallel-compile');
  const parallel = at < 0 ? 0 : Number(args[at + 1]) || 16;
  const compileCity = () =>
    parallel
      ? compileParallel(city, () => {}, undefined, {
          workers: parallel,
          lap: (what) => console.info(`  compile ${what}: ${seconds(t)} s`),
        })
      : Promise.resolve(compile(city, () => {}));
  let result = cached ? { ok: true as const, compiled: cached.compiled } : await compileCity();
  if (!result.ok) {
    // A joined region (bench/a2-import.ts join --skip-compile) is first compiled here: its
    // errors are logged, and a connector the compile finds invalid (a unit's, beyond a lane a
    // neighbour's road moved) is dropped and the city compiled again; any other error stops.
    const errors = result.diagnostics.filter((d) => d.severity === 'error');
    for (const d of errors) console.info(`error ${d.code}: ${d.message} (${d.refs.join(', ')})`);
    const droppable = new Set(['connector_invalid', 'parking_invalid']);
    const other = errors.filter((d) => !droppable.has(d.code));
    const bad = new Set(errors.flatMap((d) => d.refs.filter((r) => r.startsWith('c:'))));
    if (other.length || !bad.size)
      throw new Error(`${errors.length} compile errors, ${other.length} not droppable`);
    for (const holder of [...Object.values(city.places), ...Object.values(city.parking ?? {})])
      holder.connectors = holder.connectors.filter((c) => !bad.has(c.id));
    dropDanglingPortals(city);
    lap(`compile with ${errors.length} errors; dropping ${bad.size} connectors`);
    result = await compileCity();
    if (!result.ok)
      throw new Error(
        JSON.stringify(result.diagnostics.filter((d) => d.severity === 'error').slice(0, 5)),
      );
  }
  const compiled = result.compiled;
  if (!cached) lap('compile');
  if (stateCache && !cached) {
    // The spatial index as its buffer (it holds its array types, which do not serialize).
    const spatial = { data: compiled.laneSpatial.data };
    const bytes = writeState(stateCache, {
      project: opened.project,
      compiled: { ...compiled, laneSpatial: spatial },
    });
    lap(`state written to ${stateCache} (${gb(bytes)} GB)`);
  }
  const cellParams = { ...DEFAULT_CELL_PARAMS, allCoarse: true };
  const layout: CellLayout = cellLayout(compiled, cellParams);
  const net = roadNet(compiled);
  lap('cells');
  console.info(
    `${place}: ${compiled.roads.length} roads, ${compiled.lanes.length} lanes, ${compiled.places.length} places, ${layout.cellCount} cells`,
  );

  // The demand.
  const first = opened.project.scenarios[0]!;
  const counted = Object.values(city.places).reduce(
    (s, p) => s + (p.kind === 'residential' ? p.population : 0),
    0,
  );
  const real = option(args, 'real-population');
  const personsPerResident = real
    ? (Number(option(args, 'share') ?? 0.15) * Number(real)) / counted
    : Number(option(args, 'persons-per-resident') ?? first.demand.personsPerResident);
  const scenario: Scenario = {
    ...first,
    startS: day ? 0 : 7 * 3600,
    endS: untilS,
    demand: { ...first.demand, personsPerResident },
    // Brake anticipation (TASK-523) on, as the Lübeck region's pack was built (bench/tiles-build.ts).
    // No lane is driven offline, so it changes nothing here; it is recorded with the pack and holds
    // if the region's routes are ever taken from an engine run instead.
    simParams: {
      ...first.simParams,
      farField: 'cells',
      cells: { ...first.simParams.cells, allCoarse: true },
      driver: { ...DEFAULT_SIM_PARAMS.driver, ...first.simParams.driver, anticipation: true },
    },
  };
  const zonesPath = option(args, 'zones');
  const zones = zonesPath
    ? geojsonZones(zonesPath, city)
    : gridZones(compiled, Number(option(args, 'zone-grid') ?? 5000));
  let persons: Person[];
  let demand: RegionalDemand | null = null;
  let places: DemandPlace[];
  if (demandKind === 'app') {
    if (!opened.project.population) throw new Error(`${place} has no saved population`);
    persons = opened.project.population;
    places = demandPlaces(city, compiled);
  } else {
    const made = regionalPopulation(city, compiled, scenario.demand, zones, DEFAULT_REGIONAL);
    persons = made.persons;
    demand = made.demand;
    places = made.places;
  }
  lap('population');
  let dayList: DayTrip[] = [];
  const all = day
    ? dayTripRequests(
        places,
        (dayList = dayTrips(places, persons, servedTrips(city, compiled), scenario.demand.seed)),
        scenario.demand,
      )
    : scheduleTrips(city, persons, scenario, compiled);
  const trips = day ? all : all.filter((trip) => trip.departS < untilS);
  lap('schedule');
  const ends = tripEnds(compiled, net, trips);
  const summary = demandSummary(city, compiled, zones, demand, trips, ends.trip);
  console.info(
    `demand: ${counted} residents counted, ${personsPerResident.toFixed(4)} persons a resident, ${persons.length} persons, ${all.length} trips in the day, ${ends.trip.length} car trips before ${untilS / 3600} h with both ends; ${(summary.sameZoneShare * 100).toFixed(1)} % in their zone, ${summary.meanStraightKm} km straight on the mean`,
  );
  if (args.includes('--lean')) {
    // TASK-718: what the passes and the writing no longer read (they take the roads, nodes, lanes
    // and movements), dropped, for the region's build to stay under 60 GB; the pack is the same.
    const drop = (holder: object, keys: string[]) => {
      for (const key of keys) (holder as Record<string, unknown>)[key] = undefined;
    };
    drop(compiled, [
      'parking',
      'parkingSpaces',
      'lots',
      'strips',
      'connectors',
      'places',
      'laneSpatial',
    ]);
    drop(city, ['roads', 'parking', 'places', 'nodes']);
    lap('lean');
  }

  // The routes and the congestion passes.
  const freeFlowS = Float64Array.from(compiled.roads, (r) => r.lengthM / r.speedLimitMps);
  const pool = workerCount > 0 ? createPool(workerCount, net) : null;
  const serialRouter = createTreeRouter(net);
  const routes: (Int32Array | null)[] = new Array(ends.trip.length).fill(null);
  const params = { ...DEFAULT_SIM_PARAMS, ...scenario.simParams };
  // The cells' calibration: a place's own fit (bench/cells-fit.ts; the Lübeck region's, to compare
  // with its engine-built pack), or one transferred from the core of an engine-built pack that
  // carries a fit (`transferCalibration`); without either, the generic curves.
  const calibrationPath = option(args, 'calibration');
  const transferPath = option(args, 'calibration-from');
  let calibration: CellsCalibration | undefined;
  if (calibrationPath)
    calibration = JSON.parse(readFileSync(calibrationPath, 'utf8')) as CellsCalibration;
  else if (transferPath) {
    const from = decodeCore(decodeTiled(gunzipSync(readFileSync(transferPath))));
    if (!from.calibration) throw new Error(`${transferPath} carries no calibration`);
    const target: CellsShape = {
      laneM: layout.laneM,
      roadClass: Uint8Array.from(compiled.roads, (r) => ROAD_CLASSES.indexOf(r.roadClass)),
      roadLanes: Uint8Array.from(compiled.roads, (r) => r.lanes.length),
      roadSignal: Uint8Array.from(compiled.roads, (r) =>
        Number(compiled.nodes[r.to]!.control === 'signal'),
      ),
    };
    calibration = transferCalibration(
      from.calibration,
      {
        laneM: from.cellLaneM,
        roadClass: from.roadClass,
        roadLanes: from.roadLanes,
        roadSignal: Uint8Array.from(from.roadTo, (n) => from.nodeSignal[n]!),
      },
      target,
      cellParams.laneKm,
    );
  }
  // The routes' first costs: each cell at its curve's lowest factor. TASK-587: a day's by the
  // clock's hour, each cell's and exit's (`bins` of them; the morning's one).
  const bins = day ? 24 : 1;
  const binOf = (timeS: number) => (day ? Math.floor(wrapDay(timeS) / 3600) : 0);
  const cellCount = layout.cellCount;
  const roadCount = compiled.roads.length;
  let factor = Float64Array.from({ length: cellCount * bins }, (_, k) => {
    const c = k % cellCount;
    return calibration?.g[c] ? calibration.g[c]![1][0]! : (calibration?.generic ?? GENERIC_G).g0;
  });
  let delayS = new Float64Array(roadCount * bins);
  const tripBin = Int32Array.from(ends.trip, (k) => binOf(trips[k]!.departS));
  const weightsOf = (b: number) =>
    roadWeights(
      freeFlowS,
      layout.cellOfRoad,
      layout.byAirside,
      factor.subarray(b * cellCount, (b + 1) * cellCount),
      delayS.subarray(b * roadCount, (b + 1) * roadCount),
    );
  const inputFor = (captured: ReturnType<typeof routedTrips>) =>
    coreInput(
      compiled,
      layout,
      cellParams,
      calibration,
      {
        startS: scenario.startS,
        endS: scenario.endS,
        dtS: params.dtS,
        respawnS: params.gridlock.respawnS,
        source: {
          place,
          archiveSha256: createHash('sha256').update(coreGz).digest('hex'),
          seed: scenario.seed,
          routedUntilS: untilS,
          routes: 'offline',
          demand: demandKind,
          personsPerResident,
          passes,
          anticipation: 1,
        },
      },
      captured,
    );
  const passLog: Record<string, unknown>[] = [];
  let input: CoreInput | undefined;
  let last: ReturnType<typeof runCore> | undefined;
  for (let pass = 0; pass < passes; pass++) {
    const tp = performance.now();
    if (pass > 0) ({ factor, delayS } = averageCosts(factor, delayS, last!.times, pass));
    const weightS = weightsOf(0);
    const ks: number[] = [];
    for (let k = 0; k < ends.trip.length; k++)
      if (pass === 0 || reroutes(k, pass, 1 / (pass + 1))) ks.push(k);
    let searches = 0;
    for (let b = 0; b < bins; b++) {
      const these = bins === 1 ? ks : ks.filter((k) => tripBin[k] === b);
      const w = b === 0 ? weightS : weightsOf(b);
      searches += (await routeTrips(pool, ends, these, w, batch, routes, serialRouter)).searches;
    }
    const routeS = seconds(tp);
    if (pass === 0 && bins === 1 && args.includes('--check-serial')) {
      const serial: (Int32Array | null)[] = new Array(ends.trip.length).fill(null);
      const ts = performance.now();
      await routeTrips(null, ends, ks, weightS, batch, serial, serialRouter);
      const same = serial.every(
        (r, k) =>
          (r === null && routes[k] === null) ||
          (r !== null &&
            routes[k] !== null &&
            r.length === routes[k]!.length &&
            r.every((v, i) => v === routes[k]![i])),
      );
      console.info(
        `serial check: ${same ? 'identical' : 'DIFFERENT'} routes, serial ${seconds(ts).toFixed(1)} s against ${routeS.toFixed(1)} s on ${workerCount} workers`,
      );
      if (!same) throw new Error('Routes on the pool differ from the serial routes');
    }
    const captured = day
      ? dayCoreTrips(routedTrips(trips, ends, routes, 0), seamS)
      : routedTrips(trips, ends, routes, scenario.startS);
    input = inputFor(captured);
    last = runCore(
      input,
      untilS,
      cellCount,
      bins,
      binOf,
      day && pass === passes - 1
        ? { sampleS, toleranceS, shown: (departS) => departS >= seamS }
        : undefined,
    );
    const loaded = factor.reduce((s, f) => s + f, 0) / Math.max(1, factor.length);
    const entry = {
      pass,
      routed: ks.length,
      searches,
      routeS: Number(routeS.toFixed(2)),
      routesPerS: Math.round(ks.length / routeS),
      unrouted: routes.filter((r) => !r).length,
      meanFactor: Number(loaded.toFixed(3)),
      runS: Number(last.runS.toFixed(2)),
      ...last.metrics,
      doneByQuarter: last.doneBy,
      onRoadByQuarter: last.onRoadBy,
      waitingByQuarter: last.waitingBy,
    };
    passLog.push(entry);
    console.info(
      `pass ${pass}: ${ks.length} routed in ${routeS.toFixed(1)} s (${entry.routesPerS}/s, ${searches} batches), run ${last.runS.toFixed(1)} s: ${last.metrics.done} of ${last.metrics.trips} done by ${untilS / 3600} h, travel mean ${last.metrics.meanTravelS} s, p90 ${last.metrics.p90TravelS} s, mean factor ${entry.meanFactor}`,
    );
    // TASK-590: the cars on the road at their most (and at 07:45 and 17:30 of a day's run), and
    // the most waiting at once.
    const most = Math.max(0, ...last.onRoadBy);
    const atQ = (s: number) => last!.onRoadBy[Math.round((s - scenario.startS) / 900) - 1] ?? 0;
    console.info(
      `  on the road: at most ${most} (${((last.onRoadBy.indexOf(most) + 1) * 900 + scenario.startS) / 3600} h)${day ? `, ${atQ(7.75 * 3600)} at 07:45, ${atQ(17.5 * 3600)} at 17:30` : ''}; waiting at most ${Math.max(0, ...last.waitingBy)}`,
    );
    sampleRss();
  }
  lap('assign');

  if (args.includes('--no-write')) {
    await pool?.close();
    console.info(JSON.stringify({ timings, peakRssGB: gb(peakRss), passes: passLog }, null, 1));
    return;
  }

  // The pack, as bench/tiles-build.ts writes it; tiles gzipped on the pool.
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(`${outDir}/map`, { recursive: true });
  mkdirSync(`${outDir}/cells`, { recursive: true });
  if (day) mkdirSync(`${outDir}/day`, { recursive: true });
  const files: Record<string, { bytes: number; raw: number; sha256: string }> = {};
  const pending: { name: string; raw: Uint8Array }[] = [];
  const add = (fileName: string, raw: Uint8Array) => pending.push({ name: fileName, raw });
  let dayInfo: Record<string, unknown> | null = null;
  if (day) {
    // TASK-587: the day's network in place of the core, and its slices.
    const paths = last!.paths!;
    const ff = input!.roads.freeFlowS;
    const sliced = sliceDay(paths, ff, sliceS);
    const meta: DayMeta = {
      startS: 0,
      endS: DAY_S,
      sliceS,
      slices: sliced.entries.length,
      seamS,
      dtS: params.dtS,
      sampleS,
      toleranceS,
      trips: paths.length,
      departedBefore: sliced.departedBefore,
      doneBefore: sliced.doneBefore,
      source: input!.meta.source,
    };
    const { cell, byAirside } = input!.roads;
    // TASK-590: the slices name a route's roads by turns along the routes' graph.
    const successors = { start: net.edgeStart, to: net.edgeTo };
    add(
      'core.bin.gz',
      encodeDayNetwork({
        meta,
        freeFlowS: ff,
        recordCell: Int32Array.from(cell, (c, r) => (c >= 0 && !byAirside[r] ? c : -1)),
        neighbours: input!.cells.neighbours,
        hulls: input!.cells.hulls,
        successors,
      }),
    );
    let keyframes = 0;
    sliced.entries.forEach((entries, k) => {
      add(`day/${k}.bin.gz`, encodeDaySlice(k, k * sliceS, entries, successors));
      for (const e of entries) keyframes += e.t.length;
    });
    const purposes: Record<string, number> = {};
    for (const trip of dayList) purposes[trip.purpose] = (purposes[trip.purpose] ?? 0) + 1;
    const profileTotal = WEEKDAY_PROFILE.reduce((a, b) => a + b, 0);
    dayInfo = {
      sliceS,
      slices: sliced.entries.length,
      seamS,
      untilS,
      sampleS,
      toleranceS,
      trips: paths.length,
      warmUp: input!.trips.length - paths.length,
      stuck: last!.stuck,
      sliceEntries: sliced.entries.map((e) => e.length),
      keyframes,
      demand: { trips: dayList.length, carTrips: ends.trip.length, purposes },
      hourly: hourlyShares(paths.map((p) => p.departS)).map((v) => Number(v.toFixed(4))),
      profile: WEEKDAY_PROFILE.map((v) => Number((v / profileTotal).toFixed(4))),
      // TASK-718: MiD's weekday departures of car trips, the day's target (src/demand/day.ts).
      carProfile: MID_CAR_WEEKDAY.map((v) => Number((v / 100).toFixed(4))),
    };
  } else add('core.bin.gz', encodeCore(input!));
  const map = buildMapTiles(compiled, layout.cellOfRoad, 2000, 1.5);
  for (const [key, raw] of map.tiles) add(`map/${key}.bin.gz`, raw);
  if (day) {
    // TASK-734: the day's parts, a road in its map tile's block.
    const tileOfRoad = new Array<string>(compiled.roads.length);
    for (const [key, raw] of map.tiles)
      for (const r of arraysOf(decodeTiled(raw), { road: Int32Array }).road) tileOfRoad[r] = key;
    const network = decodeDayNetwork(
      decodeTiled(pending.find((p) => p.name === 'core.bin.gz')!.raw),
    );
    const { blocks, blockOf } = roadBlocks(tileOfRoad, DAY_BLOCK_TILES);
    const sliceRaws = pending.filter((p) => p.name.startsWith('day/')).map((p) => p.raw);
    function* slices() {
      for (const raw of sliceRaws) yield decodeDaySlice(decodeTiled(raw), network);
    }
    for (const { path, raw } of dayPartFiles(network, slices(), blocks, blockOf, DAY_BLOCK_TILES))
      add(path, raw);
    dayInfo!.parts = { blockTiles: DAY_BLOCK_TILES, blocks: blocks.length, files: 0, bytes: 0 };
  }
  // No engine ran: each signal's program is the compiled one (an actuated one's fixed fallback).
  const timed = runSignals(compiled, {});
  const members = cellMembers(compiled, layout);
  for (let c = 0; c < layout.cellCount; c++)
    add(`cells/${c}.bin.gz`, buildCellDetail(compiled, layout, c, timed, undefined, members));
  lap('encode');
  const store = (fileName: string, raw: Uint8Array, gz: Uint8Array) => {
    if (fileName.startsWith('parts/')) {
      // TASK-734: counted, not listed (the page reads the manifest first).
      mkdirSync(`${outDir}/${fileName}`.replace(/\/[^/]+$/, ''), { recursive: true });
      writeFileSync(`${outDir}/${fileName}`, gz);
      const parts = dayInfo!.parts as { files: number; bytes: number };
      parts.files++;
      parts.bytes += gz.length;
      return;
    }
    writeFileSync(`${outDir}/${fileName}`, gz);
    files[fileName] = {
      bytes: gz.length,
      raw: raw.length,
      sha256: createHash('sha256').update(gz).digest('hex'),
    };
  };
  if (pool)
    await pool.run(
      pending.map((p, id) => ({ type: 'gzip' as const, id, raw: p.raw })),
      (m) => m.type === 'gzip' && store(pending[m.id]!.name, pending[m.id]!.raw, m.gz),
    );
  else for (const p of pending) store(p.name, p.raw, gzipSync(p.raw, { level: 9 }));
  await pool?.close();
  lap('gzip and write');
  let signals = 0;
  let actuated = 0;
  for (const node of compiled.nodes)
    if (node.signal && layout.cellOfNode[node.idx]! >= 0) {
      signals++;
      if (node.signal.actuated) actuated++;
    }
  const captured = input!.trips;
  const manifest = {
    format: TILED_FORMAT_VERSION,
    place,
    source: { archive: `${dir}/core.cityflows.json.gz`, sha256: input!.meta.source.archiveSha256 },
    tileM: map.tileM,
    origin: map.origin,
    grid: { cols: map.cols, rows: map.rows },
    bbox: map.bbox,
    counts: {
      roads: compiled.roads.length,
      nodes: compiled.nodes.length,
      lanes: compiled.lanes.length,
      movements: compiled.movements.length,
      cells: layout.cellCount,
      trips: day ? last!.paths!.length : captured.length,
      routeRoads: captured.reduce((s, c) => s + c.roads.length, 0),
      mapTiles: map.tiles.size,
      signals,
      actuated,
      demandSplit: 0,
    },
    run: {
      startS: scenario.startS,
      routedUntilS: untilS,
      seed: scenario.seed,
      ...(day && { seamS }),
    },
    ...(dayInfo && { day: dayInfo }),
    demand: {
      kind: demandKind,
      personsPerResident,
      residentsCounted: counted,
      persons: persons.length,
      regional: demandKind === 'regional' ? DEFAULT_REGIONAL : null,
      ...summary,
    },
    assignment: {
      calibration: calibrationPath
        ? { fitted: calibrationPath }
        : transferPath
          ? { transferredFrom: transferPath }
          : 'generic',
      passes: passLog,
    },
    build: {
      timings,
      totalS: Number(seconds(t0).toFixed(1)),
      peakRssGB: gb(peakRss),
      workers: workerCount,
      cpus: os.cpus().length,
    },
    files,
  };
  writeFileSync(`${outDir}/manifest.json`, JSON.stringify(manifest, null, 1));
  const total = Object.values(files).reduce((s, f) => s + f.bytes, 0);
  console.info(
    `${outDir}: ${Object.keys(files).length} files, ${(total / 1e6).toFixed(2)} MB gz (core ${(files['core.bin.gz']!.bytes / 1e6).toFixed(2)} MB, ${(files['core.bin.gz']!.bytes / captured.length).toFixed(1)} B a trip); ${seconds(t0).toFixed(1)} s in all, peak rss ${gb(peakRss)} GB`,
  );
}

if (isMainThread && process.argv[1]?.replaceAll('\\', '/').endsWith('bench/region-traffic.ts'))
  await main();
