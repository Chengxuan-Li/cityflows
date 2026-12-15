import { expect, test } from 'vitest';
import { expectShowcaseGate, showcaseMorning } from '../showcase-gate';
import { limit } from '../timeouts';

// TASK-523: the long tier of Lübeck and surroundings' showcase gate (TASK-258): the whole morning,
// 07:00 to 10:00, with the gate's seven assertions judged at 10:00, the drain, and that aircraft
// move (the first arrives at 08:01, after the city tier's window; 12 movements by 10:00). It runs
// the place as the app opens it (`asOpened`): the walk graph on the opening detail, its own
// scenario and its archived population of 45,238 persons, not the 0.15 persons a resident the other
// places take (125,768 here, 2.8 times what the app opens, which the place could not pass by
// construction). Simulated in detail it took 45.9 min on the development machine (2026-12-14), past
// the city tier's 15, and the far field (meso, plan Task 8) failed its accuracy against micro; so
// the city tier runs it to a fast window (tests/city/bundled-cities.city.test.ts) and this file
// runs it whole in the nightly Full run only, on its own after the other traffic tests
// (`test:traffic:region`: its heap never beside Munich's full demand). As in every showcase gate,
// no road bus runs, so there is no bus check (lead, 2026-12-14,
// docs/findings/2026-12-13-sim-speed).
test(
  'luebeck-region at the showcase demand drains: at most 3 gridlocked, no stalled head, no unroutable trip, no visit adds 1,800 s, aircraft move',
  async () => {
    const gate = await showcaseMorning('luebeck-region', { asOpened: true });
    expectShowcaseGate(gate);
    expect(gate.aircraftMovements).toBeGreaterThan(0);
  },
  // A setup limit, not a gate: 45.9 min on the development machine.
  limit(5_400_000),
);
