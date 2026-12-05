import { createRandom } from '../geo/random';
import { NAME_WORDS } from './names';
import type { PlanNode, PlanWay, Point, StreetPlan, Tags } from './streets';
import { writeOsm } from './xml';

/**
 * TASK-466 phase 2: an airport written as OSM tags for the unchanged importer, which derives its
 * codes from the geometry (`network/airside-codes.ts`) as it does for every real airport. The
 * generator states the codes it intends through what the importer reads: `width` on every runway
 * and taxi way (23 m for E, 15 m for C) and stands placed so that the intended code is the largest
 * whose aircraft keeps its clearance (the round trip of phase 1, findings 2026-12-02).
 *
 * The local frame: metres, x east along the runway from its western end, y north towards the
 * landside. One runway on y = 0 (45 m wide: the importer reads code F, accepted); a parallel
 * taxiway 180 m north with an exit at each end and an angled exit for each landing direction, a
 * runway hold 100 m from the centreline on every exit; a connector from the parallel taxiway to the
 * apron in the middle; the apron taxiway (code E stands, to the west of the connector) and the
 * taxilane (code C stands, to the east) on y = 320; lead-ins north to the stop positions, gates on
 * the terminal's face, the terminal behind them, the aerodrome boundary, and a one-way forecourt
 * loop behind the terminal where the access road ends.
 *
 * The stand rules (`standCode`): a stand's code is the largest whose aircraft keeps the stand
 * clearance from the same code's aircraft on every other stand and from every building. A nose
 * 11.5 m from the terminal admits E (fuselage radius 3.575 + 7.5 m = 11.075) and refuses F
 * (4.4 + 7.5 = 11.9); E stands 80 m apart keep E's 65 m span 7.5 m clear. C stands 50 m apart keep
 * C's 36 m span 4.5 m clear and refuse D (52 + 7.5 = 59.5), so there are at least two of them.
 */

export interface AirportOptions {
  /** Runway length, 1,200 to 2,800 m. */
  runwayM: number;
  /** Contact stands, 4 to 12; a third of them (at least one) for code E, the rest code C. Remote
   * code E stands come on top: one for up to 8 contact stands, two for more. */
  stands: number;
}

export const RUNWAY_M = [1200, 2800] as const;
export const STANDS = [4, 12] as const;

const RUNWAY_WIDTH_M = 45;
const WIDTH = { E: 23, C: 15 } as const;
const PARALLEL_Y = 180;
const HOLD_Y = 100;
const APRON_Y = 320;
const TERMINAL_Y = 460;
const TERMINAL_DEPTH_M = 70;
/** The stop position this far in front of the terminal's face. */
const NOSE_M = 11.5;
const E_SPACING_M = 80;
const C_SPACING_M = 50;
/** The first lead-in on either side this far from the connector. */
const FIRST_STAND_M = 70;
/** Apron taxiway and taxilane run on past the last lead-in, room for a pushback. */
const LANE_END_M = 100;
/** The terminal reaches this far past the outermost stands, the apron this far. */
const TERMINAL_SIDE_M = 45;
const APRON_SIDE_M = 100;
const APRON_FRONT_Y = 250;
/** The aerodrome boundary: around the runway, and this far behind the terminal. */
const BOUNDARY_M = 150;
const BOUNDARY_BACK_M = 15;
/** The forecourt loop: its road behind the terminal, the access point north of it. */
const FORECOURT_SOUTH_Y = TERMINAL_Y + TERMINAL_DEPTH_M + 30;
const FORECOURT_NORTH_Y = FORECOURT_SOUTH_Y + 50;
const FORECOURT_HALF_M = 100;
/** The standalone airport: the bounds this far outside, the access road this far past them. */
const MARGIN_M = 60;
const ACCESS_RUN_M = 250;

export type AirsideCode = 'C' | 'E' | 'F';

