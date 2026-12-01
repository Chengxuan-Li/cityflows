import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { cpus, freemem } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { compile, type CompiledCity } from '../src/network';
import type { City, TripRequest } from '../src/schema';
import { createEngine } from '../src/sim/engine';
import type { BusMetrics, VehicleDetail } from '../src/sim/types';
import { openBundled, realPlaceBuilds } from './bundled-cities';
import { codeVersion, seedList } from './day-run';
import { probeMorning } from './import-probe';
import { watchRiders, type Riders } from './rider-watch';

// TASK-452 phase 4: the bundled cities' mornings with the bus service off and on. Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/bus-day.ts <out dir>
//     [--city all | id,id] [--seed 1-3] [--scale 0.15] [--from 6] [--to 10] [--service off,on]
//     [--dwell 0] [--let-out on] [--boarding 1] [--stand 8-8.5] [--jobs 4] [--free 3]
// TASK-455 phase 4: `--boarding` multiplies the seconds a person takes in a bus's doors, `--stand`
// holds every bus where it is between two hours (a speed limit of nothing).
// Writes one JSON file a run, when it ends: what is there already is kept, so a stopped batch goes
// on where it stopped. Runs of other code are refused. `bench/bus-day-report.ts` makes the tables.
// Everything but `timing` repeats exactly.

export interface BusDayOptions {
  city: string;
  seed: number;
  scale: number;
  fromH: number;
  toH: number;
  service: boolean;
  /** Seconds every call stands at least; the generated lines have none. */
  dwellS: number;
  /** Times the seconds a person takes in the doors. */
  boarding: number;
  /** Every bus stands still between these hours. */
  stand: [number, number] | null;
  /** Phase 5: drivers let a bus out of its bay, as the stop and the country say; else nowhere. */
  letOut: boolean;
}

/** A vehicle that stood still for `standsS` or longer (a look every 10 s). */
interface Stand {
  vehicle: number;
  block: string | null;
  segment: string;
  fromS: number;
  toS: number;
  state: VehicleDetail['state'];
  /** The walkers waiting near it, and the longest they had. */
  walkers: { waiting: number; longestS: number };
  /** From the vehicle on to what it stands behind or waits for, seen at `standsS`. */
  chain: { vehicle: number; block: string | null; segment: string; wait: number; gapM: number }[];
}
const standsS = 900;
/** Walkers this near to a standing vehicle count with it. */
const nearM = 25;
/** Standing this long is counted, not listed. */
const countedS = 300;

interface BusCall {
  stop: string;
  plannedArriveS: number;
  plannedDepartS: number;
  arrivedS: number | null;
  departedS: number | null;
  skipped: string | null;
  boarded: number;
  alighted: number;
  denied: number;
  load: number;
}

export interface BusDay extends BusDayOptions {
  hours: {
    timeS: number;
    stateHash: number;
    completed: number;
    respawns: number;
    meanDelayS: number;
  }[];
  timing: { stepWallS: number[]; cpuS: number[] };
  completed: number;
  failed: number;
  failedByReason: Record<string, number>;
  unfinished: number;
  respawns: number;
  meanDelayS: number;
  stalledHeads: number;
  peakDriving: number;
  stands: Stand[];
  /** Spells of `countedS` or longer on the road, stops aside. */
  carSpells: number;
  busSpells: number;
  modes: {
    started: { walk: number; car: number; transit: number };
    completed: { walk: number; drive: number; driveWalk: number; transit: number };
    local: number;
    walkShareLocal: number;
    transitShareLocal: number;
  };
  riders: Riders | null;
  bus: null | {
    metrics: BusMetrics;
    runs: {
      id: string;
      line: string;
      pattern: string;
      departS: number;
      state: string;
      reason: string | null;
      delayS: number | null;
      calls: BusCall[];
    }[];
    records: {
      id: string;
      vehicle: number;
      sparedJams: number;
      calls: {
        stop: string;
        readyS: number;
        departS: number;
        heldS: number;
        inBay: boolean;
        detour: string | null;
      }[];
    }[];
    /** Per departure from a stop: from when it may go until it moves (0.5 m/s). */
    moveOff: { stop: string; timeS: number; waitS: number }[];
    /** The longest a bus stood on its way, per bus. */
    longest: { block: string; s: number; segment: string; timeS: number }[];
  };
}

