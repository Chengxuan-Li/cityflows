import type { Road } from '../../src/schema';
import type { CapacityCase, CapacityNetwork, Probe, Published, RunRecord } from './harness';

// TASK-401d: one saturated movement against random traffic, at a junction of 50 km/h two-way
// streets with one lane each way. The major street runs west to east.
//
// The conflicting flow is HCM 2000's (exhibit 17-4) for the movement. Only its through terms carry
// cars here: nobody turns off the major road but G4's own stream, nobody enters from the opposite
// minor leg and nobody walks, so v3, v4, v6, v11, v12 and the walkers' terms are zero.
//   G1 right turn from the minor road   v2 = major through from the left
//   G2 left turn from the minor road    2 v1 + v2 + v5 = v2 + v5, both major directions
//   G3 crossing from the minor road     2 v1 + v2 + v5 = v2 + v5, both major directions
//   G4 left turn off the major road     v5 = the opposing through flow
// In G2 and G3 the flow is fed half from each side. Cars are counted as they leave their approach.
export const approach = { fromM: 5, toM: 655, entries: 10 };
export const FLOWS = [0, 200, 400, 600, 800, 1000];

/** The published values at the mean conflicting flow the junction saw, not at the nominal one. It
 * is read in the first run of each seed (the row's own runs come before its repeats). */
export function atAchieved(
  conflict: (run: RunRecord) => number,
  values: (v: number) => Published[],
) {
  const seen = new Map<number, number>();
  return {
    probe: (): Probe => ({
      measures(run) {
        const v = conflict(run);
        if (!seen.has(run.seed)) seen.set(run.seed, v);
        return { 'conflicting flow (HCM)': v };
      },
    }),
    published(): Published[] {
      if (!seen.size) return [];
      const v = [...seen.values()].reduce((sum, flow) => sum + flow, 0) / seen.size;
      return values(v).map((p) => ({ ...p, text: `${p.text} at ${v.toFixed(0)}/h` }));
    },
  };
}

/** Potential capacity (HCM 2000 eq. 17-3; HPMS Appendix N eq. 30); at no flow its limit. */
function potential(v: number, criticalS: number, followUpS: number) {
  const c =
    v === 0
      ? 3600 / followUpS
      : (v * Math.exp((-v * criticalS) / 3600)) / (1 - Math.exp((-v * followUpS) / 3600));
  return { lo: c, hi: c };
}

type Side = 'east' | 'west';
interface Movement {
  id: string;
  element: string;
  from: 'south' | 'west';
  to: Side | 'north';
  conflicting: Side[];
  /** The minor legs: the T's stem, or both in G3. */
  minor: ('south' | 'north')[];
  criticalS: number;
  followUpS: number;
}
const MOVEMENTS: Movement[] = [
  {
    id: 'G1',
    element: 'right turn from the minor road',
    from: 'south',
    to: 'east',
    conflicting: ['west'],
    minor: ['south'],
    criticalS: 6.2,
    followUpS: 3.3,
  },
  {
    id: 'G2',
    element: 'left turn from the minor road',
    from: 'south',
    to: 'west',
    conflicting: ['west', 'east'],
    minor: ['south'],
    criticalS: 7.1,
    followUpS: 3.5,
  },
  {
    id: 'G3',
    element: 'crossing from the minor road',
    from: 'south',
    to: 'north',
    conflicting: ['west', 'east'],
    minor: ['south', 'north'],
    criticalS: 6.5,
    followUpS: 4,
  },
  {
    id: 'G4',
    element: 'left turn off the major road',
    from: 'west',
    to: 'north',
    conflicting: ['east'],
    minor: ['north'],
    criticalS: 4.1,
    followUpS: 2.2,
  },
];

const ends = {
  west: { x: -1300, y: 0 },
  east: { x: 1300, y: 0 },
  south: { x: 0, y: 1300 },
  north: { x: 0, y: -1300 },
};
const opposite = { east: 'west', west: 'east' } as const;

function network(
  { from, to, conflicting, minor }: Movement,
  control: 'yield' | 'stop',
  flow: number,
  { city, node, road }: Parameters<CapacityCase['build']>[0],
): CapacityNetwork {
  const centre = node(0, 0);
  const legs: { [side: string]: { in: Road; out: Road } } = {};
  for (const side of ['west', 'east', ...minor] as const) {
    const end = node(ends[side].x, ends[side].y);
    const roadClass = side === 'west' || side === 'east' ? 'primary' : 'residential';
    const options = { roadClass, streetGroupId: `street:${side}` } as const;
    legs[side] = { in: road(end, centre, options), out: road(centre, end, options) };
  }
  centre.control = control;
  centre.minorRoads = minor.map((side) => legs[side]!.in.id);
  const queued = legs[from]!.in.id;
  const out = legs[to]!.out.id;
  return {
    city,
    feeds: [
      { ...approach, name: 'queued', road: queued, to: out },
      ...conflicting.map((side) => ({
        ...approach,
        name: side,
        road: legs[side]!.in.id,
        to: legs[opposite[side]]!.out.id,
        ratePerH: flow / conflicting.length,
      })),
    ],
    gates: {
      bottleneck: { road: queued, atM: 'exit', feed: 'queued' },
      downstream: { road: out, atM: 300, feed: 'queued' },
      ...Object.fromEntries(
        conflicting.map((side) => [side, { road: legs[side]!.in.id, atM: 'exit', feed: side }]),
      ),
    },
    // `conflict` names one gate: in G2 and G3 the total is in the probe's measures.
    ...(conflicting.length === 1 ? { conflict: conflicting[0] } : {}),
    queue: [{ road: queued, fromM: 1150, toM: 1290 }],
    free: [{ road: out, fromM: 500, toM: 1150 }],
  };
}

function giveWay(movement: Movement, control: 'yield' | 'stop', flow: number): CapacityCase {
  const { id, element, conflicting, criticalS, followUpS } = movement;
  const at = atAchieved(
    (run) => conflicting.reduce((sum, side) => sum + run.flow[side]!, 0),
    (v) => {
      const value = potential(v, criticalS, followUpS);
      if (id === 'G4') return [{ ...value, text: 'HCM 2000 ch. 17, tc 4.1 s tf 2.2 s; gated' }];
      return control === 'stop'
        ? [{ ...value, text: 'HPMS Appendix N eq. 30, Table 11 (HCM 2000)', state: 'read' }]
        : [{ ...value, text: 'stop-sign value, shown beside; no give-way value read' }];
    },
  );
  return {
    id: `${id}${control === 'stop' ? 's' : ''}@${flow}`,
    element: `${control === 'stop' ? 'stop' : 'give way'}, ${element}`,
    get published() {
      return at.published();
    },
    build: (b) => network(movement, control, flow, b),
    probe: at.probe,
  };
}

export const cases: CapacityCase[] = [
  ...MOVEMENTS.flatMap((movement) => FLOWS.map((flow) => giveWay(movement, 'yield', flow))),
  ...MOVEMENTS.slice(0, 3).flatMap((movement) =>
    FLOWS.map((flow) => giveWay(movement, 'stop', flow)),
  ),
];
