/**
 * TASK-401 capacity check: the shared harness. It measures the flow the engine passes on a small
 * network with more demand than capacity; it changes nothing in the engine.
 *
 * A case file exports `cases: CapacityCase[]`. A case builds a network and says where cars are fed
 * in, where they leave, where they are counted and which stretches prove that the row is valid:
 *
 *   {
 *     id: 'G1@400',                         // `--case G1` runs every G1@...; `--case G1@400` one
 *     element: 'give way, right turn',
 *     published: [{ lo: 900, hi: 900, text: '...' }],   // provisional unless state: 'read'
 *     build({ city, node, road }) {         // `buildCity`'s helpers, or any City of your own
 *       ...
 *       return {
 *         city,
 *         feeds: [
 *           { name: 'minor', road: minor.id, to: out.id, fromM: 5, toM: 405, entries: 8 },
 *           { name: 'major', road: major.id, to: out.id, fromM: 5, toM: 405, entries: 8,
 *             ratePerH: 400 },              // Poisson arrivals; without a rate: saturated
 *         ],
 *         gates: {
 *           bottleneck: { road: minor.id, atM: 'exit', feed: 'minor' },  // required: the flow
 *           downstream: { road: out.id, atM: 200, feed: 'minor' },       // required
 *           major: { road: major.id, atM: 'exit', feed: 'major' },       // any others
 *         },
 *         conflict: 'major',                // gate that holds the conflicting flow achieved
 *         queue: [{ road: minor.id, fromM: 900, toM: 1000 }],   // must never empty
 *         free: [{ road: out.id, fromM: 300, toM: 900 }],       // must run free
 *       };
 *     },
 *     probe: (compiled) => ({ ... }),       // optional: own per-step readings, own capacity
 *   }
 *
 * - Feeds: each entry is its own gateway place and connector, without a connector limit. A
 *   saturated feed always has more cars waiting than can enter; a Poisson feed draws its arrivals
 *   at `ratePerH` in total and splits them over its entries at random. Cars enter at rest, so the
 *   conflicting flow achieved at the junction is read from its gate, not from `ratePerH`. Each feed
 *   goes to one road (`to`); with several lanes there the car keeps to the lane drawn for its
 *   connector, so end a multi-lane exit in a long road of its own, or give `toLane`.
 * - Gates: crossings of a road (any lane) at `atM`, or of its end (`'exit'`: the car leaves it for
 *   the movement). A number needs a straight road, 5 m or more from its ends. `feed` counts that
 *   feed only. Crossings hold the trip id, so a probe can follow cars.
 * - Regions (`queue`, `free`): stretches of a straight road, sampled every second of the window. A
 *   queue region must hold a car in every sample (`minVehicles`); in a free region every car must
 *   drive at `minSpeedRatio` (0.5) of the lane's limit or faster. Choose the free region past the
 *   distance cars need to get up to speed.
 * - Signals: `fixedSignal` sets a fixed-time program. Cycle time zero is simulation time zero. A
 *   phase without groups is red for all; a probe reads the lights from `snapshot.signals`.
 * - Crosswalks: the compiler adds them at signals and cars keep them clear, so the harness turns
 *   them off on every road that does not set `crossings` itself (TASK-401 leaves them out).
 * - Run: seeds 1 to 5, 600 s warm-up, 1800 s window, default SimParams but `driver`.
 * - A row is "starved", without a capacity, when a respawn or a failure falls in a window; "invalid"
 *   when a queue empties, a saturated feed runs dry, the downstream region is not free, a completed
 *   trip of the bottleneck's feed (all trips, without one) was not counted at both gates, the mean
 *   flows there and of completed trips differ by 2% or more (not steady), doubling the saturated
 *   feed (twice the entries in the same stretch) changes the mean by 2% or more, or the first seed
 *   run twice gives two state hashes.
 */
