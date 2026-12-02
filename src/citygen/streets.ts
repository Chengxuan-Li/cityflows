import { createRandom, type Random } from '../geo/random';
import { planCity, type CityOptions } from './land-use';
import { NAME_PARTS, NAME_WORDS } from './names';
import { RADIAL_RIVER_MIN_BLOCKS, radialLines, radialSkeleton } from './radial';
import {
  JUNCTION_CLEAR_M,
  STREET_CLEAR_M,
  RIVER_STEP_M,
  cutRiver,
  riverCrossings,
  riverDistance2,
  riverPolygon,
} from './water';
import { addBusStops, type StopPair } from './transit';
import {
  addAirport,
  airportFrame,
  airportName,
  checkAirportOptions,
  type AirportIntent,
  type AirportOptions,
} from './airport';
import { writeOsm } from './xml';

/**
 * TASK-461 (GC-1): a street plan from a seed, written as OSM XML for the unchanged importer.
 *
 * Only exact or correctly rounded operations are used (`+ - * /`, `sqrt`, rounding, integer bit
 * operations; the lint rule for `src/citygen`), so the same options give the same bytes on every
 * engine. Directions are unit vectors normalised by `sqrt`; no angle is ever computed.
 *
 * A pattern makes a skeleton: junctions, the links between them with their street line and class,
 * the arterials' runs past the plan, a roundabout. The plan is then built the same way for every
 * pattern: controls from the lines meeting at each junction, lanes, turn lanes, signs, names.
 *
 * The organic grid: a lattice of 150 m blocks bent by a smooth displacement field (a sum of
 * polynomial bumps) and jittered per junction. Every fourth lattice line is an arterial (2+2
 * lanes), the line halfway between two arterials a collector, the rest local streets; arterials
 * and collectors leave the bounds at both ends, so the importer makes their gateways, and the
 * outermost lattice lines are a closed rim street where the local streets end. Some local links
 * are left out, making T junctions and longer blocks; one pair of local streets in each direction
 * is one-way in opposite directions; one collector crossing is a roundabout. Crossings of
 * collectors and arterials are signalised with turn lanes; a minor street gives way or stops
 * before a major one. Bus stop pairs stand along the arterials (`transit.ts`, TASK-463).
 * `generateStreets` also writes the plan's land use (TASK-462, `land-use.ts`,
 * which reads this plan; the two modules import each other's functions only).
 *
 * The radial plan (`radial.ts`): rings 150 m apart around a central roundabout, spokes between
 * them. With `river`, a river crosses either plan (`water.ts`).
 */

/** Raised whenever the same options would give different XML. */
export const GENERATOR_VERSION = 3;

export interface StreetOptions {
  pattern: 'organic' | 'radial';
  seed: number;
  /** Blocks along each side of the square plan (organic), or across the round one (radial). */
  blocks: number;
  /** A river through the plan, crossed by bridges. */
  river?: boolean;
  /** Where the plan lies (`xml.ts`), so the importer gives theme, side and country; `de` if
   * absent. In `gb` traffic keeps left: the roundabout runs clockwise and a signal's own turn lane
   * is the right one. */
  country?: 'de' | 'gb' | 'us';
  /** TASK-466: an airport south of the plan (organic pattern only, `airport.ts`). */
  airport?: AirportOptions;
}

export const BLOCK_M = 150;
export const MIN_BLOCKS = 4;
/** Each lattice line has a name of its own from the 60 words. */
export const MAX_BLOCKS = 28;
/** The shortest street between two junctions. */
export const MIN_EDGE_M = 45;
/** Arms of a junction at least 60 degrees apart: the cosine between them at most 1/2. */
export const MAX_ARM_COS = 0.5;
/** A stop or give-way sign stands this far before its junction. */
const SIGN_SETBACK_M = 12;
const RING_RADIUS_M = 20;
/** Pieces of the ring between two entries. */
const RING_STEPS = 8;
/** An arterial or collector runs this far past the plan's last junction, across the bounds. */
const STUB_M = 250;
/** The bounds lie this far outside the outermost junctions. */
const MARGIN_M = 60;
export const JITTER_M = 8;
/** How far one bump of the displacement field moves its centre, least and most. */
const FIELD_M = [40, 80] as const;
/** Share of the eligible local links left out. */
const DROP_SHARE = 0.25;
/** Attempts with fresh draws before a seed is reported as giving no plan within the limits. */
const ATTEMPTS = 8;
/** The river runs this far past the plan's junctions at both ends. */
const RIVER_RUN_M = 400;
/** TASK-466: the aerodrome boundary lies this far south of the southernmost street point. */
const AIRPORT_GAP_M = 200;

export type LineClass = 'arterial' | 'collector' | 'local';
export type WayClass = LineClass | 'ring';
/** TASK-462: `area`, a closed way of an outline, lot, park or school; `aisle`, a lot's service
 * road or aisle. TASK-466: `airport`, any way of the airport (`airport.ts`), its forecourt too. */
export type LandClass = 'area' | 'aisle' | 'airport';
export const isStreet = (way: PlanWay): way is PlanWay & { class: WayClass } =>
  way.class !== 'area' && way.class !== 'aisle' && way.class !== 'airport';
