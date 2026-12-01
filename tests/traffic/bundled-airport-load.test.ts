import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { scheduleTrips } from '../../src/demand';
import { compile } from '../../src/network';
import { createEngine } from '../../src/sim/engine';
import { limit } from '../timeouts';

// TASK-310: reference outputs from 06e2dab with the held-out archives installed. TASK-312 re-pins
// the startup states and boards (stand rule, order, Boston and Heathrow schedules and runway tables).
// TASK-320 re-pins the compiled graphs (stands' road bands and room ahead; the rest unchanged) and
// the startup states and boards where parked poses change (London City, Zurich, Heathrow).
// TASK-351 re-pins the compiled graphs of the three airports it rebuilds (their car entrances and
// parking exits) and the startup states that follow. TASK-348 + TASK-351 (merge): Zurich's and
// Heathrow's graphs (crossings outside junction groups laid out as plain nodes) and Heathrow's state.
// TASK-265 re-pins the four compiled graphs (zebra bands on their mapped crossing nodes; startup states
// unchanged). TASK-360 re-pins Heathrow's startup state and board (intersection take-offs and line-ups).
// TASK-364 re-pins Zurich's graph (two one-way to two-way seams laid out as continuations; state unchanged).
// TASK-279 re-pins the walk controls. Zurich, Boston and Heathrow's first minute moves;
// the archives, loaded state and flight boards are unchanged.
// TASK-373 re-pins Boston's graph and first minute for US junction priority. The GB graphs,
// Zurich, and the flight boards stay as on main.
// TASK-381 re-pins the first minute at all four airports after releasing queue reserves on
// set-back unmarked exits. The compiled graphs, loaded states and boards are unchanged.
// TASK-386 re-pins the four compiled graphs and startup states (M3 trunk ends without default
// crossings, M5 straight bands); the flight boards are unchanged.
// TASK-387 re-pins graphs and startup states changed by the parking turns and junction lane map.
// TASK-391 re-pins graphs and road startup states for corrected building demand. Boards match.
// TASK-392 re-pins Zurich's graph and startup states after moving its motorway entrances.
// TASK-397 re-pins London City's and Heathrow's graphs and first minute: their mini-roundabouts'
// movements go round the island. Loaded states and boards are unchanged.
// TASK-399: Zurich's graph loses a duplicate helipad; startup state and board are unchanged.
// TASK-431 re-pins the Zurich, Boston and Heathrow graphs (forks held to the parting) and the startup states of the
// rebuilt Zurich and Heathrow. London City, airside graphs and boards are unchanged.
// TASK-443: A/B on by default re-pins Boston's and Heathrow's first minute (graphs, loaded states and
// boards unchanged).
const pins = [
  {
    id: 'london-city-airport',
    compiled: 'd0b1c82de4b4bcc3506755e0731826a2471e13361a56b40e493ded554593cb53',
    state: [1431880765, 2111486227],
    board: 'b1c98cc15570f53d5c02f8cf2828b09879337d4d04325b68fcb4eebfe15f180c',
  },
  {
    id: 'zurich-airport',
    compiled: 'b7bd4f8d4838992b8fc8b75c9ffb206476991d7a6f40479bb24f9aa9521a79f4',
    state: [3873271305, 865366362],
    board: 'f0b7bc5b71b5e04b1cad6b1849863054b40c4b809fc960a0d72f7b80f1204ffe',
  },
  {
    id: 'boston-logan',
    compiled: 'b1f0c35a174edf653f484523f5fbba72cc522cab54683468f8e3f3eb2856b183',
    state: [3995881477, 61322792],
    board: 'fd7da6fa26993fa5da7501a6aab4159f8acf350f63799f2d24aeeb1644d461fb',
  },
  {
    id: 'heathrow',
    compiled: 'cb9d39a59ee22302aaf51f5ed22703ff704e7909d53a925e671edfa41e24f0c2',
    state: [1195007312, 3720597648],
    board: '435dc959537475c17c6bf90a6934b8882ab64c0773940341c03a49d4c60e3e98',
  },
];

const hash = (value: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(value, (_, member: unknown) =>
        member instanceof Map
          ? [...member]
          : ArrayBuffer.isView(member)
            ? Array.from(member as Float64Array)
            : member,
      ),
    )
    .digest('hex');

test.for(pins)(
  '$id keeps the compiled graph and startup state',
  { timeout: limit(120_000) },
  async (pin) => {
    const {
      city,
      population,
      scenarios: [scenario],
    } = await openBundled(pin.id);
    let finishWalk = () => {};
    const result = compile(city, (finish) => (finishWalk = finish));
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    finishWalk();
    const { compiled } = result;
    expect(hash(compiled)).toBe(pin.compiled);
    const trips = scheduleTrips(city, population!, scenario!, compiled);
    const engine = createEngine();
    engine.load({ compiled, trips, scenario: scenario!, population });
    const loaded = engine.stateHash();
    engine.step(600);
    expect([loaded, engine.stateHash()]).toEqual(pin.state);
    expect(hash(engine.flightBoard())).toBe(pin.board);
  },
);