/** What the generator means each element's code to be, as the importer should read it. */
export interface AirportIntent {
  name: string;
  runway: { ref: string; code: AirsideCode };
  /** Taxiways and the taxilane by ref. */
  taxi: { ref: string; kind: 'taxiway' | 'taxilane'; code: AirsideCode }[];
  stands: { ref: string; code: AirsideCode; kind: 'contact' | 'remote' }[];
  holds: string[];
}

/** The airport's extent and its access point in the local frame. */
export function airportFrame({ runwayM }: AirportOptions) {
  return {
    west: -BOUNDARY_M,
    east: runwayM + BOUNDARY_M,
    south: -BOUNDARY_M,
    /** The aerodrome boundary's northern edge. */
    boundaryNorth: TERMINAL_Y + TERMINAL_DEPTH_M + BOUNDARY_BACK_M,
    /** The forecourt's northern edge, where the access road meets it. */
    north: FORECOURT_NORTH_Y,
    access: { x: runwayM / 2, y: FORECOURT_NORTH_Y },
  };
}

export function checkAirportOptions(options: AirportOptions) {
  const { runwayM, stands } = options;
  if (!Number.isInteger(runwayM) || runwayM < RUNWAY_M[0] || runwayM > RUNWAY_M[1])
    throw new RangeError(`The runway must be an integer from ${RUNWAY_M[0]} to ${RUNWAY_M[1]} m`);
  if (!Number.isInteger(stands) || stands < STANDS[0] || stands > STANDS[1])
    throw new RangeError(`Stands must be an integer from ${STANDS[0]} to ${STANDS[1]}`);
}

/** The airport's name: a word of the list, drawn from the seed. */
export function airportName(seed: number): string {
  const word = createRandom(seed).derive('airport').pick(NAME_WORDS);
  return `Flughafen ${word[0]!.toUpperCase()}${word.slice(1)}`;
}

/**
 * Appends the airport to `plan` (ids continuing), its local frame at `origin`, the forecourt loop
 * starting and ending at node `access`, which lies at `origin + airportFrame(options).access`.
 * Every way has class `airport`, so the street plan's checks and blocks leave it out.
 */
