import { expect, test } from 'vitest';
import { workload } from '../../bench/workloads';
import { simParamsSchema } from '../../src/schema/demand.schema';
import { createEngine } from '../../src/sim/engine';
import { limit } from '../timeouts';
import { setup } from './fixtures';

// TASK-443: with both driver options off a run is main's before them (01a49dda) to the bit; the
// pins are that tree's state hashes at 08:00. The third city is the grid with stop signs on its
// north-south streets, which the first two do not have.
function stopSigns() {
  const run = workload('grid5x5');
  const { nodes, roads } = run.city;
  for (const road of Object.values(roads)) {
    const [a, b] = [nodes[road.from]!.pos, nodes[road.to]!.pos];
    road.roadClass = a.x === b.x ? 'residential' : 'secondary';
  }
  for (const node of Object.values(nodes))
    if (Object.values(roads).filter((road) => road.from === node.id).length > 2)
      Object.assign(node, { control: 'stop', signal: undefined });
  return run;
}

test.each([
  ['grid5x5', () => workload('grid5x5'), 2175924891],
  ['town', () => workload('town'), 1142278557],
  ['grid5x5 with stop signs', stopSigns, 1001834577],
] as const)(
  'T443 %s with both options off equals main before them',
  (_, build, pin) => {
    const { city, scenario, trips } = build();
    const engine = createEngine();
    engine.load({
      compiled: setup(city),
      scenario,
      trips,
      params: { driver: { stopLineBraking: false, signalLineBraking: false } },
    });
    engine.step(36_000);
    expect(engine.stateHash()).toBe(pin);
  },
  limit(60_000),
);

test('T443 both options are on by default, also where a saved scenario names neither', () => {
  expect(simParamsSchema.parse({ driver: {} }).driver).toEqual({
    stopLineBraking: true,
    signalLineBraking: true,
  });
});
