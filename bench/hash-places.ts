import { writeFileSync } from 'node:fs';
import { generatePopulation, scheduleTrips } from '../src/demand';
import { simView } from '../src/host/sim-view';
import { openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import type { SimParams } from '../src/schema';
import { createEngine } from '../src/sim/engine';
import { openBundled } from './bundled-cities';

// The six hash places (docs/findings/2026-12-13-sim-speed): each place opened and compiled as the
// app opens it (walk detail round the middle where it has one), its own scenario and population,
// then the engine's state hash after 5, 10 and 15 simulated minutes. A switch that is off must
// leave every hash as it was; --param <json> merges into `simParams` to run a switch on.
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/hash-places.ts [--places luebeck,munich] [--param '{"router":"overlay"}'] [--out f.json]

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const places = (
  option('places') ??
  'luebeck,zurich-airport,luebeck-region-w3-3,luebeck-region-w1-2,sindelfingen,munich'
).split(',');
const params = JSON.parse(option('param') ?? '{}') as Partial<SimParams>;
const result: Record<string, string[]> = {};
for (const place of places) {
  const project = await openBundled(place);
  const detail = openingDetail(Object.values(project.city.nodes).map(({ pos }) => pos));
  const { validation } = compileOpened(project.city, undefined, detail && { detail });
  if (!validation.ok) throw new Error(JSON.stringify(validation.diagnostics.slice(0, 3)));
  const opening = project.scenarios[0]!;
  const scenario = { ...opening, simParams: { ...opening.simParams, ...params } };
  const population = project.population ?? generatePopulation(project.city, scenario.demand);
  const trips = scheduleTrips(project.city, population, scenario, validation.compiled);
  const engine = createEngine();
  engine.load({ compiled: simView(validation.compiled), trips, scenario, population });
  const steps = Math.round(300 / (scenario.simParams.dtS ?? 0.1));
  const hashes: string[] = [];
  for (let check = 0; check < 3; check++) {
    engine.step(steps);
    hashes.push(String(engine.stateHash()));
  }
  result[place] = hashes;
  console.info(
    `${place.padEnd(22)} ${hashes.join(' ')}  completed ${engine.metrics().trips.completed}`,
  );
}
const out = option('out');
if (out) writeFileSync(out, JSON.stringify(result, null, 1));