export type Tags = [string, string][];

/** Metres, x east and y north, around the plan's centre. */
export interface PlanNode {
  id: number;
  x: number;
  y: number;
  tags: Tags;
}

export interface PlanWay {
  id: number;
  class: WayClass | LandClass;
  /** True for an arterial's or collector's run past the plan, which the bounds cut. */
  stub: boolean;
  /** TASK-461: a street on a deck over the river (`bridge=yes`, `layer=1`). */
  bridge?: boolean;
  nodes: number[];
  tags: Tags;
}

export interface StreetPlan {
  options: StreetOptions;
  nodes: PlanNode[];
  ways: PlanWay[];
  /** The river's centreline, metres around the centre (its water is an `area` way); null without a river. */
  river: Point[] | null;
  /** Metres around the centre. */
  bounds: { west: number; south: number; east: number; north: number };
  /** TASK-463: the bus stop pairs, whose poles are among `nodes`. */
  busStops: StopPair[];
  /** TASK-466: where the airport's local frame lies and the access road's end, while planned;
   * then what the airport's codes are meant to be. Absent without an airport. */
  airport?: { origin: Point; access: number; intent: AirportIntent | null };
}

export interface Point {
  x: number;
  y: number;
}

const rank: Record<LineClass, number> = { local: 0, collector: 1, arterial: 2 };
const highway: Record<LineClass, string> = {
  arterial: 'secondary',
  collector: 'tertiary',
  local: 'residential',
};
const maxspeed: Record<LineClass, string> = { arterial: '50', collector: '50', local: '30' };

/** The generated city's OSM XML: the street plan and (TASK-462) its land use. */
export function generateStreets(options: CityOptions): string {
  return writeOsm(planCity(options));
}

export function planStreets(options: StreetOptions): StreetPlan {
  const { pattern, seed, blocks } = options;
  if (pattern !== 'organic' && pattern !== 'radial')
    throw new RangeError(`Unknown street pattern ${String(pattern)}`);
  if (!Number.isSafeInteger(seed)) throw new RangeError('The seed must be a safe integer');
  if (options.country !== undefined && !['de', 'gb', 'us'].includes(options.country))
    throw new RangeError(`Unknown country ${String(options.country)}`);
  if (!Number.isInteger(blocks) || blocks < MIN_BLOCKS || blocks > MAX_BLOCKS)
    throw new RangeError(`Blocks must be an integer from ${MIN_BLOCKS} to ${MAX_BLOCKS}`);
  if (pattern === 'radial' && radialLines(blocks) > NAME_WORDS.length)
    throw new RangeError(`A radial plan of ${blocks} blocks has more streets than names`);
  if (pattern === 'radial' && options.river && blocks < RADIAL_RIVER_MIN_BLOCKS)
    throw new RangeError(
      `A radial plan with a river needs at least ${RADIAL_RIVER_MIN_BLOCKS} blocks across`,
    );
  if (options.airport) {
    checkAirportOptions(options.airport);
    if (pattern !== 'organic') throw new RangeError('An airport needs the organic pattern');
  }
  const root = createRandom(seed);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const random = root.derive(attempt);
    const skeleton =
      pattern === 'organic' ? organicSkeleton(options, random) : radialSkeleton(options, random);
    const plan = buildPlan(options, skeleton, random);
    if (withinLimits(plan)) {
      plan.busStops = addBusStops(plan);
      if (options.airport && plan.airport)
        plan.airport.intent = addAirport(
          plan,
          options.airport,
          plan.airport.origin,
          plan.airport.access,
          airportName(seed),
          options.country === 'gb',
        );
      return plan;
    }
  }
  throw new Error(`No street plan within the limits for seed ${seed} after ${ATTEMPTS} attempts`);
}

export const unit = (p: Point): Point => {
  const length = Math.sqrt(p.x * p.x + p.y * p.y);
  return { x: p.x / length, y: p.y / length };
};
const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
export const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

/** A monotone stand-in for the angle of a direction, from 0 to 4 counter-clockwise from east. */
export function pseudoAngle({ x, y }: Point): number {
  if (y >= 0) return x >= 0 ? y / (x + y) : 1 - x / (y - x);
  return x < 0 ? 2 - y / (-x - y) : 3 + x / (x - y);
}

/** The displacement field: polynomial bumps (1 - r²/R²)², each moving its area one way. */
export function displacementField(
  random: Random,
  half: number,
  count: number,
  amplitude: readonly [number, number] = FIELD_M,
): (p: Point) => Point {
  const bumps = Array.from({ length: count }, () => {
    let dx = 0,
      dy = 0,
      d2 = 0;
    while (d2 > 1 || d2 < 0.01) {
      dx = random.uniform(-1, 1);
      dy = random.uniform(-1, 1);
      d2 = dx * dx + dy * dy;
    }
    const d = Math.sqrt(d2);
    const size = random.uniform(amplitude[0], amplitude[1]);
    return {
      cx: random.uniform(-half - 300, half + 300),
      cy: random.uniform(-half - 300, half + 300),
      r: random.uniform(500, 1000),
      vx: (dx / d) * size,
      vy: (dy / d) * size,
    };
  });
  return (p) => {
    let { x, y } = p;
    for (const b of bumps) {
      const ux = p.x - b.cx,
        uy = p.y - b.cy;
      const s = (ux * ux + uy * uy) / (b.r * b.r);
      if (s >= 1) continue;
      const w = (1 - s) * (1 - s);
      x += b.vx * w;
      y += b.vy * w;
    }
    return { x, y };
  };
}

