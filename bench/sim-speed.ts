import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Session } from 'node:inspector/promises';
import os from 'node:os';
import { join } from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import process from 'node:process';
import { gunzipSync } from 'node:zlib';
import { generatePopulation, scheduleTrips } from '../src/demand';
import { createExportRecorder, tripRecords } from '../src/host/export-data';
import { simView } from '../src/host/sim-view';
import { detailCentre, detailTest, openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import { openProject } from '../src/project/open';
import { createEngine, STEP_PHASES, type StepTimers } from '../src/sim/engine';
import { DRIVING, IN_LOT, OFF_LANE, QUEUED_DESTINATION } from '../src/sim/vehicle';
import { focusArea, nextFocus } from '../src/sim/focus';
import { cellOfRoads, createCellsTrace } from './cells-trace';

// Sim speed on a bundled place as the app's worker runs it (TASK-523 sim speed): the archive
// opened and compiled as the app does (walk detail round the middle), the place's own scenario
// and population, then stepped one step at a time from the scenario's start to --until. After each
// step the export recorder observes (as the worker's play loop does), and every --metrics-every
// steps `metrics()` runs (the loop's tick: x5 asks it every 5 steps). Each 5 simulated minutes
// gives the step's p50 and p95 (engine alone, and with the worker's per-step work), the cars
// driving, and a timed `snapshot()` (the page asks one after each reply). The state hash is taken
// every --hash-every minutes (outside the timing). --profile <dir> writes a CPU profile of the
// 60 simulated seconds after each of --profile-at (hours) and a summary by engine phase;
// --alloc <dir> a sampling allocation profile over the same windows.
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/sim-speed.ts [--place luebeck-region] [--until 8.25] [--out result.json]
//     [--metrics-every 5] [--hash-every 15] [--profile <dir>] [--alloc <dir>] [--profile-at 7.5,8]
//     [--capped-focus]

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const place = option('place') ?? 'luebeck-region';
const untilH = Number(option('until') ?? 8.25);
const metricsEvery = Number(option('metrics-every') ?? 5);
const hashEveryS = Number(option('hash-every') ?? 15) * 60;
const profileDir = option('profile');
const allocDir = option('alloc');
const profileAt = (option('profile-at') ?? '7.5,8')
  .split(',')
  .map((h) => Number(h) * 3600)
  .sort((a, b) => a - b);
const profileS = Number(option('profile-s') ?? 60);
const out = option('out');
const outlierMs = Number(option('outlier-ms') ?? 300);
// The far field (`simParams.farField`), and a file for the accuracy check: each road's passes
// every whole hour and every trip's times at the end (bench/far-field-accuracy.ts compares two).
const farField = option('far-field') as 'micro' | 'meso' | 'cells' | undefined;
// Traffic cells (phase 2): with --far-field cells, the tiers' fixed focus is the camera's as the
// page gives it zoomed out over the walk detail's middle (`--capped-focus`'s), or with
// --cells-focus detail the place's whole opening walk detail, or with --cells-focus x0,y0,x1,y1 that
// box (a place without a walk detail, as a window); --cells <json> merges into
// `simParams.cells`, --calibration <file> is the place's fit of g (`cellsCalibration`; by default the
// place's own, fixtures/projects/<place>/cells-calibration.json, where it has one; none: the generic
// curve).
const cellsFocus = option('cells-focus') ?? 'capped';
const cellParams = JSON.parse(option('cells') ?? '{}') as Record<string, unknown>;
const placeCalibration = `fixtures/projects/${place}/cells-calibration.json`;
const calibrationFile =
  option('calibration') ??
  (farField === 'cells' && existsSync(placeCalibration) ? placeCalibration : undefined);
// --multi-rate core: `simParams.multiRate` (TASK-523, option 5b).
const multiRate = option('multi-rate') as 'off' | 'core' | undefined;
// --router overlay: `simParams.router` (traffic cells, phase 1); --seed n: the scenario's seed
// (the pass rule's reference runs, bench/cells-pass.ts).
const router = option('router') as 'search' | 'overlay' | undefined;
const seed = option('seed') === undefined ? undefined : Number(option('seed'));
const accuracyOut = option('accuracy');
// Traffic cells (phase 2): --demand f: the population made again at f times the scenario's persons
// a resident (the reference's 50 and 130 %); --trace: the accuracy file also gets each road's
// passes, each cell's accumulation and each road's queue per 5 minutes, and the cell crossings go
// to <accuracy file>.crossings.f32 (bench/cells-trace.ts).
const demandFactor = Number(option('demand') ?? 1);
const traceOn = args.includes('--trace');
// --capacity-from <micro accuracy file>: each far road discharges at least at its busiest 5-minute
// flow a lane in that micro run (`farFieldCapacity`), from the file's `passedBy5Min`; with
// --capacity-hourly, from its busiest hour times 1.25 instead (a 5-minute peak's rough estimate).
const capacityFrom = option('capacity-from');
const capacityHourly = args.includes('--capacity-hourly');
/** A 5-minute peak over its hour's mean, for --capacity-hourly. */
const PEAK_5MIN_FACTOR = 1.25;
// --low-priority: below-normal process priority, so a long run yields to the machine's other work.
if (args.includes('--low-priority')) os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
// --timers: the engine step's phase timers (`STEP_PHASES`, milliseconds a simulated second in each
// 5-minute line, and a slow step's phases), and a census of the vehicles at each line: the cars in
// the lanes by the tier of their road's cell and their step on their route, those of the cells and
// the queue tier, and the buses. The timers read the clock only: the run and its hashes are the same.
const timers = args.includes('--timers');
const phaseMs = new Float64Array(STEP_PHASES.length);
const binPhaseMs = new Float64Array(STEP_PHASES.length);
if (timers)
  (globalThis as { __stepTimers?: StepTimers }).__stepTimers = {
    now: () => performance.now(),
    ms: phaseMs,
  };
const routeCounts: Record<string, number> = {};
(globalThis as { __routeCounts?: Record<string, number> }).__routeCounts = routeCounts;
interface Outlier {
  simH: number;
  stepMs: number;
  observeMs: number;
  metricsMs: number;
  startMs: number;
  phases: string;
  gcMs?: number;
  gc?: string;
}
const outliers: Outlier[] = [];
const pendingOutliers: Outlier[] = [];
const gcs: { startTime: number; duration: number; kind: number }[] = [];
new PerformanceObserver((list) => {
  for (const e of list.getEntries())
    gcs.push({
      startTime: e.startTime,
      duration: e.duration,
      kind: (e.detail as { kind: number }).kind,
    });
}).observe({ entryTypes: ['gc'] });
const gcKinds: Record<number, string> = { 1: 'minor', 2: 'major', 4: 'incremental', 8: 'weakcb' };
function settleOutliers() {
  for (const o of pendingOutliers.splice(0)) {
    const end = o.startMs + o.stepMs + o.observeMs + o.metricsMs;
    const hits = gcs.filter((g) => g.startTime < end && g.startTime + g.duration > o.startMs);
    o.gcMs = +hits.reduce((sum, g) => sum + g.duration, 0).toFixed(1);
    o.gc = hits.map((g) => `${gcKinds[g.kind] ?? g.kind} ${g.duration.toFixed(0)}`).join(', ');
    outliers.push(o);
    log(
      `OUTLIER ${o.simH.toFixed(4)} h  step ${o.stepMs.toFixed(0)} observe ${o.observeMs.toFixed(0)} metrics ${o.metricsMs.toFixed(0)} ms  gc ${o.gcMs} (${o.gc})  ${o.phases}`,
    );
  }
  const bigGc = gcs.filter((g) => g.duration >= 100);
  for (const g of bigGc)
    log(
      `GC ${gcKinds[g.kind] ?? g.kind} ${g.duration.toFixed(0)} ms at wall ${(g.startTime / 1000).toFixed(1)} s`,
    );
  gcs.length = 0;
}
const log = (line: string) => console.info(line);

const dir = new URL(`../fixtures/projects/${place}/`, import.meta.url);
const read = (file: string) =>
  gunzipSync(readFileSync(new URL(`${file}.gz`, dir))).toString('utf8');

let t0 = performance.now();
const opened = await openProject(read('core.cityflows.json'), { tile: async (f) => read(f) });
if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
const detail = openingDetail(Object.values(opened.project.city.nodes).map(({ pos }) => pos));
const { city, validation } = compileOpened(opened.project.city, undefined, detail && { detail });
if (!validation.ok) throw new Error(JSON.stringify(validation.diagnostics.slice(0, 3)));
const opening = opened.project.scenarios[0]!;
const scenario =
  farField || multiRate || router || seed !== undefined
    ? {
        ...opening,
        ...(seed !== undefined && { seed }),
        simParams: {
          ...opening.simParams,
          ...(farField && { farField }),
          ...(multiRate && { multiRate }),
          ...(router && { router }),
          ...(farField === 'cells' && { cells: cellParams }),
        },
      }
    : opening;
const population =
  demandFactor !== 1
    ? generatePopulation(opened.project.city, {
        ...scenario.demand,
        personsPerResident: scenario.demand.personsPerResident * demandFactor,
      })
    : (opened.project.population ?? generatePopulation(city, scenario.demand));
const trips = scheduleTrips(city, population, scenario, validation.compiled);
const compiled = simView(validation.compiled);
const openS = (performance.now() - t0) / 1000;
t0 = performance.now();
const engine = createEngine();
/** Each road's busiest 5-minute flow a lane in a micro run, vehicles a second, by road id. */
function capacityByRoad(file: string) {
  const reference = JSON.parse(readFileSync(file, 'utf8')) as {
    passedBy5Min?: Record<string, number[]>;
    passedByHour: Record<string, number[]>;
    startH: number;
  };
  const bins = Object.entries(
    capacityHourly
      ? { [reference.startH.toFixed(2)]: [], ...reference.passedByHour }
      : (reference.passedBy5Min ?? {}),
  ).sort(([a], [b]) => +a - +b);
  if (bins.length < 2)
    throw new Error(`${file}: no ${capacityHourly ? 'hourly' : '5-minute'} passes`);
  const factor = capacityHourly ? PEAK_5MIN_FACTOR : 1;
  const capacity: Record<string, number> = {};
  for (const [r, road] of compiled.roads.entries()) {
    let peak = 0;
    for (let b = 1; b < bins.length; b++) {
      const [fromH, before] = bins[b - 1]!;
      const [toH, after] = bins[b]!;
      peak = Math.max(peak, (after[r]! - (before[r] ?? 0)) / ((+toH - +fromH) * 3600));
    }
    if (peak > 0) capacity[road.id] = (factor * peak) / Math.max(1, road.lanes.length);
  }
  return capacity;
}
const farFieldCapacity = capacityFrom ? capacityByRoad(capacityFrom) : undefined;
// --capacity-out <file>: the capacities used, by road id (to compare the two estimates).
if (farFieldCapacity && option('capacity-out'))
  writeFileSync(option('capacity-out')!, JSON.stringify(farFieldCapacity));
if (farFieldCapacity)
  log(`capacity from ${capacityFrom}: ${Object.keys(farFieldCapacity).length} roads`);
// --capped-focus (Phase E): the far field's focus as the page gives a zoomed-out view (capped at
// `FOCUS_MAX_M` a side, `nextFocus`) round the walk detail's middle, not the whole walk detail.
const capped =
  (args.includes('--capped-focus') || (farField === 'cells' && cellsFocus === 'capped')) && detail
    ? (({ x, y }) =>
        nextFocus({ minX: x - 5000, minY: y - 5000, maxX: x + 5000, maxY: y + 5000 }, null))(
        detailCentre(detail),
      )
    : undefined;
engine.load({
  compiled,
  trips,
  scenario,
  population,
  ...(farFieldCapacity && { farFieldCapacity }),
  ...(farField === 'cells' &&
    (capped || /^-?[\d.]+(,-?[\d.]+){3}$/.test(cellsFocus)) && {
      farFieldFocus: focusArea(
        capped ??
          (([minX, minY, maxX, maxY]) => ({ minX, minY, maxX, maxY }))(
            cellsFocus.split(',').map(Number) as [number, number, number, number],
          ),
      ),
    }),
  ...(calibrationFile && { cellsCalibration: JSON.parse(readFileSync(calibrationFile, 'utf8')) }),
});
if (engine.cellCounts()) log(`cells ${JSON.stringify(engine.cellCounts())}`);
if (capped) {
  engine.setFocus(capped);
  log(`capped focus ${JSON.stringify(capped)}: ${focusArea(capped).cells.length} cells`);
}
const recorder = createExportRecorder(engine, compiled);
const trace = traceOn ? createCellsTrace(engine, compiled) : undefined;
const passesBy5Min: Record<string, number[]> = {};
const accumulationBy5Min: Record<string, number[]> = {};
const throughBy5Min: Record<string, number[]> = {};
const queuesBy5Min: Record<string, Record<number, number>> = {};
const exitQueuesBy5Min: Record<string, Record<number, number>> = {};
const inFocus = detail && detailTest(detail);
const loadS = (performance.now() - t0) / 1000;
const dtS = scenario.simParams.dtS ?? 0.1;
log(
  `${place}: persons ${population.length}, trips ${trips.length}, dt ${dtS} s, from ${(engine.timeS / 3600).toFixed(2)} h; open ${openS.toFixed(1)} s, engine load ${loadS.toFixed(1)} s, heap ${(process.memoryUsage().heapUsed / 1e6).toFixed(0)} MB`,
);

const quantile = (values: Float64Array | number[], q: number) => {
  const sorted = Float64Array.from(values).sort();
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]! : NaN;
};

