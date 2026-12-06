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
// TASK-437 phase 4 (no side-by-side block whose ease turns lanes past 30 degrees) re-pins the four graphs
// (London City n:1185, Zurich n:1641, Boston n:3439, Heathrow n:2241, n:2731, n:4874, n:4924) and the bus
// lines over London City's, Boston's and Heathrow's; London City's and Heathrow's road traffic after ten
// minutes moves. Loaded states and flight boards unchanged (airside days identical to the references).
// Its Heathrow and Zurich archives rebuilt (connectors and roadside strips on the compiled lanes: Zurich c:6604,
// Heathrow p:10691's connector and three strips, bays unchanged) re-pin both graphs and Heathrow's loaded state;
// Zurich's states, both boards and both bus lines unchanged.
// TASK-440 phase 2 (lane gains taper on the road before, `gainWidenings`) re-pins the four graphs and Zurich's and
// Heathrow's bus routes; Zurich's road traffic after ten minutes and Heathrow's loaded trips and first ten minutes
// move. Flight boards unchanged (airside days identical to main).
// Merged: TASK-437 phase 4 on top of TASK-440 phase 2, Heathrow rebuilt on the merged code, re-pins the four graphs,
// the bus lines of London City, Boston and Heathrow, Heathrow's loaded state, and London City's and Heathrow's first
// ten minutes. Flight boards unchanged.
// TASK-471's leftovers (moved lines keep off every crossing, clear of the node behind, at one line across the
// approach) re-pin the four graphs; London City's first ten minutes move; Heathrow's transit moves (sp:34897
// stands at r:9605#0's moved line, 19.32 m, not past it at 22.82 m); loaded states and boards unchanged.
// TASK-447 A (a signal's line moves back until its waiting car is clear) re-pins Zurich's and Heathrow's graphs;
// Heathrow's first ten minutes move (r:4326 and r:10053 at n:4327, 2.4 and 3 m); loaded states, boards and transit unchanged.
// TASK-447 C (a conflict also where two bodies meet, centre lines within 1.8 m) re-pins the four graphs; London City's,
// Zurich's and Heathrow's first ten minutes move (Boston's does not); loaded states, boards and transit unchanged.
// Merged on main 4fa981f3 (TASK-440 phase 2, TASK-437 phase 4) with York 45 (a crossing on a bending approach is one
// straight band); the archives rebuilt (strip ends at the moved bands, Zurich pk:20272 one bay more, Heathrow sp:34897
// behind r:9605#0's line): the four graphs, London City's first ten minutes, Zurich's and Heathrow's loaded states and
// first ten minutes, and Heathrow's transit move. Boston's state and every flight board unchanged.
// TASK-447 rule 4 (car-park entrances join no motorway, trunk, ramp, tunnel or bridge) re-pins the London City,
// Zurich and Boston graphs: their car parks' ways in and out. Zurich loses three lots under a bridge and Boston two
// garages and a lot on the Massachusetts Turnpike tunnel, so their landside startup states move; London City's
// transit moves with one new way-out id (its bus stops are numbered after it). Airside graphs and boards unchanged.
// TASK-447 rule H (no bay whose body reaches a lane's driven strip at its level) re-pins the four graphs: such bays
// move outward, off the lane, or (none clear) are dropped; their parked cars at load move the landside states.
// Airside graphs, boards and transit unchanged. A mapped area's bays move only within it, so London City and
// Zurich lose a few more and their graphs and landside states move again.
// Merged on main 76de5daa with the TASK-447 archives rebuilt on it: the four graphs and loaded states move
// (car-park ways in, bays clear of lanes); London City's transit moves with its one new way-out id. Every flight
// board, the airside graphs and the other three cities' transit unchanged.
// TASK-432 (sprint group C, lot junctions), rebuilt archives merged with d11b465b: aisles joined to the
// streets they cross, 1.5 m curbs at a lot's own junctions, bays up to their corners and the circulation
// rules (no bay on a lot's way in, exits at late joins, dead-end bridges) re-pin the four graphs and
// startup states (more bays, so the lots' loaded occupancy moves). Transit moves with its ids, allocated
// after the late joins' new ids. Flight boards unchanged (airside days identical to the references).
// TASK-502 (paths of one road's neighbouring lanes part, or fold with a yield) re-pins the four graphs and the bus
// lines over London City's, Boston's and Heathrow's (their routes' movement paths); London City's and Heathrow's first
// ten minutes move. Loaded states and flight boards unchanged (airside days identical to the references).
const pins = [
  {
    id: 'london-city-airport',
    compiled: '5f93d6422c39661d80ba728ed9fcb52e39b8ae76992e246c3d7b101f3e583ac5',
    state: [2560145921, 332906394],
    board: 'b1c98cc15570f53d5c02f8cf2828b09879337d4d04325b68fcb4eebfe15f180c',
    transit: '24b7ec6bf670ab2063a567af931486542bdfe7c392e9bcc018a39cc49563e5a3',
  },
  {
    id: 'zurich-airport',
    compiled: '331d8e24b32202720237b75b6688a663b4eb6389adc6ff60a13f08f53cb5280a',
    state: [1897884755, 3569739090],
    board: 'f0b7bc5b71b5e04b1cad6b1849863054b40c4b809fc960a0d72f7b80f1204ffe',
    transit: '3676092536f62d20fae257a5a4a8648b5f173de84a718274c40e01c7f74b635f',
  },
  {
    id: 'boston-logan',
    compiled: 'c26929eb9a4b798b566351205f52b809ada01f5575795fcf9473964346278ae7',
    state: [1562672522, 4247224802],
    board: 'fd7da6fa26993fa5da7501a6aab4159f8acf350f63799f2d24aeeb1644d461fb',
    transit: '23280c8d20044f6de0a3a795fae08fa134ff534ed4576d9efb64ed1a249976ec',
  },
  {
    id: 'heathrow',
    // TASK-440 phase 2: on the Heathrow archive rebuilt with the gain tapers (pk:11453 holds 1 bay, not 2);
    // TASK-437 phase 4 on top: rebuilt again with Rule B (p:10691's connector, three strips, bays unchanged).
    compiled: 'ce8d4565896f0cb1f67aa3aac1fc63b8cba74d286217804bdf779535638f35b8',
    state: [3195388480, 1151047375],
    board: '435dc959537475c17c6bf90a6934b8882ab64c0773940341c03a49d4c60e3e98',
    transit: 'aba56d17e760581a25768beea11af119b55d18912227585def27a5794b814b39',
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