/** A street between two junctions of the skeleton. */
export interface Link {
  a: number;
  b: number;
  line: LineClass;
  /** The street line it belongs to; one name a line. */
  key: string;
  /** From junction a to junction b, both included. */
  points: Point[];
  /** 1: one-way from a to b; -1: from b to a; 0: two-way. */
  oneway: number;
  dropped: boolean;
  bridge: boolean;
  /** A curved street (a ring's arc): no turn lane is added on it, as the importer folds a lane
   * that widens a short curve (radial seed 3, `foldCusps`). */
  curved?: boolean;
}

/** What a pattern makes; `buildPlan` turns it into nodes, ways and tags. */
export interface Skeleton {
  /** Junction positions by index; null where there is none. */
  junctions: (Point | null)[];
  links: Link[];
  /** The arterials' runs past the plan: from a junction, along its line, outward. */
  stubs: { at: number; key: string }[];
  /** The junction drawn as a roundabout, or -1. */
  roundabout: number;
  /** TASK-466: the run past the plan that becomes the airport's access road. */
  access?: { at: number; key: string };
  name: (key: string, line: LineClass) => string;
  river: Point[] | null;
}

/** Junctions that keep their links when the river is cut: the roundabout. */
export function riverCut(skeleton: Skeleton): Set<number> {
  const { river, junctions, links, stubs, roundabout } = skeleton;
  if (!river) return new Set();
  const stubArms = junctions.map(() => 0);
  for (const stub of stubs) stubArms[stub.at]!++;
  return cutRiver(
    river,
    junctions,
    links,
    (j) => stubArms[j]!,
    (j) => j === roundabout,
  );
}

/** A river's centreline from `from` to `to` in steps, each point moved by `move`. */
export function riverLine(from: Point, to: Point, move: (p: Point) => Point): Point[] {
  const d = sub(to, from);
  const steps = Math.ceil(Math.sqrt(d.x * d.x + d.y * d.y) / RIVER_STEP_M);
  return Array.from({ length: steps + 1 }, (_, k) => move(lerp(from, to, k / steps)));
}