function runDay(city: City, compiled: CompiledCity, options: BusDayOptions): BusDay {
  const engine = createEngine();
  const { step, load } = engine;
  let trips: TripRequest[] = [];
  engine.load = (input) => {
    trips = input.trips;
    load(input);
  };
  let keys: Set<string> | null = null;
  const riders = watchRiders(
    engine,
    () => (keys ??= new Set(trips.map(({ personId, id }) => personId ?? id))),
  );
  let stepS = 0;
  engine.step = (n) => {
    const start = performance.now();
    step(n);
    stepS += (performance.now() - start) / 1000;
  };
  const transit = compiled.transit;
  const segment = (field: number) => {
    const lane = compiled.lanes[field];
    if (lane) return lane.id;
    return compiled.movements[-field - 1]?.id ?? 'off the lanes';
  };
  const hours: BusDay['hours'] = [];
  const timing: BusDay['timing'] = { stepWallS: [], cpuS: [] };
  let cpu = process.cpuUsage();
  let tick = 0;
  let peakDriving = 0;

  // Standing vehicles, every 10 s.
  const still = new Map<
    number,
    { x: number; y: number; lane: number; fromS: number; counted: boolean; stand: Stand | null }
  >();
  const stands: Stand[] = [];
  const spells = { car: 0, bus: 0 };
  const blocks = new Map<number, string>();
  const nameOf = (id: number) => blocks.get(id) ?? null;
  function chainFrom(id: number): Stand['chain'] {
    const { vehicles, vehicleWaits } = engine.snapshot({ vehicles: true, gridlock: true }).debug!;
    const debug = new Map(vehicles!.map((v) => [v.id, v]));
    const chain: Stand['chain'] = [];
    const seen = new Set<number>();
    for (let at = id; at > 0 && !seen.has(at) && chain.length < 60;) {
      seen.add(at);
      const d = debug.get(at);
      const detail = engine.inspect(at);
      if (!d || !detail) break;
      chain.push({
        vehicle: at,
        block: nameOf(at),
        segment: segment(detail.lane),
        wait: d.wait,
        gapM: d.gapM,
      });
      at = d.gapM < 15 ? d.leader : (vehicleWaits!.find(({ from }) => from === at)?.to ?? 0);
    }
    return chain;
  }
  function walkersNear(x: number, y: number) {
    const near = { waiting: 0, longestS: 0 };
    const { walkers } = engine.snapshot();
    for (let i = 0; i < (walkers?.count ?? 0); i++) {
      if (Math.hypot(walkers!.x[i]! - x, walkers!.y[i]! - y) > nearM) continue;
      const detail = engine.inspectWalker(walkers!.id[i]!);
      if (detail?.state !== 'waiting' || !detail.crossing) continue;
      near.waiting++;
      near.longestS = Math.max(near.longestS, detail.currentWaitS);
    }
    return near;
  }
  function watchStanding() {
    const { count, id, x, y, lane, state, timeS } = engine.snapshot();
    const seen = new Set<number>();
    for (let i = 0; i < count; i++) {
      const vehicle = id[i]!;
      seen.add(vehicle);
      const last = still.get(vehicle);
      if (!last || last.lane !== lane[i] || last.x !== x[i] || last.y !== y[i]) {
        still.set(vehicle, {
          x: x[i]!,
          y: y[i]!,
          lane: lane[i]!,
          fromS: timeS,
          counted: false,
          stand: null,
        });
        continue;
      }
      const driving = state[i] === 1;
      if (timeS - last.fromS >= countedS - 1e-6 && !last.counted && driving) {
        last.counted = true;
        spells[blocks.has(vehicle) ? 'bus' : 'car']++;
      }
      if (timeS - last.fromS < standsS - 1e-6) continue;
      if (!last.stand) {
        const detail = engine.inspect(vehicle)!;
        last.stand = {
          vehicle,
          block: nameOf(vehicle),
          segment: segment(last.lane),
          fromS: last.fromS,
          toS: timeS,
          state: detail.state,
          walkers: walkersNear(x[i]!, y[i]!),
          chain: chainFrom(vehicle),
        };
        stands.push(last.stand);
      }
      last.stand.toS = timeS;
    }
    for (const vehicle of still.keys()) if (!seen.has(vehicle)) still.delete(vehicle);
  }

  // Buses, every second.
  const moveOff: { stop: string; timeS: number; waitS: number }[] = [];
  const buses = new Map<
    number,
    {
      stop: string | null;
      leftS: number;
      standsFromS: number;
      longest: { s: number; segment: string; timeS: number };
    }
  >();
  function watchBuses(timeS: number) {
    for (const [vehicle] of blocks) {
      const detail = engine.inspect(vehicle);
      let bus = buses.get(vehicle);
      if (!bus)
        buses.set(
          vehicle,
          (bus = {
            stop: null,
            leftS: NaN,
            standsFromS: NaN,
            longest: { s: 0, segment: '', timeS },
          }),
        );
      if (!detail || detail.state === 'completed' || detail.state === 'failed') {
        bus.stop = null;
        bus.leftS = NaN;
        bus.standsFromS = NaN;
        continue;
      }
      if (detail.state !== 'driving') {
        bus.stop = detail.bus?.nextStop ?? '';
        bus.leftS = NaN;
        bus.standsFromS = NaN;
        continue;
      }
      if (bus.stop !== null && Number.isNaN(bus.leftS)) bus.leftS = timeS;
      if (bus.stop !== null && detail.speedMps >= 0.5) {
        moveOff.push({ stop: bus.stop, timeS, waitS: timeS - bus.leftS });
        bus.stop = null;
        bus.leftS = NaN;
      }
      if (detail.speedMps >= 0.1) bus.standsFromS = NaN;
      else if (Number.isNaN(bus.standsFromS)) bus.standsFromS = timeS;
      else if (timeS - bus.standsFromS > bus.longest.s)
        bus.longest = { s: timeS - bus.standsFromS, segment: segment(detail.lane), timeS };
    }
  }

  const endS = options.toH * 3600;
  const morning = probeMorning(city, compiled, options.scale, {
    demandSeed: options.seed,
    startS: options.fromH * 3600,
    endS,
    untilS: endS,
    engine,
    busService: options.service,
    observe() {
      if (++tick === 1) {
        for (const { vehicle, id } of engine.buses()) blocks.set(vehicle, id);
        stepS = 0;
        cpu = process.cpuUsage();
      }
      if (tick % 10 === 0) watchBuses(engine.timeS);
      if (tick % 100 === 0) watchStanding();
      if (tick % 100 === 0) riders.sample();
      if (tick % 600 === 0) riders.waits();
      if (tick % 9000 === 0) riders.check();
      if (tick % 600 === 0) peakDriving = Math.max(peakDriving, engine.metrics().trips.driving);
      if (tick % 36000 !== 0) return;
      const { user, system } = process.cpuUsage(cpu);
      timing.stepWallS.push(stepS);
      timing.cpuS.push((user + system) / 1e6);
      stepS = 0;
      cpu = process.cpuUsage();
      const m = engine.metrics();
      hours.push({
        timeS: Math.round(engine.timeS),
        stateHash: engine.stateHash(),
        completed: m.trips.completed,
        respawns: m.respawns,
        meanDelayS: m.meanDelayS,
      });
    },
  });
  const metrics = engine.metrics();
  const { completed, failed, driving, queuedOrigin, queuedDestination } = metrics.trips;
  const lineName = (idx: number) => transit!.lines[idx]!.id;
  const stopName = (idx: number) => transit!.stops[idx]!.id;
  return {
    ...options,
    hours,
    timing,
    completed,
    failed,
    failedByReason: metrics.failedByReason,
    unfinished: driving + queuedOrigin + queuedDestination,
    respawns: metrics.respawns,
    meanDelayS: metrics.meanDelayS,
    stalledHeads: morning.stalledHeads,
    peakDriving,
    stands,
    carSpells: spells.car,
    busSpells: spells.bus,
    modes: {
      started: metrics.persons!.modes.started,
      completed: metrics.persons!.modes.completed,
      local: morning.modes.localPersonTrips,
      walkShareLocal: morning.modes.walkShareLocal,
      transitShareLocal: morning.modes.transitShareLocal,
    },
    riders: riders.riders(endS),
    bus: metrics.buses
      ? {
          metrics: metrics.buses,
          runs: engine
            .busRuns()
            .filter((run) => {
              const departS = Number(run.run.split('@')[1]);
              return departS >= options.fromH * 3600 && departS < endS;
            })
            .map(({ run, line, state, reason, delayS, calls }) => ({
              id: run,
              line: lineName(line),
              pattern: run.split('@')[0]!,
              departS: Number(run.split('@')[1]),
              state,
              reason,
              delayS,
              calls: calls.map((call) => ({
                stop: stopName(call.stop),
                plannedArriveS: call.plannedArriveS,
                plannedDepartS: call.plannedDepartS,
                arrivedS: call.arrivedS,
                departedS: call.departedS,
                skipped: call.skipped,
                boarded: call.boarded,
                alighted: call.alighted,
                denied: call.denied,
                load: call.load,
              })),
            })),
          records: engine.buses().map(({ id, vehicle, sparedJams, calls }) => ({
            id,
            vehicle,
            sparedJams,
            calls: calls.map(({ stop, readyS, departS, heldS, inBay, detour }) => ({
              stop,
              readyS,
              departS,
              heldS,
              inBay,
              detour,
            })),
          })),
          moveOff,
          longest: [...buses].map(([vehicle, { longest }]) => ({
            block: blocks.get(vehicle)!,
            ...longest,
          })),
        }
      : null,
  };
}

