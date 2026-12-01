import { createHash } from 'node:crypto';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { openBundled } from './bundled-cities';
import { generatePopulation, scheduleTrips } from '../src/demand';
import { defaultScenario } from '../src/fixtures/scenarios';
import { compile } from '../src/network';
import { platformDepartures, trainTimetable, trainsAt } from '../src/network/trains';
import { railTimetable } from '../src/network/trams';
import { createEngine } from '../src/sim/engine';

// TASK-454: one rail city from 07:00 with its traffic, on either train mover: the state hash, digests
// of what the rail readers see (to the bit), and the time of a step.
//   node --experimental-strip-types --import ./bench/register.ts bench/train-mover.ts CITY
//     [--trains timetable|stateful] [--minutes 5] [--scale 0.15] [--digest off]

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    trains: { type: 'string', default: 'timetable' },
    minutes: { type: 'string', default: '5' },
    scale: { type: 'string', default: '0.15' },
    digest: { type: 'string', default: 'on' },
  },
});

const [id] = positionals;
const { city } = await openBundled(id!);
const result = compile(city);
if (!result.ok) throw new Error('compile');
const { compiled } = result;
const rail = compiled.rail!;
const table = railTimetable(rail);
const scenario = defaultScenario('grid5x5', 1);
scenario.demand.personsPerResident = Number(values.scale);
scenario.startS = 7 * 3600;
scenario.endS = 10 * 3600;
const population = generatePopulation(city, scenario.demand);
const trips = scheduleTrips(city, population, scenario, compiled);
const engine = createEngine();
const trains = values.trains as 'timetable' | 'stateful';
engine.load({
  compiled,
  trips,
  scenario,
  population,
  params: trains === 'timetable' ? {} : { trains },
});
const seen = createHash('sha256');
const look = () => {
  const snapshot = engine.snapshot().rail!;
  seen
    .update(snapshot.crossings)
    .update(snapshot.railReady)
    .update(JSON.stringify(snapshot.trains));
};
look();
const started = process.cpuUsage();
for (let second = 1; second <= Number(values.minutes) * 60; second++) {
  engine.step(10);
  if (values.digest === 'on') look();
}
const { user, system } = process.cpuUsage(started);
const boards = createHash('sha256');
for (let t = 0; t < 7200; t += 97) {
  boards.update(JSON.stringify(trainsAt(rail, table, t)));
  for (const p of rail.platforms)
    boards.update(JSON.stringify(platformDepartures(rail, trainTimetable(rail), p.id, t)));
}
console.log(
  [
    id,
    trains,
    table.hash,
    engine.stateHash(),
    seen.digest('hex').slice(0, 16),
    boards.digest('hex').slice(0, 16),
    `${engine.snapshot().rail!.trains.length} trains`,
    `${((user + system) / 1000 / (Number(values.minutes) * 600)).toFixed(3)} ms/step`,
  ].join(' '),
);