function organicSkeleton(options: StreetOptions, random: Random): Skeleton {
  const { blocks } = options;
  const n = blocks + 1;
  const half = (blocks * BLOCK_M) / 2;
  const phase = 1 + Math.floor(random.derive('phase').next() * 2);
  const lineClass = (k: number): LineClass => {
    if (k === 0 || k === n - 1) return 'local';
    const r = (((k - phase) % 4) + 4) % 4;
    return r === 0 ? 'arterial' : r === 2 ? 'collector' : 'local';
  };

  const displace = displacementField(
    random.derive('field'),
    half,
    Math.max(3, Math.round((blocks * blocks) / 12)),
  );
  const jitterRandom = random.derive('jitter');
  const jitter = Array.from({ length: n * n }, () => ({
    x: jitterRandom.uniform(-JITTER_M, JITTER_M),
    y: jitterRandom.uniform(-JITTER_M, JITTER_M),
  }));
  const lattice = (index: number): Point => ({
    x: (index % n) * BLOCK_M - half,
    y: Math.floor(index / n) * BLOCK_M - half,
  });
  /** A point on the link from lattice node a to b: the straight link bent by the field. */
  const along = (a: number, b: number, t: number): Point => {
    const p = displace(lerp(lattice(a), lattice(b), t));
    const j = lerp(jitter[a]!, jitter[b]!, t);
    return { x: p.x + j.x, y: p.y + j.y };
  };
  const position = (a: number) => along(a, a, 0);
  const link = (a: number, b: number, line: LineClass, key: string): Link => ({
    a,
    b,
    line,
    key,
    points: [0, 1 / 3, 2 / 3, 1].map((t) => along(a, b, t)),
    oneway: 0,
    dropped: false,
    bridge: false,
  });

  const links: Link[] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i + 1 < n; i++)
      links.push(link(j * n + i, j * n + i + 1, lineClass(j), `r${j}`));
  for (let i = 0; i < n; i++)
    for (let j = 0; j + 1 < n; j++)
      links.push(link(j * n + i, (j + 1) * n + i, lineClass(i), `c${i}`));

  // One-way pairs: the two local streets beside one band's collector, in opposite directions.
  const onewayRandom = random.derive('oneway');
  const onewayLines = new Map<string, number>();
  const bands: number[] = [];
  for (let k = 1; k + 3 <= n - 2; k++) if (lineClass(k) === 'arterial') bands.push(k);
  if (bands.length)
    for (const prefix of ['r', 'c']) {
      const band = onewayRandom.pick(bands);
      onewayLines.set(`${prefix}${band + 1}`, 1);
      onewayLines.set(`${prefix}${band + 3}`, -1);
    }
  for (const edge of links) edge.oneway = onewayLines.get(edge.key) ?? 0;

  // The river: between two neighbouring two-way rows, through the middle of their blocks.
  let riverRows: number[] = [];
  let river: Point[] | null = null;
  if (options.river) {
    const twoWay = (j: number) => !onewayLines.has(`r${j}`) && !onewayLines.has(`r${j + 1}`);
    let candidates: number[] = [];
    for (let j = 1; j + 2 < n; j++) if (twoWay(j)) candidates.push(j);
    // A small plan whose inner rows are all one-way: the river runs beside an outer row.
    if (!candidates.length) candidates = [0, n - 2].filter(twoWay);
    const j0 = random.derive('river').pick(candidates);
    riverRows = [j0, j0 + 1];
    const y = (j0 + 0.5) * BLOCK_M - half;
    river = riverLine({ x: -half - RIVER_RUN_M, y }, { x: half + RIVER_RUN_M, y }, displace);
  }

  // The roundabout: one crossing of two collectors, off the river's banks.
  const crossings: number[] = [];
  for (let j = 1; j + 1 < n; j++)
    for (let i = 1; i + 1 < n; i++)
      if (lineClass(i) === 'collector' && lineClass(j) === 'collector' && !riverRows.includes(j))
        crossings.push(j * n + i);
  const roundabout = crossings.length ? random.derive('roundabout').pick(crossings) : -1;

  // TASK-462 (owner, 2026-12-01): arterials and collectors cross the bounds; local streets end at
  // the rim street, the plan's outermost lattice lines.
  const crossesEdge = (line: LineClass) => line !== 'local';
  const edgeStub = (index: number, key: string) => {
    const i = index % n,
      j = Math.floor(index / n);
    return key[0] === 'r'
      ? crossesEdge(lineClass(j)) && (i === 0 || i === n - 1)
      : crossesEdge(lineClass(i)) && (j === 0 || j === n - 1);
  };
  // TASK-466: with an airport south of the plan, no street runs south past it but the arterial
  // nearest the middle, which becomes the access road.
  let access: Skeleton['access'];
  if (options.airport) {
    let best = -1;
    for (let i = 1; i + 1 < n; i++)
      if (
        lineClass(i) === 'arterial' &&
        (best < 0 || Math.abs(2 * i - (n - 1)) < Math.abs(2 * best - (n - 1)))
      )
        best = i;
    access = { at: best, key: `c${best}` };
  }
  const stubs: Skeleton['stubs'] = [];
  for (let index = 0; index < n * n; index++)
    for (const key of [`r${Math.floor(index / n)}`, `c${index % n}`])
      if (edgeStub(index, key) && !(access && key[0] === 'c' && index < n))
        stubs.push({ at: index, key });
  if (access) stubs.push(access);

  // Names: one word a lattice line, the word list shuffled by the seed.
  const words = [...NAME_WORDS];
  const nameRandom = random.derive('names');
  for (let k = words.length - 1; k > 0; k--) {
    const r = Math.floor(nameRandom.next() * (k + 1));
    [words[k], words[r]] = [words[r]!, words[k]!];
  }
  const skeleton: Skeleton = {
    junctions: Array.from({ length: n * n }, (_, index) => position(index)),
    links,
    stubs,
    roundabout,
    access,
    name: (key, line) => {
      const word = words[(key[0] === 'r' ? 0 : n) + Number(key.slice(1))]!;
      return word[0]!.toUpperCase() + word.slice(1) + NAME_PARTS[line];
    },
    river,
  };

  // Left-out local links: each makes T junctions of its two ends, away from the river's cuts.
  const touched = riverCut(skeleton);
  const dropRandom = random.derive('drop');
  const interior = (index: number) => {
    const i = index % n,
      j = Math.floor(index / n);
    return i > 0 && i < n - 1 && j > 0 && j < n - 1;
  };
  for (const edge of links) {
    const draw = dropRandom.next();
    if (edge.dropped || edge.bridge) continue;
    if (edge.line !== 'local' || edge.oneway || draw >= DROP_SHARE) continue;
    if (![edge.a, edge.b].every((v) => interior(v) && !touched.has(v) && v !== roundabout))
      continue;
    edge.dropped = true;
    touched.add(edge.a);
    touched.add(edge.b);
  }
  return skeleton;
}

type Control = 'none' | 'signal' | 'roundabout' | 'stop' | 'give_way';

