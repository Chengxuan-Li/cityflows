import { pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { AirsideGraph } from '../network/airside';
import { MinHeap } from './heap';

// TASK-298: aircraft routes on the airside graph. An arc is an edge in one direction: `2 * edge`
// along its line, `2 * edge + 1` against it. A route is a sequence of arcs, each turn between
// them within the aircraft's turning radius, every edge admitting its code.

export const arcEdge = (arc: number) => arc >> 1;
export const arcForward = (arc: number) => (arc & 1) === 0;
export const reverseArc = (arc: number) => arc ^ 1;
export const arcOf = (edge: number, forward: boolean) => 2 * edge + (forward ? 0 : 1);

export function arcStart(graph: AirsideGraph, arc: number) {
  const edge = graph.edges[arcEdge(arc)]!;
  return arcForward(arc) ? edge.from : edge.to;
}
export function arcEnd(graph: AirsideGraph, arc: number) {
  const edge = graph.edges[arcEdge(arc)]!;
  return arcForward(arc) ? edge.to : edge.from;
}
export function arcLine(graph: AirsideGraph, arc: number): Vec2[] {
  const line = graph.edges[arcEdge(arc)]!.line;
  return arcForward(arc) ? line : line.toReversed();
}

const leaving = new WeakMap<AirsideGraph, (readonly number[])[]>();

/** Arcs leaving `node`; a oneway edge only along its line. Kept per graph: do not modify. */
export function arcsFrom(graph: AirsideGraph, node: number): readonly number[] {
  let all = leaving.get(graph);
  if (!all) {
    all = graph.nodes.map(({ idx, edges }) => {
      const arcs: number[] = [];
      for (const e of edges) {
        const edge = graph.edges[e]!;
        if (edge.from === idx) arcs.push(arcOf(e, true));
        if (edge.to === idx && !edge.oneway) arcs.push(arcOf(e, false));
      }
      return arcs;
    });
    leaving.set(graph, all);
  }
  return all[node]!;
}

const directions = new WeakMap<AirsideGraph, Map<number, Float64Array>>();

/** Direction of travel over the first (or last) `windowM` of an arc, kept per graph and window
 * (routing asks for the same turns again and again). */
function arcDirection(graph: AirsideGraph, arc: number, atEnd: boolean, windowM: number) {
  let byWindow = directions.get(graph);
  if (!byWindow) directions.set(graph, (byWindow = new Map()));
  let cache = byWindow.get(windowM);
  if (!cache) byWindow.set(windowM, (cache = new Float64Array(graph.edges.length * 4).fill(NaN)));
  const slot = arc * 2 + Number(atEnd);
  const known = cache[slot]!;
  if (!Number.isNaN(known)) return known;
  return (cache[slot] = measureDirection(graph, arc, atEnd, windowM));
}

function measureDirection(graph: AirsideGraph, arc: number, atEnd: boolean, windowM: number) {
  const { line, cumulative, lengthM } = graph.edges[arcEdge(arc)]!;
  const window = Math.min(windowM, lengthM);
  const at = (travelM: number) =>
    pointAtDistance(line, cumulative, arcForward(arc) ? travelM : lengthM - travelM);
  const a = at(atEnd ? lengthM - window : 0);
  const b = at(atEnd ? lengthM : window);
  return Math.atan2(b.y - a.y, b.x - a.x);
}

export const arcStartHeading = (graph: AirsideGraph, arc: number, windowM = 10) =>
  arcDirection(graph, arc, false, windowM);
export const arcEndHeading = (graph: AirsideGraph, arc: number, windowM = 10) =>
  arcDirection(graph, arc, true, windowM);

export const deflection = (from: number, to: number) =>
  Math.abs(Math.atan2(Math.sin(to - from), Math.cos(to - from)));

/** A turn from arc `a` into arc `b` at their node: its deflection, measured over a turning
 * radius on each side, needs a tangent `R tan(θ/2)` no longer than the shorter of the two edges
 * or 1.5 R, whichever is more; a deflection of 165 degrees or more is never taken.
 *
 * TASK-506 (owner item 9): nor is the turn between two taxi sides of a triangle whose third side,
 * from `a`'s start to `b`'s end, admits the aircraft (`code`) that way. Such a triangle is a
 * junction's fillet or the two legs of a branch meeting a taxiway (a T): its legs are for
 * turning between the branch and the taxiway (ICAO Doc 9157 Part 2 and FAA AC 150/5300-13B
 * widen a junction by fillets for that turn), and the third side is the way along. Run in a row,
 * two sides swing off the way and back through a sharp middle turn: a zig-zag no taxi clearance
 * asks for, taken only because the third side cost more (a flow or lock factor). */
export function turnAllowed(
  graph: AirsideGraph,
  a: number,
  b: number,
  radiusM: number,
  code: number,
) {
  if (b === reverseArc(a)) return false;
  const theta = deflection(arcEndHeading(graph, a, radiusM), arcStartHeading(graph, b, radiusM));
  if (theta >= (165 * Math.PI) / 180) return false;
  const available = Math.max(
    Math.min(graph.edges[arcEdge(a)]!.lengthM, graph.edges[arcEdge(b)]!.lengthM),
    1.5 * radiusM,
  );
  return radiusM * Math.tan(theta / 2) <= available && !triangleSides(graph, a, b, code);
}

const taxi = (graph: AirsideGraph, arc: number) => {
  const { kind } = graph.edges[arcEdge(arc)]!;
  return kind === 'taxiway' || kind === 'taxilane';
};

/** Whether taxi arcs `a` and `b` are two sides of a triangle whose third, a taxi edge from `a`'s
 * start to `b`'s end, is open that way to `code`. */
function triangleSides(graph: AirsideGraph, a: number, b: number, code: number) {
  if (!taxi(graph, a) || !taxi(graph, b)) return false;
  const from = arcStart(graph, a);
  const to = arcEnd(graph, b);
  if (from === to) return false;
  return arcsFrom(graph, from).some(
    (arc) =>
      arc !== a &&
      arcEnd(graph, arc) === to &&
      taxi(graph, arc) &&
      graph.edges[arcEdge(arc)]!.maxCode >= code,
  );
}

export interface AirsideRouteQuery {
  /** The aircraft's code, an index into `aircraftCodes`. */
  code: number;
  turnRadiusM: number;
  /** The arc the aircraft is on (the route continues from its end), or a node to leave. */
  from: { arc: number } | { node: number };
  /** The route ends with the first arc for which this holds. */
  goal: (arc: number) => boolean;
  /** The stand whose lead-in the route may enter; others' lead-ins are closed. */
  stand?: number;
  /** From `from.arc` on a runway, the first arc must leave the runway (a landing's exit). */
  exitRunway?: boolean;
  /** With `exitRunway`, the largest deflection of the turn off the runway (default: any the
   * turn check allows). */
  maxTurnOffRad?: number;
  /** Extra cost factor of an arc (1 by default; runway arcs cost four times their length). */
  factor?: (arc: number) => number;
}

/** Least-cost route by length times each arc's factor; null when the goal cannot be reached. */
export function routeAirside(graph: AirsideGraph, query: AirsideRouteQuery) {
  return search(graph, query);
}

/** Reuse static turns across the many stand checks during flight setup. Access and costs
 * still belong to each search (aircraft code, stand lead-in, runway exit and direction). */
export function createAirsideRouteFinder(graph: AirsideGraph) {
  const byAircraft = new Map<string, (number[] | undefined)[]>();
  return (query: AirsideRouteQuery) => {
    const key = `${query.turnRadiusM}/${query.code}`;
    let turns = byAircraft.get(key);
    if (!turns) byAircraft.set(key, (turns = []));
    const cached = turns;
    return search(
      graph,
      query,
      (arc) =>
        (cached[arc] ??= arcsFrom(graph, arcEnd(graph, arc)).filter((b) =>
          turnAllowed(graph, arc, b, query.turnRadiusM, query.code),
        )),
    );
  };
}

function search(
  graph: AirsideGraph,
  query: AirsideRouteQuery,
  preparedTurns?: (arc: number) => readonly number[],
) {
  const count = graph.edges.length * 2;
  const cost = new Float64Array(count).fill(Infinity);
  const previous = new Int32Array(count).fill(-1);
  const heap = new MinHeap();
  const successors = (arc: number) => preparedTurns?.(arc) ?? arcsFrom(graph, arcEnd(graph, arc));
  const canTurn = (a: number, b: number) =>
    preparedTurns !== undefined || turnAllowed(graph, a, b, query.turnRadiusM, query.code);
  const admits = (arc: number) => {
    const edge = graph.edges[arcEdge(arc)]!;
    if (edge.maxCode < query.code) return false;
    if (edge.kind === 'lead_in' && edge.stand !== query.stand) return false;
    return !edge.oneway || arcForward(arc);
  };
  const weight = (arc: number) => {
    const edge = graph.edges[arcEdge(arc)]!;
    return edge.lengthM * (edge.kind === 'runway' ? 4 : 1) * (query.factor?.(arc) ?? 1);
  };
  const relax = (arc: number, from: number, base: number) => {
    const next = base + weight(arc);
    if (next < cost[arc]!) {
      cost[arc] = next;
      previous[arc] = from;
      heap.push(arc, next);
    }
  };
  const start = 'arc' in query.from ? query.from.arc : -1;
  if ('arc' in query.from) {
    const exit = query.exitRunway && graph.edges[arcEdge(start)]!.kind === 'runway';
    const turnOff = (b: number) =>
      graph.edges[arcEdge(b)]!.kind !== 'runway' &&
      (query.maxTurnOffRad === undefined ||
        deflection(
          arcEndHeading(graph, start, query.turnRadiusM),
          arcStartHeading(graph, b, query.turnRadiusM),
        ) <= query.maxTurnOffRad);
    for (const b of successors(start))
      if (admits(b) && canTurn(start, b) && (!exit || turnOff(b))) relax(b, -1, 0);
  } else for (const b of arcsFrom(graph, query.from.node)) if (admits(b)) relax(b, -1, 0);
  for (let arc = heap.pop(); arc !== undefined; arc = heap.pop()) {
    const reached = heap.cost;
    if (reached > cost[arc]!) continue;
    if (query.goal(arc)) {
      const route = [arc];
      while (previous[route[0]!]! !== -1) route.unshift(previous[route[0]!]!);
      return { arcs: route, cost: reached };
    }
    for (const b of successors(arc)) if (admits(b) && canTurn(arc, b)) relax(b, arc, reached);
  }
  return null;
}
