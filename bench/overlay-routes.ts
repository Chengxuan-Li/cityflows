import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { createRandom } from '../src/geo/random';
import { simView } from '../src/host/sim-view';
import type { CompiledCity } from '../src/network';
import { partitionCells } from '../src/network/cells';
import { openingDetail } from '../src/network/detail';
import { parkingConnectorPermitted } from '../src/network/parking';
import { compileOpened } from '../src/project/fit-connectors';
import {
  createOverlayRouteProvider,
  createRouteProvider,
  freeFlowLinkCosts,
  type LinkCosts,
  type RouteProvider,
  type RouteRequest,
} from '../src/routing';
import { createGraphCache } from '../src/routing/graph';
import { createOverlay } from '../src/routing/overlay';
import { vehicleClasses, type VehicleClass, type VehiclePurpose } from '../src/schema';
import { openBundled } from './bundled-cities';

// Traffic cells, phase 1: the overlay router against today's A* (src/routing/overlay.ts) on a
// bundled place opened as the app opens it.
// - Exactness: --pairs random lane pairs a route joins (from a lane's start to a way in, nine in ten
//   cars, then a delivery van and a truck), no noise: each overlay route's cost against the plain
//   route's (equal to 1e-9; the sums run in another order through the tables).
// - Speed: each request's time with both providers (alternating, after warming the landmarks and
//   tables), p50 / p95 / mean; the partition, the layout, a full customization of the car tables
//   and a customization of one cell (one road of the cell slower); the tables' memory.
// - Diversity (--diversity n): n of those pairs (cars) routed with --seeds seeds of noise
//   (`routeNoise` 0.1) by both: the distinct road chains per pair, and the road volumes summed over
//   them (each router's roads used, and the share of volume the two differ by).
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/overlay-routes.ts [--place luebeck-region] [--pairs 10000] [--diversity 300]
//     [--seeds 20] [--target 25] [--out result.json]

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const place = option('place') ?? 'luebeck-region';
const pairCount = Number(option('pairs') ?? 10000);
const diversityCount = Number(option('diversity') ?? 0);
const seedCount = Number(option('seeds') ?? 20);
const targetLaneKm = Number(option('target') ?? 25);
// --near m: each pair's way in within m metres (straight) of its lane's start, as parking choice
// asks (the engine's most frequent requests).
const nearM = option('near') === undefined ? undefined : Number(option('near'));
const noise = 0.1;
const log = (line: string) => console.info(line);
const ms = (t0: number) => performance.now() - t0;
const quantile = (values: number[], q: number) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]! : NaN;
};
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
const timing = (values: number[]) =>
  `p50 ${quantile(values, 0.5).toFixed(3)} p95 ${quantile(values, 0.95).toFixed(3)} mean ${mean(values).toFixed(3)} ms`;

let t0 = performance.now();
const project = await openBundled(place);
const detail = openingDetail(Object.values(project.city.nodes).map(({ pos }) => pos));
const { validation } = compileOpened(project.city, undefined, detail && { detail });
if (!validation.ok) throw new Error(JSON.stringify(validation.diagnostics.slice(0, 3)));
const compiled: CompiledCity = simView(validation.compiled);
log(
  `${place}: ${compiled.roads.length} roads, ${compiled.lanes.length} lanes, ${compiled.connectors.length} connectors; open and compile ${(ms(t0) / 1000).toFixed(1)} s`,
);
const costs: LinkCosts = freeFlowLinkCosts(compiled);