import { allocateId, type City, type Connector, type Node, type Scenario } from '../../src/schema';
import type { SimParams, TripRequest } from '../../src/schema';
import { buildCity, generated } from '../../src/fixtures/build-city';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { createRandom } from '../../src/geo/random';
import { compile, type CompiledCity } from '../../src/network';
import { createEngine } from '../../src/sim/engine';
import { boxesOverlap, type PlanBox } from '../../src/sim/ground-vehicles';
import type { IntersectionObserver } from '../../src/sim/intersection';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import type { VehicleSnapshot } from '../../src/sim/types';

export interface Feed {
  name: string;
  road: string;
  /** Lanes the entries stand on (each has `entries` of them); default lane 0. */
  lanes?: number[];
  /** Entries are spread evenly over this stretch of the lane. */
  fromM: number;
  toM: number;
  entries: number;
  /** Exit road and, on a multi-lane one, its lane (default: any, drawn per trip). */
  to: string;
  toLane?: number;
  /** Poisson arrivals in all; omitted: saturated. */
  ratePerH?: number;
}

export interface Gate {
  road: string;
  atM: number | 'exit';
  feed?: string;
}

export interface Region {
  road: string;
  fromM: number;
  toM: number;
  minVehicles?: number;
  minSpeedRatio?: number;
}

export interface CapacityNetwork {
  city: City;
  feeds: Feed[];
  gates: { bottleneck: Gate; downstream: Gate; [name: string]: Gate };
  conflict?: string;
  queue: Region[];
  free: Region[];
}

/** A published value, carried as data, never a verdict: `read` once its page has been read
 * (TASK-401), otherwise (default) provisional. */
export interface Published {
  lo: number;
  hi: number;
  text: string;
  state?: 'read' | 'provisional';
}

export interface Crossing {
  /** Interpolated within the step; the step's end at an 'exit' gate. */
  timeS: number;
  trip: number;
  speedMps: number;
}

export interface RunOptions {
  seeds: number[];
  warmupS: number;
  windowS: number;
  /** Driver options that differ from the defaults. */
  driver?: Partial<SimParams['driver']>;
}

export const DEFAULT_RUN: RunOptions = { seeds: [1, 2, 3, 4, 5], warmupS: 600, windowS: 1800 };

/** One seed's run. Everything but `crossings` and `hash` is of the window. */
export interface RunRecord {
  seed: number;
  fromS: number;
  toS: number;
  hash: number;
  /** The whole run's, warm-up included; `inWindow` filters. */
  crossings: Record<string, Crossing[]>;
  /** Cars per hour by gate. */
  flow: Record<string, number>;
  /** The bottleneck feed's completed trips, cars per hour. */
  completedPerH: number;
  /** Junction decisions by feed and reason: refusals in vehicle-seconds, `granted` as a count. */
  decisions: Record<string, Record<string, number>>;
  respawns: number;
  failures: number;
  zoneStops: number;
  headDetours: number;
  /** Pairs of cars whose bodies overlap, by the second they were seen in. */
  overlaps: number;
  /** Fewest cars and mean speed (m/s) in each queue region; slowest speed ratio in each free one. */
  queueMin: number[];
  queueSpeedMps: number[];
  freeMinRatio: number[];
  /** Entries of saturated feeds that had no car waiting by the end. */
  dryEntries: number;
  /** The case's number for this seed, cars per hour, and its probe's other readings. */
  capacity: number;
  measures: Record<string, number>;
  problems: string[];
}

/** A case's own readings for one run. */
export interface Probe {
  /** After every step, warm-up included. */
  step?(snapshot: VehicleSnapshot): void;
  /** Every junction decision, with the trip id. */
  decision?: IntersectionObserver;
  /** Averaged over seeds and printed with the row (e.g. the ramp's share, flow per cycle). */
  measures?(run: RunRecord): Record<string, number>;
  /** Replaces the bottleneck gate's flow as the row's value (e.g. saturation flow). */
  capacity?(run: RunRecord): number;
}

export interface CapacityCase {
  id: string;
  element: string;
  published?: Published[];
  build(b: ReturnType<typeof buildCity>): CapacityNetwork;
  probe?(compiled: CompiledCity): Probe;
}

