import type { buildCity } from '../../src/fixtures/build-city';
import type { CompiledCity } from '../../src/network';
import type { Road } from '../../src/schema';
import {
  DEFAULT_RUN,
  type CapacityCase,
  type CapacityNetwork,
  type Feed,
  type Probe,
  type Published,
  type Region,
  type RunRecord,
} from './harness';

// TASK-401c: merges. M1 and M2: a motorway (100 km/h) and a ramp (60 km/h) that joins it at a point,
// in the angle of src/fixtures/ramp.ts, without a lane of its own; M3: a street's lane drop. Every
// lane has saturated entries over its first `feedM` and 400 m of queue before the merge; the flow is
// counted 100 m past it, all cars.
type Builder = ReturnType<typeof buildCity>;
const QUEUE_M = 400;
const ENTRY_SPACING_M = 60;

/** Both values are per lane; the row is the total over `lanes`. */
const published = (lanes: number): Published[] =>
  [
    { perLane: 1800, text: 'a simulation, FHWA-HRT-20-008 p. 130, 131' },
    { perLane: 2321, text: 'the basic lane, HPMS Appendix N eq. 2 (HCM 2000)' },
  ].map(({ perLane, text }) => ({
    lo: perLane * lanes,
    hi: perLane * lanes,
    text: `${lanes} x ${perLane}, ${text}`,
    state: 'read' as const,
  }));
const entriesOn = (name: string, road: Road, to: Road, feedM: number, lanes = [0]): Feed => ({
  name,
  road: road.id,
  lanes,
  to: to.id,
  fromM: 5,
  toM: 5 + feedM,
  entries: feedM / ENTRY_SPACING_M,
});
/** 105 to 305 m before the merge. A lane that is fed but flows freely holds about 23 cars a km at
 * 100 km/h and 42 to 45 at 50 and 60; a region below `perKm` is not queued. */
const queueOn = (road: Road, feedM: number, perKm: number): Region => ({
  road: road.id,
  fromM: feedM + 100,
  toM: feedM + 300,
  minVehicles: 0.2 * perKm * road.lanes.length,
});

function ramps({ city, node, road }: Builder, lanes: number, feedM: number): CapacityNetwork {
  const lengthM = 5 + feedM + QUEUE_M;
  const merge = node(0, 0);
  const motorway = { roadClass: 'motorway', speedKmh: 100, lanes } as const;
  const main = road(node(-lengthM, 0), merge, motorway);
  const angle = Math.atan2(30, 100);
  const on = road(node(-lengthM * Math.cos(angle), lengthM * Math.sin(angle)), merge, {
    roadClass: 'ramp',
    speedKmh: 60,
  });
  // Cars change to the lane of their exit connector as soon as they enter the last road. With two
  // lanes there that road's start held the flow (one prototype run, seed 1: 2,734); four carry it.
  const widening = node(3000, 0);
  const after = road(merge, widening, motorway);
  const out = road(widening, node(5000, 0), { ...motorway, lanes: lanes === 1 ? 1 : 4 });
  return {
    city,
    feeds: [
      entriesOn('main', main, out, feedM, lanes === 1 ? [0] : [0, 1]),
      entriesOn('ramp', on, out, feedM),
    ],
    gates: {
      bottleneck: { road: after.id, atM: 100 },
      downstream: { road: after.id, atM: 1900 },
      main: { road: after.id, atM: 100, feed: 'main' },
      ramp: { road: after.id, atM: 100, feed: 'ramp' },
    },
    queue: [queueOn(main, feedM, 40), queueOn(on, feedM, 60)],
    free: [{ road: after.id, fromM: 900, toM: 1900 }],
  };
}

function laneDrop({ city, node, road }: Builder, feedM: number): CapacityNetwork {
  const drop = node(0, 0);
  const street = { speedKmh: 50, roadClass: 'residential' } as const;
  const before = road(node(-(5 + feedM + QUEUE_M), 0), drop, { ...street, lanes: 2 });
  const after = road(drop, node(2000, 0), street);
  return {
    city,
    feeds: [
      entriesOn('kept', before, after, feedM, [0]),
      entriesOn('dropped', before, after, feedM, [1]),
    ],
    gates: {
      bottleneck: { road: after.id, atM: 100 },
      downstream: { road: after.id, atM: 1600 },
      kept: { road: after.id, atM: 100, feed: 'kept' },
      dropped: { road: after.id, atM: 100, feed: 'dropped' },
    },
    queue: [queueOn(before, feedM, 60)],
    free: [{ road: after.id, fromM: 600, toM: 1900 }],
  };
}

/** The ramp's share of the cars that passed. For the lane drop: the share of the cars that entered
 * on the dropped lane, and that lane's share of the flow in the queue region (metres driven there,
 * by lane), since cars change lanes before it. */
const shareOf = (gate: string) => () => ({
  measures: ({ flow }: RunRecord) => ({ [`${gate} share`]: flow[gate]! / flow.bottleneck! }),
});
function dropShare(compiled: CompiledCity): Probe {
  const dropped = compiled.lanes.find(({ lane }) => lane === 1)!;
  const driven = [0, 0];
  return {
    step({ count, timeS, lane, x, speed }) {
      if (timeS <= DEFAULT_RUN.warmupS) return;
      for (let i = 0; i < count; i++)
        if (compiled.lanes[lane[i]!]?.road === dropped.road && x[i]! > -305 && x[i]! < -105)
          driven[compiled.lanes[lane[i]!]!.lane]! += speed[i]!;
    },
    measures: ({ flow }) => ({
      'dropped share': flow.dropped! / flow.bottleneck!,
      'dropped lane share, 105 to 305 m upstream': driven[1]! / (driven[0]! + driven[1]!),
    }),
  };
}

/** `feedM` is a parameter for the check with a longer feed stretch. */
export const merges = (feedM: number): CapacityCase[] => [
  {
    id: 'M1',
    element: 'ramp merge, 1 + 1 to 1',
    published: published(1),
    build: (b) => ramps(b, 1, feedM),
    probe: shareOf('ramp'),
  },
  {
    id: 'M2',
    element: 'ramp merge, 2 + 1 to 2',
    published: published(2),
    build: (b) => ramps(b, 2, feedM),
    probe: shareOf('ramp'),
  },
  {
    id: 'M3',
    element: 'lane drop, 2 to 1',
    build: (b) => laneDrop(b, feedM),
    probe: dropShare,
  },
];

export const cases = merges(600);
