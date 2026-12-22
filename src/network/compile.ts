import { compileRail, type RailGraph } from './rail';
import { compileAirside } from './airside';
import { compileTransit } from './transit';
import {
  cumulativeLengths,
  headingAtDistance,
  nearestOnPolyline,
  pointInPolygon,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City, Node, Place, Road, RoadClass, SignalProgram } from '../schema';
import { vehicleClasses } from '../schema';
import { populateConflicts } from './conflicts';
import { validateCity, warnAboutConnectivity, warnAboutProvenance } from './diagnostics';
import { continuationLayout, convergingFlows, convergingShifts } from './continuity';
import { continuingRoad, corridorReferences, corridorSurfaces, EASED_NOTE_M } from './corridor';
import {
  gainWidenings,
  INNER_LANE_M,
  layoutRoad,
  MIN_LANE_M,
  narrowingEnd,
  trimScale,
  type ContinuationEnd,
} from './lanes';
import {
  farThrough,
  junctionCuts,
  junctionPolygon,
  MAX_SHIFT_M,
  markSignalCrossing,
  isMiniRoundabout,
  MINI_CLEARANCE_M,
  miniRoundaboutCircle,
  STOP_POSITION,
  throughAlignments,
  throughPath,
  transitionShifts,
} from './junctions';
import { generateMovements, miniRoundaboutPaths, partPaths } from './movements';
import { compileSignal, compileSignalWalk } from './signals';
import { compileGroups, memberProgram } from './groups';
import { buildLaneSpatial } from './spatial';
import type { DetailArea } from './detail';
import { simplifyLine, simplifyStations, SIMPLIFY_M } from './simplify';
import { compileWalk, compileWalkSteps, emptyWalkGraph, type WalkGraph } from './walk';
import { populateStops } from './stops';
import { compileBayDepartures, compileParking, compileVisibleParking } from './parking';
import { forgetParkingEgress } from './parking-egress';
import { forgetDrivenSegments, type StripLayout } from './strips';
import { generateStalls, lotAisles } from './stalls';
import { compileLotPaths, type GivenCirculation } from './lot-paths';
import { assignPocketZones } from './zones';
import type {
  CConnector,
  CLot,
  CLane,
  CMovement,
  CNode,
  CompiledCity,
  CompileResult,
  CPlace,
  CRoad,
  Diagnostic,
} from './types';

function sortedValues<T>(record: Record<string, T>): T[] {
  return Object.keys(record)
    .sort()
    .map((id) => record[id]!);
}

function indices(entities: { id: string; idx: number }[]): Map<string, number> {
  return new Map(entities.map((entity) => [entity.id, entity.idx]));
}

/** TASK-432: a lot's node nearer its edge than this is where the lot meets the street. */
const LOT_EDGE_M = 3;

export const classRank: Record<RoadClass, number> = {
  motorway: 8,
  trunk: 7,
  primary: 6,
  secondary: 5,
  tertiary: 4,
  residential: 3,
  service: 2,
  ramp: 1,
};

export function centroid(shape: Place['shape']): Vec2 | null {
  if (shape.kind === 'point') return { ...shape.pos };
  const ring = shape.ring;
  const origin = ring[0]!;
  let area = 0;
  let x = 0;
  let y = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    const a = ring[i]!;
    const b = ring[i + 1]!;
    const ax = a.x - origin.x;
    const ay = a.y - origin.y;
    const bx = b.x - origin.x;
    const by = b.y - origin.y;
    const cross = ax * by - ay * bx;
    area += cross;
    x += (ax + bx) * cross;
    y += (ay + by) * cross;
  }
  if (area === 0) return null;
  return { x: origin.x + x / (3 * area), y: origin.y + y / (3 * area) };
}

/** TASK-523: a compile for the importer's own passes, which read the road network and parking but
 * not the pedestrian graph or the signals' walk phases: those stay empty (Lübeck's region spent a
 * quarter of its import building walk graphs nobody read). */
export const compileWithoutWalk = (city: City) => compile(city, () => {});

export interface CompileOptions {
  /** TASK-523: compile the pedestrian detail only on these cells (`./detail`). */
  detail?: DetailArea;
}

/** The signal programs a compiled city's walk phases come from, for `withWalkDetail`. */
const signalPrograms = new WeakMap<
  CompiledCity,
  Map<number, { program: SignalProgram; vehicles: boolean[] }>
>();

/** Traffic cells, phase 4: the signal programs a compiled city's walk phases come from, by node
 * index, for an archive of the compiled city (`./cell-archive`)... */
export const signalProgramsOf = (compiled: CompiledCity) => [...signalPrograms.get(compiled)!];

/** ...and a compiled city read back from one: it takes them, and its walk graph is compiled
 * (`compileWalkOf`) as `compile`'s deferred step does it. */
export function adoptSignalPrograms(
  compiled: CompiledCity,
  programs: [number, { program: SignalProgram; vehicles: boolean[] }][],
) {
  signalPrograms.set(compiled, new Map(programs));
}

/** The pedestrian graph and the signals' walk phases of a compiled city whose walk graph is still
 * empty, filled in place (`compile`'s `deferWalk` step). */
export function compileWalkOf(city: City, compiled: CompiledCity) {
  Object.assign(compiled.walk, compileWalk(city, compiled, compiled.detail));
  compileSignalWalk(compiled, signalPrograms.get(compiled)!);
}

/** Traffic cells, Track 4: the source city a compiled city's deferred walk step compiles its walk
 * graph from (`endFinish`), for one compiled elsewhere (`./walk-wire`). */
