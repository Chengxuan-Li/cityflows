import { createRandom, type Random } from '../geo/random';
import { planCity, type CityOptions } from './land-use';
import { NAME_PARTS, NAME_WORDS } from './names';
import { addBusStops, type StopPair } from './transit';
import { writeOsm } from './xml';

/**
 * TASK-461 (GC-1): a street plan from a seed, written as OSM XML for the unchanged importer.
 *
 * Only exact or correctly rounded operations are used (`+ - * /`, `sqrt`, rounding, integer bit
 * operations; the lint rule for `src/citygen`), so the same options give the same bytes on every
 * engine. Directions are unit vectors normalised by `sqrt`; no angle is ever computed.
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
 */

/** Raised whenever the same options would give different XML. */
export const GENERATOR_VERSION = 3;

export interface StreetOptions {
  pattern: 'organic';
  seed: number;
  /** Blocks along each side of the square plan. */
  blocks: number;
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
const JITTER_M = 8;
/** How far one bump of the displacement field moves its centre, least and most. */
const FIELD_M = [40, 80] as const;
/** Share of the eligible local links left out. */
const DROP_SHARE = 0.25;
/** Attempts with fresh draws before a seed is reported as giving no plan within the limits. */
const ATTEMPTS = 8;

export type LineClass = 'arterial' | 'collector' | 'local';
export type WayClass = LineClass | 'ring';
/** TASK-462: `area`, a closed way of an outline, lot, park or school; `aisle`, a lot's service
 * road or aisle. */
export type LandClass = 'area' | 'aisle';
export const isStreet = (way: PlanWay): way is PlanWay & { class: WayClass } =>
  way.class !== 'area' && way.class !== 'aisle';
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
  nodes: number[];
  tags: Tags;
}

export interface StreetPlan {
  options: StreetOptions;
  nodes: PlanNode[];
  ways: PlanWay[];
  /** Metres around the centre. */
  bounds: { west: number; south: number; east: number; north: number };
  /** TASK-463: the bus stop pairs, whose poles are among `nodes`. */
  busStops: StopPair[];
}

interface Point {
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
  if (pattern !== 'organic') throw new RangeError(`Unknown street pattern ${String(pattern)}`);
  if (!Number.isSafeInteger(seed)) throw new RangeError('The seed must be a safe integer');
  if (!Number.isInteger(blocks) || blocks < MIN_BLOCKS || blocks > MAX_BLOCKS)
    throw new RangeError(`Blocks must be an integer from ${MIN_BLOCKS} to ${MAX_BLOCKS}`);
  const root = createRandom(seed);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const plan = organicGrid(options, root.derive(attempt));
    if (plan && withinLimits(plan)) {
      plan.busStops = addBusStops(plan);
      return plan;
    }
  }
  throw new Error(`No street plan within the limits for seed ${seed} after ${ATTEMPTS} attempts`);
}

const unit = (p: Point): Point => {
  const length = Math.sqrt(p.x * p.x + p.y * p.y);
  return { x: p.x / length, y: p.y / length };
};
const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

/** A monotone stand-in for the angle of a direction, from 0 to 4 counter-clockwise from east. */
export function pseudoAngle({ x, y }: Point): number {
  if (y >= 0) return x >= 0 ? y / (x + y) : 1 - x / (y - x);
  return x < 0 ? 2 - y / (-x - y) : 3 + x / (x - y);
}

interface Edge {
  a: number;
  b: number;
  line: LineClass;
  /** `r<j>` for row j, `c<i>` for column i. */
  key: string;
  dropped: boolean;
  /** 1: one-way from a to b; -1: from b to a; 0: two-way. */
  oneway: number;
}

type Control = 'none' | 'signal' | 'roundabout' | 'stop' | 'give_way';