export function addAirport(
  plan: Pick<StreetPlan, 'nodes' | 'ways'>,
  options: AirportOptions,
  origin: Point,
  access: number,
  name: string,
  leftHand: boolean,
): AirportIntent {
  checkAirportOptions(options);
  const { runwayM: L, stands } = options;
  let nextNode = Math.max(0, ...plan.nodes.map((n) => n.id)) + 1;
  let nextWay = Math.max(0, ...plan.ways.map((w) => w.id)) + 1;
  const node = (x: number, y: number, tags: Tags = []) => {
    const n: PlanNode = { id: nextNode++, x: origin.x + x, y: origin.y + y, tags };
    plan.nodes.push(n);
    return n.id;
  };
  const way = (nodes: number[], tags: Tags) => {
    const w: PlanWay = { id: nextWay++, class: 'airport', stub: false, nodes, tags };
    plan.ways.push(w);
  };
  const area = (west: number, south: number, east: number, north: number, tags: Tags) => {
    const ring = [node(west, south), node(east, south), node(east, north), node(west, north)];
    way([...ring, ring[0]!], tags);
  };
  const surface: Tags = [['surface', 'asphalt']];
  const taxiway = (nodes: number[], ref: string, code: 'C' | 'E', kind = 'taxiway') =>
    way(nodes, [['aeroway', kind], ['ref', ref], ['width', String(WIDTH[code])], ...surface]);

  // The runway, with the angled exits' ends on it.
  const exitRun = (L * 29) / 280; // the angled exits run 290 m along a 2,800 m runway
  const r2 = (L * 2) / 7,
    r3 = (L * 5) / 7,
    middle = L / 2;
  const runway = [0, r2, r3, L].map((x) => node(x, 0));
  way(runway, [
    ['aeroway', 'runway'],
    ['ref', '09/27'],
    ['width', String(RUNWAY_WIDTH_M)],
    ...surface,
  ]);
  const parallelX = [0, r2 - exitRun, middle, r3 + exitRun, L];
  const parallel = parallelX.map((x) => node(x, PARALLEL_Y));
  taxiway(parallel, 'A', 'E');
  const holds: string[] = [];
  for (const [k, [from, to]] of (
    [
      [0, 0],
      [1, 1],
      [2, 3],
      [3, 4],
    ] as const
  ).entries()) {
    const ref = `A${k + 1}`;
    const fromX = [0, r2, r3, L][from]!,
      toX = parallelX[to]!;
    const hold = node(fromX + ((toX - fromX) * HOLD_Y) / PARALLEL_Y, HOLD_Y, [
      ['aeroway', 'holding_position'],
      ['holding_position:type', 'runway'],
      ['ref', ref],
    ]);
    holds.push(ref);
    taxiway([runway[from]!, hold, parallel[to]!], ref, 'E');
  }
  const apronEntry = node(middle, APRON_Y);
  taxiway([parallel[2]!, apronEntry], 'B', 'E');

  // Stands: code E to the west on the apron taxiway, code C to the east on the taxilane.
  const eCount = Math.max(1, Math.round(stands / 3));
  const eX = Array.from({ length: eCount }, (_, k) => middle - FIRST_STAND_M - k * E_SPACING_M);
  const cX = Array.from(
    { length: stands - eCount },
    (_, k) => middle + FIRST_STAND_M + k * C_SPACING_M,
  );
  const west = eX.at(-1)!,
    east = cX.at(-1)!;
  // Remote code E stands (airside lead, 2026-12-02) further west on the apron taxiway, E's spacing
  // on from the last contact stand, so a neighbour within 87.5 m refuses F; no gate.
  const rX = Array.from({ length: stands > 8 ? 2 : 1 }, (_, k) => west - (k + 1) * E_SPACING_M);
  const refOf = (x: number) =>
    rX.includes(x) ? `R${rX.indexOf(x) + 1}` : String([...eX].reverse().concat(cX).indexOf(x) + 1);
  const stopY = TERMINAL_Y - NOSE_M;
  const lane = (xs: number[], end: number, ref: string, code: 'C' | 'E') => {
    const roots = xs.map((x) => node(x, APRON_Y));
    taxiway(
      [apronEntry, ...roots, node(end, APRON_Y)],
      ref,
      code,
      code === 'E' ? 'taxiway' : 'taxilane',
    );
    for (const [k, x] of xs.entries())
      way(
        [roots[k]!, node(x, stopY)],
        [['aeroway', 'parking_position'], ['ref', refOf(x)], ...surface],
      );
  };
  lane([...eX, ...rX], rX.at(-1)! - LANE_END_M, 'C', 'E');
  lane(cX, east + LANE_END_M, 'T', 'C');
  for (const x of [...eX].reverse().concat(cX))
    node(x, TERMINAL_Y, [
      ['aeroway', 'gate'],
      ['ref', refOf(x)],
    ]);

  const frame = airportFrame(options);
  area(frame.west, frame.south, frame.east, frame.boundaryNorth, [
    ['aeroway', 'aerodrome'],
    ['name', name],
  ]);
  area(west - APRON_SIDE_M, APRON_FRONT_Y, east + APRON_SIDE_M, TERMINAL_Y, [
    ['aeroway', 'apron'],
    ['name', 'Terminal apron'],
    ...surface,
  ]);
  area(rX.at(-1)! - APRON_SIDE_M, APRON_FRONT_Y, west - APRON_SIDE_M, TERMINAL_Y, [
    ['aeroway', 'apron'],
    ['name', 'Remote apron'],
    ...surface,
  ]);
  area(west - TERMINAL_SIDE_M, TERMINAL_Y, east + TERMINAL_SIDE_M, TERMINAL_Y + TERMINAL_DEPTH_M, [
    ['aeroway', 'terminal'],
    ['building', 'terminal'],
    ['name', 'Terminal'],
    ['height', '14'],
  ]);

  // The forecourt: one way round, the terminal's kerb on the driver's side away from the centre
  // line (counter-clockwise where traffic keeps right, clockwise where it keeps left).
  const corners = [
    node(middle - FORECOURT_HALF_M, FORECOURT_NORTH_Y),
    node(middle - FORECOURT_HALF_M, FORECOURT_SOUTH_Y),
    node(middle + FORECOURT_HALF_M, FORECOURT_SOUTH_Y),
    node(middle + FORECOURT_HALF_M, FORECOURT_NORTH_Y),
  ];
  const ring = leftHand ? [...corners].reverse() : corners;
  way(
    [access, ...ring, access],
    [
      ['highway', 'tertiary'],
      ['name', 'Terminalring'],
      ['lanes', '1'],
      ['oneway', 'yes'],
      ['maxspeed', '30'],
      ['sidewalk', 'both'],
    ],
  );

  return {
    name,
    runway: { ref: '09/27', code: 'F' },
    taxi: [
      ...['A', 'A1', 'A2', 'A3', 'A4', 'B', 'C'].map((ref) => ({
        ref,
        kind: 'taxiway' as const,
        code: 'E' as const,
      })),
      { ref: 'T', kind: 'taxilane', code: 'C' },
    ],
    stands: [
      ...rX.map((x) => ({ ref: refOf(x), code: 'E' as const, kind: 'remote' as const })),
      ...[...eX]
        .reverse()
        .map((x) => ({ ref: refOf(x), code: 'E' as const, kind: 'contact' as const })),
      ...cX.map((x) => ({ ref: refOf(x), code: 'C' as const, kind: 'contact' as const })),
    ],
    holds,
  };
}

