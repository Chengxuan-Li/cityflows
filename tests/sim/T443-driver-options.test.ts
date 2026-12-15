import { expect, test } from 'vitest';
import { workload } from '../../bench/workloads';
import { createEditor } from '../../src/editor';
import { simParamsSchema } from '../../src/schema/demand.schema';
import { createEngine } from '../../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { limit } from '../timeouts';
import { setup } from './fixtures';

// TASK-443: with both driver options off a run is main's before them (01a49dda) to the bit; the
// pins are state hashes at 08:00, re-pinned for TASK-444 (tails in the mouth of a fork) and TASK-460, which
// the options do not touch. The third city is the grid with stop signs on its north-south streets,
// which the first two do not have.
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
  ['grid5x5', () => workload('grid5x5'), 736189372],
  ['town', () => workload('town'), 1226048803],
  ['grid5x5 with stop signs', stopSigns, 1625959802],
] as const)(
  'T443 %s with both options off keeps its pin',
  (_, build, pin) => {
    const { city, scenario, trips } = build();
    const engine = createEngine();
    engine.load({
      compiled: setup(city),
      scenario,
      trips,
      params: {
        driver: {
          stopLineBraking: false,
          signalLineBraking: false,
          anticipation: false,
          waitingHeadKeepsClaim: false,
          letWaitingHeadIn: false,
        },
      },
    });
    engine.step(36_000);
    expect(engine.stateHash()).toBe(pin);
  },
  limit(60_000),
);

// TASK-445: the defaults are the branch point (62c41234, TASK-444) to the bit, since with TASK-460's
// rules; TASK-523's anticipation, on by default since, is off here.
test.each([
  ['grid5x5', () => workload('grid5x5'), 736189372],
  ['town', () => workload('town'), 95365827],
  ['grid5x5 with stop signs', stopSigns, 266475225],
] as const)(
  'T445 %s with the waiting head off equals the run before it',
  (_, build, pin) => {
    const { city, scenario, trips } = build();
    const engine = createEngine();
    const driver = { ...DEFAULT_SIM_PARAMS.driver, anticipation: false };
    engine.load({ compiled: setup(city), scenario, trips, params: { driver } });
    engine.step(36_000);
    expect(engine.stateHash()).toBe(pin);
  },
  limit(60_000),
);

test(
  'T445 with the waiting head on, live edits keep every trip and a repeat has the same hash',
  () => {
    const { city, scenario, trips } = workload('town');
    const run = (waitingHeadKeepsClaim: boolean) => {
      const editor = createEditor(city);
      const engine = createEngine();
      const driver = { ...DEFAULT_SIM_PARAMS.driver, waitingHeadKeepsClaim };
      engine.load({ compiled: editor.compiled, scenario, trips, params: { driver } });
      const roads = Object.keys(editor.city.roads).sort();
      for (let i = 0; i < 3; i++) {
        engine.step(1200);
        const seen = trips.map((_, id) => engine.inspect(id + 1)).filter((d) => d !== null);
        expect(seen.length + engine.metrics().trips.pending).toBe(trips.length);
        expect(seen.filter((d) => d.state === 'failed')).toEqual([]);
        const roadId = roads[(7 * i) % roads.length]!;
        const speedLimitMps = 8 + i / 2;
        expect(editor.apply({ kind: 'setRoadAttributes', roadId, speedLimitMps }).ok).toBe(true);
        expect(engine.patch(editor.compiled)).toMatchObject({ relocated: 0, stranded: 0 });
      }
      expect(engine.metrics().respawns).toBe(0);
      return engine.stateHash();
    };
    const edited = run(true);
    expect(run(true)).toBe(edited);
    expect(run(false)).not.toBe(edited);
  },
  limit(120_000),
);

test('T443, T445 and T490 defaults, also where a saved scenario names no option', () => {
  expect(simParamsSchema.parse({ driver: {} }).driver).toEqual({
    stopLineBraking: true,
    signalLineBraking: true,
    anticipation: true,
    waitingHeadKeepsClaim: false,
    letWaitingHeadIn: true,
  });
});
