import { compile } from '../../src/network';
import { generateSignalProgram } from '../../src/network/signal-program';
import type { Node, Road } from '../../src/schema';
import type { CapacityCase, CapacityNetwork, Feed } from './harness';

// Traffic cells, step 2 of the exits' refit: the sustained discharge of one flooded single-lane
// approach at an isolated junction of each kind a cell's exit road ends at, for the exits the
// references never queued (bench/cells-junctions.ts writes the table bench/cells-fit.ts reads).
// Streets of 50 km/h, legs 1300 m, one lane each way; the flooded approach is saturated, the other
// arms carry Poisson traffic straight on. Kinds:
//   none        one road in and one out (a plain node)
//   uncontrolled@v   four arms, no sign: the west approach, v cars/h crossing it (north and south,
//                    half each way)
//   major@v     four arms, give way on the north and south legs, the west approach (not in
//               `cases`: the minor legs' cars cannot cross a flooded major street, so the harness
//               finds the case starved; bench/cells-fit.ts gives a major street the rate of
//               `none`, its left turners' wait for the oncoming not counted)
//   yield@v / stop@v   the south leg (give way / stop), v cars/h on the major street (half each way)
//   signal4@v   four arms, a signal with the program the import gives a signal without one
//               (`generateSignalProgram`): the west approach, v/3 cars/h straight on from each
//               other arm
//   signal3@v   three arms (west, east, south), signal: the west approach, v/2 from the east
//               straight on and from the south to the east
// With `turns` (ids `...+t`) the flooded approach's cars turn as at a typical urban junction (an
// assumption, not measured: the references do not log turns): 70 % straight on, 15 % to each side
// arm; at a three-arm junction 80 % straight on and 20 % to the side arm. Without, all go straight.
export type JunctionKind =
  'none' | 'uncontrolled' | 'major' | 'yield' | 'stop' | 'signal4' | 'signal3';

const LEG_M = 1300;
const ends = {
  west: { x: -LEG_M, y: 0 },
  east: { x: LEG_M, y: 0 },
  south: { x: 0, y: LEG_M },
  north: { x: 0, y: -LEG_M },
} as const;
type Side = keyof typeof ends;
const across: Record<Side, Side> = { west: 'east', east: 'west', north: 'south', south: 'north' };
const approach = { fromM: 5, toM: 655, entries: 10 };

function network(
  kind: JunctionKind,
  turns: boolean,
  flow: number,
  { city, node, road }: Parameters<CapacityCase['build']>[0],
): CapacityNetwork {
  const centre = node(0, 0);
  const sides: Side[] =
    kind === 'none'
      ? ['west', 'east']
      : kind === 'signal3'
        ? ['west', 'east', 'south']
        : ['west', 'east', 'south', 'north'];
  const flooded: Side = kind === 'yield' || kind === 'stop' ? 'south' : 'west';
  const legs = {} as Record<Side, { in?: Road; out?: Road }>;
  const nodes = {} as Record<Side, Node>;
  for (const side of sides) nodes[side] = node(ends[side].x, ends[side].y);
  for (const side of sides) {
    const major = side === 'west' || side === 'east';
    const options = {
      roadClass: major ? 'primary' : 'residential',
      lanes: 1,
      ...(kind === 'none' ? {} : { streetGroupId: `street:${side}` }),
    } as const;
    legs[side] = {
      ...(kind !== 'none' || side === 'west' ? { in: road(nodes[side], centre, options) } : {}),
      ...(kind !== 'none' || side === 'east' ? { out: road(centre, nodes[side], options) } : {}),
    };
  }
  if (kind === 'major' || kind === 'yield' || kind === 'stop') {
    centre.control = kind === 'stop' ? 'stop' : 'yield';
    centre.minorRoads = (['south', 'north'] as const).map((side) => legs[side].in!.id);
  }
  if (kind === 'signal4' || kind === 'signal3') {
    // The program the import gives a signal without one in the source (signal-program.ts).
    const compiled = compile(city);
    if (!compiled.ok) throw new Error(`${kind}: ${JSON.stringify(compiled.diagnostics)}`);
    const program = generateSignalProgram(city, centre, sides.length, compiled.compiled, []);
    centre.control = 'signal';
    centre.signal = program;
  }
  const queued = legs[flooded].in!.id;
  const out = legs[across[flooded]].out!.id;
  const sideArms = sides.filter((side) => side !== flooded && side !== across[flooded]);
  const shares: [Side, number][] = !turns
    ? [[across[flooded], 1]]
    : sideArms.length === 2
      ? [[across[flooded], 0.7], ...sideArms.map((side) => [side, 0.15] as [Side, number])]
      : sideArms.length === 1
        ? [
            [across[flooded], 0.8],
            [sideArms[0]!, 0.2],
          ]
        : [[across[flooded], 1]];
  const others: Feed[] = [];
  const stream = (side: Side, to: Side, ratePerH: number) =>
    others.push({
      ...approach,
      name: side,
      road: legs[side].in!.id,
      to: legs[to].out!.id,
      ratePerH,
    });
  if (kind === 'uncontrolled' || kind === 'major') {
    stream('north', 'south', flow / 2);
    stream('south', 'north', flow / 2);
  }
  if (kind === 'yield' || kind === 'stop') {
    stream('west', 'east', flow / 2);
    stream('east', 'west', flow / 2);
  }
  if (kind === 'signal4') {
    stream('east', 'west', flow / 3);
    stream('north', 'south', flow / 3);
    stream('south', 'north', flow / 3);
  }
  if (kind === 'signal3') {
    stream('east', 'west', flow / 2);
    stream('south', 'east', flow / 2);
  }
  return {
    city,
    feeds: [
      ...shares.map(([to, share]) => ({
        ...approach,
        entries: Math.round(20 * share),
        name: `queued:${to}`,
        road: queued,
        to: legs[to].out!.id,
      })),
      ...others,
    ],
    // All cars leaving the flooded approach (whichever way), and its straight-on cars downstream.
    gates: {
      bottleneck: { road: queued, atM: 'exit' },
      downstream: { road: out, atM: 300, feed: `queued:${across[flooded]}` },
    },
    queue: [{ road: queued, fromM: 1150, toM: 1290 }],
    free: shares.map(([to]) => ({ road: legs[to].out!.id, fromM: 500, toM: 1150 })),
  };
}

export interface JunctionCase extends CapacityCase {
  kind: JunctionKind;
  turns: boolean;
  flow: number;
}

export function junctionCase(kind: JunctionKind, turns: boolean, flow: number): JunctionCase {
  return {
    id: `${kind}${turns ? '+t' : ''}@${flow}`,
    element: `${kind}${turns ? ', turning' : ''}, ${flow}/h on the other arms`,
    kind,
    turns,
    flow,
    build: (b) => network(kind, turns, flow, b),
  };
}

export const FLOWS = [0, 200, 400, 600, 800];

export const cases: JunctionCase[] = [
  junctionCase('none', false, 0),
  ...[true, false].flatMap((turns) => [
    ...FLOWS.map((v) => junctionCase('uncontrolled', turns, v)),
    ...FLOWS.map((v) => junctionCase('yield', turns, v)),
    ...FLOWS.map((v) => junctionCase('stop', turns, v)),
    ...[300, 900].map((v) => junctionCase('signal4', turns, v)),
    ...[300, 900].map((v) => junctionCase('signal3', turns, v)),
  ]),
];