/** The roads' cells for --timers' census (the cells' partition, -1 the corridor). */
const censusCells = timers ? cellOfRoads(compiled).cell : null;
/** --timers: where the vehicles are (see the option). */
function census() {
  const probe = engine.probe();
  const tier = engine.cellCounts()?.cellTier;
  const out: Record<string, number> = {};
  const add = (key: string) => (out[key] = (out[key] ?? 0) + 1);
  for (let id = 0; id < probe.count; id++) {
    const st = probe.state[id]!;
    if (st === IN_LOT) {
      add('in a lot');
      continue;
    }
    if (st === QUEUED_DESTINATION) {
      add('queued at the destination');
      continue;
    }
    if (st !== DRIVING) continue;
    if (id >= probe.firstBus) {
      add('buses');
      continue;
    }
    if ((probe.recordCell?.[id] ?? -1) >= 0) {
      add('cell records');
      continue;
    }
    if ((probe.queueRoad?.[id] ?? -1) >= 0) {
      add('queue tier');
      continue;
    }
    const lane = probe.lane[id]!;
    if (lane === OFF_LANE || lane < 0) {
      add('off the lanes');
      continue;
    }
    const road = compiled.lanes[lane]!.road;
    const c = censusCells![road]!;
    const route = probe.route[id];
    const step = probe.routeStep[id]!;
    const place = !route
      ? 'no route'
      : step === 0
        ? 'first road'
        : step >= route.roads.length - 1
          ? 'last road'
          : 'on its way';
    const where =
      c < 0
        ? 'corridor'
        : !tier
          ? 'lanes'
          : (['micro cell', 'ring cell', 'coarse cell'][tier[c]!] ?? 'cell');
    add(`lanes, ${where}, ${place}`);
  }
  return out;
}

