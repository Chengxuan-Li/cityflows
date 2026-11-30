import { createEditor } from '../../src/editor';
import type { buildCity } from '../../src/fixtures/build-city';
import type { CapacityCase, CapacityNetwork, Feed, Region } from './harness';

// TASK-434: the editor's ramp (`addRamp`): the ramp gains a lane of its own for a 60 m taper, where
// its cars change into the mainline. A motorway (100 km/h) with one (T1) or two lanes (T2); both
// streams saturated over 600 m, 400 m of queue before the join, the flow counted 100 m past the
// taper, all cars. M1 and M2 join at a point instead.
type Builder = ReturnType<typeof buildCity>;
const FEED_M = 600;
const END_M = 5 + FEED_M + 400;
const RAMP_M = 300;
const entries = (name: string, road: string, to: string, lanes = [0]): Feed => ({
  name,
  road,
  lanes,
  to,
  fromM: 5,
  toM: 5 + FEED_M,
  entries: FEED_M / 60,
});
/** As M1's and M2's: a lane that flows freely holds less than `perKm` cars a km. */
const queueOn = (road: string, lanes: number, perKm: number): Region => ({
  road,
  fromM: FEED_M + 100,
  toM: FEED_M + 300,
  minVehicles: 0.2 * perKm * lanes,
});

function taper({ city, node, road }: Builder, lanes: number): CapacityNetwork {
  // The feeder runs beside the motorway, 100 m south (the curb side under right-hand traffic); the
  // ramp leaves it 300 m before it joins.
  const motorway = { roadClass: 'motorway', speedKmh: 100, lanes } as const;
  const widening = node(4000, 0);
  const main = road(node(-END_M, 0), widening, motorway);
  const feeder = road(node(-RAMP_M - END_M, 100), node(0, 100), {
    roadClass: 'primary',
    speedKmh: 60,
  });
  // Cars change to their exit's lane as soon as they enter the last road; four lanes carry that.
  const out = road(widening, node(6000, 0), { ...motorway, lanes: lanes === 1 ? 1 : 4 });
  const editor = createEditor(city);
  const result = editor.apply({
    kind: 'addRamp',
    from: { roadId: feeder.id, atM: END_M },
    to: { roadId: main.id, atM: END_M },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const built = structuredClone(editor.city);
  const roads = Object.values(built.roads);
  const before = roads.find((r) => r.from === main.from)!;
  const feed = roads.find((r) => r.from === feeder.from)!;
  const taperRoad = roads.find((r) => r.from === before.to)!;
  const after = roads.find((r) => r.from === taperRoad.to)!;
  return {
    city: built,
    feeds: [
      entries('main', before.id, out.id, lanes === 1 ? [0] : [0, 1]),
      entries('ramp', feed.id, out.id),
    ],
    gates: {
      bottleneck: { road: after.id, atM: 100 },
      downstream: { road: after.id, atM: 1900 },
      main: { road: after.id, atM: 100, feed: 'main' },
      ramp: { road: after.id, atM: 100, feed: 'ramp' },
    },
    queue: [queueOn(before.id, lanes, 40), queueOn(feed.id, 1, 60)],
    free: [{ road: after.id, fromM: 900, toM: 1900 }],
  };
}

export const cases: CapacityCase[] = [1, 2].map((lanes) => ({
  id: `T${lanes}`,
  element: `addRamp taper, ${lanes} + 1 to ${lanes}`,
  published: [1800, 2321].map((perLane) => ({
    lo: perLane * lanes,
    hi: perLane * lanes,
    text: `${lanes} x ${perLane}, as M${lanes}`,
    state: 'read' as const,
  })),
  build: (b) => taper(b, lanes),
  probe: () => ({
    measures: ({ flow }) => ({ 'main cars/h': flow.main!, 'ramp cars/h': flow.ramp! }),
  }),
}));