const runName = (o: BusDayOptions) =>
  `${o.city}-s${o.seed}-x${o.scale}-h${o.fromH}-${o.toH}-${o.service ? 'on' : 'off'}${o.dwellS ? `-dwell${o.dwellS}` : ''}${o.boarding === 1 ? '' : `-boarding${o.boarding}`}${o.stand ? `-stand${o.stand.join('-')}` : ''}${o.letOut ? '' : '-nolet'}`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      city: { type: 'string', default: 'all' },
      seed: { type: 'string', default: '1-3' },
      scale: { type: 'string', default: '0.15' },
      from: { type: 'string', default: '6' },
      to: { type: 'string', default: '10' },
      service: { type: 'string', default: 'off,on' },
      dwell: { type: 'string', default: '0' },
      boarding: { type: 'string', default: '1' },
      stand: { type: 'string' },
      'let-out': { type: 'string', default: 'on' },
      jobs: { type: 'string', default: '4' },
      free: { type: 'string', default: '3' },
      worker: { type: 'boolean', default: false },
    },
  });
  const out = positionals[0];
  if (!out) throw new Error('Usage: bus-day <out dir> [options], see bench/bus-day.ts');
  const jobs = Number(values.jobs);
  if (!(jobs >= 1 && jobs <= cpus().length)) throw new Error('--jobs is 1 to the cores');
  const services = values.service.split(',');
  if (services.some((s) => s !== 'on' && s !== 'off')) throw new Error('--service is off, on');
  const cities = values.city === 'all' ? Object.keys(realPlaceBuilds) : values.city.split(',');
  const runs: BusDayOptions[] = seedList(values.seed).flatMap((seed) =>
    cities.flatMap((city) =>
      services.map((service) => ({
        city,
        seed,
        scale: Number(values.scale),
        fromH: Number(values.from),
        toH: Number(values.to),
        service: service === 'on',
        dwellS: Number(values.dwell),
        boarding: Number(values.boarding),
        stand: (values.stand?.split('-').map(Number) as [number, number] | undefined) ?? null,
        letOut: values['let-out'] === 'on',
      })),
    ),
  );
  const fileOf = (o: BusDayOptions) => join(out, `${runName(o)}.json`);
  if (values.worker) {
    const code = codeVersion();
    const options = runs[0]!;
    const { city } = await openBundled(options.city);
    if (options.dwellS)
      for (const line of Object.values(city.transit?.lines ?? {}))
        for (const pattern of line.patterns)
          for (const call of pattern.stops) call.minDwellS = options.dwellS;
    for (const type of Object.values(city.transit?.vehicleTypes ?? {})) {
      type.boardSPerPerson *= options.boarding;
      type.alightSPerPerson *= options.boarding;
    }
    if (options.stand)
      for (const line of Object.keys(city.transit?.lines ?? {}))
        (city.transit!.disruptions ??= []).push({
          kind: 'speedLimit',
          line,
          factor: 1e-6,
          fromS: options.stand[0] * 3600,
          toS: options.stand[1] * 3600,
        });
    if (!options.letOut)
      for (const stop of Object.values(city.transit?.stops ?? {})) stop.letOut = false;
    const result = compile(city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const day = { code, ...runDay(city, result.compiled, options) };
    writeFileSync(`${fileOf(options)}.tmp`, JSON.stringify(day) + '\n');
    renameSync(`${fileOf(options)}.tmp`, fileOf(options));
    return;
  }
  mkdirSync(out, { recursive: true });
  const code = codeVersion();
  for (const name of readdirSync(out).filter((name) => name.endsWith('.json'))) {
    const before = JSON.parse(readFileSync(join(out, name), 'utf8')) as { code: string };
    if (before.code !== code) throw new Error(`${name} is of ${before.code}, this is ${code}`);
  }
  const queue = runs.filter((options) => !existsSync(fileOf(options)));
  console.info(`${queue.length} of ${runs.length} runs, ${jobs} at once, ${code}`);
  let left = queue.length;
  const runChild = (o: BusDayOptions) =>
    new Promise<void>((done) => {
      const started = performance.now();
      const child = spawn(
        process.execPath,
        [
          ...['--max-old-space-size=3000', ...process.execArgv, process.argv[1]!, out],
          ...['--city', o.city, '--seed', String(o.seed), '--scale', String(o.scale)],
          ...['--from', String(o.fromH), '--to', String(o.toH)],
          ...['--service', o.service ? 'on' : 'off', '--dwell', String(o.dwellS)],
          ...['--boarding', String(o.boarding), ...(o.stand ? ['--stand', o.stand.join('-')] : [])],
          ...['--let-out', o.letOut ? 'on' : 'off', '--worker'],
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let err = '';
      child.stderr.on('data', (chunk) => (err = (err + chunk).slice(-3000)));
      child.on('close', (status) => {
        if (status !== 0) {
          process.exitCode = 1;
          writeFileSync(join(out, `${runName(o)}.err`), err);
        }
        const minutes = ((performance.now() - started) / 60000).toFixed(1);
        console.info(
          `${runName(o)}: ${status === 0 ? 'done' : 'failed'} in ${minutes} min (${--left} left)`,
        );
        done();
      });
    });
  // One start every 10 s, and only with memory for it (GB).
  let gate: Promise<BusDayOptions | undefined> = Promise.resolve(undefined);
  const take = () =>
    (gate = gate.then(async () => {
      do await new Promise((r) => setTimeout(r, 10000));
      while (queue.length && freemem() < Number(values.free) * 2 ** 30);
      return queue.shift();
    }));
  await Promise.all(
    Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      for (let o = await take(); o; o = await take()) await runChild(o);
    }),
  );
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/bus-day.ts')) await main();
