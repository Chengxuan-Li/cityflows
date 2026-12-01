import { createHash } from 'node:crypto';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { openBundled } from './bundled-cities';
import { generatePopulation, scheduleTrips } from '../src/demand';
import { defaultScenario } from '../src/fixtures/scenarios';
import { compile } from '../src/network';
import { platformDepartures, trainTimetable, trainsAt } from '../src/network/trains';
import { railTimetable } from '../src/network/trams';
import type { SimParams } from '../src/schema';
import { createEngine } from '../src/sim/engine';

// TASK-454: one rail city from 07:00 with its traffic, on either train mover: the state hash, digests
// of what the rail readers see, and the time of a step. Scale 0 runs the trains alone.
//   node --experimental-strip-types --import ./bench/register.ts bench/train-mover.ts CITY
//     [--trains timetable|stateful] [--minutes 5] [--scale 0.15] [--digest off]

export async function runRailCity(
  id: string,
  {
    trains,
    minutes,
    scale,
    digest = true,
  }: { trains?: SimParams['trains']; minutes: number; scale: number; digest?: boolean },
) {
  const { city } = await openBundled(id);
  const result = compile(scale ? city : { ...city, airport: undefined });
  if (!result.ok) throw new Error('compile');
  const { compiled } = result;
  const rail = compiled.rail!;
  const table = railTimetable(rail);
  const scenario = defaultScenario('grid5x5', 1);
  scenario.demand.personsPerResident = scale;
  scenario.startS = 7 * 3600;
  scenario.endS = 10 * 3600;
  const population = scale ? generatePopulation(city, scenario.demand) : [];
  const trips = scale ? scheduleTrips(city, population, scenario, compiled) : [];
  const engine = createEngine();
  const loading = process.cpuUsage();
  engine.load({ compiled, trips, scenario, population, params: trains ? { trains } : {} });
  const loaded = process.cpuUsage(loading);
  /** To the bit, and to the millimetre. */
  const bits = createHash('sha256'),
    seen = createHash('sha256');
  const look = () => {
    const snapshot = engine.snapshot().rail!;
    bits
      .update(snapshot.crossings)
      .update(snapshot.railReady)
      .update(JSON.stringify(snapshot.trains));
    seen
      .update(snapshot.crossings)
      .update(snapshot.railReady)
      .update(snapshot.trains.map((t) => `${t.id}@${t.positionM.toFixed(3)}`).join());
  };
  look();
  const started = process.cpuUsage();
  for (let second = 1; second <= minutes * 60; second++) {
    engine.step(10);
    if (digest) look();
  }
  const { user, system } = process.cpuUsage(started);
  return {
    rail,
    table,
    stateHash: engine.stateHash(),
    bits: bits.digest('hex').slice(0, 16),
    seen: seen.digest('hex').slice(0, 16),
    trains: engine.snapshot().rail!.trains.length,
    loadMs: (loaded.user + loaded.system) / 1000,
    stepMs: (user + system) / 1000 / (minutes * 600),
  };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/train-mover.ts')) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      trains: { type: 'string', default: 'timetable' },
      minutes: { type: 'string', default: '5' },
      scale: { type: 'string', default: '0.15' },
      digest: { type: 'string', default: 'on' },
    },
  });
  const id = positionals[0]!;
  const run = await runRailCity(id, {
    trains: values.trains as SimParams['trains'],
    minutes: Number(values.minutes),
    scale: Number(values.scale),
    digest: values.digest === 'on',
  });
  const boards = createHash('sha256');
  for (let t = 0; t < 7200; t += 97) {
    boards.update(JSON.stringify(trainsAt(run.rail, run.table, t)));
    for (const p of run.rail.platforms)
      boards.update(
        JSON.stringify(platformDepartures(run.rail, trainTimetable(run.rail), p.id, t)),
      );
  }
  console.log(
    [
      id,
      values.trains,
      run.table.hash,
      run.stateHash,
      run.bits,
      boards.digest('hex').slice(0, 16),
      `${run.trains} trains`,
      `${run.stepMs.toFixed(3)} ms/step`,
      `load ${run.loadMs.toFixed(0)} ms`,
      `seen ${run.seen}`,
    ].join(' '),
  );
}