export interface CapacityRow {
  id: string;
  element: string;
  published: Published[];
  status: 'valid' | 'starved' | 'invalid';
  reasons: string[];
  /** Mean over seeds and its range, cars per hour; null in a starved row. */
  capacity: { mean: number; min: number; max: number } | null;
  /** The doubled feed's mean against `capacity.mean`; null where it was not run. */
  doubledChange: number | null;
  hashRepeats: boolean;
  conflictPerH: number | null;
  runs: RunRecord[];
}

/** A fixed-time program: each phase is a green time and the [from, to] road pairs it serves. */
export function fixedSignal(
  node: Node,
  phases: { greenS: number; groups: [from: string, to: string][] }[],
  amberS: number,
  allRedS: number,
) {
  node.control = 'signal';
  node.signal = {
    offsetS: 0,
    amberS,
    allRedS,
    phases: phases.map(({ greenS, groups }) => ({
      durationS: greenS,
      groups: groups.map(([from, to]) => ({ from, to })),
    })),
  };
}

export const inWindow = (run: Pick<RunRecord, 'fromS' | 'toS'>, crossings: Crossing[]) =>
  crossings.filter((c) => c.timeS > run.fromS && c.timeS <= run.toS);

/** A car needs 4 s to clear the spawn gap from rest, so an entry never releases one sooner. */
const SATURATED_HEADWAY_S = 3;
const TOLERANCE = 0.02;

/** The network's city with one place per entry and exit, and the trips of one run. */
function withFeeds(network: CapacityNetwork, seed: number, feedScale: number, endS: number) {
  const city = structuredClone(network.city);
  for (const road of Object.values(city.roads)) road.crossings ??= { start: false, end: false };
  const trips: TripRequest[] = [];
  const feedOf: number[] = [];
  const entryOf: number[] = [];
  let entries = 0;
  const place = (name: string, links: Omit<Connector, 'id' | 'throughputPerMin'>[]) => {
    const id = allocateId(city, 'p');
    city.places[id] = {
      id,
      name,
      kind: 'gateway',
      shape: { kind: 'point', pos: city.roads[links[0]!.roadId]!.centerline[0]! },
      population: 0,
      jobs: 0,
      attraction: 0,
      capacity: null,
      profile: null,
      events: [],
      provenance: generated,
      connectors: links.map((link) => ({
        ...link,
        id: allocateId(city, 'c'),
        throughputPerMin: 1e6,
      })),
    };
    return id;
  };
  const exits = new Map<string, TripRequest['destinationPlaceId']>();
  const exit = ({ to, toLane }: Feed) => {
    const key = `${to}#${toLane ?? 'any'}`;
    let id = exits.get(key);
    if (id) return id;
    const { centerline, lanes } = city.roads[to]!;
    let lengthM = 0;
    for (let i = 1; i < centerline.length; i++)
      lengthM += Math.hypot(
        centerline[i]!.x - centerline[i - 1]!.x,
        centerline[i]!.y - centerline[i - 1]!.y,
      );
    id = place(
      `exit ${key}`,
      lanes.flatMap((_, lane) =>
        toLane === undefined || lane === toLane
          ? [{ roadId: to, lane, positionM: lengthM - 30, direction: 'in' as const }]
          : [],
      ),
    );
    exits.set(key, id);
    return id;
  };
  for (const [f, feed] of network.feeds.entries()) {
    const random = createRandom(seed).derive(`feed:${feed.name}`);
    const perLane = feed.ratePerH === undefined ? feed.entries * feedScale : feed.entries;
    const origins = (feed.lanes ?? [0]).flatMap((lane) =>
      Array.from({ length: perLane }, (_, i) =>
        place(`${feed.name} ${lane}.${i}`, [
          {
            roadId: feed.road,
            lane,
            positionM: feed.fromM + ((feed.toM - feed.fromM) * i) / Math.max(1, perLane - 1),
            direction: 'out',
          },
        ]),
      ),
    );
    const to = exit(feed);
    const add = (origin: number, departS: number) => {
      feedOf.push(f);
      entryOf.push(feed.ratePerH === undefined ? entries + origin : -1);
      trips.push({
        id: `${feed.name}:${trips.length}`,
        personId: null,
        originPlaceId: origins[origin]!,
        destinationPlaceId: to,
        departS,
        mode: 'car',
        vehicleClass: 'car',
        purpose: 'through',
        legs: [],
      });
    };
    if (feed.ratePerH === undefined)
      for (const origin of origins.keys())
        for (let i = 0; i < Math.ceil(endS / SATURATED_HEADWAY_S); i++) add(origin, 0);
    else if (feed.ratePerH > 0)
      for (
        let t = (-Math.log(1 - random.next()) * 3600) / feed.ratePerH;
        t < endS;
        t += (-Math.log(1 - random.next()) * 3600) / feed.ratePerH
      )
        add(Math.floor(random.next() * origins.length), t);
    entries += origins.length;
  }
  return { city, trips, feedOf, entryOf };
}

