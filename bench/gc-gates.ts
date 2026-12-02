import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { grid5x5 } from '../src/fixtures/grid5x5';
import { town } from '../src/fixtures/town';
import { DEFAULT_DENSITY, type CityOptions } from '../src/citygen/land-use';
import { GENERATOR_VERSION, generateStreets } from '../src/citygen/streets';
import { generatedImportOptions, labelGenerated } from '../src/importers/generated';
import { importOsm } from '../src/importers/osm';
import { importBusStops } from '../src/importers/osm/bus-stops';
import { parseOsm } from '../src/importers/osm/parse';
import type { ImportOptions } from '../src/importers/types';
import { compile, type CompiledCity, type Diagnostic } from '../src/network';
import { generatedCityImportOptions, withBusLines } from '../src/ui/new-city/city';
import { carService } from '../src/network/car-service';
import type { City } from '../src/schema';
import type { TrafficEngine } from '../src/sim/types';
import { openBundled } from './bundled-cities';
import { roadLanesOff, summary as forkSummary } from './fork-lanes';
import { freiburgExtract, freiburgOptions } from './freiburg';
import { auditGeometry, drawnJunctions, totals } from './geometry-audit';
import { probeMorning, probeWalk } from './import-probe';
import { seedList } from './day-run';
import { writeTable } from './gc-table';

// TASK-465 (GC-5): the gates of generated cities. A source makes a city from a seed: a generator of
// TASK-461 writes OSM XML from options and a seed (`GenerateStreets`) and the importer reads it, or
// a synthetic fixture (town, grid5x5) is built directly. Each row is one city seed (the demand seed
// equal) and runs in its own process: import, repeat hashes, the geometry audit read per road or
// junction, the fork measure, the morning at 0.15 with the worst visit over every road, reach and
// time. `bench/gc-table.ts` judges rules 1 to 6 and writes the table. Usage:
//   npm run gc-gates -- <out dir> [--patterns organic] [--blocks 7,15] [--density 150]
//     [--source town,grid5x5,<pattern>[+river]@<blocks>[@<density>]] [--seeds 1-5] [--morning on|off]
//     [--geometry on|off] [--repeat on|off] [--scale 0.15] [--jobs 3]
//   (`<pattern>+gb` left-hand, `+noplan` without the bus plan; `--scale 1` full demand, no bar)
// Every rule runs by default. `--geometry off` (rule 3), `--morning off` or a `--scale` other than
// 0.15 (rule 4) and `--repeat off` (rule 2) switch a rule off: it reads "off" and does not fail. A
// rule that was on but has no reading reads "not run" and fails the run (exit 1). Rule 6's import
// is a default-size source's import alone, right after Freiburg's and before the rows (the rows'
// own imports run `--jobs` at once and are reported only).
//   npm run gc-gates -- --bars [--jobs 3]   the German bars into bench/gc-bars.json
// A pattern is any name `generateStreets` takes: `PATTERNS` lists those on main, and a new one
// (TASK-461's radial) runs with `--patterns organic,radial` before it is added there.

/** The options a generator takes: TASK-461's `GeneratedCityOptions` less the seed. */
export interface GcOptions {
  pattern: string;
  /** Blocks of about 150 m along each side of the square plan. */
  blocks: number;
  /** TASK-462: residents a hectare inside the rim street. */
  density?: number;
  [option: string]: unknown;
}

/** TASK-461's hook: the same options and seed give the same bytes. */
export type GenerateStreets = (options: GcOptions, seed: number) => string;

export interface Generator {
  generate: GenerateStreets;
  /** TASK-461's `generatedImportOptions`; absent, `GENERATED_IMPORT`. */
  importOptions?: (options: GcOptions) => ImportOptions;
  /** What the app does to the imported city (TASK-461's `labelGenerated`, TASK-463's bus lines);
   * absent, nothing. */
  label?: (city: City, options: GcOptions, seed: number) => City;
  /** TASK-463's bus plan is on: rule 5 then needs its stops. */
  busPlan?: boolean;
}

/** The street patterns of the generator on main (TASK-461 phase 3). */
export const PATTERNS = ['organic', 'radial'];

/** A pattern of `src/citygen`, made as `makeGeneratedCity` makes it (streets and, TASK-462, land
 * use at the given density, 150 where absent; TASK-463 bus stops and lines), with the XML kept for
 * its hash. `<pattern>+river` adds TASK-461's river; `+airport` (TASK-466) the largest airport,
 * `+airport<runway m>x<stands>` another (`+airport2000x8`); `+gb` lays the plan in Britain
 * (left-hand traffic); `+noplan` leaves the bus plan out (no stops read, no lines laid). */