/** Nodes, ways and tags from a skeleton: the same for every pattern. */
function buildPlan(options: StreetOptions, skeleton: Skeleton, random: Random): StreetPlan {
  const { junctions, links, roundabout } = skeleton;
  const leftHand = options.country === 'gb';
  // A junction the river left with two arms of one two-way street is no junction: its two links
  // become one way, so the importer draws no node on the curve (a degree-two node there gave a
  // gap between the two directions and an overlap of their lanes in the audit).
  for (let j = 0; j < junctions.length; j++) {
    if (j === roundabout || skeleton.stubs.some((stub) => stub.at === j)) continue;
    const pair = links.filter((link) => !link.dropped && (link.a === j || link.b === j));
    if (pair.length !== 2) continue;
    const [p, q] = pair as [Link, Link];
    if (p.key !== q.key || p.oneway || q.oneway || p.bridge || q.bridge) continue;
    const a = p.b === j ? p.a : p.b,
      b = q.a === j ? q.b : q.a;
    if (a === b) continue;
    const into = p.b === j ? p.points : [...p.points].reverse();
    const out = q.a === j ? q.points : [...q.points].reverse();
    [p.a, p.b] = [a, b];
    p.points = [...into, ...out.slice(1)];
    if (rank[q.line] > rank[p.line]) p.line = q.line;
    q.dropped = true;
  }
  const kept = links.filter((link) => !link.dropped);
  // An arterial's run past the plan stays while its line reaches its junction.
  const stubs = skeleton.stubs.filter((stub) =>
    kept.some((e) => e.key === stub.key && (e.a === stub.at || e.b === stub.at)),
  );

  // The lines at each junction, in the order the links name them, with their arms and class.
  interface LineAt {
    key: string;
    line: LineClass;
    arms: number;
  }
  const lines = junctions.map((): LineAt[] => []);
  const lineAt = (index: number, key: string, line: LineClass) => {
    let at = lines[index]!.find((l) => l.key === key);
    if (!at) lines[index]!.push((at = { key, line, arms: 0 }));
    if (rank[line] > rank[at.line]) at.line = line;
    return at;
  };
  for (const link of links)
    for (const end of [link.a, link.b]) {
      const at = lineAt(end, link.key, link.line);
      if (!link.dropped) at.arms++;
    }
  for (const stub of stubs) {
    const line = kept.find((e) => e.key === stub.key && (e.a === stub.at || e.b === stub.at))!;
    lineAt(stub.at, stub.key, line.line).arms++;
  }
  const armCount = (index: number) => lines[index]!.reduce((sum, l) => sum + l.arms, 0);

  const control = (index: number): { control: Control; minor: string | null } => {
    if (index === roundabout) return { control: 'roundabout', minor: null };
    const at = lines[index]!;
    if (at.length > 2) throw new Error(`Three street lines meet at junction ${index}`);
    const none = { key: '', line: 'local' as LineClass, arms: 0 };
    const [first = none, second = none] = at;
    const firstThrough = first.arms === 2;
    const secondThrough = second.arms === 2;
    if (!firstThrough && !secondThrough) return { control: 'none', minor: null };
    let major = first,
      minor = second;
    if (firstThrough && secondThrough) {
      if (rank[first.line] >= 1 && rank[second.line] >= 1)
        return { control: 'signal', minor: null };
      if (first.line === second.line) return { control: 'none', minor: null };
      if (rank[second.line] > rank[first.line]) [major, minor] = [second, first];
    } else if (secondThrough) [major, minor] = [second, first];
    const sign =
      major.line === 'arterial' && random.derive(`sign:${index}`).next() < 0.5
        ? 'stop'
        : 'give_way';
    return { control: sign, minor: minor.key };
  };
  const controls = junctions.map((_, index) => control(index));

  // Geometry. Ids: junctions first (by index), then every other node as made.
  const nodes: PlanNode[] = [];
  const byId = new Map<number, PlanNode>();
  const junctionIds = new Map<number, number>();
  let nextNode = 1;
  const addNode = (p: Point, tags: Tags = []) => {
    const node = { id: nextNode++, x: p.x, y: p.y, tags };
    nodes.push(node);
    byId.set(node.id, node);
    return node.id;
  };
  for (const [index, p] of junctions.entries()) {
    if (index === roundabout) {
      nextNode++;
      continue;
    }
    if (!p || !armCount(index)) continue;
    const tags: Tags =
      controls[index]!.control === 'signal' ? [['highway', 'traffic_signals']] : [];
    junctionIds.set(index, addNode(p, tags));
  }
  const point = (id: number) => byId.get(id)!;
  const centre = roundabout >= 0 ? junctions[roundabout]! : null;
  const entries: { id: number; u: Point }[] = [];

  interface Draft {
    class: WayClass;
    line: LineClass;
    key: string;
    stub: boolean;
    bridge: boolean;
    nodes: number[];
    oneway: boolean;
    /** Lanes from the first node to the last, and back. */
    lanes: [number, number];
    signs: [Control, Control];
  }
  const drafts: Draft[] = [];
  for (const edge of kept) {
    let [a, b] = [edge.a, edge.b];
    let points = edge.points;
    if (edge.oneway === -1) {
      [a, b] = [b, a];
      points = [...points].reverse();
    }
    const ends = [a, b].map((index, end) => {
      if (index !== roundabout) return junctionIds.get(index)!;
      const u = unit(sub(points[end === 0 ? 1 : points.length - 2]!, centre!));
      const id = addNode({
        x: centre!.x + u.x * RING_RADIUS_M,
        y: centre!.y + u.y * RING_RADIUS_M,
      });
      entries.push({ id, u });
      return id;
    });
    const ids = [ends[0]!, ...points.slice(1, -1).map((p) => addNode(p)), ends[1]!];
    // A sign where traffic on this link meets the major road at its end.
    const signs = [a, b].map((index) => {
      const { control, minor } = controls[index]!;
      return (control === 'stop' || control === 'give_way') && minor === edge.key
        ? control
        : 'none';
    }) as [Control, Control];
    const signals = [a, b].map((index) => controls[index]!.control === 'signal');
    const lanes: [number, number] =
      edge.line === 'arterial'
        ? [2, 2]
        : edge.line === 'collector'
          ? [signals[1] && !edge.curved ? 2 : 1, signals[0] && !edge.curved ? 2 : 1]
          : edge.oneway
            ? [1, 0]
            : [1, 1];
    drafts.push({
      class: edge.line,
      line: edge.line,
      key: edge.key,
      stub: false,
      bridge: edge.bridge,
      nodes: ids,
      oneway: edge.oneway !== 0,
      lanes,
      signs,
    });
  }
  const bounds = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity };
  for (const index of junctionIds.keys()) {
    const p = junctions[index]!;
    bounds.west = Math.min(bounds.west, p.x - MARGIN_M);
    bounds.east = Math.max(bounds.east, p.x + MARGIN_M);
    bounds.south = Math.min(bounds.south, p.y - MARGIN_M);
    bounds.north = Math.max(bounds.north, p.y + MARGIN_M);
  }
  // TASK-466: the airport south of the plan, its access point straight south of the access
  // junction, the aerodrome boundary AIRPORT_GAP_M south of every street point; the bounds hold it.
  const access = skeleton.access && stubs.find((stub) => stub === skeleton.access);
  let airport: StreetPlan['airport'];
  if (options.airport && access) {
    const frame = airportFrame(options.airport);
    const lowest = Math.min(...kept.flatMap((link) => link.points.map((p) => p.y)));
    const at = point(junctionIds.get(access.at)!);
    const origin = { x: at.x - frame.access.x, y: lowest - AIRPORT_GAP_M - frame.boundaryNorth };
    airport = {
      origin,
      access: addNode({ x: at.x, y: origin.y + frame.access.y }),
      intent: null,
    };
    bounds.west = Math.min(bounds.west, origin.x + frame.west - MARGIN_M);
    bounds.east = Math.max(bounds.east, origin.x + frame.east + MARGIN_M);
    bounds.south = Math.min(bounds.south, origin.y + frame.south - MARGIN_M);
  }
  // Where the airport widened the bounds, the river (west to east in the organic grid, the only
  // plan with an airport) goes on due east and west from its ends until
  // as far past them as it runs past a plan's own bounds, so no bank ends inside the map.
  let river = skeleton.river;
  if (airport && river) {
    const past = RIVER_RUN_M - MARGIN_M;
    const head = river[0]!,
      tail = river.at(-1)!;
    const west = { x: Math.min(head.x, bounds.west - past), y: head.y };
    const east = { x: Math.max(tail.x, bounds.east + past), y: tail.y };
    const same = (p: Point) => p;
    river = [
      ...(west.x < head.x ? riverLine(west, head, same).slice(0, -1) : []),
      ...river,
      ...(east.x > tail.x ? riverLine(tail, east, same).slice(1) : []),
    ];
  }
  for (const { at, key } of stubs) {
    const neighbour = kept.find((e) => e.key === key && (e.a === at || e.b === at))!;
    const next = drafts[kept.indexOf(neighbour)]!;
    const id = junctionIds.get(at)!;
    if (airport && key === access!.key && at === access!.at) {
      // The access road: one lane each way to the forecourt, inside the bounds.
      drafts.push({
        class: 'collector',
        line: 'collector',
        key,
        stub: false,
        bridge: false,
        nodes: [id, airport.access],
        oneway: false,
        lanes: [1, 1],
        signs: ['none', 'none'],
      });
      continue;
    }
    const inner = point(next.nodes[next.nodes[0] === id ? 1 : next.nodes.length - 2]!);
    const from = point(id);
    const u = unit(sub(from, inner));
    // A radial spoke leaves the square bounds aslant: far enough to cross them. (The organic grid
    // keeps 250 m and its plans as they were.)
    const exit = Math.min(
      u.x > 0 ? (bounds.east - from.x) / u.x : u.x < 0 ? (bounds.west - from.x) / u.x : Infinity,
      u.y > 0 ? (bounds.north - from.y) / u.y : u.y < 0 ? (bounds.south - from.y) / u.y : Infinity,
    );
    const length = options.pattern === 'radial' && exit >= STUB_M ? exit + STUB_M / 2 : STUB_M;
    const ends = [addNode({ x: from.x + u.x * length, y: from.y + u.y * length })];
    // TASK-466: where the airport widened the bounds, a run east or west goes on due east or west
    // from its usual end until past them, so it stays clear of the airport south of the plan.
    if (airport && Math.abs(u.x) > Math.abs(u.y) && exit >= STUB_M) {
      const end = point(ends[0]!);
      const edge = u.x > 0 ? bounds.east : bounds.west;
      ends.push(addNode({ x: edge + (u.x > 0 ? STUB_M : -STUB_M) / 2, y: end.y }));
    }
    drafts.push({
      class: next.line,
      line: next.line,
      key,
      stub: true,
      bridge: false,
      nodes: [id, ...ends],
      oneway: false,
      lanes: next.line === 'arterial' ? [2, 2] : [1, 1],
      signs: ['none', 'none'],
    });
  }
  if (centre) {
    // Counter-clockwise for right-hand traffic, clockwise for left-hand: entry by entry, with
    // points between them on the circle from normalised blends of the two entry directions.
    entries.sort((p, q) => (pseudoAngle(p.u) - pseudoAngle(q.u)) * (leftHand ? -1 : 1));
    const ring: number[] = [];
    for (const [k, entry] of entries.entries()) {
      ring.push(entry.id);
      const next = entries[(k + 1) % entries.length]!;
      for (let step = 1; step < RING_STEPS; step++) {
        const u = unit(lerp(entry.u, next.u, step / RING_STEPS));
        ring.push(
          addNode({ x: centre.x + u.x * RING_RADIUS_M, y: centre.y + u.y * RING_RADIUS_M }),
        );
      }
    }
    ring.push(entries[0]!.id);
    drafts.push({
      class: 'ring',
      line: 'collector',
      key: 'ring',
      stub: false,
      bridge: false,
      nodes: ring,
      oneway: true,
      lanes: [1, 0],
      signs: ['none', 'none'],
    });
  }

  // Stop and give-way signs: a node on the link, before its junction.
  for (const draft of drafts)
    for (const end of [1, 0]) {
      const sign = draft.signs[end]!;
      if (sign === 'none' || (draft.oneway && end === 0)) continue;
      const [at, toward] =
        end === 0 ? [draft.nodes[0]!, draft.nodes[1]!] : [draft.nodes.at(-1)!, draft.nodes.at(-2)!];
      const p = point(at);
      const u = unit(sub(point(toward), p));
      const id = addNode({ x: p.x + u.x * SIGN_SETBACK_M, y: p.y + u.y * SIGN_SETBACK_M }, [
        ['highway', sign],
      ]);
      draft.nodes.splice(end === 0 ? 1 : draft.nodes.length - 1, 0, id);
    }

  const plan: StreetPlan = {
    options: { ...options },
    nodes,
    ways: [],
    river,
    bounds,
    busStops: [],
    ...(airport && { airport }),
  };

  const arms = junctionArms(plan.nodes, drafts);
  for (const [k, draft] of drafts.entries()) {
    const [forward, backward] = draft.lanes;
    const tags: Tags = [['highway', highway[draft.line]]];
    if (draft.class === 'ring') tags.push(['junction', 'roundabout']);
    else tags.push(['name', skeleton.name(draft.key, draft.line)]);
    if (draft.oneway) tags.push(['lanes', String(forward)], ['oneway', 'yes']);
    else
      tags.push(
        ['lanes', String(forward + backward)],
        ['lanes:forward', String(forward)],
        ['lanes:backward', String(backward)],
        ['oneway', 'no'],
      );
    tags.push(['maxspeed', draft.class === 'ring' ? '30' : maxspeed[draft.line]]);
    for (const [direction, count, at, from] of [
      ['forward', forward, draft.nodes.at(-1)!, draft.nodes.at(-2)!],
      ['backward', backward, draft.nodes[0]!, draft.nodes[1]!],
    ] as const) {
      if (count < 2) continue;
      const signal = point(at).tags.some(([, v]) => v === 'traffic_signals');
      const lanes = turnLanes(arms.get(at) ?? [], point(at), point(from), signal, leftHand);
      if (lanes) tags.push([`turn:lanes:${direction}`, lanes]);
    }
    if (draft.bridge) tags.push(['bridge', 'yes'], ['layer', '1']);
    tags.push(['sidewalk', 'both']);
    plan.ways.push({
      id: k + 1,
      class: draft.class,
      stub: draft.stub,
      bridge: draft.bridge,
      nodes: draft.nodes,
      tags,
    });
  }
  if (river) {
    const ring = riverPolygon(river).map((p) => addNode(p));
    plan.ways.push({
      id: plan.ways.length + 1,
      class: 'area',
      stub: false,
      nodes: [...ring, ring[0]!],
      tags: [
        ['natural', 'water'],
        ['water', 'river'],
      ],
    });
  }
  return plan;
}

