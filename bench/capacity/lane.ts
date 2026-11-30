import type { CompiledCity } from '../../src/network';
import {
  fixedSignal,
  inWindow,
  type CapacityCase,
  type Probe,
  type Published,
  type RunRecord,
} from './harness';

// TASK-401a: one 3 km lane. L<v>@fed: saturated entries over the first 600 m, cars counted beyond
// them. L<v>@queue: the discharge of a standing queue, held by a signal in the middle of the lane
// (300 s red, 300 s green) and read as the HCM reads saturation flow.
const published: Record<number, Published[]> = {
  50: [
    { lo: 1700, hi: 1700, text: 'HCM 2000, two-lane rural highway per direction, only a bound' },
  ],
  100: [{ lo: 2321, hi: 2321, text: 'HCM Ch. 12, 2,200 + 10 (FFS - 50), FFS 62.1 mi/h' }],
};
const roadClass = (kmh: number) => (kmh > 50 ? 'motorway' : 'residential');
const feed = { name: 'lane', fromM: 5, toM: 605, entries: 10 };

const fed = (kmh: number): CapacityCase => ({
  id: `L${kmh}@fed`,
  element: `lane ${kmh} km/h, fed flow`,
  published: published[kmh],
  build({ city, node, road }) {
    const { id } = road(node(0, 0), node(3000, 0), { speedKmh: kmh, roadClass: roadClass(kmh) });
    return {
      city,
      feeds: [{ ...feed, road: id, to: id }],
      gates: {
        bottleneck: { road: id, atM: 655 },
        downstream: { road: id, atM: 2500 },
      },
      queue: [{ road: id, fromM: 505, toM: 605 }],
      free: [{ road: id, fromM: 1500, toM: 2900 }],
    };
  },
});

const RED_S = 300;
const GREEN_S = 300;

/** Cars standing (under 1 m/s) when the green starts, and the headways they cross the stop line
 * with: the saturation flow from the 5th to the last of them, the lost time in the first four. */
function queueProbe(compiled: CompiledCity): Probe {
  const { fromLane: approach, node } = compiled.movements.find(
    (m) => compiled.nodes[m.node]!.signal,
  )!;
  const standing: { greenS: number; trips: Set<number> }[] = [];
  let red = true;
  const cycles = (run: RunRecord) =>
    standing.flatMap(({ greenS, trips }) => {
      const queued = inWindow(run, run.crossings.bottleneck!).filter(
        (c) => trips.has(c.trip) && c.timeS > greenS && c.timeS <= greenS + GREEN_S,
      );
      return queued.length > 4 ? [{ greenS, queued }] : [];
    });
  const saturationFlow = (run: RunRecord) => {
    let cars = 0,
      seconds = 0;
    for (const { queued } of cycles(run)) {
      cars += queued.length - 5;
      seconds += queued.at(-1)!.timeS - queued[4]!.timeS;
    }
    return (3600 * cars) / seconds;
  };
  return {
    step(snapshot) {
      const { state, phase } = snapshot.signals!;
      const nowRed = !(phase[node] === 0 && state[node] === 0);
      if (red && !nowRed) {
        const trips = new Set<number>();
        for (let i = 0; i < snapshot.count; i++)
          if (snapshot.lane[i] === approach && snapshot.speed[i]! < 1)
            trips.add(snapshot.id[i]! - 1);
        standing.push({ greenS: snapshot.timeS, trips });
      }
      red = nowRed;
    },
    capacity: saturationFlow,
    measures(run) {
      const measured = cycles(run);
      const headway = 3600 / saturationFlow(run);
      const average = (pick: (cycle: (typeof measured)[number]) => number) =>
        measured.reduce((sum, cycle) => sum + pick(cycle), 0) / measured.length;
      return {
        cycles: measured.length,
        'queued cars per cycle': average(({ queued }) => queued.length),
        'lost time s (first four)': average(
          ({ greenS, queued }) => queued[3]!.timeS - greenS - 4 * headway,
        ),
      };
    },
  };
}

const queue = (kmh: number): CapacityCase => ({
  id: `L${kmh}@queue`,
  element: `lane ${kmh} km/h, discharge of a standing queue`,
  build({ city, node, road }) {
    const options = { speedKmh: kmh, roadClass: roadClass(kmh) } as const;
    const middle = node(1500, 0);
    const before = road(node(0, 0), middle, options);
    const after = road(middle, node(3000, 0), options);
    fixedSignal(
      middle,
      [
        { greenS: GREEN_S, groups: [[before.id, after.id]] },
        { greenS: RED_S, groups: [] },
      ],
      0,
      0,
    );
    return {
      city,
      feeds: [{ ...feed, road: before.id, to: after.id }],
      gates: {
        bottleneck: { road: before.id, atM: 'exit' },
        downstream: { road: after.id, atM: 1000 },
      },
      queue: [{ road: before.id, fromM: 1300, toM: 1490 }],
      free: [{ road: after.id, fromM: 700, toM: 1400 }],
    };
  },
  probe: queueProbe,
});

export const cases: CapacityCase[] = [30, 50, 100].flatMap((kmh) => [fed(kmh), queue(kmh)]);