export function citygen(spec: string): Generator {
  const [pattern, ...extras] = spec.split('+');
  const airport = (extra: string) => {
    const match = /^airport(?:(\d+)x(\d+))?$/.exec(extra);
    return match && { runwayM: Number(match[1] ?? 2800), stands: Number(match[2] ?? 12) };
  };
  for (const extra of extras)
    if (!['river', 'gb', 'noplan'].includes(extra) && !airport(extra))
      throw new Error(`Unknown option +${extra}`);
  const airportOptions = extras.map(airport).find(Boolean);
  const plan = !extras.includes('noplan');
  const cityOptions = (options: GcOptions, seed: number) =>
    ({
      pattern,
      seed,
      blocks: options.blocks,
      ...(extras.includes('river') && { river: true }),
      ...(extras.includes('gb') && { country: 'gb' }),
      density: options.density ?? DEFAULT_DENSITY,
      ...(airportOptions && { airport: airportOptions }),
    }) as CityOptions;
  return {
    generate: (options, seed) => generateStreets(cityOptions(options, seed)),
    importOptions: plan ? generatedCityImportOptions : generatedImportOptions,
    label: (city, options, seed) => {
      const labelled = labelGenerated(city, {
        version: GENERATOR_VERSION,
        options: cityOptions(options, seed),
      });
      return plan ? withBusLines(labelled, seed).city : labelled;
    },
    busPlan: plan,
  };
}

export const GENERATED_IMPORT: ImportOptions = generatedImportOptions();

/** Rule 4 and 6: the default size, about 1,000 roads (15 blocks: 997 to 1,009 roads at density 150
 * since TASK-462), city seeds 1 to 5. Phase 2's small size is 7 blocks, about 240 roads. */
export const DEFAULT_BLOCKS = 15;
export const SMALL_BLOCKS = 7;
export const SEEDS = [1, 2, 3, 4, 5];
export const SCALE = 0.15;

/** The recommended bars (TASK-465, owner 2026-12-01); R marks the ones the owner sets after phase 2. */
export const BARS = {
  worstVisitS: 900,
  failedShare: 0.02,
  /** R: import at most this times Freiburg's cold import on the same run. */
  importRatio: 1,
  generateS: 2,
  /** `fork-lanes` "outside" (a lane centre over 2 m outside its road's block), per 1,000 roads. */
  forkPer1000: 0,
};

export interface Made {
  xml: string | null;
  city: City | null;
  diagnostics: Diagnostic[];
  generateS: number | null;
  importS: number | null;
}

export interface GcSource {
  name: string;
  options: GcOptions | null;
  busPlan?: boolean;
  make(seed: number): Made;
}

const seconds = (from: number) => (performance.now() - from) / 1000;
export const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** The `City` hash of rule 2: its JSON, as a project saves it. */
export const cityHash = (city: City) => sha(JSON.stringify(city));

export function generatedSource(name: string, generator: Generator, options: GcOptions): GcSource {
  return {
    name,
    options,
    busPlan: !!generator.busPlan,
    make(seed) {
      let started = performance.now();
      const xml = generator.generate(options, seed);
      const generateS = seconds(started);
      started = performance.now();
      const result = importOsm(xml, generator.importOptions?.(options) ?? GENERATED_IMPORT);
      // The import alone, as Freiburg's yardstick (rule 6); the bus lines are in the row's time.
      const importS = seconds(started);
      const city = result.ok
        ? (generator.label?.(result.city, options, seed) ?? result.city)
        : null;
      return {
        xml,
        city,
        diagnostics: result.diagnostics,
        generateS,
        importS,
      };
    },
  };
}

function fixtureSource(name: string, build: (seed: number) => City): GcSource {
  return {
    name,
    options: null,
    make: (seed) => ({
      xml: null,
      city: build(seed),
      diagnostics: [],
      generateS: null,
      importS: null,
    }),
  };
}

/** The synthetic fixtures, built past the importer: their seed changes only populations. */
export const fixtureSources: Record<string, GcSource> = {
  town: fixtureSource('town', town),
  grid5x5: fixtureSource('grid5x5', grid5x5),
};

/** `town`, `grid5x5`, or `<pattern>[+river][@<blocks>[@<density>]]` of `src/citygen`; the generator
 * rejects a pattern it does not know. */