interface Arm {
  /** Unit direction from the junction. */
  u: Point;
  /** Whether a car may leave the junction along it. */
  exit: boolean;
  way: number;
  neighbour: number;
}

/** The arms of every node where ways meet or a way passes through another's end. */
function junctionArms(
  nodes: PlanNode[],
  ways: { nodes: number[]; oneway: boolean }[],
): Map<number, Arm[]> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const uses = new Map<number, number>();
  for (const way of ways)
    for (const id of new Set(way.nodes)) uses.set(id, (uses.get(id) ?? 0) + 1);
  const arms = new Map<number, Arm[]>();
  for (const [w, way] of ways.entries()) {
    const closed = way.nodes[0] === way.nodes.at(-1);
    const count = closed ? way.nodes.length - 1 : way.nodes.length;
    for (let k = 0; k < count; k++) {
      const id = way.nodes[k]!;
      if ((uses.get(id) ?? 0) < 2) continue;
      const before = k > 0 ? way.nodes[k - 1] : closed ? way.nodes[count - 1] : undefined;
      const after = k + 1 < way.nodes.length ? way.nodes[k + 1] : undefined;
      const p = byId.get(id)!;
      const list = arms.get(id) ?? [];
      for (const [neighbour, exit] of [
        [before, !way.oneway],
        [after, true],
      ] as const) {
        if (neighbour === undefined) continue;
        list.push({ u: unit(sub(byId.get(neighbour)!, p)), exit, way: w, neighbour });
      }
      arms.set(id, list);
    }
  }
  return arms;
}

