// Motion smoothness at a high achieved speed, replayed in Node: no browser, no bench lock.
// Runs a fixture town's engine, hands its snapshots to `VehiclePoses` on the page's schedule
// (a pull at most every 80 ms of wall time, the snapshot age advanced at the EMA'd rate, the
// correction blended over a mocked wall clock) and follows the moving cars' drawn positions,
// 60 frames a second, counting reversals and jumps as `bench/motion-smoothness.ts` does on
// screen (at about 2.5 px a metre, as for the cars it follows 1.2 km out).
//
//   node --experimental-strip-types --import ./bench/register.ts bench/motion-replay.ts \
//     [--workload town] [--rates 1,5:4.4,20:9.8 (chosen:reached)] [--seconds 15] [--warm 1800] [--verbose]
import process from 'node:process';
import { compile } from '../src/network';
import { replayMotion } from '../tests/render/motion-replay';
import { createEngine } from '../src/sim/engine';
import { generatePopulation, scheduleTrips } from '../src/demand';
import { openBundled } from './bundled-cities';
import { workload, type WorkloadName } from './workloads';

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const name = arg('workload', 'town');
const rates = arg('rates', '1,5:4.4,20:9.8')
  .split(',')
  .map((r) => r.split(':').map(Number) as [number, number?]);
const seconds = Number(arg('seconds', '15'));
const warmS = Number(arg('warm', '1800'));
const verbose = process.argv.includes('--verbose');
const jitter = Number(arg('jitter', '0.25'));
const arrivalResetsFrame = process.argv.includes('--arrival-resets-frame');

for (const [chosen, reached] of rates) {
  const rate = reached ?? chosen;
  const t0 = performance.now();
  const { engine, compiled, startS } = await open(name);
  const t1 = performance.now();
  while (engine.timeS < startS + warmS) engine.step();
  console.log(
    `  opened in ${((t1 - t0) / 1000).toFixed(1)} s, warmed ${warmS} s in ` +
      `${((performance.now() - t1) / 1000).toFixed(1)} s, ${engine.snapshot(undefined, { vehiclesOnly: true }).count} cars`,
  );
  const r = replayMotion(engine, compiled, {
    rate,
    chosen,
    seconds,
    verbose,
    jitter,
    arrivalResetsFrame,
  });
  console.log(
    `${name} x${chosen} (x${rate} reached): ${r.cars} cars, ${r.carFrames} car-frames, ${r.snapshots} snapshots, ` +
      `${r.reversals} reversals (${((100 * r.reversals) / r.carFrames).toFixed(2)}%), ` +
      `${r.jumps} jumps (${((100 * r.jumps) / r.carFrames).toFixed(2)}%)`,
  );
  for (const [kind, count] of Object.entries(r.causes)) console.log(`   ${kind}: ${count}`);
}

/** A fixture workload by name, or a bundled place (`luebeck-region-w3-3`: the old town). */
async function open(name: string) {
  const engine = createEngine();
  if (['grid5x5', 'grid5x5-scaled', 'grid5x5-stress', 'town'].includes(name)) {
    const { city, scenario, trips } = workload(name as WorkloadName);
    const result = compile(city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    engine.load({ compiled: result.compiled, trips, scenario });
    return { engine, compiled: result.compiled, startS: scenario.startS };
  }
  const project = await openBundled(name);
  const result = compile(project.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const scenario = project.scenarios[0]!;
  const population = project.population ?? generatePopulation(project.city, scenario.demand);
  const trips = scheduleTrips(project.city, population, scenario, result.compiled);
  engine.load({ compiled: result.compiled, trips, scenario, population });
  return { engine, compiled: result.compiled, startS: scenario.startS };
}