export function sourceOf(spec: string): GcSource {
  if (fixtureSources[spec]) return fixtureSources[spec];
  const [pattern = '', blocks = String(DEFAULT_BLOCKS), density] = spec.split('@');
  const options: GcOptions = { pattern, blocks: Number(blocks) };
  if (density) options.density = Number(density);
  return generatedSource(spec, citygen(pattern), options);
}

// ---------------------------------------------------------------------------------------------
// Rule 1: import

/** Lanes joined by movements and lane changes, as `disconnected_component` reads them. */
export function laneComponents(net: CompiledCity) {
  const parent = Int32Array.from(net.lanes, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const join = (a: number, b: number) => (parent[find(a)] = find(b));
  for (const m of net.movements) join(m.fromLane, m.toLane);
  for (const lane of net.lanes) if (lane.right >= 0) join(lane.idx, lane.right);
  const size = new Map<number, number>();
  for (const lane of net.lanes) size.set(find(lane.idx), (size.get(find(lane.idx)) ?? 0) + 1);
  const largest = [...size].reduce((a, b) => (b[1] > a[1] ? b : a), [-1, 0])[0];
  return {
    components: size.size,
    disconnectedRoads: net.roads.filter((road) => road.lanes.some((i) => find(i) !== largest))
      .length,
  };
}

function importColumns(diagnostics: Diagnostic[], net: CompiledCity | null) {
  const count = (code: string) => diagnostics.filter((d) => d.code === code).length;
  return {
    errors: diagnostics.filter((d) => d.severity === 'error').map((d) => d.code),
    roadTooShort: count('road_too_short'),
    unsupportedTags: count('osm_unsupported_tag'),
    ...(net ? laneComponents(net) : { components: 0, disconnectedRoads: 0 }),
  };
}

// ---------------------------------------------------------------------------------------------
// Rule 3: geometry, read per road or junction

/** How each column of the audit's `totals` is read: a maximum or quantile stays as it is (pooled,
 * the largest maximum and the quantile over every station of the pooled cities); a count
 * or sum over roads or lanes is per 1,000 roads, over junctions per 1,000 junctions; an inventory
 * (how many pairs, through nodes, noses there are, how much paint lies on roads outside junction
 * outlines: what there is, not what is wrong) is reported, not gated. */
export const geometryReading = {
  widthMaxM: 'max',
  widthP95M: 'quantile',
  widthRoadsOver5cm: 'road',
  widthExcludedM: 'road',
  gapMaxM: 'max',
  gapPairs: 'inventory',
  gapPairsOver2cm: 'road',
  foldBackSteps: 'road',
  foldBackStepM: 'road',
  foldCrossings: 'road',
  foldCusps: 'road',
  throughFarM: 'max',
  throughNearM: 'max',
  throughLaneM: 'max',
  throughNodes: 'inventory',
  throughNodesOver10cm: 'junction',
  overlapM2: 'road',
  overlapPairs: 'road',
  junctionSelfX: 'junction',
  bulgeM2: 'junction',
  outlineBulgeM2: 'junction',
  bulgeNodes: 'junction',
  joinGapMaxM: 'max',
  joinsOver5cm: 'junction',
  markingMaxM: 'max',
  markingLinesOver5cm: 'road',
  laneOverlapM2: 'road',
  laneOverlapPairs: 'road',
  laneOverlapCorridorM2: 'road',
  laneOverlapCorridorPairs: 'road',
  endOverlapM2: 'junction',
  endOverlapPairs: 'junction',
  voidM2: 'road',
  voidPairs: 'road',
  mappedMedianM2: 'inventory',
  cornersSharp: 'junction',
  cornersUnder2m: 'junction',
  nosesSquare: 'junction',
  noses: 'inventory',
  degreeTwoJunctions: 'junction',
  degreeTwoTwoArmJunctions: 'junction',
  lineOutsideM: 'inventory',
  markingOutsideM: 'inventory',
} as const satisfies Record<keyof ReturnType<typeof totals>, string>;

export type GeometryColumn = keyof typeof geometryReading;

/** Columns reported but not gated because the owner accepted them over the German bar: lane
 * centres more than 5 cm off nominal near junction tapers, the importer's known width weakness
 * (owner's default 1, 2026-12-02, TASK-461 phase 2). */
export const acceptedOverBar: GeometryColumn[] = ['widthRoadsOver5cm'];

/** A junction: a node or junction group the audit draws where three or more road ends meet. */
export const junctionCount = (net: CompiledCity) =>
  drawnJunctions(net).filter((j) => j.ends.length >= 3).length;

/** The audit's totals of a whole city read per 1,000 roads or junctions; maxima as they are. */
export function perRoad(
  raw: ReturnType<typeof totals>,
  roads: number,
  junctions: number,
): Record<GeometryColumn, number> {
  const out = {} as Record<GeometryColumn, number>;
  for (const [column, reading] of Object.entries(geometryReading) as [GeometryColumn, string][]) {
    const value = raw[column] ?? 0;
    out[column] =
      reading === 'road'
        ? (1000 * value) / roads
        : reading === 'junction'
          ? junctions
            ? (1000 * value) / junctions
            : 0
          : value;
  }
  return out;
}

export interface GeometryRow {
  roads: number;
  junctions: number;
  raw: ReturnType<typeof totals>;
  perRoad: Record<GeometryColumn, number>;
  /** `fork-lanes` "outside": roads with a lane centre over 2 m outside their block. */
  forkRoads: number;
  forkPer1000: number;
  auditS: number;
  /** The width errors of every station (`widthErrors`), counted in bins of 0.1 mm, so that a
   * pooled reading takes the quantile over all of them. */
  widthErrorBins?: Record<string, number>;
}

const BIN_M = 1e-4;

/** The `q` quantile of binned values, as `percentile` in `geometry-audit.ts` takes it. */
function binnedQuantile(bins: Map<number, number>, q: number): number {
  const keys = [...bins.keys()].sort((a, b) => a - b);
  const n = keys.reduce((total, k) => total + bins.get(k)!, 0);
  if (!n) return 0;
  const rank = Math.min(n - 1, Math.ceil(q * n) - 1);
  let seen = 0;
  for (const k of keys) {
    seen += bins.get(k)!;
    if (seen > rank) return Math.round(k * BIN_M * 1000) / 1000;
  }
  throw new Error('unreachable');
}

/** Owner, 2026-12-02: a city smaller than the default size is read over its seeds together, not
 * per seed (at 240 roads one fold is 4 per 1,000 roads, over a bar of 0.66). */
export const pooledSize = (options: GcOptions | null) =>
  !!options && options.blocks < DEFAULT_BLOCKS;

/** Several cities' geometry as one: counts and sums added, then read per 1,000 roads or
 * junctions; maxima the largest. */
export function pooledGeometry(rows: GeometryRow[]): GeometryRow {
  const bins = new Map<number, number>();
  for (const row of rows) {
    if (!row.widthErrorBins) throw new Error('A pooled reading needs rows with widthErrorBins');
    for (const [k, n] of Object.entries(row.widthErrorBins))
      bins.set(Number(k), (bins.get(Number(k)) ?? 0) + n);
  }
  const raw = {} as Record<GeometryColumn, number>;
  for (const [column, reading] of Object.entries(geometryReading) as [GeometryColumn, string][]) {
    const values = rows.map((r) => r.raw[column] ?? 0);
    raw[column] =
      reading === 'max'
        ? Math.max(...values)
        : reading === 'quantile'
          ? binnedQuantile(bins, 0.95)
          : values.reduce((a, b) => a + b, 0);
  }
  const sum = (pick: (r: GeometryRow) => number) => rows.reduce((a, r) => a + pick(r), 0);
  const roads = sum((r) => r.roads);
  const junctions = sum((r) => r.junctions);
  const forkRoads = sum((r) => r.forkRoads);
  return {
    roads,
    junctions,
    raw: raw as GeometryRow['raw'],
    perRoad: perRoad(raw as GeometryRow['raw'], roads, junctions),
    forkRoads,
    forkPer1000: (1000 * forkRoads) / roads,
    auditS: sum((r) => r.auditS),
    widthErrorBins: Object.fromEntries(bins),
  };
}

/** Measure 1 to 12 as the `--bundled` audit takes them (the city's own marking theme), and forks. */
export function measureGeometry(city: City, net: CompiledCity): GeometryRow {
  const started = performance.now();
  const audit = auditGeometry(city, net, true);
  const raw = totals(audit);
  const bins: Record<string, number> = {};
  for (const errors of audit.widthErrors.values())
    for (const e of errors) {
      const k = Math.round(e / BIN_M);
      bins[k] = (bins[k] ?? 0) + 1;
    }
  const forkRoads = forkSummary(net.roads.map((road) => roadLanesOff(city, net, road))).outside2M;
  const roads = net.roads.length;
  const junctions = junctionCount(net);
  return {
    roads,
    junctions,
    raw,
    perRoad: perRoad(raw, roads, junctions),
    forkRoads,
    forkPer1000: (1000 * forkRoads) / roads,
    auditS: seconds(started),
    widthErrorBins: bins,
  };
}

// ---------------------------------------------------------------------------------------------
// Rule 4: the morning, and the worst visit over every road

/** The most wait any single visit to one road added, sampled every simulated second, and where
 * (TASK-154's drain criterion, generalised to every road as `bundled-cities.city.test.ts` takes it). */
export function visitWatch(compiled: CompiledCity) {
  const worst = { addedS: 0, road: '', atS: 0 };
  const visits = new Map<number, { road: number; waitS: number }>();
  let tick = 0;
  return {
    worst,
    observe(engine: TrafficEngine) {
      if (++tick % 10) return;
      const snapshot = engine.snapshot();
      const active = new Set(snapshot.id);
      for (const vehicle of visits.keys()) if (!active.has(vehicle)) visits.delete(vehicle);
      for (const [i, vehicle] of snapshot.id.entries()) {
        const segment = snapshot.lane[i]!;
        if (segment === -2147483648) {
          visits.delete(vehicle);
          continue;
        }
        const lane = segment < 0 ? compiled.movements[-segment - 1]!.fromLane : segment;
        const road = compiled.lanes[lane]!.road;
        const visit = visits.get(vehicle);
        const waitS = engine.inspect(vehicle)!.waitingS;
        if (visit?.road !== road) visits.set(vehicle, { road, waitS });
        else if (waitS - visit.waitS > worst.addedS)
          Object.assign(worst, {
            addedS: waitS - visit.waitS,
            road: compiled.roads[road]!.id,
            atS: engine.timeS,
          });
      }
    },
  };
}

export function measureMorning(city: City, net: CompiledCity, seed: number, scale = SCALE) {
  const started = performance.now();
  const watch = visitWatch(net);
  const m = probeMorning(city, net, scale, { demandSeed: seed, observe: watch.observe });
  return {
    persons: m.persons,
    trips: m.trips,
    completed: m.completed,
    failed: m.failed,
    gridlocked: m.failedByReason.gridlocked,
    noRoute: m.failedByReason.no_route,
    noParking: m.failedByReason.no_parking,
    failedByReason: m.failedByReason,
    stalledHeads: m.stalledHeads,
    respawns: m.respawns,
    localArrivals: m.localArrivals,
    failedShare: m.localArrivals ? m.failed / m.localArrivals : 0,
    meanDelayS: m.meanDelayS,
    worstVisitS: watch.worst.addedS,
    worstVisitRoad: watch.worst.road,
    /** Simulated time the worst visit was last seen growing. */
    worstVisitAtS: watch.worst.atS,
    scale,
    stateHash: m.stateHash,
    morningS: seconds(started),
  };
}

// ---------------------------------------------------------------------------------------------
// Rule 5: reach

/** Lanes reached from `seeds` along movements that can be green and lane changes, forward or back. */
function laneReach(net: CompiledCity, seeds: number[], back: boolean) {
  const edges = net.lanes.map((): number[] => []);
  for (const m of net.movements)
    if (!m.neverGreen) edges[back ? m.toLane : m.fromLane]!.push(back ? m.fromLane : m.toLane);
  for (const lane of net.lanes)
    for (const side of [lane.left, lane.right]) if (side >= 0) edges[lane.idx]!.push(side);
  const reached = new Uint8Array(net.lanes.length);
  const queue: number[] = [];
  const visit = (lane: number) => {
    if (reached[lane]) return;
    reached[lane] = 1;
    queue.push(lane);
  };
  seeds.forEach(visit);
  for (let head = 0; head < queue.length; head++) edges[queue[head]!]!.forEach(visit);
  return reached;
}

/** The bus stops of a generated plan, which the app imports without (buses stay off; TASK-463):
 * the importer's own reader run on a copy of the city, as `ImportOptions.busStops` runs it last on
 * the final lanes, so the copy differs only in `transit`. */
export function planStops(city: City, net: CompiledCity, xml: string): City {
  const data = parseOsm(xml);
  if (typeof data === 'string') throw new Error(data);
  const copy = structuredClone(city);
  importBusStops(copy, data, net);
  return copy;
}

/** Every place a car can reach and leave, judged against one gateway (one with both ways) by the
 * engine's own rule (`carService`, which `no_route` follows; a one-way gateway in its one way);
 * places attached to the walk graph but outside its core; bus stops on a lane that does not allow
 * buses, or that the gateway's departures do not reach or that does not reach its arrivals. With
 * `xml`, the stops are the plan's (`planStops`). `carService` also serves a place through public
 * kerb parking nearby, so a place needs its own connectors in and out besides, and the compiler's
 * `place_no_connector` and `place_no_exit` in `diagnostics` fail it too. */
export function measureReach(
  city: City,
  net: CompiledCity,
  xml: string | null = null,
  diagnostics: Diagnostic[] = [],
) {
  const service = carService(net);
  const reference =
    net.places.find(
      (p) => p.kind === 'gateway' && p.connectorsIn.length && p.connectorsOut.length,
    ) ?? net.places[0];
  const unreachable = !reference
    ? []
    : net.places.filter((p) => {
        if (p === reference) return false;
        const gateway = p.kind === 'gateway';
        const arrives = gateway
          ? !p.connectorsIn.length || service.served(reference.idx, p.idx)
          : p.connectorsIn.length > 0 && service.served(reference.idx, p.idx);
        const leaves = gateway
          ? !p.connectorsOut.length || service.served(p.idx, reference.idx)
          : p.connectorsOut.length > 0 && service.served(p.idx, reference.idx);
        return !arrives || !leaves;
      });
  const flagged = (code: string) =>
    diagnostics.filter((d) => d.code === code).map((d) => d.refs[0]!);
  const walk = probeWalk(city, net).places;
  const withStops = xml ? planStops(city, net, xml) : city;
  // A stop the reader left unused (no lane in reach, or in a junction group) is off as well.
  const stops = Object.values(withStops.transit?.stops ?? {});
  const lanesOf = (connectors: number[]) => connectors.map((c) => net.connectors[c]!.lane);
  const from = reference ? laneReach(net, lanesOf(reference.connectorsOut), false) : null;
  const to = reference ? laneReach(net, lanesOf(reference.connectorsIn), true) : null;
  const off = stops.filter((stop) => {
    if (stop.at.kind !== 'road') return true;
    const lane = net.index.lane.get(`${stop.at.roadId}#${stop.at.lane}` as never);
    if (lane === undefined || !net.lanes[lane]!.allowed.includes('bus')) return true;
    return !!from && !(from[lane] && to![lane]);
  });
  return {
    places: net.places.length,
    placesByCar: net.places.length - unreachable.length,
    unreachableByCar: unreachable.map((p) => p.id),
    placesNoConnector: flagged('place_no_connector'),
    placesNoExit: flagged('place_no_exit'),
    walkOutside: walk.outside,
    walkUnattached: walk.unattached.length,
    stops: stops.length,
    stopsOff: off.map((s) => s.id),
  };
}

// ---------------------------------------------------------------------------------------------
// A row

export interface GcRow {
  source: string;
  options: GcOptions | null;
  seed: number;
  xmlHash: string | null;
  cityHash: string | null;
  /** Rule 2: the hashes of the same seed made in a second process (`--repeat on`). */
  repeat: { xmlHash: string | null; cityHash: string | null } | null;
  /** The rules (1 to 6) switched off for this row: they read "off"; any other rule without a
   * reading reads "not run" and fails. */
  off: number[];
  import: ReturnType<typeof importColumns> & { roads: number; nodes: number };
  geometry: GeometryRow | null;
  morning: ReturnType<typeof measureMorning> | null;
  reach: (ReturnType<typeof measureReach> & { busPlan: boolean }) | null;
  time: { generateS: number | null; importS: number | null; compileS: number; rowS: number };
}

export interface RowParts {
  geometry?: boolean;
  morning?: boolean;
  reach?: boolean;
  /** Rule 2 runs on the row later, in a second process (`--repeat on`). */
  repeat?: boolean;
  /** Persons a resident in the morning: rule 4's 0.15, or full demand (1, reported, no bar). */
  scale?: number;
}

export function makeHashes(source: GcSource, seed: number) {
  const made = source.make(seed);
  return {
    xmlHash: made.xml === null ? null : sha(made.xml),
    cityHash: made.city ? cityHash(made.city) : null,
  };
}

export function gcRow(
  source: GcSource,
  seed: number,
  { geometry = true, morning = true, reach = true, repeat = true, scale = SCALE }: RowParts = {},
): GcRow {
  const started = performance.now();
  const made = source.make(seed);
  const compileStarted = performance.now();
  const result = made.city ? compile(made.city) : null;
  const compileS = seconds(compileStarted);
  const net = result?.ok ? result.compiled : null;
  const diagnostics = [...made.diagnostics, ...(result?.diagnostics ?? [])];
  if (result && !result.ok)
    diagnostics.push({ severity: 'error', code: 'compile_failed', message: '', refs: [] });
  const city = made.city;
  return {
    source: source.name,
    options: source.options,
    seed,
    xmlHash: made.xml === null ? null : sha(made.xml),
    cityHash: city ? cityHash(city) : null,
    repeat: null,
    off: [
      ...(repeat ? [] : [2]),
      ...(geometry ? [] : [3]),
      ...(morning && scale === SCALE ? [] : [4]),
      ...(reach ? [] : [5]),
    ],
    import: {
      ...importColumns(diagnostics, net),
      roads: city ? Object.keys(city.roads).length : 0,
      nodes: city ? Object.keys(city.nodes).length : 0,
    },
    geometry: city && net && geometry ? measureGeometry(city, net) : null,
    morning: city && net && morning ? measureMorning(city, net, seed, scale) : null,
    reach:
      city && net && reach
        ? { ...measureReach(city, net, made.xml, diagnostics), busPlan: !!source.busPlan }
        : null,
    time: { generateS: made.generateS, importS: made.importS, compileS, rowS: seconds(started) },
  };
}

/** Rule 6's yardstick: Freiburg's polygon import afresh (no cache), in this process. */
export function freiburgImportS(): number {
  const xml = readFileSync(freiburgExtract, 'utf8');
  const started = performance.now();
  const result = importOsm(xml, freiburgOptions);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  return seconds(started);
}

/** Rule 6's import of a default-size source: generate and import one seed in this process. */
export interface DefaultImport {
  source: string;
  seed: number;
  generateS: number;
  importS: number;
}

export function defaultImport(spec: string, seed: number): DefaultImport {
  const made = sourceOf(spec).make(seed);
  if (!made.city) throw new Error(JSON.stringify(made.diagnostics.slice(-3)));
  return { source: spec, seed, generateS: made.generateS!, importS: made.importS! };
}

// ---------------------------------------------------------------------------------------------
// Rule 3's bars: the four German cities as bundled, as the app opens them

export const barCities = ['freiburg', 'munich', 'sindelfingen', 'luebeck'] as const;
export const barsFile = 'bench/gc-bars.json';

export interface Bars {
  cities: Record<string, Omit<GeometryRow, 'raw'> & { raw: Record<string, number | null> }>;
  /** The worst of the four on each column, read per road or junction. */
  worst: Record<GeometryColumn, number> & { forkPer1000: number };
}

export async function barCity(id: string): Promise<GeometryRow> {
  const { city } = await openBundled(id);
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const row = measureGeometry(city, result.compiled);
  delete row.widthErrorBins;
  return row;
}

export function worstOf(rows: GeometryRow[]): Bars['worst'] {
  const worst = { forkPer1000: Math.max(...rows.map((r) => r.forkPer1000)) } as Bars['worst'];
  for (const column of Object.keys(geometryReading) as GeometryColumn[])
    worst[column] = Math.max(...rows.map((r) => r.perRoad[column]));
  return worst;
}

export const readBars = (file = barsFile) => JSON.parse(readFileSync(file, 'utf8')) as Bars;

// ---------------------------------------------------------------------------------------------
// The command: one process a row, at most `--jobs` at once

function child(args: string[]) {
  return new Promise<void>((done, fail) => {
    const run = spawn(process.execPath, [...process.execArgv, process.argv[1]!, ...args], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    run.on('close', (status) =>
      status === 0 ? done() : fail(new Error(`${args.join(' ')}: exit ${status}`)),
    );
  });
}

async function pool<T>(items: T[], jobs: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

const rowFile = (out: string, source: string, seed: number) =>
  join(out, `${source.replace(/[^\w.-]/g, '_')}-s${seed}.json`);

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      source: { type: 'string' },
      patterns: { type: 'string' },
      blocks: { type: 'string', default: `${SMALL_BLOCKS},${DEFAULT_BLOCKS}` },
      density: { type: 'string' },
      seeds: { type: 'string', default: '1-5' },
      morning: { type: 'string', default: 'on' },
      geometry: { type: 'string', default: 'on' },
      scale: { type: 'string', default: String(SCALE) },
      repeat: { type: 'string', default: 'on' },
      bars: { type: 'boolean', default: false },
      jobs: { type: 'string', default: '3' },
      // Internal: a child's single task.
      worker: { type: 'string' },
      seed: { type: 'string' },
    },
  });
  const jobs = Number(values.jobs);
  if (!(jobs >= 1 && jobs <= 3)) throw new Error('--jobs is 1 to 3 (other runs share the machine)');
  for (const flag of ['geometry', 'morning', 'repeat'] as const)
    if (!['on', 'off'].includes(values[flag])) throw new Error(`--${flag} is on or off`);
  const out = positionals[0];

  if (values.worker) {
    const [task, arg = ''] = values.worker.split(':');
    const seed = Number(values.seed);
    if (task === 'row') {
      const row = gcRow(sourceOf(arg), seed, {
        geometry: values.geometry === 'on',
        morning: values.morning === 'on',
        repeat: values.repeat === 'on',
        scale: Number(values.scale),
      });
      writeFileSync(rowFile(out!, arg, seed), JSON.stringify(row, null, 1) + '\n');
    } else if (task === 'import') {
      writeFileSync(
        join(out!, `import-${arg.replace(/[^\w.-]/g, '_')}.json`),
        JSON.stringify(defaultImport(arg, seed)),
      );
    } else if (task === 'repeat') {
      const file = rowFile(out!, arg, seed);
      const row = JSON.parse(readFileSync(file, 'utf8')) as GcRow;
      row.repeat = makeHashes(sourceOf(arg), seed);
      writeFileSync(file, JSON.stringify(row, null, 1) + '\n');
    } else if (task === 'freiburg')
      writeFileSync(
        join(out!, 'freiburg-import.json'),
        JSON.stringify({ importS: freiburgImportS() }),
      );
    else if (task === 'bar')
      writeFileSync(join(out!, `bar-${arg}.json`), JSON.stringify(await barCity(arg)));
    return;
  }

  if (values.bars) {
    const dir = join('node_modules/.cache/cityflows', 'gc-bars');
    mkdirSync(dir, { recursive: true });
    await pool([...barCities], jobs, (id) => child([dir, '--worker', `bar:${id}`]));
    const rows = barCities.map(
      (id) => JSON.parse(readFileSync(join(dir, `bar-${id}.json`), 'utf8')) as GeometryRow,
    );
    const bars: Bars = {
      cities: Object.fromEntries(barCities.map((id, i) => [id, rows[i]!])),
      worst: worstOf(rows),
    };
    writeFileSync(barsFile, JSON.stringify(bars, null, 2) + '\n');
    for (const [id, row] of Object.entries(bars.cities))
      console.info(
        `${id}: ${row.roads} roads, ${row.junctions} junctions, audit ${row.auditS.toFixed(1)} s`,
      );
    return;
  }

  if (!out) throw new Error('Usage: gc-gates <out dir> [options], see bench/gc-gates.ts');
  mkdirSync(out, { recursive: true });
  const seeds = seedList(values.seeds);
  // `--patterns` makes a source of each pattern and size (and density); else `--source`.
  const sources = values.patterns
    ? values.patterns
        .split(',')
        .flatMap((pattern) =>
          values.blocks
            .split(',')
            .map((blocks) => [pattern, blocks, values.density].filter(Boolean).join('@')),
        )
    : (values.source ?? 'town,grid5x5').split(',');
  for (const spec of sources) sourceOf(spec);
  const rows = sources.flatMap((source) => seeds.map((seed) => ({ source, seed })));
  const flags = [
    ...['--geometry', values.geometry, '--morning', values.morning],
    ...['--repeat', values.repeat, '--scale', values.scale],
  ];
  const started = performance.now();
  // Rule 6: Freiburg's cold import alone, then each default-size source's import alone right after
  // it (its first seed), one process at a time as `gc-ladder.ts` runs them, so the two compare
  // under the same load; the rows follow `--jobs` at once.
  if (sources.some((s) => !fixtureSources[s])) await child([out, '--worker', 'freiburg']);
  for (const source of sources)
    if (sourceOf(source).options?.blocks === DEFAULT_BLOCKS)
      await child([out, '--worker', `import:${source}`, '--seed', String(seeds[0])]);
  await pool(rows, jobs, ({ source, seed }) =>
    child([out, '--worker', `row:${source}`, '--seed', String(seed), ...flags]),
  );
  if (values.repeat === 'on')
    await pool(rows, jobs, ({ source, seed }) =>
      child([out, '--worker', `repeat:${source}`, '--seed', String(seed)]),
    );
  const { text, failed } = writeTable(out);
  console.info(text);
  console.info(`gc-gates: ${seconds(started).toFixed(0)} s${failed ? ', FAIL' : ''}`);
  if (failed) process.exitCode = 1;
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/gc-gates.ts')) await main();