function axis(compiled: CompiledCity, roadId: string) {
  const road = compiled.index.road.get(roadId)!;
  const line = compiled.lanes.find((lane) => lane.road === road && lane.lane === 0)!.polyline;
  const a = line[0]!,
    b = line.at(-1)!;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const [dx, dy] = [(b.x - a.x) / length, (b.y - a.y) / length];
  return { road, at: (x: number, y: number) => (x - a.x) * dx + (y - a.y) * dy };
}

export function runOnce(
  testCase: CapacityCase,
  seed: number,
  { warmupS, windowS, driver }: Omit<RunOptions, 'seeds'>,
  feedScale = 1,
): RunRecord {
  const endS = warmupS + windowS;
  const network = testCase.build(buildCity(testCase.id, 1));
  const { city, trips, feedOf, entryOf } = withFeeds(network, seed, feedScale, endS);
  const result = compile(city);
  if (!result.ok) throw new Error(`${testCase.id}: ${JSON.stringify(result.diagnostics)}`);
  const { compiled } = result;
  const probe = testCase.probe?.(compiled) ?? {};
  const { dtS, vehicleClasses } = DEFAULT_SIM_PARAMS;
  const scenario: Scenario = { ...defaultScenario('grid5x5', seed), startS: 0, endS };

  const decisions: RunRecord['decisions'] = Object.fromEntries(
    network.feeds.map((feed) => [feed.name, {}]),
  );
  let measuring = false;
  let headDetours = 0;
  const engine = createEngine();
  engine.load({
    compiled,
    trips,
    scenario,
    params: { driver: { ...DEFAULT_SIM_PARAMS.driver, ...driver } },
    intersectionObserver(id, movement, reason, other) {
      probe.decision?.(id, movement, reason, other);
      if (!measuring) return;
      const counts = decisions[network.feeds[feedOf[id]!]!.name]!;
      counts[reason] = (counts[reason] ?? 0) + (reason === 'granted' ? 1 : dtS);
    },
    headDetourObserver() {
      if (measuring) headDetours++;
    },
  });

  const crossings: RunRecord['crossings'] = {};
  const gatesOn: {
    at: (x: number, y: number) => number;
    feed: number | undefined;
    /** Per trip, the last signed distance to the gate; NaN before the road, Infinity once counted. */
    last: Float64Array;
    out: Crossing[];
  }[][] = compiled.roads.map(() => []);
  for (const [name, gate] of Object.entries(network.gates)) {
    const { road, at } = axis(compiled, gate.road);
    const { atM } = gate;
    gatesOn[road]!.push({
      at: atM === 'exit' ? () => -1 : (x, y) => at(x, y) - atM,
      feed:
        gate.feed === undefined
          ? undefined
          : network.feeds.findIndex((feed) => feed.name === gate.feed),
      last: new Float64Array(trips.length).fill(NaN),
      out: (crossings[name] = []),
    });
  }
  const regions = (list: Region[]) =>
    list.map((region) => ({ ...axis(compiled, region.road), region }));
  const queues = regions(network.queue);
  const free = regions(network.free);
  const queueMin = queues.map(() => Infinity);
  const queueSpeed = queues.map(() => ({ sum: 0, n: 0 }));
  const freeMinRatio = free.map(() => 1);

  const lastRoad = new Int32Array(trips.length).fill(-1);
  function cross(snapshot: VehicleSnapshot) {
    for (let i = 0; i < snapshot.count; i++) {
      const trip = snapshot.id[i]! - 1;
      const lane = snapshot.lane[i]!;
      const road = lane >= 0 ? compiled.lanes[lane]!.road : -1;
      const before = lastRoad[trip]!;
      lastRoad[trip] = road;
      if (before === -1 && road === -1) continue;
      const visit = (on: number, left: boolean) => {
        for (const gate of gatesOn[on]!) {
          if (gate.feed !== undefined && gate.feed !== feedOf[trip]) continue;
          const last = gate.last[trip]!;
          if (last === Infinity) continue;
          const s = left ? Infinity : gate.at(snapshot.x[i]!, snapshot.y[i]!);
          if (last < 0 && s >= 0) {
            const back = left ? 0 : (dtS * s) / (s - last);
            gate.out.push({ timeS: snapshot.timeS - back, trip, speedMps: snapshot.speed[i]! });
            gate.last[trip] = Infinity;
          } else gate.last[trip] = s;
        }
      };
      if (before !== -1 && before !== road) visit(before, true);
      if (road !== -1) visit(road, false);
    }
  }

  let overlaps = 0;
  const { lengthM, widthM } = vehicleClasses.car;
  function sample(snapshot: VehicleSnapshot) {
    const inQueue = queues.map(() => 0);
    const boxes: PlanBox[] = [];
    for (let i = 0; i < snapshot.count; i++) {
      const [x, y, heading] = [snapshot.x[i]!, snapshot.y[i]!, snapshot.heading[i]!];
      boxes.push({
        x: x - (Math.cos(heading) * lengthM) / 2,
        y: y - (Math.sin(heading) * lengthM) / 2,
        heading,
        // Bodies that only touch do not overlap.
        lengthM: lengthM - 0.2,
        widthM: widthM - 0.2,
      });
      const lane = snapshot.lane[i]!;
      if (lane < 0) continue;
      const { road, speedLimitMps } = compiled.lanes[lane]!;
      const inside = (r: (typeof queues)[number]) => {
        if (r.road !== road) return false;
        const s = r.at(x, y);
        return s >= r.region.fromM && s <= r.region.toM;
      };
      queues.forEach((r, q) => {
        if (!inside(r)) return;
        inQueue[q]!++;
        queueSpeed[q]!.sum += snapshot.speed[i]!;
        queueSpeed[q]!.n++;
      });
      free.forEach((r, q) => {
        if (inside(r))
          freeMinRatio[q] = Math.min(freeMinRatio[q]!, snapshot.speed[i]! / speedLimitMps);
      });
    }
    inQueue.forEach((n, q) => (queueMin[q] = Math.min(queueMin[q]!, n)));
    for (let a = 0; a < boxes.length; a++)
      for (let b = a + 1; b < boxes.length; b++)
        if (
          Math.abs(boxes[a]!.x - boxes[b]!.x) < 2 * lengthM &&
          Math.abs(boxes[a]!.y - boxes[b]!.y) < 2 * lengthM &&
          boxesOverlap(boxes[a]!, boxes[b]!)
        )
          overlaps++;
  }

  const stepsPerS = Math.round(1 / dtS);
  const advance = (seconds: number) => {
    for (let step = 1; step <= seconds * stepsPerS; step++) {
      engine.step();
      const snapshot = engine.snapshot();
      cross(snapshot);
      probe.step?.(snapshot);
      if (measuring && step % stepsPerS === 0) sample(snapshot);
    }
  };
  advance(warmupS);
  const start = engine.metrics();
  measuring = true;
  advance(windowS);
  const end = engine.metrics();

  const outcomes = end.tripOutcomes!;
  const waiting = new Map<number, number>();
  for (const [trip, entry] of entryOf.entries())
    if (entry >= 0)
      waiting.set(entry, (waiting.get(entry) ?? 0) + Number(outcomes[trip]!.departedS === null));
  const perH = 3600 / windowS;
  const window = { fromS: warmupS, toS: endS };
  const measured = network.gates.bottleneck.feed;
  const completed = [...trips.keys()].filter(
    (trip) =>
      (outcomes[trip]!.arrivedS ?? 0) > warmupS &&
      (measured === undefined || network.feeds[feedOf[trip]!]!.name === measured),
  );
  const run: RunRecord = {
    seed,
    ...window,
    hash: engine.stateHash(),
    crossings,
    flow: Object.fromEntries(
      Object.entries(crossings).map(([name, list]) => [name, inWindow(window, list).length * perH]),
    ),
    completedPerH: completed.length * perH,
    decisions,
    respawns: end.respawns - start.respawns,
    failures: end.trips.failed - start.trips.failed,
    zoneStops: end.zoneStops - start.zoneStops,
    headDetours,
    overlaps,
    queueMin,
    queueSpeedMps: queueSpeed.map(({ sum, n }) => (n ? sum / n : 0)),
    freeMinRatio,
    dryEntries: [...waiting.values()].filter((n) => n === 0).length,
    capacity: 0,
    measures: {},
    problems: [],
  };
  run.capacity = probe.capacity?.(run) ?? run.flow.bottleneck!;
  run.measures = probe.measures?.(run) ?? {};
  network.queue.forEach((region, q) => {
    if (queueMin[q]! < (region.minVehicles ?? 1)) run.problems.push('queue emptied');
  });
  network.free.forEach((region, q) => {
    if (freeMinRatio[q]! < (region.minSpeedRatio ?? 0.5)) run.problems.push('downstream not free');
  });
  if (run.dryEntries) run.problems.push('feed ran dry');
  for (const gate of ['bottleneck', 'downstream']) {
    const counted = new Set(crossings[gate]!.map((c) => c.trip));
    if (completed.some((trip) => !counted.has(trip))) run.problems.push(`${gate} gate missed cars`);
  }
  return run;
}

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