function organicGrid(options: StreetOptions, random: Random): StreetPlan | null {
  const { blocks } = options;
  const n = blocks + 1;
  const half = (blocks * BLOCK_M) / 2;
  const phase = 1 + Math.floor(random.derive('phase').next() * 2);
  const lineClass = (k: number): LineClass => {
    if (k === 0 || k === n - 1) return 'local';
    const r = (((k - phase) % 4) + 4) % 4;
    return r === 0 ? 'arterial' : r === 2 ? 'collector' : 'local';
  };

  // The displacement field: polynomial bumps (1 - r²/R²)², each moving its area one way.
  const fieldRandom = random.derive('field');
  const bumps = Array.from({ length: Math.max(3, Math.round((blocks * blocks) / 12)) }, () => {
    let dx = 0,
      dy = 0,
      d2 = 0;
    while (d2 > 1 || d2 < 0.01) {
      dx = fieldRandom.uniform(-1, 1);
      dy = fieldRandom.uniform(-1, 1);
      d2 = dx * dx + dy * dy;
    }
    const d = Math.sqrt(d2);
    const amplitude = fieldRandom.uniform(FIELD_M[0], FIELD_M[1]);
    return {
      cx: fieldRandom.uniform(-half - 300, half + 300),
      cy: fieldRandom.uniform(-half - 300, half + 300),
      r: fieldRandom.uniform(500, 1000),
      vx: (dx / d) * amplitude,
      vy: (dy / d) * amplitude,
    };
  });
  const displace = (p: Point): Point => {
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

  const edges: Edge[] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i + 1 < n; i++)
      edges.push({
        a: j * n + i,
        b: j * n + i + 1,
        line: lineClass(j),
        key: `r${j}`,
        dropped: false,
        oneway: 0,
      });
  for (let i = 0; i < n; i++)
    for (let j = 0; j + 1 < n; j++)
      edges.push({
        a: j * n + i,
        b: (j + 1) * n + i,
        line: lineClass(i),
        key: `c${i}`,
        dropped: false,
        oneway: 0,
      });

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
  for (const edge of edges) edge.oneway = onewayLines.get(edge.key) ?? 0;

  // The roundabout: one crossing of two collectors.
  const crossings: number[] = [];
  for (let j = 1; j + 1 < n; j++)
    for (let i = 1; i + 1 < n; i++)
      if (lineClass(i) === 'collector' && lineClass(j) === 'collector') crossings.push(j * n + i);
  const roundabout = crossings.length ? random.derive('roundabout').pick(crossings) : -1;

  // Left-out local links: each makes T junctions of its two ends.
  const dropRandom = random.derive('drop');
  const touched = new Set<number>();
  const interior = (index: number) => {
    const i = index % n,
      j = Math.floor(index / n);
    return i > 0 && i < n - 1 && j > 0 && j < n - 1;
  };
  for (const edge of edges) {
    const draw = dropRandom.next();
    if (edge.line !== 'local' || edge.oneway || draw >= DROP_SHARE) continue;
    if (![edge.a, edge.b].every((v) => interior(v) && !touched.has(v) && v !== roundabout))
      continue;
    edge.dropped = true;
    touched.add(edge.a);
    touched.add(edge.b);
  }
  const kept = edges.filter((edge) => !edge.dropped);

  // Arms of each lattice line at each node, stubs included. TASK-462 (owner, 2026-12-01):
  // arterials and collectors cross the bounds; local streets end at the rim street, the plan's
  // outermost lattice lines.
  const crossesEdge = (line: LineClass) => line !== 'local';
  const edgeStub = (index: number, key: string) => {
    const i = index % n,
      j = Math.floor(index / n);
    return key[0] === 'r'
      ? crossesEdge(lineClass(j)) && (i === 0 || i === n - 1)
      : crossesEdge(lineClass(i)) && (j === 0 || j === n - 1);
  };
  const lineArms = (index: number, key: string) =>
    kept.filter((e) => e.key === key && (e.a === index || e.b === index)).length +
    (edgeStub(index, key) ? 1 : 0);
  const control = (index: number): { control: Control; minor: string | null } => {
    if (index === roundabout) return { control: 'roundabout', minor: null };
    const i = index % n,
      j = Math.floor(index / n);
    const row = { key: `r${j}`, line: lineClass(j) };
    const column = { key: `c${i}`, line: lineClass(i) };
    const rowThrough = lineArms(index, row.key) === 2;
    const columnThrough = lineArms(index, column.key) === 2;
    if (!rowThrough && !columnThrough) return { control: 'none', minor: null };
    let major = row,
      minor = column;
    if (rowThrough && columnThrough) {
      if (rank[row.line] >= 1 && rank[column.line] >= 1) return { control: 'signal', minor: null };
      if (row.line === column.line) return { control: 'none', minor: null };
      if (rank[column.line] > rank[row.line]) [major, minor] = [column, row];
    } else if (columnThrough) [major, minor] = [column, row];
    const sign =
      major.line === 'arterial' && random.derive(`sign:${index}`).next() < 0.5
        ? 'stop'
        : 'give_way';
    return { control: sign, minor: minor.key };
  };
  const controls = Array.from({ length: n * n }, (_, index) => control(index));

  // Names: one word a lattice line, the word list shuffled by the seed.
  const words = [...NAME_WORDS];
  const nameRandom = random.derive('names');
  for (let k = words.length - 1; k > 0; k--) {
    const r = Math.floor(nameRandom.next() * (k + 1));
    [words[k], words[r]] = [words[r]!, words[k]!];
  }
  const name = (key: string, line: LineClass) => {
    const word = words[(key[0] === 'r' ? 0 : n) + Number(key.slice(1))]!;
    return word[0]!.toUpperCase() + word.slice(1) + NAME_PARTS[line];
  };

  // Geometry. Ids: lattice nodes first (by row, then column), then every other node as made.
  const nodes: PlanNode[] = [];
  const byId = new Map<number, PlanNode>();
  const latticeIds = new Map<number, number>();
  let nextNode = 1;
  const addNode = (p: Point, tags: Tags = []) => {
    const node = { id: nextNode++, x: p.x, y: p.y, tags };
    nodes.push(node);
    byId.set(node.id, node);
    return node.id;
  };
  for (let index = 0; index < n * n; index++) {
    if (index === roundabout) {
      nextNode++;
      continue;
    }
    const tags: Tags =
      controls[index]!.control === 'signal' ? [['highway', 'traffic_signals']] : [];
    latticeIds.set(index, addNode(position(index), tags));
  }
  const point = (id: number) => byId.get(id)!;
  const centre = roundabout >= 0 ? position(roundabout) : null;
  const entries: { id: number; u: Point }[] = [];

  interface Draft {
    class: WayClass;
    line: LineClass;
    key: string;
    stub: boolean;
    nodes: number[];
    oneway: boolean;
    /** Lanes from the first node to the last, and back. */
    lanes: [number, number];
    signs: [Control, Control];
  }
  const drafts: Draft[] = [];
  for (const edge of kept) {
    let [a, b] = [edge.a, edge.b];
    let points = [0, 1 / 3, 2 / 3, 1].map((t) => along(a, b, t));
    if (edge.oneway === -1) {
      [a, b] = [b, a];
      points = points.reverse();
    }
    const ends = [a, b].map((index, end) => {
      if (index !== roundabout) return latticeIds.get(index)!;
      const u = unit(sub(points[end === 0 ? 1 : 2]!, centre!));
      const id = addNode({
        x: centre!.x + u.x * RING_RADIUS_M,
        y: centre!.y + u.y * RING_RADIUS_M,
      });
      entries.push({ id, u });
      return id;
    });
    const ids = [ends[0]!, addNode(points[1]!), addNode(points[2]!), ends[1]!];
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
          ? [signals[1] ? 2 : 1, signals[0] ? 2 : 1]
          : edge.oneway
            ? [1, 0]
            : [1, 1];
    drafts.push({
      class: edge.line,
      line: edge.line,
      key: edge.key,
      stub: false,
      nodes: ids,
      oneway: edge.oneway !== 0,
      lanes,
      signs,
    });
  }
  for (let index = 0; index < n * n; index++)
    for (const key of [`r${Math.floor(index / n)}`, `c${index % n}`]) {
      if (!edgeStub(index, key)) continue;
      const neighbour = kept.find((e) => e.key === key && (e.a === index || e.b === index))!;
      const next = drafts[kept.indexOf(neighbour)]!;
      const id = latticeIds.get(index)!;
      const inner = point(next.nodes[next.nodes[0] === id ? 1 : 2]!);
      const from = point(id);
      const u = unit(sub(from, inner));
      const end = addNode({ x: from.x + u.x * STUB_M, y: from.y + u.y * STUB_M });
      drafts.push({
        class: next.line,
        line: next.line,
        key,
        stub: true,
        nodes: [id, end],
        oneway: false,
        lanes: next.line === 'arterial' ? [2, 2] : [1, 1],
        signs: ['none', 'none'],
      });
    }
  if (centre) {
    // Counter-clockwise for right-hand traffic: entry by entry, with points between them on the
    // circle from normalised blends of the two entry directions.
    entries.sort((p, q) => pseudoAngle(p.u) - pseudoAngle(q.u));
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
    bounds: { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity },
    busStops: [],
  };
  for (const index of latticeIds.keys()) {
    const p = position(index);
    plan.bounds.west = Math.min(plan.bounds.west, p.x - MARGIN_M);
    plan.bounds.east = Math.max(plan.bounds.east, p.x + MARGIN_M);
    plan.bounds.south = Math.min(plan.bounds.south, p.y - MARGIN_M);
    plan.bounds.north = Math.max(plan.bounds.north, p.y + MARGIN_M);
  }

  const arms = junctionArms(plan.nodes, drafts);
  for (const [k, draft] of drafts.entries()) {
    const [forward, backward] = draft.lanes;
    const tags: Tags = [['highway', highway[draft.line]]];
    if (draft.class === 'ring') tags.push(['junction', 'roundabout']);
    else tags.push(['name', name(draft.key, draft.line)]);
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
      const lanes = turnLanes(arms.get(at) ?? [], point(at), point(from), signal);
      if (lanes) tags.push([`turn:lanes:${direction}`, lanes]);
    }
    tags.push(['sidewalk', 'both']);
    plan.ways.push({ id: k + 1, class: draft.class, stub: draft.stub, nodes: draft.nodes, tags });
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
function turnLanes(arms: Arm[], at: Point, from: Point, signal: boolean): string | null {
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
  const lanes =
    signal && left
      ? ['left', join([through, 'through'], [right, 'right'])]
      : [join([left, 'left'], [through, 'through']), join([through, 'through'], [right, 'right'])];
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

function withinLimits(plan: StreetPlan): boolean {
  const { minEdgeM, maxArmCos } = planLimits(plan);
  if (minEdgeM < MIN_EDGE_M || maxArmCos > MAX_ARM_COS) return false;
  const { west, south, east, north } = plan.bounds;
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const inside = (p: Point) => p.x > west && p.x < east && p.y > south && p.y < north;
  return plan.ways.every((way) =>
    way.stub
      ? inside(byId.get(way.nodes[0]!)!) && !inside(byId.get(way.nodes.at(-1)!)!)
      : way.nodes.every((id) => inside(byId.get(id)!)),
  );
}
