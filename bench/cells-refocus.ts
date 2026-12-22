import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync } from 'node:zlib';
import { generatePopulation, scheduleTrips } from '../src/demand';
import { simView } from '../src/host/sim-view';
import { detailCentre, openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import { openProject } from '../src/project/open';
import { CELL, cellLayout, cellTiers, DEFAULT_CELL_PARAMS, MICRO } from '../src/sim/cells';
import { createEngine } from '../src/sim/engine';
import { focusArea, nextFocus, type Bounds } from '../src/sim/focus';
import { DRIVING, IN_LOT, QUEUED_DESTINATION } from '../src/sim/vehicle';
import { createCellsTrace } from './cells-trace';

// Traffic cells, phase 3 (docs/decisions/2026-12-17-traffic-cells.md, section 14): the region with
// the tiers following a scripted focus, for the conservation checks, the settling measure and the
// opening at a later time.
// - Foci are named by a centre, local metres from the walk detail's middle: `O` (0,0, the old
//   town, phase 2's focus), `S` (the suburb, --suburb x,y), or `x,y`. Each is the focus the page
//   gives a zoomed-out view there (`nextFocus` of a 10 km view: 4 km a side).
// - --focus F: the focus from the start; --path h=F,h=F,...: the focus moves at those hours;
//   --random-moves s: a random focus (in the region's square) every s simulated seconds.
// - --check: at each change the census before and after (each car's state, route and end, the tier
//   holding it, every trip state, person and facility) must be equal, and every minute each car on
//   the road must be held by exactly one tier; failures are counted and listed.
// - --warm h: from the start to h with no cell micro (`warmUp`), timed; --far-field micro times the
//   same span all micro.
// - --measure: each simulated minute, per cell (of the micro cells of O and S): passes on its roads,
//   its cars (all tiers, the trace's accumulation), queued cars (slower than 0.5 m/s within 50 m of
//   their lane's end) and the mean speed of its cars on lanes (bench/cells-settle.ts reads them).
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/cells-refocus.ts [--seed 1] [--until 8.25] [--focus O] [--path 7.5=S,7.8333=O]
//     [--check] [--measure] [--warm 8] [--far-field micro] [--out result.json]

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const place = option('place') ?? 'luebeck-region';
const seed = Number(option('seed') ?? 1);
const untilH = Number(option('until') ?? 8.25);
const farField = (option('far-field') ?? 'cells') as 'micro' | 'cells';
const warmH = option('warm') === undefined ? undefined : Number(option('warm'));
const check = args.includes('--check');
const measure = args.includes('--measure');
const randomMovesS = option('random-moves') === undefined ? 0 : Number(option('random-moves'));
const suburb = (option('suburb') ?? '0,5000').split(',').map(Number) as [number, number];
const out = option('out');
const log = (line: string) => console.info(line);

const dir = new URL(`../fixtures/projects/${place}/`, import.meta.url);
const read = (file: string) =>
  gunzipSync(readFileSync(new URL(`${file}.gz`, dir))).toString('utf8');
const t0 = performance.now();
const opened = await openProject(read('core.cityflows.json'), { tile: async (f) => read(f) });
if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
const detail = openingDetail(Object.values(opened.project.city.nodes).map(({ pos }) => pos))!;
const { validation } = compileOpened(opened.project.city, undefined, { detail });
if (!validation.ok) throw new Error(JSON.stringify(validation.diagnostics.slice(0, 3)));
const opening = opened.project.scenarios[0]!;
const scenario = {
  ...opening,
  seed,
  simParams: {
    ...opening.simParams,
    farField,
    // --cells lookahead=1,dwellS=30: cell params over the defaults. The tiers follow the camera
    // here (Track 3: off by default), the behaviour this bench measures; followCamera=0 turns it off.
    ...(farField === 'cells' && {
      cells: {
        followCamera: true,
        ...Object.fromEntries(
          (option('cells') ?? '')
            .split(',')
            .filter(Boolean)
            .map((pair) => {
              const [key, value] = pair.split('=');
              return [key!, Number(value)];
            }),
        ),
      },
    }),
  },
};
const population =
  opened.project.population ?? generatePopulation(opened.project.city, scenario.demand);
const trips = scheduleTrips(opened.project.city, population, scenario, validation.compiled);
const compiled = simView(validation.compiled);
const middle = detailCentre(detail);
const focusOf = (name: string): Bounds => {
  const [dx, dy] = name === 'O' ? [0, 0] : name === 'S' ? suburb : name.split(',').map(Number);
  const x = middle.x + dx!,
    y = middle.y + dy!;
  return nextFocus({ minX: x - 5000, minY: y - 5000, maxX: x + 5000, maxY: y + 5000 }, null);
};
const startFocus = focusOf(option('focus') ?? 'O');
const path = (option('path') ?? '')
  .split(',')
  .filter(Boolean)
  .map((step) => {
    const [h, name] = step.split('=');
    return { atS: Number(h) * 3600, name: name!, bounds: focusOf(name!) };
  });
// --pan 7.75-7.8333=S:O: the focus pans from S to O over that time, a step every 30 simulated
// seconds (as the page sends a new focus when the view leaves the last one), O at the end.
if (option('pan')) {
  const [span, ends] = option('pan')!.split('=');
  const [fromH, toH] = span!.split('-').map(Number);
  const offset = (name: string) =>
    name === 'O' ? [0, 0] : name === 'S' ? suburb : name.split(',').map(Number);
  const [a, b] = ends!.split(':').map(offset);
  const steps = Math.max(1, Math.round(((toH! - fromH!) * 3600) / 30));
  for (let i = 1; i <= steps; i++) {
    const f = i / steps;
    const name = `${Math.round(a![0]! + f * (b![0]! - a![0]!))},${Math.round(a![1]! + f * (b![1]! - a![1]!))}`;
    path.push({ atS: (fromH! + f * (toH! - fromH!)) * 3600, name, bounds: focusOf(name) });
  }
  path.sort((x, y) => x.atS - y.atS);
}
// --candidates "x,y;x,y": each candidate suburb's micro cells, their overlap with O's micro and
// ring cells, its lane-km and the trips that start or end in its focus, then exit.
if (option('candidates')) {
  const params = { ...DEFAULT_CELL_PARAMS };
  const layout = cellLayout(compiled, params);
  const tiersO = cellTiers(compiled, focusArea(focusOf('O')), params, layout);
  const placeAt = new Map(compiled.places.map((p) => [p.id, p]));
  for (const name of option('candidates')!.split(';')) {
    const bounds = focusOf(name);
    const tiers = cellTiers(compiled, focusArea(bounds), params, layout);
    const micro = [...tiers.cellTier.keys()].filter((c) => tiers.cellTier[c] === MICRO);
    const inBox = (id: string) => {
      const p = placeAt.get(id)?.centroid;
      return (
        !!p && p.x >= bounds.minX && p.x <= bounds.maxX && p.y >= bounds.minY && p.y <= bounds.maxY
      );
    };
    const touching = trips.filter(
      (t) => t.departS < 8.25 * 3600 && (inBox(t.originPlaceId) || inBox(t.destinationPlaceId)),
    ).length;
    log(
      `${name}: micro ${micro.length}, of them micro or queue round O ${micro.filter((c) => tiersO.cellTier[c] !== CELL).length}, lane-km ${(micro.reduce((s, c) => s + layout.laneM[c]!, 0) / 1000).toFixed(0)}, trips before 08:15 from or to it ${touching}`,
    );
  }
  process.exit(0);
}
const calibrationFile = `fixtures/projects/${place}/cells-calibration.json`;
const engine = createEngine();
engine.load({
  compiled,
  trips,
  scenario,
  population,
  ...(farField === 'cells' && {
    farFieldFocus: focusArea(startFocus),
    ...(existsSync(calibrationFile) && {
      cellsCalibration: JSON.parse(readFileSync(calibrationFile, 'utf8')),
    }),
  }),
});
const loadS = (performance.now() - t0) / 1000;
log(
  `${place} seed ${seed} ${farField}: trips ${trips.length}, from ${(engine.timeS / 3600).toFixed(2)} h, open and load ${loadS.toFixed(1)} s`,
);

// The micro cells of O and of S (their tiers as `cellTiers` gives them), watched by --measure.
const params = { ...DEFAULT_CELL_PARAMS };
const layout = cellLayout(compiled, params);
const microOf = (bounds: Bounds) => {
  const tiers = cellTiers(compiled, focusArea(bounds), params, layout);
  return [...tiers.cellTier.keys()].filter((c) => tiers.cellTier[c] === MICRO);
};
const watched = { O: microOf(focusOf('O')), S: microOf(focusOf('S')) };
const overlap = watched.O.filter((c) => watched.S.includes(c));
log(`micro cells: O ${watched.O.length}, S ${watched.S.length}, both ${overlap.length}`);
const watch = [...new Set([...watched.O, ...watched.S])].sort((a, b) => a - b);

const personIds = population.map(({ id }) => id);
const probe = engine.probe();
const n = probe.firstBus;
function census(withPersons: boolean) {
  const listed = probe.listed();
  const holders = new Uint8Array(n);
  for (let id = 0; id < n; id++)
    holders[id] =
      listed[id]! +
      Number((probe.queueRoad?.[id] ?? -1) !== -1) +
      Number((probe.recordCell?.[id] ?? -1) !== -1);
  const m = engine.metrics();
  return {
    holders,
    state: probe.state.slice(0, n),
    route: probe.route.slice(0, n),
    destination: probe.destination.slice(0, n),
    trips: JSON.stringify(m.trips),
    parking: JSON.stringify([
      m.parking.facilities.map(({ occupied }) => occupied),
      m.parking.parked,
      m.parking.claims?.active,
    ]),
    persons: withPersons ? personIds.map((id) => JSON.stringify(engine.inspectPerson(id))) : [],
  };
}
const failures: string[] = [];
function compareCensus(label: string, a: ReturnType<typeof census>, b: ReturnType<typeof census>) {
  let differ = 0;
  for (let id = 0; id < n; id++)
    if (
      a.holders[id] !== b.holders[id] ||
      a.state[id] !== b.state[id] ||
      a.route[id] !== b.route[id] ||
      a.destination[id] !== b.destination[id]
    ) {
      if (differ < 5)
        failures.push(
          `${label}: car ${id} holders ${a.holders[id]}/${b.holders[id]} state ${a.state[id]}/${b.state[id]}`,
        );
      differ++;
    }
  const personsDiffer = a.persons.filter((p, i) => p !== b.persons[i]).length;
  if (a.trips !== b.trips) failures.push(`${label}: trips ${a.trips} / ${b.trips}`);
  if (a.parking !== b.parking) failures.push(`${label}: parking differs`);
  if (personsDiffer) failures.push(`${label}: ${personsDiffer} persons differ`);
  const held = b.holders.reduce((s, h) => s + h, 0);
  return { differ, personsDiffer, held, maxHolders: Math.max(...b.holders) };
}
function heldOnce(label: string) {
  const listed = probe.listed();
  let twice = 0,
    drivingUnheld = 0;
  const heldStates: Record<number, number> = {};
  for (let id = 0; id < n; id++) {
    const h =
      listed[id]! +
      Number((probe.queueRoad?.[id] ?? -1) !== -1) +
      Number((probe.recordCell?.[id] ?? -1) !== -1);
    if (h > 1) twice++;
    if (h) heldStates[probe.state[id]!] = (heldStates[probe.state[id]!] ?? 0) + 1;
    if (!h && probe.state[id] === DRIVING) drivingUnheld++;
  }
  // A car on a lane waits for its destination's connector (queued) or drives a lot's aisle (in a
  // lot); none in a queue or a cell but driving.
  const offState = Object.entries(heldStates)
    .filter(([state]) => ![DRIVING, QUEUED_DESTINATION, IN_LOT].includes(Number(state)))
    .reduce((sum, [, count]) => sum + count, 0);
  if (twice) failures.push(`${label}: ${twice} cars held twice`);
  if (offState)
    failures.push(`${label}: ${offState} cars held in states ${JSON.stringify(heldStates)}`);
  return { twice, offState, drivingUnheld };
}

const changes: unknown[] = [];
function setFocus(bounds: Bounds | null, label: string) {
  const before = check ? census(true) : undefined;
  const c0 = engine.cellCounts();
  const w0 = performance.now();
  engine.setFocus(bounds);
  const ms = performance.now() - w0;
  const c1 = engine.cellCounts();
  const record = {
    atH: +(engine.timeS / 3600).toFixed(4),
    label,
    ms: +ms.toFixed(1),
    handedBack: (c1?.handedBack ?? 0) - (c0?.handedBack ?? 0),
    pending: c1?.pendingHandBack ?? 0,
    records: [c0?.records, c1?.records],
    waitingAtExits: [c0?.waiting, c1?.waiting],
    microCells: [c0?.tiers[0], c1?.tiers[0]],
    ...(before && compareCensus(label, before, census(true))),
  };
  changes.push(record);
  log(`focus ${label}: ${JSON.stringify(record)}`);
}

let warm: unknown;
if (warmH !== undefined) {
  const w0 = performance.now();
  const before = check ? census(false) : undefined;
  let minutes = 0;
  engine.warmUp(warmH * 3600, () => {
    if (++minutes % 10 === 0)
      log(
        `warm ${(engine.timeS / 3600).toFixed(3)} h  ${((performance.now() - w0) / 1000).toFixed(1)} s  ${JSON.stringify(engine.cellCounts()?.tiers ?? null)}`,
      );
  });
  const wallS = (performance.now() - w0) / 1000;
  const m = engine.metrics();
  warm = {
    untilH: warmH,
    wallS: +wallS.toFixed(1),
    completed: m.trips.completed,
    driving: m.trips.driving,
    cells: engine.cellCounts(),
    ...(before && heldOnce('after the warm-up')),
  };
  log(`warm-up to ${warmH} h: ${wallS.toFixed(1)} s wall  ${JSON.stringify(warm)}`);
}

const trace = measure ? createCellsTrace(engine, compiled) : undefined;
const speedSum = new Float64Array(layout.cellCount);
const speedCount = new Float64Array(layout.cellCount);
const minutes: {
  atH: number;
  passes: number[];
  cars: number[];
  queued: number[];
  speed: (number | null)[];
  onLanes: number[];
}[] = [];
let lastPasses: number[] | undefined = trace?.passes();
const dtS = scenario.simParams.dtS ?? 0.1;
const stepsPerS = Math.round(1 / dtS);
let random = seed * 7919;
const nextRandom = () => (random = (random * 1103515245 + 12345) % 2147483648) / 2147483648;
const xs = compiled.nodes.map((node) => node.pos.x);
const ys = compiled.nodes.map((node) => node.pos.y);
const [minX, maxX, minY, maxY] = [
  Math.min(...xs),
  Math.max(...xs),
  Math.min(...ys),
  Math.max(...ys),
];
let nextMoveS = engine.timeS + randomMovesS;
const w0 = performance.now();
let step = 0;
const pathLeft = path.slice();
const binWall: number[] = [];
let binStart = performance.now();
while (engine.timeS + 1e-8 < untilS()) {
  while (pathLeft.length && engine.timeS + 1e-8 >= pathLeft[0]!.atS) {
    const next = pathLeft.shift()!;
    setFocus(next.bounds, next.name);
  }
  if (randomMovesS && engine.timeS + 1e-8 >= nextMoveS) {
    nextMoveS += randomMovesS;
    const x = minX + nextRandom() * (maxX - minX),
      y = minY + nextRandom() * (maxY - minY);
    const kind = nextRandom();
    setFocus(
      kind < 0.03
        ? null
        : nextFocus({ minX: x - 1500, minY: y - 1500, maxX: x + 1500, maxY: y + 1500 }, null),
      kind < 0.03 ? 'all' : `${Math.round(x)},${Math.round(y)}`,
    );
  }
  engine.step(1);
  step++;
  if (step % stepsPerS !== 0) continue;
  if (trace) {
    trace.observe();
    const { state, lane, speed } = probe;
    for (let id = 0; id < n; id++) {
      if (state[id] !== DRIVING || lane[id]! < 0) continue;
      const c = layout.cellOfRoad[compiled.lanes[lane[id]!]!.road]!;
      if (c < 0) continue;
      speedSum[c]! += speed[id]!;
      speedCount[c]!++;
    }
  }
  const second = Math.round(engine.timeS);
  if (check && second % 60 === 0) heldOnce(`${(engine.timeS / 3600).toFixed(4)} h`);
  if (second % 60 === 0) {
    binWall.push(performance.now() - binStart);
    binStart = performance.now();
  }
  if (trace && second % 60 === 0) {
    const passes = trace.passes();
    const { meanAccumulation, queues } = trace.bin();
    const queuedByCell = new Float64Array(layout.cellCount);
    for (const [road, q] of Object.entries(queues)) {
      const c = layout.cellOfRoad[+road]!;
      if (c >= 0) queuedByCell[c]! += q;
    }
    const passesByCell = new Float64Array(layout.cellCount);
    for (let road = 0; road < passes.length; road++) {
      const c = layout.cellOfRoad[road]!;
      if (c >= 0) passesByCell[c]! += passes[road]! - lastPasses![road]!;
    }
    lastPasses = passes;
    minutes.push({
      atH: +(engine.timeS / 3600).toFixed(4),
      passes: watch.map((c) => passesByCell[c]!),
      cars: watch.map((c) => meanAccumulation[c]!),
      queued: watch.map((c) => +queuedByCell[c]!.toFixed(2)),
      speed: watch.map((c) => (speedCount[c] ? +(speedSum[c]! / speedCount[c]!).toFixed(3) : null)),
      onLanes: watch.map((c) => +(speedCount[c]! / 60).toFixed(2)),
    });
    speedSum.fill(0);
    speedCount.fill(0);
  }
  if (second % 900 === 0) {
    const m = engine.metrics();
    const c = engine.cellCounts();
    log(
      `${(engine.timeS / 3600).toFixed(3)} h  wall ${((performance.now() - w0) / 1000).toFixed(0)} s  driving ${m.trips.driving} completed ${m.trips.completed} failed ${m.trips.failed}${c ? `  records ${c.records} micro cells ${c.tiers[0]} changes ${c.tierChanges} handed back ${c.handedBack} pending ${c.pendingHandBack}` : ''}`,
    );
  }
}
function untilS() {
  return untilH * 3600;
}
const final = engine.metrics();
const result = {
  place,
  seed,
  farField,
  suburb,
  untilH,
  loadS,
  focus: option('focus') ?? 'O',
  path: path.map(({ atS, name }) => ({ atH: atS / 3600, name })),
  randomMovesS,
  watched,
  watch,
  warm,
  changes,
  failures,
  wallS: +((performance.now() - w0) / 1000).toFixed(1),
  minuteWallMs: binWall.map((ms) => Math.round(ms)),
  completed: final.trips.completed,
  failed: final.trips.failed,
  failedByReason: final.failedByReason,
  cells: engine.cellCounts(),
  minutes,
};
log(
  `done: completed ${final.trips.completed} failed ${final.trips.failed} ${JSON.stringify(final.failedByReason)}, ${changes.length} focus changes, ${failures.length} failures${failures.length ? ': ' + failures.slice(0, 10).join('; ') : ''}`,
);
if (out) writeFileSync(out, JSON.stringify(result));
process.exit(0);