const deferredSources = new WeakMap<CompiledCity, City>();
export const deferredWalkSource = (compiled: CompiledCity) => deferredSources.get(compiled);

/** ...and a compiled city whose walk graph is still empty takes one so compiled, filled in place,
 * and its signals' walk phases, as `compile`'s deferred step does it. */
export function adoptWalk(compiled: CompiledCity, walk: WalkGraph) {
  Object.assign(compiled.walk, walk);
  compileSignalWalk(compiled, signalPrograms.get(compiled)!);
}

/** TASK-523: the compiled city with its walk detail on other cells: a new walk graph and signal
 * walk phases; the rest is shared (the signals are copied, as their walk phases change). */
export function withWalkDetail(
  source: City,
  compiled: CompiledCity,
  detail: DetailArea,
): CompiledCity {
  const steps = withWalkDetailSteps(source, compiled, detail);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** TASK-523: `withWalkDetail` a piece at a time (`compileWalkSteps`), for the page to spread a
 * detail move over frames. Each step yields the pass it is in. */
export function* withWalkDetailSteps(
  source: City,
  compiled: CompiledCity,
  detail: DetailArea,
): Generator<string, CompiledCity, void> {
  const programs = signalPrograms.get(compiled)!;
  const nodes = compiled.nodes.map((node) =>
    node.signal
      ? {
          ...node,
          signal: { ...node.signal, phases: node.signal.phases.map((p) => ({ ...p, walk: [] })) },
        }
      : node,
  );
  const next: CompiledCity = { ...compiled, nodes, detail, walk: emptyWalkGraph() };
  next.walk = yield* compileWalkSteps(source, next, detail);
  yield 'signal walk';
  compileSignalWalk(next, programs);
  signalPrograms.set(next, programs);
  return next;
}

/** `deferWalk`, when given, receives the step that compiles the pedestrian graph (and the
 * signals' walk phases) instead of compile running it: the caller runs it before using the walk
 * graph, which is empty until then (TASK-198: the landing city draws its first frame first). */
export function compile(
  city: City,
  deferWalk?: (finish: () => void) => void,
  options: CompileOptions = {},
): CompileResult {
  const network = compileNetwork(city, options);
  return network.ok ? finishCompile(city, network, deferWalk, options) : network;
}

/** Traffic cells, phase 4: what `compileNetwork` gives `finishCompile`. Each node, road, lane and
 * movement here is worked out from the node's or the road's neighbourhood alone, so a cell's
 * compile with a halo round it gives its own the same (`./cell-compile`). */
export interface CompiledNetwork {
  ok: true;
  diagnostics: Diagnostic[];
  sourceNodes: Node[];
  sourceRoads: Road[];
  sourcePlaces: Place[];
  nodes: CNode[];
  roads: CRoad[];
  lanes: CLane[];
  movements: CMovement[];
}

/** Traffic cells, phase 4: parking worked out apart from `finishCompile` (`./cell-parking`), which
 * takes it in place of its own: lots by id (`placeStalls`, whole `lotGroups`), roadside
 * facilities' layouts by id (`stripLayout`; null where the road has no curb lane for one) and
 * lots' circulations. */
export interface ParkedWork {
  lots: ReadonlyMap<string, CLot>;
  strips: ReadonlyMap<string, StripLayout | null>;
  /** Lots' circulations, by id (`compileLotPaths`). */
  circulations: ReadonlyMap<string, GivenCirculation>;
  /** A place compiled by detail: its roads' references and its junctions' outlines simplified, by
   * index (`simplifyLine`, as `endFinish` simplifies them). */
  references?: ReadonlyMap<number, Vec2[]>;
  outlines?: ReadonlyMap<number, Vec2[]>;
}

/** The city's nodes and roads in compiled order: their dense indices. */
export function compileOrder(city: City): { nodes: Node[]; roads: Road[] } {
  const roads = sortedValues(city.roads);
  // Late imported split halves preserve the original dense indices and seeded road noise.
  roads.sort(
    (a, b) =>
      Number(a.provenance.inferred?.includes('lotJunction') ?? false) -
      Number(b.provenance.inferred?.includes('lotJunction') ?? false),
  );
  return { nodes: sortedValues(city.nodes), roads };
}

/** Traffic cells, phase 4: the lane network: nodes, roads, lanes and movements with their
 * junction shapes and conflicts, without what reads the city as a whole (zones, places, parking,
 * groups, signals, stops, rail, airside, transit and the walk graph: `finishCompile`). */
export function compileNetwork(
  city: City,
  options: CompileOptions = {},
): CompiledNetwork | { ok: false; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const { nodes: sourceNodes, roads: sourceRoads } = compileOrder(city);
  const sourcePlaces = sortedValues(city.places);
  validateCity(city, sourceNodes, sourceRoads, sourcePlaces, diagnostics);
  if (diagnostics.length) return { ok: false, diagnostics };

  const nodes: CNode[] = sourceNodes.map((node, idx) => ({
    idx,
    id: node.id,
    pos: { ...node.pos },
    grade: node.layer,
    radiusM: 0,
    setbacks: [],
    outline: [],
    control: node.control,
    movements: [],
    signal: null,
    ...(isMiniRoundabout(node) ? { miniRoundabout: true as const } : {}),
  }));
  const nodeIndex = indices(nodes);
  // TASK-432: a node inside a surface lot that one of its aisles reaches is a junction of the
  // lot's own network (its aisles, its drive), not a place where the lot meets the street: that
  // lies on the lot's edge, or within a lane's width (`LOT_EDGE_M`) of it.
  for (const lot of Object.values(city.parking ?? {})) {
    if (lot.kind !== 'lot' || lot.shape?.kind !== 'polygon') continue;
    const ring = [...lot.shape.ring, lot.shape.ring[0]!];
    for (const id of lot.aisles ?? [])
      for (const end of [city.roads[id]?.from, city.roads[id]?.to]) {
        const node = end === undefined ? undefined : nodes[nodeIndex.get(end) ?? -1];
        if (
          node &&
          pointInPolygon(node.pos, ring, 0) &&
          nearestOnPolyline(ring, node.pos).away > LOT_EDGE_M
        )
          node.lotInterior = true;
      }
  }
  const innerRoads = new Set<string>(
    Object.values(city.junctionGroups ?? {}).flatMap((g) => g.innerRoads),
  );
  const floor = (road: CRoad) => (innerRoads.has(road.id) ? INNER_LANE_M : MIN_LANE_M);
  const stopPositions = new Set(
    sourceNodes.flatMap((node, idx) =>
      node.provenance.inferred?.includes(STOP_POSITION) ? [idx] : [],
    ),
  );
  const incoming = nodes.map((): CRoad[] => []);
  const outgoing = nodes.map((): CRoad[] => []);
  const headings: { start: number; end: number }[] = [];
  const ringRoads = new Set(sourceNodes.flatMap((node) => node.roundabout?.ringRoads ?? []));
  const lotAisles = new Set(
    Object.values(city.parking ?? {}).flatMap((p) => (p.kind === 'lot' ? (p.aisles ?? []) : [])),
  );
  const roads: CRoad[] = sourceRoads.map((road, idx) => {
    const from = nodeIndex.get(road.from)!;
    const to = nodeIndex.get(road.to)!;
    const cumulative = cumulativeLengths(road.centerline);
    const lengthM = cumulative.at(-1)!;
    headings.push({
      start: headingAtDistance(road.centerline, cumulative, 0),
      end: headingAtDistance(road.centerline, cumulative, lengthM),
    });
    const compiled: CRoad = {
      access: vehicleClasses.map((kind) => road.access?.[kind] ?? road.access?.all ?? 'yes'),
      zone: new Int32Array(vehicleClasses.length).fill(-1),
      idx,
      id: road.id,
      from,
      to,
      lanes: [],
      grade: road.layer ?? Math.min(nodes[from]!.grade, nodes[to]!.grade),
      surface: [],
      corridorSurface: [],
      reference: [],
      stations: new Float64Array(0),
      startOffsetM: 0,
      endOffsetM: 0,
      startShift: new Float64Array(0),
      endShift: new Float64Array(0),
      lengthM,
      roadClass: road.roadClass,
      classRank: classRank[road.roadClass],
      speedLimitMps: road.speedLimitMps,
      streetGroupId: road.streetGroupId,
      corridorId: road.corridorId ?? road.streetGroupId,
      ...(ringRoads.has(road.id) ? { roundaboutRing: true as const } : {}),
      ...(lotAisles.has(road.id) ? { lotAisle: true as const } : {}),
    };
    incoming[to]!.push(compiled);
    outgoing[from]!.push(compiled);
    return compiled;
  });
  // TASK-348: a signalised crossing between junctions is laid out as a stop position is. A junction
  // group's member keeps its junction layout (lead, 2026-11-26: London City's n:1093 and Freiburg's
  // n:492 as plain members cost the showcase gate and the arrows through the Siegesdenkmal group).
  const members = new Set(Object.values(city.junctionGroups ?? {}).flatMap((g) => g.nodes));
  const neighbours = nodes.map(() => new Set<number>());
  for (const road of roads) {
    neighbours[road.from]!.add(road.to);
    neighbours[road.to]!.add(road.from);
  }
  for (const node of nodes)
    if (
      node.control === 'signal' &&
      neighbours[node.idx]!.size === 2 &&
      !members.has(node.id) &&
      !stopPositions.has(node.idx)
    ) {
      markSignalCrossing(node);
      stopPositions.add(node.idx);
    }
  const incident = incidentRoads(nodes, roads);
  // A ramp ranks one below the road it joins: the roads leaving its end node, or, when it only
  // leads into another ramp, the roads entering its start node. Other ramps do not count.
  const joinedRank = (neighbors: CRoad[]) =>
    Math.max(0, ...neighbors.map((next) => (next.roadClass === 'ramp' ? 0 : next.classRank)));
  for (const road of roads)
    if (road.roadClass === 'ramp')
      road.classRank = Math.max(
        1,
        (joinedRank(outgoing[road.to]!) || joinedRank(incoming[road.from]!)) - 1,
      );
  const references = corridorReferences(sourceRoads, diagnostics);
  // TASK-083: through roads keep their line across junctions; the cuts follow the new lines.
  // TASK-089: converging carriageways, found on the lines as drawn, cross their node as strips:
  // each direction's two carriageways join as a through pair (`convergingFlows`).
  const drawn = [...references];
  const unshifted = nodes.map(
    (node) => junctionCuts(node, incident[node.idx]!, sourceRoads, drawn, stopPositions).setbacks,
  );
  const converging = convergingShifts(
    nodes,
    incident,
    sourceRoads,
    drawn,
    nodes.map(() => []),
    unshifted,
    city.drivingSide,
    sourceNodes,
  ).groups;
  const flows = convergingFlows(converging, sourceRoads);
  // B43: a through road may keep its line farther from the node where the side roads' cuts move
  // with it by at most 2 m (T38.4's storage allowance).
  const far = farThrough(nodes, incident, sourceRoads, references, 2, stopPositions);
  const through = throughAlignments(
    nodes,
    incident,
    sourceRoads,
    references,
    (node) => (far.has(node.idx) ? Infinity : MAX_SHIFT_M),
    flows,
  );
  // Their lane blocks set side by side; the cuts and lanes follow the shifts.
  convergingShifts(
    nodes,
    incident,
    sourceRoads,
    references,
    through,
    unshifted,
    city.drivingSide,
    sourceNodes,
    converging,
    new Set(
      Object.values(city.junctionGroups ?? {}).flatMap((g) =>
        g.nodes.map((n) => nodeIndex.get(n)!),
      ),
    ),
  ).shifts.forEach(({ start, end }, idx) => {
    roads[idx]!.startShift = start;
    roads[idx]!.endShift = end;
  });
  const approaches = nodes.map(() => ({ approaches: [] as number[][], hidden: [] as number[] }));
  const trims = roads.map(() => ({ start: 0, end: 0 }));
  for (const node of nodes) {
    const cuts = junctionCuts(node, incident[node.idx]!, sourceRoads, references, stopPositions);
    node.setbacks = cuts.setbacks;
    approaches[node.idx] = cuts;
    node.radiusM = Math.max(0, ...node.setbacks);
    incident[node.idx]!.forEach((road, i) => {
      trims[road.idx]![road.from === node.idx ? 'start' : 'end'] = node.setbacks[i]!;
    });
  }
  const jointDeviations = roads.map(() => 0);
  const lanes: CLane[] = [];
  // The cuts each road's lanes are first laid out with (`layoutRoad` scales them).
  const laid = trims.map((t, idx) => {
    const scale = trimScale(roads[idx]!.lengthM, t.start + t.end, floor(roads[idx]!));
    return { start: t.start * scale, end: t.end * scale };
  });
  for (const road of roads) {
    const before =
      trims[road.idx]!.start === 0
        ? continuingRoad(references, road, incoming[road.from]!, false)
        : undefined;
    const after =
      trims[road.idx]!.end === 0
        ? continuingRoad(references, road, outgoing[road.to]!, true)
        : undefined;
    jointDeviations[road.idx] = layoutRoad(
      sourceRoads[road.idx]!,
      road,
      references[road.idx]!,
      trims[road.idx]!.start,
      trims[road.idx]!.end,
      lanes,
      diagnostics,
      {
        before: before ? references[before.idx]!.points.at(-2) : undefined,
        after: after ? references[after.idx]!.points[1] : undefined,
      },
      {},
      floor(road),
    ).jointDeviationM;
  }

  const laneHeadings = lanes.map((lane) => ({
    start: headingAtDistance(lane.polyline, lane.cumulative, 0),
    end: headingAtDistance(lane.polyline, lane.cumulative, lane.lengthM),
  }));
  const provisional: CMovement[] = [];
  for (const node of nodes)
    generateMovements(
      node,
      sourceNodes[node.idx]!,
      incoming[node.idx]!,
      outgoing[node.idx]!,
      headings,
      lanes,
      city.drivingSide,
      provisional,
    );
  const continuity = continuationLayout(
    nodes,
    roads,
    lanes,
    provisional,
    sourceRoads,
    headings,
    city.drivingSide,
    sourceNodes,
    roads.map(floor),
    members,
  );
  for (const road of roads) {
    const trim = trims[road.idx]!;
    // TASK-348: an inner road is scaled on the cuts it keeps (`trimmedCuts`).
    if (floor(road) < MIN_LANE_M) {
      if (continuity.pairs.has(road.from)) trim.start = 0;
      if (continuity.pairs.has(road.to)) trim.end = 0;
    }
    const total = trim.start + trim.end;
    const scale = trimScale(road.lengthM, total, floor(road));
    trim.start *= scale;
    trim.end *= scale;
  }
  for (const node of nodes) {
    if (continuity.pairs.has(node.idx)) {
      node.setbacks = incident[node.idx]!.map(() => 0);
      node.radiusM = 0;
      for (const road of incident[node.idx]!)
        trims[road.idx]![road.from === node.idx ? 'start' : 'end'] = 0;
    }
    node.movements = [];
  }
  gainWidenings(
    continuity.ends,
    roads,
    sourceRoads,
    incident,
    continuity.pairs,
    (i) => roads[i]!.lengthM - trims[i]!.start - trims[i]!.end,
    Object.values(city.walk?.links ?? {})
      .filter((link) => link.kind !== 'crossing')
      .map((link) => link.line),
  );
  // TASK-082: at a continuation node where no end shifts, tapers or splits (a street continuing
  // into the next with the same lanes), the lanes run along their own corridors and meet at the
  // node's mitre, as at a through node, instead of easing onto a straight ray along the node's
  // heading, which pulls them off a curving road.
  // TASK-221: a road that follows a transition carried on from another node (`referenceFromM`)
  // keeps it, as does the road before it there.
  const shifts = (end: ContinuationEnd | undefined) =>
    !!end &&
    (end.offsetM !== 0 ||
      !!end.splitM ||
      end.tapers.length > 0 ||
      (end.referenceFromM ?? 0) > 0 ||
      !!end.widenM);
  const plain = nodes.map(() => true);
  for (const road of roads) {
    const { start, end } = continuity.ends[road.idx]!;
    if (shifts(start)) plain[road.from] = false;
    if (shifts(end)) plain[road.to] = false;
  }
  // TASK-437: a mapped transition eases its block onto the road it continues at a junction end
  // (`transitionShifts`); the node's cuts and its roads' lanes follow.
  const forced = new Set<number>();
  for (const n of transitionShifts(
    roads,
    sourceRoads,
    references,
    incident,
    city.drivingSide,
    (road, atEnd) => {
      const node = atEnd ? road.to : road.from;
      const cut = nodes[node]!.setbacks[incident[node]!.indexOf(road)]!;
      return !continuity.pairs.has(node) &&
        !shifts(continuity.ends[road.idx]![atEnd ? 'end' : 'start']) &&
        cut > 0
        ? cut
        : undefined;
    },
  )) {
    const node = nodes[n]!;
    const cuts = junctionCuts(node, incident[n]!, sourceRoads, references, stopPositions);
    node.setbacks = cuts.setbacks;
    node.radiusM = Math.max(0, ...node.setbacks);
    approaches[n] = cuts;
    for (const road of incident[n]!) forced.add(road.idx);
  }
  for (const idx of forced) {
    const road = roads[idx]!;
    const cut = (n: number) =>
      continuity.pairs.has(n) ? 0 : nodes[n]!.setbacks[incident[n]!.indexOf(road)]!;
    const scale = trimScale(road.lengthM, cut(road.from) + cut(road.to), floor(road));
    trims[idx] = { start: cut(road.from) * scale, end: cut(road.to) * scale };
  }
  for (const road of roads) {
    const ends = continuity.ends[road.idx]!;
    // TASK-440: at a plain node a wider road's edges taper to the narrower road it meets.
    const moving = (end: ContinuationEnd | undefined, node: number) => {
      if (!end || !plain[node]) return end;
      const at = incident[node]!;
      const next = at.find((r) => r !== road);
      const narrowing =
        at.length === 2 && next && nodes[node]!.setbacks.every((m) => m === 0)
          ? narrowingEnd(sourceRoads[road.idx]!, sourceRoads[next.idx]!, end.heading)
          : undefined;
      return narrowing ?? (end.holdM + end.taperM === 0 ? end : undefined);
    };
    // TASK-348: an inner road whose cut moved (`trimmedCuts`) is laid out again at that end.
    const kept = {
      start:
        !forced.has(road.idx) &&
        !ends.start &&
        Math.abs(trims[road.idx]!.start - laid[road.idx]!.start) < 1e-9,
      end:
        !forced.has(road.idx) &&
        !ends.end &&
        Math.abs(trims[road.idx]!.end - laid[road.idx]!.end) < 1e-9,
    };
    if (kept.start && kept.end) continue;
    const transition = { start: moving(ends.start, road.from), end: moving(ends.end, road.to) };
    road.startOffsetM = transition.start?.offsetM ?? 0;
    road.endOffsetM = transition.end?.offsetM ?? 0;
    const rebuilt: CLane[] = [];
    const copy = { ...road, lanes: [] as number[], surface: [] as Vec2[] };
    // TASK-214: a side-by-side block running on through a plain node (`sideBySide`'s chain) still
    // lets the two roads' own lines meet on the bisector there, as the block eases onto them. A
    // road too short for its cuts (trimmed to nothing) is not joined across a junction of three or
    // more road ends (its lanes folded round the next road's line at Freiburg n:652, r:653).
    const joins = (end: ContinuationEnd | undefined, node: number) =>
      (!end || end.holdM + end.taperM === 0 || (end.referenceFromM ?? 0) > 0) &&
      (incident[node]!.length < 3 || nodes[node]!.setbacks[incident[node]!.indexOf(road)] === 0);
    const before = joins(transition.start, road.from)
      ? continuingRoad(references, road, incoming[road.from]!, false)
      : undefined;
    const after = joins(transition.end, road.to)
      ? continuingRoad(references, road, outgoing[road.to]!, true)
      : undefined;
    for (let i = diagnostics.length - 1; i >= 0; i--)
      if (diagnostics[i]!.code === 'road_too_short' && diagnostics[i]!.refs.includes(road.id))
        diagnostics.splice(i, 1);
    jointDeviations[road.idx] = layoutRoad(
      sourceRoads[road.idx]!,
      copy,
      references[road.idx]!,
      trims[road.idx]!.start,
      trims[road.idx]!.end,
      rebuilt,
      diagnostics,
      {
        before: before ? references[before.idx]!.points.at(-2) : undefined,
        after: after ? references[after.idx]!.points[1] : undefined,
      },
      transition,
      floor(road),
    ).jointDeviationM;
    for (const atEnd of [false, true]) {
      if (!(atEnd ? kept.end : kept.start)) continue;
      const oldCut = atEnd ? road.surface.length / 2 : 0;
      const newCut = atEnd ? copy.surface.length / 2 : 0;
      for (const side of [-1, 0]) {
        copy.surface[(newCut + side + copy.surface.length) % copy.surface.length] =
          road.surface[(oldCut + side + road.surface.length) % road.surface.length]!;
      }
    }
    road.surface = copy.surface;
    road.reference = copy.reference;
    road.stations = copy.stations;
    for (const [i, lane] of rebuilt.entries()) {
      const original = lanes[road.lanes[i]!]!;
      if (kept.start) lane.polyline[0] = original.polyline[0]!;
      if (kept.end) lane.polyline[lane.polyline.length - 1] = original.polyline.at(-1)!;
      lane.cumulative = cumulativeLengths(lane.polyline);
      lane.lengthM = lane.cumulative.at(-1)!;
      original.polyline = lane.polyline;
      original.normals = lane.normals;
      original.cumulative = lane.cumulative;
      original.lengthM = lane.lengthM;
      original.taperStartM = lane.taperStartM;
      original.taperEndM = lane.taperEndM;
      if (lane.narrow) original.narrow = lane.narrow;
      if (lane.opensAt) original.opensAt = lane.opensAt;
    }
  }
  // TASK-214: where a side-by-side block runs on through a plain node, both roads place their lane
  // ends on the block's one line, measured each along its own reference; the millimetres between
  // the two measures are closed at the node's midpoint.
  for (const road of roads) {
    const end = continuity.ends[road.idx]!.end;
    const next = outgoing[road.to]!.length === 1 ? outgoing[road.to]![0]! : undefined;
    const start = next && continuity.ends[next.idx]!.start;
    if (!end || !start || end.reference !== start.reference || incident[road.to]!.length !== 2)
      continue;
    road.lanes.forEach((i, k) => {
      const a = lanes[i]!,
        b = lanes[next!.lanes[k] ?? -1];
      if (!b) return;
      const p = a.polyline.at(-1)!,
        q = b.polyline[0]!;
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      a.polyline[a.polyline.length - 1] = mid;
      b.polyline[0] = mid;
      for (const lane of [a, b]) {
        lane.cumulative = cumulativeLengths(lane.polyline);
        lane.lengthM = lane.cumulative.at(-1)!;
      }
    });
  }
  // TASK-523: a place compiled by detail leaves out the stations its lines do not bend at.
  if (options.detail) for (const road of roads) simplifyStations(road, lanes);
  for (const lane of lanes) {
    lane.in = [];
    lane.out = [];
  }
  // TASK-255: a road from a stop position to its junction is the approach's last stretch, not a
  // median between the group's carriageways: its corners are an approach's (`corner`'s median
  // rule drew Freiburg's n:1350 curb 6 m inside Schreiberstraße's edge).
  const medianRoads = new Set(
    [...innerRoads].filter((id) =>
      [city.roads[id]!.from, city.roads[id]!.to].every(
        (node) => !stopPositions.has(nodeIndex.get(node)!),
      ),
    ),
  );
  const movements: CMovement[] = [];
  for (const node of nodes) {
    const pairs = new Set(through[node.idx]!.map((p) => `${p.from}>${p.to}`));
    generateMovements(
      node,
      sourceNodes[node.idx]!,
      incoming[node.idx]!,
      outgoing[node.idx]!,
      headings,
      lanes,
      city.drivingSide,
      movements,
      continuity.pairs.get(node.idx),
      continuity.pairs.has(node.idx) ? undefined : laneHeadings,
      pairs.size
        ? (a, b) =>
            pairs.has(`${a.road}>${b.road}`)
              ? throughPath(roads[a.road]!, roads[b.road]!, a, b)
              : undefined
        : undefined,
    );
    node.outline = junctionPolygon(
      node,
      incident[node.idx]!,
      approaches[node.idx]!.approaches,
      approaches[node.idx]!.hidden,
      through[node.idx]!,
      lanes,
      movements,
      medianRoads,
    );
    // TASK-502: paths from neighbouring lanes of one road part, on the surface the outline paves.
    partPaths(node, movements, lanes);
    populateConflicts(node, movements, lanes);
  }
  // The corridors' surfaces a mini-roundabout reads (`finishCompile` makes the rest).
  corridorSurfaces(atMiniRoundabouts(nodes, roads));
  // TASK-397: a mini-roundabout's movements go round its island, and their conflicts follow. The
  // junction polygon stays the one the straight paths gave, so the island it holds stays too.
  for (const node of nodes) {
    if (!node.miniRoundabout) continue;
    const circle = miniRoundaboutCircle({ roads, lanes, movements }, node);
    const islandR = circle.islandM === null ? circle.discM : circle.islandM / 2;
    miniRoundaboutPaths(
      node,
      movements,
      lanes,
      city.drivingSide,
      islandR,
      MINI_CLEARANCE_M,
      circle.pathM,
    );
    populateConflicts(node, movements, lanes);
  }
  for (const road of roads)
    if (jointDeviations[road.idx]! > EASED_NOTE_M)
      diagnostics.push({
        severity: 'info',
        code: 'reference_eased',
        refs: [road.id],
        message: `${road.id} is eased up to ${jointDeviations[road.idx]!.toFixed(2)} m off its centerline where it joins the next road, so their lanes meet without a kink`,
      });
  return {
    ok: true,
    diagnostics,
    sourceNodes,
    sourceRoads,
    sourcePlaces,
    nodes,
    roads,
    lanes,
    movements,
  };
}

/** The roads of the corridors that reach a mini-roundabout (`corridorSurfaces`' groups). */
function atMiniRoundabouts(nodes: CNode[], roads: CRoad[]): CRoad[] {
  const key = (road: CRoad) => road.corridorId ?? `#${road.idx}`;
  const keys = new Set(
    roads
      .filter((road) => nodes[road.from]!.miniRoundabout || nodes[road.to]!.miniRoundabout)
      .map(key),
  );
  return keys.size ? roads.filter((road) => keys.has(key(road))) : [];
}

/** Each node's roads, in and out, in compiled order. */
export const incidentRoads = (nodes: CNode[], roads: CRoad[]): CRoad[][] => {
  const incident = nodes.map((): CRoad[] => []);
  for (const road of roads) {
    incident[road.from]!.push(road);
    incident[road.to]!.push(road);
  }
  return incident;
};

/** The rest of `compile` on a compiled lane network (`compileNetwork`, or the cells' compiles
 * joined: `./cell-compile`): zones, places and connectors, parking, groups, signals, stops,
 * rail, airside, transit and the walk graph. */
export function finishCompile(
  city: City,
  network: CompiledNetwork,
  deferWalk?: (finish: () => void) => void,
  options: CompileOptions = {},
  parked?: ParkedWork,
): CompileResult {
  const started = startFinish(city, network, options);
  return 'ok' in started ? started : endFinish(started, deferWalk, parked);
}

/** Traffic cells, phase 4: `finishCompile` halfway, before its parking steps. */
export interface Finishing {
  city: City;
  options: CompileOptions;
  compiled: CompiledCity;
  diagnostics: Diagnostic[];
  programs: Map<number, { program: SignalProgram; vehicles: boolean[] }>;
  rail?: RailGraph;
}

/** Traffic cells, phase 4: the half of `finishCompile` that reads none of its parking steps (the
 * zones, places, groups, signals, stops and rail), so a page runs it while workers place the
 * parking (`./cell-parking`); the stops and the rail ahead of the parking, which reads neither
 * of them nor writes what they read, and the rail kept aside until its place. */
export function startFinish(
  city: City,
  network: CompiledNetwork,
  options: CompileOptions = {},
): Finishing | Extract<CompileResult, { ok: false }> {
  const { diagnostics, sourceNodes, sourceRoads, sourcePlaces, nodes, roads, lanes, movements } =
    network;
  // TASK-523: a large place keeps a corridor's surface only where a mini-roundabout reads it.
  corridorSurfaces(options.detail ? atMiniRoundabouts(nodes, roads) : roads);
  const nodeIndex = indices(nodes);
  const roadIndex = indices(roads);
  const innerRoads = new Set<string>(
    Object.values(city.junctionGroups ?? {}).flatMap((g) => g.innerRoads),
  );
  const incident = incidentRoads(nodes, roads);
  // A lot grants local access only to its own endpoints, never to neighbouring private streets.
  const lotByRoad = new Map<string, string>();
  for (const lot of sortedValues(city.parking ?? {}))
    if (lot.kind === 'lot')
      for (const id of lot.aisles ?? []) if (!lotByRoad.has(id)) lotByRoad.set(id, lot.id);
  for (let kind = 0; kind < vehicleClasses.length; kind++) {
    let zone = 0;
    const restricted = (road: CRoad) =>
      road.access[kind] === 'destination' || road.access[kind] === 'private';
    for (const road of roads) {
      if (!restricted(road) || road.zone[kind] !== -1) continue;
      const pending = [road];
      road.zone[kind] = zone;
      for (let i = 0; i < pending.length; i++) {
        const current = pending[i]!;
        for (const node of [current.from, current.to])
          for (const next of incident[node]!) {
            if (!restricted(next) || next.zone[kind] !== -1) continue;
            if (lotByRoad.get(current.id) !== lotByRoad.get(next.id)) continue;
            next.zone[kind] = zone;
            pending.push(next);
          }
      }
      zone++;
    }
  }

  const places: CPlace[] = [];
  const connectors: CConnector[] = [];
  for (const source of sourcePlaces) {
    const center = centroid(source.shape);
    if (!center) {
      diagnostics.push({
        severity: 'error',
        code: 'place_invalid',
        refs: [source.id],
        message: `Place ${source.id} has a polygon with no area`,
      });
      continue;
    }
    const place: CPlace = {
      idx: places.length,
      id: source.id,
      kind: source.kind,
      centroid: center,
      connectorsIn: [],
      connectorsOut: [],
      capacity: source.capacity,
      events: source.events.map((event) => ({ ...event })),
    };
    places.push(place);
    if (!source.connectors.length) {
      diagnostics.push({
        severity: 'warning',
        code: 'place_no_connector',
        refs: [place.id],
        message: `Place ${place.id} has no connectors`,
      });
    }
    for (const {
      id,
      roadId,
      lane: laneNumber,
      positionM: given,
      direction,
      throughputPerMin,
    } of source.connectors) {
      const road = roads[roadIndex.get(roadId)!]!;
      const lane = lanes[road.lanes[laneNumber]!]!;
      // TASK-523: a simplified lane is up to a centimetre shorter.
      const positionM =
        options.detail && given > lane.lengthM && given - lane.lengthM < 1e-3
          ? lane.lengthM
          : given;
      if (positionM > lane.lengthM) {
        diagnostics.push({
          severity: 'error',
          code: 'connector_invalid',
          refs: [id, place.id, roadId, lane.id],
          message: `Connector ${id} at ${place.id} is beyond the trimmed end of lane ${lane.id}`,
        });
        continue;
      }
      const idx = connectors.length;
      connectors.push({
        idx,
        id,
        place: place.idx,
        lane: lane.idx,
        positionM,
        direction,
        throughputPerMin,
      });
      lane.connectors.push(idx);
      if (direction !== 'out') place.connectorsIn.push(idx);
      if (direction !== 'in') place.connectorsOut.push(idx);
    }
  }
  if (diagnostics.some((item) => item.severity === 'error')) return { ok: false, diagnostics };
  for (const lane of lanes) {
    lane.connectors.sort((a, b) => connectors[a]!.positionM - connectors[b]!.positionM);
  }

  const compiled: CompiledCity = {
    walk: emptyWalkGraph(),
    version: city.version,
    drivingSide: city.drivingSide,
    nodes,
    roads,
    lanes,
    movements,
    places,
    connectors,
    parking: [],
    index: {
      node: nodeIndex,
      road: roadIndex,
      lane: indices(lanes),
      movement: indices(movements),
      place: indices(places),
      connector: indices(connectors),
      parking: new Map(),
    },
    laneSpatial: buildLaneSpatial(lanes),
    ...(options.detail && { detail: options.detail }),
  };
  assignPocketZones(compiled);
  compileParking(city, compiled, diagnostics, centroid);
  for (const lane of lanes)
    lane.connectors.sort((a, b) => connectors[a]!.positionM - connectors[b]!.positionM || a - b);
  if (city.junctionGroups && Object.keys(city.junctionGroups).length) {
    compiled.groups = compileGroups(city, compiled);
    compiled.index.group = indices(compiled.groups);
    // An inner road is the junction's interior: the members' polygons take most of it by design,
    // so it is not too short for its setbacks (n:138's crossing keeps 4.5 m of lane).
    for (let i = diagnostics.length - 1; i >= 0; i--)
      if (diagnostics[i]!.code === 'road_too_short' && innerRoads.has(diagnostics[i]!.refs[0]!))
        diagnostics.splice(i, 1);
  }
  const programs = new Map<number, { program: SignalProgram; vehicles: boolean[] }>();
  for (const node of nodes) {
    if (node.control !== 'signal') continue;
    const group = node.group === undefined ? undefined : compiled.groups![node.group];
    const entry = group
      ? memberProgram(city, compiled, group, node.idx, diagnostics)
      : {
          program: sourceNodes[node.idx]!.signal!,
          vehicles: sourceNodes[node.idx]!.signal!.phases.map((p) => p.groups.length > 0),
          free: new Set<number>(),
        };
    programs.set(node.idx, entry);
    node.signal = compileSignal(node, entry.program, compiled, diagnostics, entry.free);
  }
  if (diagnostics.some((item) => item.severity === 'error')) return { ok: false, diagnostics };
  for (const lane of lanes) {
    if (!lane.taperEndM || lane.out.length) continue;
    const node = nodes[roads[lane.road]!.to]!;
    diagnostics.push({
      severity: 'info',
      code: 'lane_requires_merge',
      refs: [lane.id, node.id],
      message: `Lane ${lane.id} ends at ${node.id}; merge upstream within its ${lane.taperEndM} m taper`,
    });
  }
  warnAboutProvenance([...sourceNodes, ...sourceRoads, ...sourcePlaces], diagnostics);
  // The stops read the lots' aisles (`./crossings`): the lots ahead of their bays, in their
  // place, which `endFinish` fills.
  if (Object.values(city.parking ?? {}).some((lot) => lot.kind === 'lot'))
    compiled.lots = lotAisles(city);
  populateStops(compiled, city);
  const rail = city.rail ? compileRail(city, compiled) : undefined;
  return { city, options, compiled, diagnostics, programs, ...(rail && { rail }) };
}

/** Traffic cells, phase 4: the rest of `finishCompile` after `startFinish`: the parking, airside,
 * transit and the walk graph. */
export function endFinish(
  { city, options, compiled, diagnostics, programs, rail }: Finishing,
  deferWalk?: (finish: () => void) => void,
  parked?: ParkedWork,
): CompileResult {
  const { lanes, connectors, nodes, roads } = compiled;
  // Before the stops: a stop keeps clear of crossings, and lot aisles add none (`crossingDefault`).
  if (Object.values(city.parking ?? {}).some((lot) => lot.kind === 'lot'))
    compiled.lots = generateStalls(city, compiled, parked?.lots);
  compileVisibleParking(city, compiled, centroid, parked?.strips);
  compileLotPaths(city, compiled, diagnostics, parked?.circulations);
  compileBayDepartures(compiled);
  for (const lane of lanes)
    lane.connectors.sort((a, b) => connectors[a]!.positionM - connectors[b]!.positionM || a - b);
  warnAboutConnectivity(compiled, diagnostics);
  if (rail) compiled.rail = rail;
  if (city.airport) compiled.airside = compileAirside(city.airport, city, compiled);
  if (city.transit) {
    const transit = compileTransit(city, city.transit, compiled, diagnostics);
    if (transit) compiled.transit = transit;
  }
  if (options.detail) {
    // TASK-523: references (shared by a corridor's roads), junction outlines and strip polygons
    // without the vertices they do not bend at.
    const references = new Map<Vec2[], Vec2[]>();
    for (const road of roads) {
      let reference = parked?.references?.get(road.idx) ?? references.get(road.reference);
      if (!reference) references.set(road.reference, (reference = simplifyLine(road.reference)));
      road.reference = reference;
    }
    for (const node of nodes)
      node.outline =
        parked?.outlines?.get(node.idx) ?? simplifyLine(node.outline, SIMPLIFY_M, true);
    for (const strip of compiled.strips ?? [])
      strip.polygon = simplifyLine(strip.polygon, SIMPLIFY_M, true);
    // TASK-523: a corridor's surface is read again only for a mini-roundabout's circle; a large
    // place keeps it there alone.
    for (const road of roads)
      if (!nodes[road.from]!.miniRoundabout && !nodes[road.to]!.miniRoundabout)
        road.corridorSurface = [];
  }
  signalPrograms.set(compiled, programs);
  // TASK-523: what the parking steps derived is not read again for this city.
  forgetParkingEgress(compiled);
  forgetDrivenSegments(compiled);
  if (deferWalk) {
    deferredSources.set(compiled, city);
    // Filled in place: views made of the compiled city before (paintedCity) share the graph.
    deferWalk(() => {
      Object.assign(compiled.walk, compileWalk(city, compiled, options.detail));
      compileSignalWalk(compiled, programs);
    });
  } else {
    compiled.walk = compileWalk(city, compiled, options.detail);
    compileSignalWalk(compiled, programs);
  }
  return { ok: true, compiled, diagnostics };
}