export interface StandaloneAirport {
  seed: number;
  runwayM: number;
  stands: number;
  country?: 'de' | 'gb' | 'us';
}

/** The airport alone: bounds around it and its access road from beyond the northern bound, so
 * the importer makes one gateway. */
export function planAirport(options: StandaloneAirport) {
  const airport = { runwayM: options.runwayM, stands: options.stands };
  checkAirportOptions(airport);
  const frame = airportFrame(airport);
  const centre = { x: (frame.west + frame.east) / 2, y: (frame.south + frame.north) / 2 };
  const origin = { x: -centre.x, y: -centre.y };
  const bounds = {
    west: frame.west + origin.x - MARGIN_M,
    east: frame.east + origin.x + MARGIN_M,
    south: frame.south + origin.y - MARGIN_M,
    north: frame.north + origin.y + MARGIN_M,
  };
  const at = { x: origin.x + frame.access.x, y: origin.y + frame.access.y };
  const nodes: PlanNode[] = [
    { id: 1, x: at.x, y: bounds.north + ACCESS_RUN_M, tags: [] },
    { id: 2, x: at.x, y: at.y, tags: [] },
  ];
  const ways: PlanWay[] = [
    {
      id: 1,
      class: 'airport',
      stub: true,
      nodes: [1, 2],
      tags: [
        ['highway', 'tertiary'],
        ['name', 'Flughafenstrasse'],
        ['lanes', '2'],
        ['lanes:forward', '1'],
        ['lanes:backward', '1'],
        ['oneway', 'no'],
        ['maxspeed', '50'],
        ['sidewalk', 'both'],
      ],
    },
  ];
  const plan = { options: { country: options.country }, nodes, ways, bounds };
  const intent = addAirport(
    plan,
    airport,
    origin,
    2,
    airportName(options.seed),
    options.country === 'gb',
  );
  return { plan, intent };
}

/** The airport alone as OSM XML; the same options give the same bytes. */
export function generateAirport(options: StandaloneAirport): string {
  return writeOsm(planAirport(options).plan);
}
