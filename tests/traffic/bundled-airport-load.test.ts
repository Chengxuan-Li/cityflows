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
// TASK-387 re-pins graphs and startup states changed by the parking turns and junction lane map.
const pins = [
  {
    id: 'london-city-airport',
    compiled: '043adeae0a43a82b714322d327fa89c848831584b45296f59b848f3c17c0025d',
    state: [193940800, 3171710865],
    board: 'b1c98cc15570f53d5c02f8cf2828b09879337d4d04325b68fcb4eebfe15f180c',
  },
  {
    id: 'zurich-airport',
    compiled: 'e6d57501b34f577ebdef8f6249c51d2a35d213bbb85f16bab5c98ad796e518f7',
    state: [214537548, 304110201],
    board: 'f0b7bc5b71b5e04b1cad6b1849863054b40c4b809fc960a0d72f7b80f1204ffe',
  },
  {
    id: 'boston-logan',
    compiled: 'f791087703cd23503dff7e8507dccdf81bd4aa7579098bf0d0bff58e4d0259c3',
    state: [3509028583, 2439037447],
    board: 'fd7da6fa26993fa5da7501a6aab4159f8acf350f63799f2d24aeeb1644d461fb',
  },
  {
    id: 'heathrow',
    compiled: 'f90593de4c5df2b5548e2620226da3a0f6e1fad667cb9be8fb0b7e30ae917932',
    state: [3553834081, 3561608716],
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
