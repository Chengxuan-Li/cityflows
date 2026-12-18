import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync } from 'node:zlib';
import { createRandom } from '../src/geo/random';
import { generatePopulation, scheduleTrips } from '../src/demand';
import { tripVehicle } from '../src/demand/vehicle';
import { dispatch } from '../src/editor/commands';
import { applyPatch } from '../src/editor/patch';
import { drawRoadCommand } from '../src/editor/commands/topology';
import { simView } from '../src/host/sim-view';
import type { CompiledCity, CompileResult } from '../src/network';
import { readCellIndex } from '../src/network/cell-archive';
import { createCellRecompiler, firstDifference } from '../src/network/cell-compile';
import { detailCentre, openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import { openProject } from '../src/project/open';
import type { City, Command, TripRequest } from '../src/schema';
import { CELL, cellLayout, cellTiers, DEFAULT_CELL_PARAMS, MICRO } from '../src/sim/cells';
import { createEngine } from '../src/sim/engine';
import { focusArea, nextFocus } from '../src/sim/focus';
import { COMPLETED, DRIVING, FAILED, IN_LOT, QUEUED_DESTINATION } from '../src/sim/vehicle';

// Traffic cells, phase 5 (docs/decisions/2026-12-17-traffic-cells.md, section 15): edits with the
// cells on, on the region.
// - --pick: the propagation scenario (written to --scenario): the demand cell, the micro cell of
//   the old-town focus O (phase 2's) with the most car trips ending there 07:00 to 09:00; the source
//   cell, a cell-tier cell 10 cells from it (adjacency by movements) holding the residential place
//   with the most residents; the edit, a new two-way street from the node at the end of that
//   place's first connector road to the nearest node 80 m or more away that no road joins to it.
// - Runs: --scenario file --edit on|off --far-field micro|cells --seed s. With the edit on, the
//   new development opens at --at (default 07:30): the patch adds its street, and --trips car trips
//   (default 2,500) leave the place from then over --span hours (default 1) for the demand cell's
//   places (by jobs). The engine cannot add places or trips mid-run in any tier (vehicles are
//   allocated at load), so the trips are in the load's list, departing from the patch on; with the
//   edit off they are not in it. Recorded every 5 simulated minutes: the arrivals at the demand
//   cell (all trips, and the new ones), and the passes of every cut road (a road entered from a
//   road of another cell or of the corridor layer), all cars and the new ones, by road id.
// - --close cell|corridor --at h: at h, the cell-tier road (or corridor road) that the most cars
//   in the cells (on the road) have ahead is closed to all traffic; its compile by the cells it
//   touches (`createCellRecompiler`) against the whole compile; then the cars with it ahead.
//   --road id closes that road instead (in either tier: the micro reference of a closure).
// - --parking-guard: the cells' guard on re-choosing parking en route in micro too (the micro
//   reference: the default engine stalls where the demand cell's parking fills, section 15).
// - --check: a census across the patch (each car held by one tier at most, every trip counted, no
//   car on the road lost but those the patch strands), and every simulated minute each car held
//   once.
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/cells-propagation.ts --scenario s.json (--pick | [--edit on] [--far-field cells]
//     [--seed 1] [--until 9] [--check] [--out r.json] | --close cell --at 7.75 --until 8)

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const place = option('place') ?? 'luebeck-region';
const seed = Number(option('seed') ?? 1);
const untilH = Number(option('until') ?? 9);
const atH = Number(option('at') ?? 7.5);
const farField = (option('far-field') ?? 'cells') as 'micro' | 'cells';
const edit = option('edit') === 'on';
const closeId = option('road');
const close = (option('close') ?? (closeId ? 'road' : undefined)) as
  'cell' | 'corridor' | 'road' | undefined;
const pick = args.includes('--pick');
const check = args.includes('--check');
const tripCount = Number(option('trips') ?? 2500);
const spanH = Number(option('span') ?? 1);
const scenarioFile = option('scenario');
const out = option('out');
const log = (line: string) => console.info(line);
const BIN_S = 300;

const dir = new URL(`../fixtures/projects/${place}/`, import.meta.url);
const read = (file: string) =>
  gunzipSync(readFileSync(new URL(`${file}.gz`, dir))).toString('utf8');
const t0 = performance.now();
const opened = await openProject(read('core.cityflows.json'), { tile: async (f) => read(f) });
if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
const detail = openingDetail(Object.values(opened.project.city.nodes).map(({ pos }) => pos))!;
const fitted = compileOpened(opened.project.city, undefined, { detail });
const { validation } = fitted;
if (!validation.ok) throw new Error(JSON.stringify(validation.diagnostics.slice(0, 3)));
const city: City = fitted.city;
const opening = opened.project.scenarios[0]!;
const scenario = {
  ...opening,
  seed,
  simParams: {
    ...opening.simParams,
    farField,
    ...(args.includes('--parking-guard') && { cells: { parkingGuard: true } }),
  },
};
const population = opened.project.population ?? generatePopulation(city, scenario.demand);
const baseTrips = scheduleTrips(city, population, scenario, validation.compiled);
const compiled = simView(validation.compiled);
const middle = detailCentre(detail);
const focusO = nextFocus(
  { minX: middle.x - 5000, minY: middle.y - 5000, maxX: middle.x + 5000, maxY: middle.y + 5000 },
  null,
);
const params = { ...DEFAULT_CELL_PARAMS };
const layout = cellLayout(compiled, params);
const tiersO = cellTiers(compiled, focusArea(focusO), params, layout);
const placeCell = (id: string, side: 'in' | 'out') => {
  const p = compiled.places[compiled.index.place.get(id)!]!;
  const connector = (side === 'in' ? p.connectorsIn : p.connectorsOut)[0];
  return connector === undefined
    ? -2
    : layout.cellOfRoad[compiled.lanes[compiled.connectors[connector]!.lane]!.road]!;
};
log(`opened ${place} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);

interface Propagation {
  demandCell: number;
  sourceCell: number;
  distance: number;
  originPlace: string;
  demandPlaces: { id: string; jobs: number }[];
  from: string;
  to: string;
  path: number[];
}

if (pick) {
  const arrivals = new Float64Array(layout.cellCount);
  for (const t of baseTrips)
    if (t.mode === 'car' && t.departS >= 7 * 3600 && t.departS < 9 * 3600) {
      const c = placeCell(t.destinationPlaceId, 'in');
      if (c >= 0) arrivals[c]!++;
    }
  const micro = [...tiersO.cellTier.keys()].filter((c) => tiersO.cellTier[c] === MICRO);
  const demandCell = micro.reduce((a, b) => (arrivals[b]! > arrivals[a]! ? b : a));
  // Cells by adjacency from the demand cell, and a shortest chain back to it.
  const distance = new Int32Array(layout.cellCount).fill(-1);
  const parent = new Int32Array(layout.cellCount).fill(-1);
  distance[demandCell] = 0;
  const queue = [demandCell];
  for (let i = 0; i < queue.length; i++)
    for (const d of layout.neighbours[queue[i]!]!)
      if (distance[d] === -1) {
        distance[d] = distance[queue[i]!]! + 1;
        parent[d] = queue[i]!;
        queue.push(d);
      }
  const residents = (c: number) =>
    Object.values(city.places)
      .filter((p) => p.kind === 'residential' && placeCell(p.id, 'out') === c)
      .sort((a, b) => b.population - a.population || (a.id < b.id ? -1 : 1));
  const want = 10;
  const at = Math.min(want, Math.max(...distance));
  const candidates = [...distance.keys()].filter(
    (c) => distance[c] === at && tiersO.cellTier[c] === CELL && residents(c).length,
  );
  const sourceCell = candidates.reduce((a, b) =>
    residents(b)[0]!.population > residents(a)[0]!.population ? b : a,
  );
  const origin = residents(sourceCell)[0]!;
  const out0 =
    compiled.connectors[compiled.places[compiled.index.place.get(origin.id)!]!.connectorsOut[0]!]!;
  const road = compiled.roads[compiled.lanes[out0.lane]!.road]!;
  const a = road.to;
  const joined = new Set<number>([a]);
  for (const r of compiled.roads) {
    if (r.from === a) joined.add(r.to);
    if (r.to === a) joined.add(r.from);
  }
  const pos = compiled.nodes[a]!.pos;
  const plain = (n: number) =>
    compiled.nodes[n]!.control !== 'signal' &&
    compiled.nodes[n]!.group === undefined &&
    layout.cellOfNode[n] === sourceCell;
  const b = compiled.nodes
    .filter((n) => !joined.has(n.idx) && plain(n.idx))
    .map((n) => ({ n: n.idx, d: Math.hypot(n.pos.x - pos.x, n.pos.y - pos.y) }))
    .filter(({ d }) => d >= 80)
    .sort((x, y) => x.d - y.d)[0]!;
  const path = [sourceCell];
  while (path.at(-1) !== demandCell) path.push(parent[path.at(-1)!]!);
  const demandPlaces = Object.values(city.places)
    .filter((p) => p.jobs > 0 && placeCell(p.id, 'in') === demandCell)
    .map((p) => ({ id: p.id, jobs: p.jobs }));
  const result: Propagation = {
    demandCell,
    sourceCell,
    distance: at,
    originPlace: origin.id,
    demandPlaces,
    from: compiled.nodes[a]!.id,
    to: compiled.nodes[b.n]!.id,
    path,
  };
  log(
    `demand cell ${demandCell} (${arrivals[demandCell]} car trips end there 07:00-09:00; O micro cells ${micro.length}, top ${micro
      .map((c) => arrivals[c]!)
      .sort((x, y) => y - x)
      .slice(0, 5)
      .join(
        ', ',
      )}), ${demandPlaces.length} places with jobs ${demandPlaces.reduce((s, p) => s + p.jobs, 0)}`,
  );
  log(
    `source cell ${sourceCell} at ${at} cells (${candidates.length} candidates), origin ${origin.id} (${origin.population} residents), street ${result.from} - ${result.to} ${b.d.toFixed(0)} m, path ${path.join(' ')} tiers ${path.map((c) => tiersO.cellTier[c]).join('')}`,
  );
  writeFileSync(scenarioFile!, JSON.stringify(result, null, 1));
  process.exit(0);
}

const propagation = scenarioFile
  ? (JSON.parse(readFileSync(scenarioFile, 'utf8')) as Propagation)
  : undefined;
// The new development's trips, the same for both tiers at a seed.
const newTrips: TripRequest[] = [];
if (edit && propagation) {
  const random = createRandom(seed).derive('propagation');
  const total = propagation.demandPlaces.reduce((s, p) => s + p.jobs, 0);
  for (let i = 0; i < tripCount; i++) {
    const id = `new:${i}`;
    let x = random.next() * total;
    const destination = propagation.demandPlaces.find((p) => (x -= p.jobs) < 0)!;
    newTrips.push({
      id,
      personId: null,
      originPlaceId: propagation.originPlace,
      destinationPlaceId: destination.id,
      departS: atH * 3600 + random.uniform(0, spanH * 3600),
      mode: 'car',
      legs: [{ mode: 'car', fromPlaceId: propagation.originPlace, toPlaceId: destination.id }],
      ...tripVehicle(id, scenario.demand, 'local'),
    });
  }
}
const trips = [...baseTrips, ...newTrips];
const firstNew = baseTrips.length;

const calibrationFile = `fixtures/projects/${place}/cells-calibration.json`;
const engine = createEngine();
engine.load({
  compiled,
  trips,
  scenario,
  population,
  ...(farField === 'cells' && {
    farFieldFocus: focusArea(focusO),
    ...(existsSync(calibrationFile) && {
      cellsCalibration: JSON.parse(readFileSync(calibrationFile, 'utf8')),
    }),
  }),
});
log(
  `${place} seed ${seed} ${farField} edit ${edit} close ${close ?? '-'}: trips ${trips.length} (new ${newTrips.length}), load ${((performance.now() - t0) / 1000).toFixed(1)} s`,
);

// An edit's city: the command's patch on the opened city, as the editor makes it but for the
// implicit garages the editor adds on its first commit (they would be a second edit).
const edited = (command: Command) => applyPatch(city, dispatch(city, command));
const wholeCompile = (next: City) => compileOpened(next, undefined, { detail }).validation;

// The edit's city, compiled whole, before the run (the patch at `atH` then costs only the engine).
let patched: CompiledCity | undefined;
const compileWall: Record<string, number> = {};
if (edit && propagation) {
  const w = performance.now();
  const result = wholeCompile(
    edited(
      drawRoadCommand(
        city,
        [
          { kind: 'node', nodeId: propagation.from, pos: city.nodes[propagation.from]!.pos },
          { kind: 'node', nodeId: propagation.to, pos: city.nodes[propagation.to]!.pos },
        ],
        { twoWay: true, lanes: 1, roadClass: 'residential', speedKph: 30 },
      ),
    ),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  patched = simView(result.compiled);
  compileWall.whole = (performance.now() - w) / 1000;
  log(
    `edit compiled in ${compileWall.whole.toFixed(1)} s: roads ${compiled.roads.length} -> ${patched.roads.length}`,
  );
}

const probeOf = () => engine.probe();
let probe = probeOf();
const n = probe.firstBus;
const demandSet = new Set(propagation?.demandPlaces.map((p) => p.id));
const toDemand = Uint8Array.from(trips, (t) => Number(demandSet.has(t.destinationPlaceId)));

// The cut roads, by id (an edit renumbers roads): entered from a road of another cell or the
// corridor layer, on the opening's cells.
const cutIds: string[] = [];
{
  const marked = new Uint8Array(compiled.roads.length);
  for (const m of compiled.movements) {
    const to = compiled.lanes[m.toLane]!.road;
    if (
      !marked[to] &&
      layout.cellOfRoad[compiled.lanes[m.fromLane]!.road] !== layout.cellOfRoad[to]
    ) {
      marked[to] = 1;
      cutIds.push(compiled.roads[to]!.id);
    }
  }
}
const cutSlot = new Map(cutIds.map((id, i) => [id, i]));
let slotOfRoad = Int32Array.from(compiled.roads, (r) => cutSlot.get(r.id) ?? -1);
const bins = Math.round(((untilH - 7) * 3600) / BIN_S);
const binOf = (timeS: number) => Math.min(bins - 1, Math.floor((timeS - 7 * 3600) / BIN_S));
const arrivalsAll = new Array<number>(bins).fill(0);
const arrivalsNew = new Array<number>(bins).fill(0);
const departedNew = new Array<number>(bins).fill(0);
const passesAll = new Uint32Array(cutIds.length * bins);
const passesNew = new Uint32Array(cutIds.length * bins);
const completedBins = new Array<number>(bins).fill(0);
const lastState = new Uint8Array(n);
const departed = new Uint8Array(n);
const trackedRoute: (object | null)[] = Array(n).fill(null);
const trackedStep = new Int32Array(n);

function observe() {
  const timeS = engine.timeS;
  const bin = binOf(timeS);
  const { state, route, routeStep } = probe;
  for (let id = 0; id < n; id++) {
    const st = state[id]!;
    if (st !== lastState[id]) {
      if (st === COMPLETED) {
        completedBins[bin]!++;
        if (toDemand[id]) arrivalsAll[bin]!++;
        if (id >= firstNew) arrivalsNew[bin]!++;
      }
      if (id >= firstNew && st === DRIVING && !departed[id]) {
        departed[id] = 1;
        departedNew[bin]!++;
      }
      lastState[id] = st;
    }
    const r = route[id];
    if ((st !== DRIVING && st !== QUEUED_DESTINATION) || !r) {
      trackedRoute[id] = null;
      continue;
    }
    const step = routeStep[id]!;
    if (trackedRoute[id] === r) {
      for (let k = trackedStep[id]! + 1; k <= step; k++) {
        const slot = slotOfRoad[r.roads[k]!]!;
        if (slot < 0) continue;
        passesAll[slot * bins + bin]!++;
        if (id >= firstNew) passesNew[slot * bins + bin]!++;
      }
    }
    trackedRoute[id] = r;
    trackedStep[id] = step;
  }
}

const failures: string[] = [];
function heldOnce(label: string) {
  const listed = probe.listed();
  let twice = 0;
  let offState = 0;
  for (let id = 0; id < n; id++) {
    const h =
      listed[id]! +
      Number((probe.queueRoad?.[id] ?? -1) !== -1) +
      Number((probe.recordCell?.[id] ?? -1) !== -1);
    if (h > 1) twice++;
    if (h && ![DRIVING, QUEUED_DESTINATION, IN_LOT].includes(probe.state[id]!)) offState++;
  }
  if (twice) failures.push(`${label}: ${twice} cars held twice`);
  if (offState) failures.push(`${label}: ${offState} cars held off the road`);
  return { twice, offState };
}
const tripSum = () => Object.values(engine.metrics().trips).reduce((a, b) => a + b, 0);

/** The census across a patch: what each car was, and the trips. */
function census() {
  return {
    state: probe.state.slice(0, n),
    trips: engine.metrics().trips,
    sum: tripSum(),
    records: engine.cellCounts()?.records ?? 0,
  };
}
function compareCensus(before: ReturnType<typeof census>, after: ReturnType<typeof census>) {
  let lost = 0;
  let stranded = 0;
  for (let id = 0; id < n; id++) {
    const was = before.state[id]!;
    const is = after.state[id]!;
    if (was === is) continue;
    if ((was === DRIVING || was === QUEUED_DESTINATION) && is === FAILED) stranded++;
    else if (!(
      (was === DRIVING || was === QUEUED_DESTINATION) &&
      (is === DRIVING || is === QUEUED_DESTINATION)
    ))
      lost++;
  }
  if (before.sum !== after.sum) failures.push(`patch: trips ${before.sum} -> ${after.sum}`);
  if (lost) failures.push(`patch: ${lost} cars changed state otherwise`);
  return {
    lost,
    stranded,
    tripsBefore: before.trips,
    tripsAfter: after.trips,
    records: [before.records, after.records],
    ...heldOnce('after the patch'),
  };
}

let patchRecord: Record<string, unknown> | undefined;
function patchEngine(next: CompiledCity, label: string) {
  const before = check ? census() : undefined;
  const c0 = engine.cellCounts();
  const w = performance.now();
  const result = engine.patch(next);
  const ms = performance.now() - w;
  probe = probeOf();
  slotOfRoad = Int32Array.from(next.roads, (r) => cutSlot.get(r.id) ?? -1);
  trackedRoute.fill(null);
  observe();
  const c1 = engine.cellCounts();
  patchRecord = {
    label,
    atH: +(engine.timeS / 3600).toFixed(4),
    ms: +ms.toFixed(0),
    result,
    editHandBacks: (c1?.editHandBacks ?? 0) - (c0?.editHandBacks ?? 0),
    editForced: (c1?.editForced ?? 0) - (c0?.editForced ?? 0),
    handedBackByTier:
      (c1?.handedBack ?? 0) -
      (c0?.handedBack ?? 0) -
      ((c1?.editHandBacks ?? 0) - (c0?.editHandBacks ?? 0)),
    pending: c1?.pendingHandBack,
    tiers: [c0?.tiers, c1?.tiers],
    ...(before && compareCensus(before, census())),
  };
  log(`patch ${label}: ${JSON.stringify(patchRecord)}`);
}

/** The cars (all tiers) with road `road` ahead of the one they are on, and the records. */
function ahead(road: number) {
  let cars = 0;
  let records = 0;
  for (let id = 0; id < n; id++) {
    const r = probe.route[id];
    if (!r || (probe.state[id] !== DRIVING && probe.state[id] !== QUEUED_DESTINATION)) continue;
    const step = probe.routeStep[id]!;
    if (r.roads.indexOf(road, step + 1) < 0) continue;
    cars++;
    if ((probe.recordCell?.[id] ?? -1) !== -1) records++;
  }
  return { cars, records };
}

let closing: Record<string, unknown> | undefined;
function closeRoad() {
  const counts = new Map<number, number>();
  const tiers = engine.cellCounts();
  for (let id = 0; id < n && close !== 'road'; id++) {
    const r = probe.route[id];
    if (!r || probe.state[id] !== DRIVING) continue;
    if (close === 'cell' && (probe.recordCell?.[id] ?? -1) === -1) continue;
    for (let k = probe.routeStep[id]! + 1; k < r.roads.length - 1; k++) {
      const road = r.roads[k]!;
      const c = layout.cellOfRoad[road]!;
      const wanted =
        close === 'cell'
          ? c >= 0 && tiers!.cellTier[c] === CELL
          : c < 0 && compiled.roads[road]!.roadClass === 'motorway';
      if (wanted) counts.set(road, (counts.get(road) ?? 0) + 1);
    }
  }
  const [road, count] = closeId
    ? [compiled.index.road.get(closeId)!, NaN]
    : [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]!;
  const id = compiled.roads[road]!.id;
  log(
    `closing ${id} (${compiled.roads[road]!.roadClass}, cell ${layout.cellOfRoad[road]}), ahead of ${count} cars`,
  );
  const plan = readCellIndex(read('cells/index.json')).plan;
  let w = performance.now();
  const recompiler = createCellRecompiler(city, plan, { detail });
  compileWall.cellsFirst = (performance.now() - w) / 1000;
  w = performance.now();
  const nextCity = edited({ kind: 'setRoadAccess', roadId: id, access: { all: 'no' } });
  const whole = wholeCompile(nextCity);
  compileWall.whole = (performance.now() - w) / 1000;
  if (!whole.ok) throw new Error(JSON.stringify(whole.diagnostics.slice(0, 3)));
  w = performance.now();
  const { result, recompiled } = recompiler.compile(nextCity);
  compileWall.cells = (performance.now() - w) / 1000;
  const difference = compileDifference(result, whole);
  log(
    `compile: whole ${compileWall.whole.toFixed(1)} s, by cell ${compileWall.cells.toFixed(1)} s (${recompiled?.length ?? 'all'} cells; first ${compileWall.cellsFirst.toFixed(1)} s), difference ${difference}`,
  );
  const next = simView((result as Extract<CompileResult, { ok: true }>).compiled);
  const before = ahead(road);
  patchEngine(next, `close ${id}`);
  const closed = next.index.road.get(id)!;
  closing = {
    road: id,
    roadClass: compiled.roads[road]!.roadClass,
    cell: layout.cellOfRoad[road],
    recompiled,
    differenceFromWhole: difference,
    ahead: [
      { atH: atH, ...before },
      { atH: engine.timeS / 3600, ...ahead(closed) },
    ],
  };
  return closed;
}
/** Where two compiles differ ('none': nowhere). */
function compileDifference(a: CompileResult, b: CompileResult) {
  if (!a.ok || !b.ok) return 'not compiled';
  return firstDifference(a.compiled, b.compiled) ?? 'none';
}

const w0 = performance.now();
const stepsPerS = Math.round(1 / (scenario.simParams.dtS ?? 0.1));
let step = 0;
let closedRoad = -1;
const minutes: unknown[] = [];
observe();
while (engine.timeS + 1e-8 < untilH * 3600) {
  if (!patchRecord && engine.timeS + 1e-8 >= atH * 3600) {
    if (patched) patchEngine(patched, 'new street');
    else if (close) closedRoad = closeRoad();
  }
  engine.step(1);
  step++;
  if (step % stepsPerS !== 0) continue;
  observe();
  const second = Math.round(engine.timeS);
  if (check && second % 60 === 0) heldOnce(`${(engine.timeS / 3600).toFixed(4)} h`);
  if (closedRoad >= 0 && second % 60 === 0)
    (closing!.ahead as unknown[]).push({
      atH: +(engine.timeS / 3600).toFixed(4),
      ...ahead(closedRoad),
    });
  if (second % 300 === 0) {
    const m = engine.metrics();
    const c = engine.cellCounts();
    minutes.push({
      atH: +(engine.timeS / 3600).toFixed(4),
      driving: m.trips.driving,
      completed: m.trips.completed,
      failed: m.trips.failed,
      records: c?.records,
    });
    if (second % 900 === 0)
      log(
        `${(engine.timeS / 3600).toFixed(3)} h  wall ${((performance.now() - w0) / 1000).toFixed(0)} s  driving ${m.trips.driving} completed ${m.trips.completed} failed ${m.trips.failed}${c ? `  records ${c.records} micro ${c.tiers[0]}` : ''}`,
      );
  }
}
const final = engine.metrics();
const sparse = (passes: Uint32Array) => {
  const outRoads: Record<string, number[]> = {};
  cutIds.forEach((id, slot) => {
    const row = Array.from(passes.subarray(slot * bins, slot * bins + bins));
    if (row.some((x) => x)) outRoads[id] = row;
  });
  return outRoads;
};
const newOutcome = { completed: 0, failed: 0, driving: 0, pending: 0 };
for (let id = firstNew; id < n; id++) {
  const st = probe.state[id]!;
  if (st === COMPLETED) newOutcome.completed++;
  else if (st === FAILED) newOutcome.failed++;
  else if (st === 0) newOutcome.pending++;
  else newOutcome.driving++;
}
const result = {
  place,
  seed,
  farField,
  edit,
  close,
  atH,
  untilH,
  tripCount: newTrips.length,
  propagation,
  binS: BIN_S,
  wallS: +((performance.now() - w0) / 1000).toFixed(1),
  compileWall,
  patch: patchRecord,
  closing,
  failures,
  completed: final.trips.completed,
  failed: final.trips.failed,
  failedByReason: final.failedByReason,
  newOutcome,
  arrivalsAll,
  arrivalsNew,
  departedNew,
  completedBins,
  minutes,
  cells: engine.cellCounts(),
  passesAll: sparse(passesAll),
  passesNew: sparse(passesNew),
};
log(
  `done: completed ${final.trips.completed} failed ${final.trips.failed} ${JSON.stringify(final.failedByReason)} new ${JSON.stringify(newOutcome)}, ${failures.length} failures${failures.length ? ': ' + failures.slice(0, 10).join('; ') : ''}`,
);
if (out) writeFileSync(out, JSON.stringify(result));
process.exit(0);
