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
// rebuilt Zurich and Heathrow. Airside graphs and boards are unchanged.
// TASK-432 re-pins London City's and Heathrow's graphs and startup states (one and two car parks
// the import had dropped are back). Airside and boards are unchanged.
// TASK-443: A/B on by default re-pins Boston's and Heathrow's first minute (graphs, loaded states and
// boards unchanged).
// TASK-444 (tails in the mouth of a fork) re-pins London City's and Zurich's first minute (graphs, loaded
// states and boards unchanged).
// TASK-460 (the way ahead past a short lane) re-pins the first minute at all four (graphs, loaded states and
// boards unchanged).
// TASK-480 pins the compiled bus lines of each, apart from the graph.
// TASK-449 (a bent fork follows its main branch) re-pins Zurich's and Boston's graphs: roads, lanes and
// movements of three and one forks. Airside graphs, states and boards are unchanged.
// TASK-454 phase 5: the archives' rail lines move the four transit pins (their lines, patterns, stops
// and vehicle types join the plan); the graph pins leave the rail graph's lines out, as they do the plan.
// Without the rail lines the pins are TASK-480's, but Boston's: TASK-449 makes one bus line's turn leg
// 5.6 cm longer (2,490.14 to 2,490.20 m) over the fork it bends.
// TASK-471 phase 2 (narrower stop lines) re-pins the four graphs; London City's first ten minutes move (r:93#0's
// line, 6.9 m); loaded states, boards and transit unchanged.
// TASK-449 rule 2 / TASK-439 (fork lines, slip-lane placement, fitted widths) re-pin Zurich's, Boston's and
// Heathrow's graphs and bus routes on them; Zurich's and Heathrow's road traffic after ten minutes moves.
// Loaded states and flight boards unchanged (airside days identical to the references).
// TASK-440 phase 2 (lane gains taper on the road before, `gainWidenings`) re-pins the four graphs and Zurich's and
// Heathrow's bus routes; Zurich's road traffic after ten minutes and Heathrow's loaded trips and first ten minutes
// move. Flight boards unchanged (airside days identical to main).
const pins = [
  {
    id: 'london-city-airport',
    compiled: '088a2b1b1dd64758033baa54e6961b7a3c02911adae608fd06305dc76d23c1ef',
    state: [246465147, 2052368716],
    board: 'b1c98cc15570f53d5c02f8cf2828b09879337d4d04325b68fcb4eebfe15f180c',
    transit: 'f9769fb8fbc36f520a4ce93ec7477a5f7c3bad3a1a5dd920420b9a217a5d0517',
  },
  {
    id: 'zurich-airport',
    compiled: '4990d72fdb00de2a1f021b864604f49d81b979ab0697391232cdc2fff1972096',
    state: [3873271305, 4252163197],
    board: 'f0b7bc5b71b5e04b1cad6b1849863054b40c4b809fc960a0d72f7b80f1204ffe',
    transit: 'b778ee4ee8e4bcfbacccc8f2aece7e03f106894fe0647f7bf7f6b19c7169a86f',
  },
  {
    id: 'boston-logan',
    compiled: 'b30e13f4867c8a18aef125fbfe6221de808f22f4a7b051d9e8a1950a0f585a04',
    state: [3995881477, 3026162859],
    board: 'fd7da6fa26993fa5da7501a6aab4159f8acf350f63799f2d24aeeb1644d461fb',
    transit: 'fb6e9975edc67bd07149f8157dc30b6876fff84ec16b085766eb944e59cb1333',
  },
  {
    id: 'heathrow',
    // TASK-440 phase 2: on the Heathrow archive rebuilt with the gain tapers (pk:11453 holds 1 bay, not 2)
    compiled: 'a94fc87517f0ad260f0ff25fc3c66320b9bb20e80f636124a95ec573b941bac4',
    state: [1700090187, 1519748236],
    board: '435dc959537475c17c6bf90a6934b8882ab64c0773940341c03a49d4c60e3e98',
    transit: 'cd8475497a27509ea33bd051e388325dd032388ecfaf720b375a6766229165eb',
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
    // TASK-453, TASK-454: the bundled bus and rail lines are not part of the graph; nothing else may
    // move with them.
    const rail = { ...compiled.rail, lines: undefined };
    expect(hash({ ...compiled, transit: undefined, rail })).toBe(pin.compiled);
    expect(hash(compiled.transit)).toBe(pin.transit);
    const trips = scheduleTrips(city, population!, scenario!, compiled);
    const engine = createEngine();
    engine.load({ compiled, trips, scenario: scenario!, population });
    const loaded = engine.stateHash();
    engine.step(600);
    expect([loaded, engine.stateHash()]).toEqual(pin.state);
    expect(hash(engine.flightBoard())).toBe(pin.board);
  },
);