/** OSM `turn:lanes` for two lanes approaching a junction from `from`, left lane first. */
function turnLanes(
  arms: Arm[],
  at: Point,
  from: Point,
  signal: boolean,
  leftHand: boolean,
): string | null {
  const h = unit(sub(at, from));
  let left = false,
    through = false,
    right = false;
  for (const arm of arms) {
    if (!arm.exit) continue;
    const dot = h.x * arm.u.x + h.y * arm.u.y;
    if (dot < -0.9) continue; // back the way it came
    const cross = h.x * arm.u.y - h.y * arm.u.x;
    if (dot > 0.7) through = true;
    else if (cross > 0) left = true;
    else right = true;
  }
  const join = (...moves: [boolean, string][]) =>
    moves
      .filter(([on]) => on)
      .map(([, move]) => move)
      .join(';');
  // At a signal the turn across oncoming traffic has a lane of its own: the left one where traffic
  // keeps right, the right one where it keeps left.
  const lanes =
    signal && !leftHand && left
      ? ['left', join([through, 'through'], [right, 'right'])]
      : signal && leftHand && right
        ? [join([left, 'left'], [through, 'through']), 'right']
        : [
            join([left, 'left'], [through, 'through']),
            join([through, 'through'], [right, 'right']),
          ];
  return lanes.every(Boolean) ? lanes.join('|') : null;
}