// Preprocessing, on its own instances: the partition, the car layout, the car tables.
t0 = performance.now();
const partition = partitionCells(compiled, { targetLaneKm });
const partitionMs = ms(t0);
const graphs = createGraphCache();
const graph = graphs(compiled, 'car');
const overlay = createOverlay({ targetLaneKm });
t0 = performance.now();
const layoutStats = overlay.stats(compiled, graph, false);
const layoutMs = ms(t0);
t0 = performance.now();
const fullCells = overlay.customize(compiled, costs, costs.roadTravelTimeS);
const fullMs = ms(t0);
const tableStats = overlay.stats(compiled, graph, false, costs);
const layout = overlay.layoutFor(compiled, graph, false);
// One cell at a time: a road of the cell 20 % slower, then the customization.
const cellMs: number[] = [];
const rng = createRandom(1);
for (let i = 0; i < Math.min(100, layout.cellCount); i++) {
  const cell = Math.floor(rng.next() * layout.cellCount);
  const size = layout.roadStart[cell + 1]! - layout.roadStart[cell]!;
  if (!size) continue;
  const road = layout.roads[layout.roadStart[cell]! + Math.floor(rng.next() * size)]!;
  costs.roadTravelTimeS = costs.roadTravelTimeS.slice();
  costs.roadTravelTimeS[road]! *= 1.2;
  costs.version++;
  t0 = performance.now();
  const count = overlay.customize(compiled, costs, costs.roadTravelTimeS);
  cellMs.push(ms(t0));
  if (count !== 1) throw new Error(`one road changed, ${count} cells recomputed`);
}
const fresh = freeFlowLinkCosts(compiled);
costs.roadTravelTimeS = fresh.roadTravelTimeS;
costs.version++;
log(
  `partition (${targetLaneKm} lane-km): ${partition.levels[0]!.count} cells, ${partitionMs.toFixed(0)} ms; car layout (its own partition included) ${layoutMs.toFixed(0)} ms: ${JSON.stringify(layoutStats)}`,
);
log(
  `car tables: full customization ${fullMs.toFixed(0)} ms (${fullCells} cells), one cell ${timing(cellMs)}; ${(tableStats.tableBytes / 1e6).toFixed(1)} MB`,
);
// Every class's tables, and the delivery tables (the vans'): what an engine using them all keeps.
let allBytes = 0;
const kindsMade: string[] = [];
for (const vehicleClass of vehicleClasses)
  for (const delivery of vehicleClass === 'van' ? [false, true] : [false]) {
    overlay.layoutFor(compiled, graphs(compiled, vehicleClass), delivery);
    kindsMade.push(vehicleClass + (delivery ? ' delivery' : ''));
  }
t0 = performance.now();
const allCosts = freeFlowLinkCosts(compiled);
const allCells = overlay.customize(compiled, allCosts, allCosts.roadTravelTimeS);
const allMs = ms(t0);
for (const vehicleClass of vehicleClasses)
  for (const delivery of vehicleClass === 'van' ? [false, true] : [false])
    allBytes += overlay.stats(
      compiled,
      graphs(compiled, vehicleClass),
      delivery,
      allCosts,
    ).tableBytes;
log(
  `tables of ${kindsMade.join(', ')} (a set of costs worked out whole): ${allCells} cells in ${allMs.toFixed(0)} ms, ${(allBytes / 1e6).toFixed(1)} MB`,
);

// The pairs: a lane's start to a way in that the class may use, with a route.
const plain = createRouteProvider();
const router = createOverlayRouteProvider({ overlay: { targetLaneKm } });
const kinds: [VehicleClass, VehiclePurpose][] = [
  ['van', 'delivery'],
  ['truck', 'private'],
  ...Array.from({ length: 8 }, (): [VehicleClass, VehiclePurpose] => ['car', 'private']),
];
const ways = compiled.connectors.filter((c) => c.direction !== 'out');
const pairs: RouteRequest[] = [];
let unreachable = 0;
const pick = createRandom(7);
for (let i = 0; pairs.length < pairCount; i++) {
  const [vehicleClass, purpose] = kinds[i % kinds.length]!;
  const lane = compiled.lanes[Math.floor(pick.next() * compiled.lanes.length)]!;
  const way = ways[Math.floor(pick.next() * ways.length)]!;
  if (nearM !== undefined) {
    const a = lane.polyline[0]!;
    const b = compiled.lanes[way.lane]!.polyline[0]!;
    if (Math.hypot(a.x - b.x, a.y - b.y) > nearM) continue;
  }
  if (!lane.allowed.includes(vehicleClass)) continue;
  if (!parkingConnectorPermitted(compiled, way.idx, vehicleClass, purpose, 'in')) continue;
  const request: RouteRequest = {
    fromLane: lane.idx,
    fromPosM: 0,
    toConnector: way.idx,
    vehicleClass,
    purpose,
    desiredSpeedFactor: 1,
    noise: 0,
    seed: i + 1,
  };
  if (!plain.reachable!(compiled, costs, request)) {
    unreachable++;
    continue;
  }
  pairs.push(request);
}
log(`${pairs.length} pairs with a route (${unreachable} drawn without one)`);
// Warm both: landmarks and tables for every class graph and the delivery tables.
for (const provider of [plain, router])
  for (const request of pairs.slice(0, 200)) provider.route(compiled, costs, request);