interface Bin {
  untilH: number;
  /** --timers: each step phase's milliseconds a simulated second, and the vehicles' census. */
  phases?: Record<string, number>;
  census?: Record<string, number>;
  driving: number;
  /** Vehicles on the road inside the walk detail (the focus). */
  inDetail: number;
  walkers: number;
  stepP50: number;
  stepP95: number;
  workerP50: number;
  workerP95: number;
  observeMean: number;
  metricsMean: number;
  snapshotMs: number;
  /** The fastest full snapshot of the nine, and the vehicle loop alone (median), ms. */
  snapDetail: string;
  simPerWall: number;
  /** TASK-523: the process's user CPU time over the steps, ms a simulated second (less
   * sensitive than wall time to other load on the machine; GC threads included). */
  cpuMsPerSimS: number;
  heapMB: number;
  rssMB: number;
  cells?: ReturnType<typeof engine.cellCounts>;
  hash?: string;
}
const bins: Bin[] = [];
const binS = 300;
const binSteps = Math.round(binS / dtS);
const stepMs = new Float64Array(binSteps);
const workerMs = new Float64Array(binSteps);
let observeSum = 0,
  metricsSum = 0,
  metricsCalls = 0,
  k = 0,
  stepCpuUs = 0,
  wallStart = performance.now(),
  nextHashS = engine.timeS + hashEveryS,
  stepCount = 0;