/** The arms at each junction and the length of each street, against the plan's minima. */
export function planLimits(plan: StreetPlan): { minEdgeM: number; maxArmCos: number } {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const arms = junctionArms(
    plan.nodes,
    plan.ways.filter(isStreet).map((way) => ({
      nodes: way.nodes,
      oneway: way.tags.some(([k, v]) => k === 'oneway' && v === 'yes'),
    })),
  );
  let maxArmCos = -1;
  for (const list of arms.values())
    for (let p = 0; p < list.length; p++)
      for (let q = p + 1; q < list.length; q++)
        maxArmCos = Math.max(maxArmCos, list[p]!.u.x * list[q]!.u.x + list[p]!.u.y * list[q]!.u.y);
  let minEdgeM = Infinity;
  for (const way of plan.ways) {
    if (way.class === 'ring' || !isStreet(way)) continue;
    let length = 0;
    for (let k = 1; k < way.nodes.length; k++) {
      const d = sub(byId.get(way.nodes[k]!)!, byId.get(way.nodes[k - 1]!)!);
      length += Math.sqrt(d.x * d.x + d.y * d.y);
    }
    minEdgeM = Math.min(minEdgeM, length);
  }
  return { minEdgeM, maxArmCos };
}

/** Whether every street keeps off the water but a bridge, and every bridge crosses it once with
 * both ends on land. */
export function riverClear(plan: StreetPlan): boolean {
  if (!plan.river) return true;
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const street2 = STREET_CLEAR_M * STREET_CLEAR_M;
  const junction2 = JUNCTION_CLEAR_M * JUNCTION_CLEAR_M;
  return plan.ways.filter(isStreet).every((way) => {
    const points = way.nodes.map((id) => byId.get(id)!);
    if (!way.bridge) return riverDistance2(points, plan.river!) >= street2;
    return (
      riverCrossings(points, plan.river!).length === 1 &&
      [points[0]!, points.at(-1)!].every((p) => riverDistance2([p], plan.river!) >= junction2)
    );
  });
}

/** Whether the streets form one piece. */
function connected(plan: StreetPlan): boolean {
  const parent = new Map(plan.nodes.map((node) => [node.id, node.id]));
  const find = (id: number): number => {
    while (parent.get(id) !== id) id = parent.get(id)!;
    return id;
  };
  const streets = plan.ways.filter(isStreet);
  for (const way of streets)
    for (const id of way.nodes.slice(1)) parent.set(find(id), find(way.nodes[0]!));
  const roots = new Set(streets.flatMap((way) => way.nodes.map(find)));
  return roots.size === 1;
}

function withinLimits(plan: StreetPlan): boolean {
  if (plan.options.airport && !plan.airport) return false;
  const { minEdgeM, maxArmCos } = planLimits(plan);
  if (minEdgeM < MIN_EDGE_M || maxArmCos > MAX_ARM_COS) return false;
  const { west, south, east, north } = plan.bounds;
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const inside = (p: Point) => p.x > west && p.x < east && p.y > south && p.y < north;
  return (
    plan.ways
      .filter(isStreet)
      .every((way) =>
        way.stub
          ? inside(byId.get(way.nodes[0]!)!) && !inside(byId.get(way.nodes.at(-1)!)!)
          : way.nodes.every((id) => inside(byId.get(id)!)),
      ) &&
    riverClear(plan) &&
    connected(plan)
  );
}