export function runCase(testCase: CapacityCase, options: RunOptions = DEFAULT_RUN): CapacityRow {
  const { seeds } = options;
  const runs = seeds.map((seed) => runOnce(testCase, seed, options));
  const hashRepeats = runOnce(testCase, seeds[0]!, options).hash === runs[0]!.hash;
  const reasons = [...new Set(runs.flatMap((run) => run.problems))];
  if (!hashRepeats) reasons.push('hash differs');
  const flows = [
    (run: RunRecord) => run.flow.bottleneck!,
    (run: RunRecord) => run.flow.downstream!,
    (run: RunRecord) => run.completedPerH,
  ].map((pick) => mean(runs.map(pick)));
  if (Math.max(...flows) - Math.min(...flows) >= TOLERANCE * Math.max(...flows, 1))
    reasons.push('flow not steady');
  const starved = runs.some((run) => run.respawns || run.failures);
  const values = runs.map((run) => run.capacity);
  const capacity = { mean: mean(values), min: Math.min(...values), max: Math.max(...values) };
  let doubledChange: number | null = null;
  if (!starved) {
    const doubled = mean(seeds.map((seed) => runOnce(testCase, seed, options, 2).capacity));
    doubledChange = doubled === capacity.mean ? 0 : doubled / capacity.mean - 1;
    if (Math.abs(doubledChange) >= TOLERANCE) reasons.push('doubled feed changes it');
  }
  const { conflict } = testCase.build(buildCity(testCase.id, 1));
  return {
    id: testCase.id,
    element: testCase.element,
    published: testCase.published ?? [],
    status: starved ? 'starved' : reasons.length ? 'invalid' : 'valid',
    reasons,
    capacity: starved ? null : capacity,
    doubledChange,
    hashRepeats,
    conflictPerH: conflict === undefined ? null : mean(runs.map((run) => run.flow[conflict]!)),
    runs,
  };
}