const hashes: string[] = [];
let parked: number | undefined;
const passedByHour: Record<string, number[]> = {};
/** Each road's passes by the end of each 5-minute bin (the far field's capacities per road). */
const passedBy5Min: Record<string, number[]> = {};
let nextHourS = Math.floor(engine.timeS / 3600 + 1) * 3600;

const session = profileDir || allocDir ? new Session() : undefined;
session?.connect();
if (profileDir) {
  mkdirSync(profileDir, { recursive: true });
  await session!.post('Profiler.enable');
  await session!.post('Profiler.setSamplingInterval', { interval: 200 });
}
if (allocDir) {
  mkdirSync(allocDir, { recursive: true });
  await session!.post('HeapProfiler.enable');
}
let profiling: { atS: number; endS: number } | undefined;
const pendingProfiles = [...profileAt];

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  hitCount?: number;
  children?: number[];
  selfSize?: number;
}
const frameKey = ({ functionName, url, lineNumber }: ProfileNode['callFrame']) =>
  `${functionName || '(anon)'} ${url.replace(/^.*\/(src|bench)\//, '$1/')}:${lineNumber + 1}`;

/** Inclusive time of the engine step's direct callees, and the top self times. */
function summarizeCpu(profile: { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] }) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const selfUs = new Map<number, number>();
  profile.samples.forEach((id, i) =>
    selfUs.set(id, (selfUs.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)),
  );
  const inclusive = (n: ProfileNode): number =>
    (selfUs.get(n.id) ?? 0) + (n.children ?? []).reduce((s, c) => s + inclusive(byId.get(c)!), 0);
  const phases = new Map<string, number>();
  const harness = new Map<string, number>();
  const self = new Map<string, number>();
  let total = 0;
  const walk = (n: ProfileNode, inStep: boolean) => {
    const key = frameKey(n.callFrame);
    const us = selfUs.get(n.id) ?? 0;
    total += us;
    if (us) self.set(key, (self.get(key) ?? 0) + us);
    // The run's step (the engine's `step` wraps it).
    const isStep =
      n.callFrame.functionName === 'step' &&
      n.callFrame.url.endsWith('sim/engine.ts') &&
      !(n.children ?? []).some((c) => {
        const f = byId.get(c)!.callFrame;
        return f.functionName === 'step' && f.url.endsWith('sim/engine.ts');
      });
    if (isStep && !inStep) {
      phases.set('(step self)', (phases.get('(step self)') ?? 0) + us);
      for (const c of n.children ?? []) {
        const child = byId.get(c)!;
        const ck = frameKey(child.callFrame);
        phases.set(ck, (phases.get(ck) ?? 0) + inclusive(child));
      }
    }
    if (
      !inStep &&
      !isStep &&
      /\b(observe|metrics|snapshot|stateHash)\b/.test(n.callFrame.functionName) &&
      n.callFrame.url.includes('/src/')
    )
      harness.set(key, (harness.get(key) ?? 0) + inclusive(n));
    for (const c of n.children ?? []) walk(byId.get(c)!, inStep || isStep);
  };
  walk(profile.nodes[0]!, false);
  const top = (m: Map<string, number>, n: number) =>
    [...m]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([key, us]) => ({ key, ms: Math.round(us / 1000), share: +(us / total).toFixed(3) }));
  return {
    totalMs: Math.round(total / 1000),
    phases: top(phases, 30),
    harness: top(harness, 10),
    self: top(self, 40),
  };
}