log(`tables after warming: ${router.customize!(compiled, costs)} cells left to recompute`);

const times: Record<'plain' | 'overlay', number[]> = { plain: [], overlay: [] };
let equal = 0,
  within = 0,
  worst = 0;
const failures: string[] = [];
for (const [i, request] of pairs.entries()) {
  const order: ['plain' | 'overlay', RouteProvider][] = [
    ['plain', plain],
    ['overlay', router],
  ];
  if (i % 2) order.reverse();
  const results: Record<string, ReturnType<RouteProvider['route']>> = {};
  for (const [name, provider] of order) {
    const start = performance.now();
    results[name] = provider.route(compiled, costs, request);
    times[name].push(ms(start));
  }
  const a = results.plain!;
  const b = results.overlay!;
  if (!a.ok || !b.ok) {
    if (a.ok !== b.ok || (!a.ok && !b.ok && a.reason !== b.reason))
      failures.push(`${JSON.stringify(request)}: ${JSON.stringify([a.ok, b.ok])}`);
    continue;
  }
  const error = Math.abs(b.route.costS - a.route.costS) / a.route.costS;
  worst = Math.max(worst, error);
  if (b.route.costS === a.route.costS) equal++;
  else if (error <= 1e-9) within++;
  else
    failures.push(
      `${JSON.stringify(request)}: plain ${a.route.costS} overlay ${b.route.costS} (${a.route.roads.length} / ${b.route.roads.length} roads)`,
    );
}
log(
  `exactness: ${equal} equal, ${within} within 1e-9 (worst ${worst.toExponential(2)}), ${failures.length} differ`,
);
for (const failure of failures.slice(0, 10)) log(`  ${failure}`);
log(`plain   ${timing(times.plain)}`);
log(`overlay ${timing(times.overlay)}`);

// Route diversity with noise.
const diversity: Record<string, unknown> = {};
if (diversityCount) {
  const sample = pairs.filter((r) => r.vehicleClass === 'car').slice(0, diversityCount);
  for (const [name, provider] of [
    ['plain', plain],
    ['overlay', router],
  ] as const) {
    const volume = new Float64Array(compiled.roads.length);
    const distinct: number[] = [];
    for (const request of sample) {
      const seen = new Set<string>();
      for (let seed = 1; seed <= seedCount; seed++) {
        const result = provider.route(compiled, costs, { ...request, noise, seed });
        if (!result.ok) continue;
        seen.add(result.route.roads.join(','));
        for (const road of result.route.roads) volume[road]!++;
      }
      distinct.push(seen.size);
    }
    diversity[name] = { distinct, volume };
    log(
      `${name.padEnd(7)} distinct routes per pair (${seedCount} seeds): mean ${mean(distinct).toFixed(2)} p50 ${quantile(distinct, 0.5)} p90 ${quantile(distinct, 0.9)} max ${Math.max(...distinct)}; one route ${distinct.filter((d) => d === 1).length} of ${distinct.length}; roads used ${volume.reduce((n, v) => n + +(v > 0), 0)}`,
    );
  }
  const a = (diversity.plain as { volume: Float64Array }).volume;
  const b = (diversity.overlay as { volume: Float64Array }).volume;
  let differ = 0,
    total = 0;
  for (let r = 0; r < a.length; r++) {
    differ += Math.abs(a[r]! - b[r]!);
    total += a[r]! + b[r]!;
  }
  log(`road volumes: the two differ by ${((differ / total) * 100).toFixed(1)} % of their sum`);
}

const out = option('out');
if (out)
  writeFileSync(
    out,
    JSON.stringify({
      place,
      targetLaneKm,
      partitionMs,
      layoutMs,
      fullMs,
      fullCells,
      cellMs,
      allCells,
      allMs,
      allBytes,
      layoutStats,
      tableBytes: tableStats.tableBytes,
      pairs: pairs.length,
      unreachable,
      equal,
      within,
      worst,
      failures,
      times,
      diversity: Object.fromEntries(
        Object.entries(diversity).map(([k, v]) => [k, (v as { distinct: number[] }).distinct]),
      ),
    }),
  );