export function selectCases(cases: CapacityCase[], filter: string | undefined) {
  return cases.filter(({ id }) => !filter || id === filter || id.startsWith(`${filter}@`));
}

function table(header: string[], rows: string[][]) {
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n');
}

/** Two Markdown tables: the flows with their published values, and what the rows rest on. */
export function formatRows(rows: CapacityRow[]) {
  const n = (v: number) => v.toFixed(0);
  const pct = (v: number) => `${(100 * v).toFixed(1)}%`;
  const over = (row: CapacityRow, pick: (run: RunRecord) => number) => mean(row.runs.map(pick));
  const total = (row: CapacityRow, pick: (run: RunRecord) => number) =>
    String(row.runs.reduce((sum, run) => sum + pick(run), 0));
  const each = (row: CapacityRow, pick: (run: RunRecord) => number[], extreme: typeof Math.min) =>
    row.runs[0]
      ? pick(row.runs[0]).map((_, q) => extreme(...row.runs.map((r) => pick(r)[q]!)))
      : [];
  const averages = (list: Record<string, number>[]) => {
    const keys = [...new Set(list.flatMap((r) => Object.keys(r)))].sort();
    return keys.map((key) => `${key} ${mean(list.map((r) => r[key] ?? 0)).toFixed(2)}`).join(', ');
  };
  const flows = table(
    [
      'Case',
      'Element',
      'Measured (cars/h)',
      'Range over seeds',
      'Conflicting flow',
      'Published (cars/h)',
      'Ratio',
      'Status',
      'Respawns',
      'Failures',
      'Other readings (mean)',
    ],
    rows.map((row) => {
      const c = row.capacity;
      return [
        row.id,
        row.element,
        c ? n(c.mean) : '-',
        c ? `${n(c.min)} to ${n(c.max)}` : '-',
        row.conflictPerH === null ? '-' : n(row.conflictPerH),
        row.published
          .map(
            ({ lo, hi, text, state = 'provisional' }) =>
              `${lo === hi ? n(lo) : `${n(lo)} to ${n(hi)}`} (${text}; ${state})`,
          )
          .join('; ') || 'none',
        c && row.published.length
          ? row.published
              .map(
                ({ lo, hi, state = 'provisional' }) =>
                  `${lo === hi ? (c.mean / lo).toFixed(2) : `${(c.mean / hi).toFixed(2)} to ${(c.mean / lo).toFixed(2)}`} ${state}`,
              )
              .join('; ')
          : 'measured only',
        row.reasons.length ? `${row.status}: ${row.reasons.join(', ')}` : row.status,
        total(row, (r) => r.respawns),
        total(row, (r) => r.failures),
        averages(row.runs.map((r) => r.measures)) || '-',
      ];
    }),
  );
  const checks = table(
    [
      'Case',
      'Bottleneck gate',
      'Downstream gate',
      'Completed',
      'Doubled feed',
      'Same hash',
      'Fewest in queue',
      'Queue speed (m/s)',
      'Slowest downstream (of limit)',
      'Zone stops',
      'Head detours',
      'Overlaps',
      'Decisions (vehicle-s refused, granted count; mean per seed)',
    ],
    rows.map((row) => [
      row.id,
      n(over(row, (r) => r.flow.bottleneck!)),
      n(over(row, (r) => r.flow.downstream!)),
      n(over(row, (r) => r.completedPerH)),
      row.doubledChange === null ? 'not run' : pct(row.doubledChange),
      row.hashRepeats ? 'yes' : 'NO',
      each(row, (r) => r.queueMin, Math.min).join(', ') || '-',
      (row.runs[0]?.queueSpeedMps ?? [])
        .map((_, q) => over(row, (r) => r.queueSpeedMps[q]!).toFixed(1))
        .join(', ') || '-',
      each(row, (r) => r.freeMinRatio, Math.min)
        .map((v) => v.toFixed(2))
        .join(', ') || '-',
      total(row, (r) => r.zoneStops),
      total(row, (r) => r.headDetours),
      total(row, (r) => r.overlaps),
      Object.keys(row.runs[0]!.decisions)
        .flatMap((feed) => {
          const text = averages(row.runs.map((r) => r.decisions[feed]!));
          return text ? [`${feed}: ${text}`] : [];
        })
        .join('; ') || '-',
    ]),
  );
  return `${flows}\n\n${checks}`;
}