function summarizeAlloc(
  profile: { head: ProfileNode & { children: ProfileNode[] } },
  wallS: number,
) {
  const self = new Map<string, number>();
  let total = 0;
  const walk = (n: ProfileNode & { children: ProfileNode[] }) => {
    const key = frameKey(n.callFrame);
    total += n.selfSize ?? 0;
    if (n.selfSize) self.set(key, (self.get(key) ?? 0) + n.selfSize);
    for (const c of n.children) walk(c as ProfileNode & { children: ProfileNode[] });
  };
  walk(profile.head);
  return {
    totalMB: Math.round(total / 1e6),
    mbPerWallS: +(total / 1e6 / wallS).toFixed(1),
    top: [...self]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40)
      .map(([key, bytes]) => ({ key, mb: +(bytes / 1e6).toFixed(1) })),
  };
}

const profiles: unknown[] = [];
let profileWall = 0;
const untilS = untilH * 3600;
while (engine.timeS + 1e-8 < untilS) {
  if (!profiling && pendingProfiles.length && engine.timeS + 1e-8 >= pendingProfiles[0]!) {
    const atS = pendingProfiles.shift()!;
    profiling = { atS, endS: engine.timeS + profileS };
    if (profileDir) await session!.post('Profiler.start');
    if (allocDir)
      await session!.post('HeapProfiler.startSampling', {
        samplingInterval: 32768,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
    profileWall = performance.now();
  }
  phaseMs.fill(0);
  const s0 = performance.now();
  const c0 = process.cpuUsage();
  engine.step(1);
  stepCpuUs += process.cpuUsage(c0).user;
  const s1 = performance.now();
  if (timers) for (let i = 0; i < phaseMs.length; i++) binPhaseMs[i]! += phaseMs[i]!;
  recorder.observe();
  if (trace && stepCount % 10 === 9) trace.observe();
  const s2 = performance.now();
  let s3 = s2;
  if (++stepCount % metricsEvery === 0) {
    engine.metrics();
    s3 = performance.now();
    metricsSum += s3 - s2;
    metricsCalls++;
  }
  if (s3 - s0 >= outlierMs) {
    const phases = [...phaseMs]
      .map((ms, i) => [STEP_PHASES[i]!, ms] as const)
      .filter(([, ms]) => ms >= 5)
      .sort((a, b) => b[1] - a[1])
      .map(([name, ms]) => `${name} ${ms.toFixed(0)}`)
      .join(', ');
    pendingOutliers.push({
      simH: engine.timeS / 3600,
      stepMs: s1 - s0,
      observeMs: s2 - s1,
      metricsMs: s3 - s2,
      startMs: s0,
      phases,
    });
  }
  stepMs[k] = s1 - s0;
  workerMs[k] = s3 - s0;
  observeSum += s2 - s1;
  k++;
  if (profiling && engine.timeS + 1e-8 >= profiling.endS) {
    const wallS = (performance.now() - profileWall) / 1000;
    const label = `${(profiling.atS / 3600).toFixed(2)}h`;
    if (profileDir) {
      const { profile } = await session!.post('Profiler.stop');
      writeFileSync(join(profileDir, `cpu-${label}.cpuprofile`), JSON.stringify(profile));
      const summary = summarizeCpu(profile as never);
      writeFileSync(join(profileDir, `cpu-${label}.json`), JSON.stringify(summary, null, 1));
      profiles.push({ at: label, wallS, cpu: summary });
      log(`profile ${label}: ${wallS.toFixed(1)} s wall`);
      for (const p of summary.phases.slice(0, 16))
        log(
          `  ${String(p.ms).padStart(7)} ms ${(p.share * 100).toFixed(1).padStart(5)}%  ${p.key}`,
        );
    }
    if (allocDir) {
      const { profile } = await session!.post('HeapProfiler.stopSampling');
      const summary = summarizeAlloc(profile as never, wallS);
      writeFileSync(join(allocDir, `alloc-${label}.json`), JSON.stringify(summary, null, 1));
      profiles.push({ at: label, wallS, alloc: summary });
      log(`alloc ${label}: ${summary.totalMB} MB, ${summary.mbPerWallS} MB/s`);
      for (const a of summary.top.slice(0, 12)) log(`  ${String(a.mb).padStart(8)} MB  ${a.key}`);
    }
    profiling = undefined;
  }
  if (k === binSteps || engine.timeS + 1e-8 >= untilS) {
    const wallS = (performance.now() - wallStart) / 1000;
    const steps = stepMs.subarray(0, k);
    const worker = workerMs.subarray(0, k);
    const m = engine.metrics();
    // The page's snapshot (the worker's options: parked cars only when they changed), the
    // median of nine.
    const snapTimes: number[] = [];
    let snap = engine.snapshot();
    for (let i = 0; i < 9; i++) {
      const sn0 = performance.now();
      snap = engine.snapshot(undefined, { parkedRevision: snap.parkedCars?.revision ?? parked });
      snapTimes.push(performance.now() - sn0);
      parked = snap.parkedCars?.revision ?? parked;
    }
    const snapshotMs = quantile(snapTimes, 0.5);
    // Where the snapshot's time goes: its fastest of the nine, and the vehicle loop alone
    // (`vehiclesOnly`, median of nine). Outside the step's CPU time.
    const vehTimes: number[] = [];
    for (let i = 0; i < 9; i++) {
      const sv0 = performance.now();
      engine.snapshot(undefined, { vehiclesOnly: true });
      vehTimes.push(performance.now() - sv0);
    }
    const snapDetail = `${Math.min(...snapTimes).toFixed(2)}/${quantile(vehTimes, 0.5).toFixed(2)}`;
    let inDetail = 0;
    for (let i = 0; i < snap.count; i++)
      if (inFocus?.({ x: snap.x[i]!, y: snap.y[i]! }) ?? true) inDetail++;
    const bin: Bin = {
      untilH: +(engine.timeS / 3600).toFixed(3),
      driving: m.trips.driving,
      inDetail,
      walkers: m.walkers?.active ?? 0,
      stepP50: +quantile(steps, 0.5).toFixed(2),
      stepP95: +quantile(steps, 0.95).toFixed(2),
      workerP50: +quantile(worker, 0.5).toFixed(2),
      workerP95: +quantile(worker, 0.95).toFixed(2),
      observeMean: +(observeSum / k).toFixed(3),
      metricsMean: +(metricsSum / Math.max(1, metricsCalls)).toFixed(2),
      snapshotMs: +snapshotMs.toFixed(2),
      snapDetail,
      simPerWall: +((k * dtS) / wallS).toFixed(2),
      cpuMsPerSimS: +(stepCpuUs / 1000 / (k * dtS)).toFixed(1),
      heapMB: Math.round(process.memoryUsage().heapUsed / 1e6),
      rssMB: Math.round(process.memoryUsage().rss / 1e6),
      ...(engine.cellCounts() && { cells: engine.cellCounts() }),
    };
    if (trace) {
      const key = bin.untilH.toFixed(3);
      passesBy5Min[key] = trace.passes();
      const { meanAccumulation, meanThrough, queues, exitQueues } = trace.bin();
      accumulationBy5Min[key] = meanAccumulation;
      throughBy5Min[key] = meanThrough;
      queuesBy5Min[key] = queues;
      exitQueuesBy5Min[key] = exitQueues;
    }
    if (Object.keys(routeCounts).length) {
      log(`routes ${JSON.stringify(routeCounts)}`);
      for (const key of Object.keys(routeCounts)) delete routeCounts[key];
    }
    if (engine.timeS + 1e-8 >= nextHashS || engine.timeS + 1e-8 >= untilS) {
      bin.hash = engine.stateHash();
      hashes.push(`${bin.untilH}:${bin.hash}`);
      nextHashS += hashEveryS;
    }
    bins.push(bin);
    if (accuracyOut)
      passedBy5Min[bin.untilH.toFixed(3)] = recorder.roadStats().map((stat) => stat.vehiclesPassed);
    if (accuracyOut && engine.timeS + 1e-8 >= nextHourS) {
      passedByHour[(engine.timeS / 3600).toFixed(2)] = recorder
        .roadStats()
        .map((stat) => stat.vehiclesPassed);
      nextHourS += 3600;
    }
    if (timers) {
      bin.phases = Object.fromEntries(
        STEP_PHASES.map((name, i) => [name, +(binPhaseMs[i]! / (k * dtS)).toFixed(2)]),
      );
      bin.census = census();
      binPhaseMs.fill(0);
    }
    log(
      `${bin.untilH.toFixed(3)} h  driving ${bin.driving} (${bin.inDetail} in focus)  step p50 ${bin.stepP50} p95 ${bin.stepP95} ms  worker p50 ${bin.workerP50} p95 ${bin.workerP95}  observe ${bin.observeMean}  metrics ${bin.metricsMean}  snapshot ${bin.snapshotMs} (min/veh ${bin.snapDetail})  x${bin.simPerWall}  cpu ${bin.cpuMsPerSimS} ms/sim-s  heap ${bin.heapMB} rss ${bin.rssMB} MB${bin.cells ? `  records ${bin.cells.records} (${bin.cells.waiting} waiting)` : ''}${bin.hash ? '  hash ' + bin.hash : ''}`,
    );
    if (bin.phases)
      log(
        `  phases ms/sim-s: ${Object.entries(bin.phases)
          .map(([name, ms]) => `${name} ${ms}`)
          .join(', ')}; census ${JSON.stringify(bin.census)}`,
      );
    await new Promise((resolve) => setImmediate(resolve));
    settleOutliers();
    k = stepCpuUs = 0;
    observeSum = metricsSum = metricsCalls = 0;
    wallStart = performance.now();
  }
}
// The run's key: the commit it ran on (and whether the tree differed) and the demand, so a micro
// reference is reused only for the same trips (lead, 2026-12-13: cache the micro reference).
const git = (...command: string[]) => spawnSync('git', command, { encoding: 'utf8' }).stdout.trim();
if (accuracyOut)
  writeFileSync(
    accuracyOut,
    JSON.stringify({
      key: {
        commit: git('rev-parse', '--short=8', 'HEAD'),
        dirty: git('status', '--porcelain', '--', 'src') !== '',
        demand: createHash('sha256').update(JSON.stringify(trips)).digest('hex').slice(0, 16),
        trips: trips.length,
      },
      hashes,
      farField: scenario.simParams.farField ?? 'micro',
      multiRate: scenario.simParams.multiRate ?? 'off',
      router: scenario.simParams.router ?? 'search',
      seed: scenario.seed,
      startH: opening.startS / 3600,
      untilH,
      passedByHour,
      passedBy5Min,
      demandFactor,
      ...(trace && {
        cellCount: trace.cellCount,
        cellOfRoad: Array.from(trace.cell),
        cut: trace.cut(),
        ...(engine.cellCounts() && { cellTier: engine.cellCounts()!.cellTier }),
        passesBy5Min,
        accumulationBy5Min,
        throughBy5Min,
        queuesBy5Min,
        exitQueuesBy5Min,
      }),
      trips: tripRecords(engine, trips).map((trip) => [
        trip.departure,
        trip.arrival,
        trip.delay === null || trip.travelTime === null ? null : trip.travelTime - trip.delay,
      ]),
    }),
  );
if (accuracyOut && trace) writeFileSync(`${accuracyOut}.crossings.f32`, trace.crossings());
const stats = recorder.roadStats();
const roadStatsHash = createHash('sha256').update(JSON.stringify(stats)).digest('hex').slice(0, 16);
const final = engine.metrics();
log(
  `done: completed ${final.trips.completed} failed ${final.trips.failed} ${JSON.stringify(Object.fromEntries(Object.entries(final.failedByReason).filter(([, n]) => n)))}  hashes ${hashes.join(' ')}  roadStats ${roadStatsHash}`,
);
if (out)
  writeFileSync(
    out,
    JSON.stringify(
      {
        place,
        persons: population.length,
        trips: trips.length,
        openS,
        loadS,
        bins,
        hashes,
        roadStatsHash,
        completed: final.trips.completed,
        outliers,
        profiles,
      },
      null,
      1,
    ),
  );
process.exit(0);
