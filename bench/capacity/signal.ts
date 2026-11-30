import type { CompiledCity } from '../../src/network';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import {
  fixedSignal,
  inWindow,
  type CapacityCase,
  type Probe,
  type Published,
  type RunRecord,
} from './harness';

// TASK-401b: one 50 km/h approach lane of a four-arm junction, 60 s cycle (27 s green, 3 s amber,
// 30 s red), read the HCM way. Only the movement measured is green; the other arms are empty.
// S3 (permitted left) has no case: a phase that serves a left turn and its opposing through flow
// is the compile error `signal_conflict` (architecture decision 12 and section 16).
const GREEN_S = 27;
const AMBER_S = 3;
/** The compiled stop line: 3 m before the end of the 1493.5 m lane. */
const STOP_LINE_M = 1490.5;
const MIN_GAP_M = DEFAULT_SIM_PARAMS.idm.minGapM;

const s1: Published[] = [
  { lo: 1900, hi: 1900, text: 'HPMS Appendix N, base', state: 'read' },
  { lo: 1500, hi: 2000, text: 'HPMS Appendix N / Signal Timing Manual, common', state: 'read' },
  {
    lo: 1800,
    hi: 1800,
    text: 'HPMS Appendix N / Signal Timing Manual, working figure',
    state: 'read',
  },
  { lo: 2000, hi: 2000, text: 'HBS 2015' },
  { lo: 2080, hi: 2080, text: 'RR67, non-nearside lane' },
  { lo: 1655, hi: 1655, text: 'Louisiana' },
  { lo: 1750, hi: 1750, text: 'HCM, under 250,000 people' },
];
const s2: Published[] = [
  { lo: 1805, hi: 1805, text: 'HPMS Appendix N Table 10 case 1, 0.95 of S1', state: 'read' },
];

/** The cars standing (under 1 m/s) when a green starts and the headways they cross the stop line
 * with in that green: the saturation flow from the 5th to the last of them, the start-up lost time
 * from the first four. The red can halt a car that entered on amber beyond the stopping point (2 m
 * short of the line), even over the line: it counts in the queue's order, and the lost time is read
 * in the greens that start with no car beyond that point. */
function saturationProbe(compiled: CompiledCity): Probe {
  const { signal, idx: node } = compiled.nodes.find((n) => n.signal)!;
  const approach = compiled.movements[signal!.phases[0]!.movements[0]!]!.fromLane;
  const { stopM, polyline } = compiled.lanes[approach]!;
  if (stopM !== STOP_LINE_M) throw new Error('The stop line moved');
  const greens: { startS: number; standing: Map<number, number> }[] = [];
  let red = true;
  const cycles = (run: RunRecord) =>
    greens
      .filter(({ startS }) => startS >= run.fromS && startS + GREEN_S <= run.toS)
      .map(({ startS, standing }) => {
        const crossed = run.crossings.stopLine!.filter(
          (c) => c.timeS > startS && c.timeS <= startS + GREEN_S,
        );
        const fronts = [...standing.values()];
        return {
          startS,
          crossed,
          queued: crossed.filter((c) => standing.has(c.trip)),
          over: fronts.filter((m) => m >= stopM).length,
          headM: Math.max(...fronts),
        };
      })
      .filter(({ queued, over }) => queued.length + over > 4);
  const saturationFlow = (run: RunRecord) => {
    let cars = 0,
      seconds = 0;
    for (const { queued, over } of cycles(run)) {
      cars += queued.length + over - 5;
      seconds += queued.at(-1)!.timeS - queued[4 - over]!.timeS;
    }
    return (3600 * cars) / seconds;
  };
  return {
    step(snapshot) {
      const { state, phase } = snapshot.signals!;
      const nowRed = !(phase[node] === 0 && state[node] === 0);
      if (red && !nowRed) {
        const standing = new Map<number, number>();
        for (let i = 0; i < snapshot.count; i++)
          if (snapshot.lane[i] === approach && snapshot.speed[i]! < 1)
            standing.set(snapshot.id[i]! - 1, snapshot.x[i]! - polyline[0]!.x);
        greens.push({ startS: snapshot.timeS, standing });
      }
      red = nowRed;
    },
    capacity: saturationFlow,
    measures(run) {
      const measured = cycles(run);
      const clean = measured.filter(({ headM }) => headM <= stopM - MIN_GAP_M + 0.1);
      const headway = 3600 / saturationFlow(run);
      const average = (list: typeof measured, pick: (cycle: (typeof measured)[number]) => number) =>
        list.reduce((sum, cycle) => sum + pick(cycle), 0) / list.length;
      return {
        cycles: measured.length,
        'cars per cycle':
          (inWindow(run, run.crossings.bottleneck!).length * 60) / (run.toS - run.fromS),
        'cars per green': average(measured, ({ crossed }) => crossed.length),
        'of them standing at its start': average(measured, ({ queued }) => queued.length),
        'greens with a car beyond the stopping point': measured.length - clean.length,
        'of them over the stop line': measured.filter(({ over }) => over).length,
        'lost time s (first four)': average(
          clean,
          ({ startS, queued }) => queued[3]!.timeS - startS - 4 * headway,
        ),
        'first car s': average(clean, ({ startS, queued }) => queued[0]!.timeS - startS),
        'speed m/s (5th car on)': average(
          measured,
          ({ queued, over }) =>
            queued.slice(4 - over).reduce((sum, c) => sum + c.speedMps, 0) /
            (queued.length + over - 4),
        ),
      };
    },
  };
}

const signal = (
  id: string,
  element: string,
  turn: 'through' | 'left',
  published: Published[],
): CapacityCase => ({
  id,
  element,
  published,
  build({ city, node, street }) {
    const junction = node(0, 0);
    const [approach] = street(node(-1500, 0), junction);
    const east = street(junction, node(1500, 0))[0];
    const north = street(junction, node(0, -1500))[0];
    street(junction, node(0, 300));
    const exit = turn === 'left' ? north : east;
    fixedSignal(
      junction,
      [
        { greenS: GREEN_S, groups: [[approach.id, exit.id]] },
        { greenS: 60 - GREEN_S - 2 * AMBER_S, groups: [] },
      ],
      AMBER_S,
      0,
    );
    return {
      city,
      feeds: [{ name: 'lane', road: approach.id, to: exit.id, fromM: 5, toM: 655, entries: 10 }],
      gates: {
        bottleneck: { road: approach.id, atM: 'exit' },
        stopLine: { road: approach.id, atM: STOP_LINE_M },
        downstream: { road: exit.id, atM: 1000 },
      },
      queue: [{ road: approach.id, fromM: 1300, toM: 1480 }],
      free: [{ road: exit.id, fromM: 700, toM: 1400 }],
    };
  },
  probe: saturationProbe,
});

export const cases: CapacityCase[] = [
  signal('S1', 'signal, through', 'through', s1),
  signal('S2', 'signal, protected left', 'left', s2),
];
