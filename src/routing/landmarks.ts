import type { CompiledCity } from '../network';
import type { RoadGraph } from './graph';
import { MinHeap } from './heap';
import type { LinkCosts } from './index';

/**
 * TASK-523: lower bounds on the cost from a road to another for the road and lane searches (A*),
 * from landmarks (ALT): a few roads round the edge of the place, with the least cost from each to
 * every road and from every road to each, under the graph's cheapest edge weights. Any edge into
 * road `n` costs at least `roadTravelTimeS[n]` plus the cheapest penalty of a movement between
 * the two roads (`edgePenalty`), times the request's least noise factor; lane changes and dearer
 * movements only add, and a request's access rules only take edges away. So, by the triangle
 * inequality, `d(L, t) - d(L, v)` and `d(v, L) - d(t, L)` never exceed the cost from `v` to `t`,
 * and fall by no more than an edge's cost along it (consistent): the searches find routes of the
 * same, least cost while expanding far fewer roads.
 *
 * Before a set of link costs has its landmarks, its routes are guided by the straight distance
 * alone (`scale`): the least road travel time per metre between the anchors (end nodes) of an
 * edge's two roads, over every edge.
 */

/** Landmarks a graph keeps: one per sector round the place's middle. */
const LANDMARKS = 8;
/** Routes asked with the same link costs before their landmarks are worked out: costs made for a
 * single route (the lap check's) are guided by distance alone. */
const USES_BEFORE_LANDMARKS = 16;

interface Shape {
  /** The anchors of the roads (their end nodes). */
  x: Float64Array;
  y: Float64Array;
  /** The landmark roads. */
  landmarks: Int32Array;
  /** Incoming edges in compressed rows: road `r`'s are `inStart[r]` to `inStart[r + 1]`, as
   * indices into the graph's edges, with the roads they leave. */
  inStart: Int32Array;
  inEdge: Int32Array;
  inFrom: Int32Array;
}

interface Bounds {
  costs: LinkCosts;
  version: number;
  scale: number;
  /** The least cost from each landmark to every road and from every road to it, by road: road
   * `r`'s from landmark `i` at `r * count + i` (TASK-523: the bound reads a road's in one place,
   * not one array a landmark); null until the costs have been asked for `USES_BEFORE_LANDMARKS`
   * times. */
  from: Float64Array | null;
  to: Float64Array | null;
  /** The landmarks. */
  count: number;
  uses: number;
}

function shapeOf(compiled: CompiledCity, graph: RoadGraph): Shape {
  const count = compiled.roads.length;
  const x = new Float64Array(count),
    y = new Float64Array(count);
  for (const road of compiled.roads) {
    const { pos } = compiled.nodes[road.to]!;
    x[road.idx] = pos.x;
    y[road.idx] = pos.y;
  }
  const { edgeStart, edgeTo } = graph;
  const edges = edgeStart[count]!;
  const inStart = new Int32Array(count + 1);
  for (let e = 0; e < edges; e++) inStart[edgeTo[e]! + 1]!++;
  for (let r = 0; r < count; r++) inStart[r + 1] = inStart[r + 1]! + inStart[r]!;
  const fill = inStart.slice(0, count);
  const inEdge = new Int32Array(edges),
    inFrom = new Int32Array(edges);
  for (let r = 0; r < count; r++)
    for (let e = edgeStart[r]!; e < edgeStart[r + 1]!; e++) {
      const at = fill[edgeTo[e]!]!++;
      inEdge[at] = e;
      inFrom[at] = r;
    }

  // The roads reached both ways from a road near the middle: the part every landmark is taken
  // from, so its costs reach most roads.
  const reach = (start: number, forward: boolean) => {
    const seen = new Uint8Array(count);
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const r = stack.pop()!;
      const [a, b] = forward ? [edgeStart[r]!, edgeStart[r + 1]!] : [inStart[r]!, inStart[r + 1]!];
      for (let i = a; i < b; i++) {
        const next = forward ? edgeTo[i]! : inFrom[i]!;
        if (!seen[next]) {
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
    return seen;
  };
  let cx = 0,
    cy = 0;
  for (let r = 0; r < count; r++) {
    cx += x[r]! / count;
    cy += y[r]! / count;
  }
  const byMiddle = Array.from({ length: count }, (_, r) => r).sort(
    (a, b) => Math.hypot(x[a]! - cx, y[a]! - cy) - Math.hypot(x[b]! - cx, y[b]! - cy) || a - b,
  );
  let main: Uint8Array | null = null;
  let mainSize = 0;
  for (const start of byMiddle.slice(0, 16)) {
    const out = reach(start, true),
      back = reach(start, false);
    let size = 0;
    for (let r = 0; r < count; r++) if ((out[r]! &= back[r]!)) size++;
    if (size > mainSize) [main, mainSize] = [out, size];
    if (size * 2 >= count) break;
  }
  const best = new Int32Array(LANDMARKS).fill(-1);
  const far = new Float64Array(LANDMARKS).fill(-1);
  for (let r = 0; r < count; r++) {
    if (!main?.[r]) continue;
    const dx = x[r]! - cx,
      dy = y[r]! - cy;
    const sector = Math.min(
      LANDMARKS - 1,
      Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * LANDMARKS),
    );
    const d = Math.hypot(dx, dy);
    if (d > far[sector]!) [far[sector], best[sector]] = [d, r];
  }
  return { x, y, landmarks: best.filter((r) => r >= 0), inStart, inEdge, inFrom };
}

/** The least cost from `origin` to every road (`forward`) or from every road to it. */
function costsFrom(
  graph: RoadGraph,
  shape: Shape,
  weight: Float64Array,
  origin: number,
  forward: boolean,
  queue: MinHeap,
) {
  const { edgeStart, edgeTo } = graph;
  const { inStart, inEdge, inFrom } = shape;
  const cost = new Float64Array(edgeStart.length - 1).fill(Infinity);
  cost[origin] = 0;
  queue.clear();
  queue.push(origin, 0);
  for (let r = queue.pop(); r !== undefined; r = queue.pop()) {
    const at = queue.cost;
    if (at !== cost[r]) continue;
    if (forward)
      for (let e = edgeStart[r]!, end = edgeStart[r + 1]!; e < end; e++) {
        const next = edgeTo[e]!;
        const total = at + weight[e]!;
        if (total < cost[next]!) {
          cost[next] = total;
          queue.push(next, total);
        }
      }
    else
      for (let i = inStart[r]!, end = inStart[r + 1]!; i < end; i++) {
        const next = inFrom[i]!;
        const total = at + weight[inEdge[i]!]!;
        if (total < cost[next]!) {
          cost[next] = total;
          queue.push(next, total);
        }
      }
  }
  return cost;
}

export function createLandmarks() {
  const shapes = new WeakMap<RoadGraph, { version: number; shape: Shape }>();
  const bounds = new WeakMap<RoadGraph, Map<LinkCosts, Bounds>>();
  const queue = new MinHeap();
  /**
   * The bound from every road to `target` for a request whose noise factors are at least
   * `least`, under `times` (the link costs' travel times `costs` stands for). `reverse`
   * (traffic cells: the overlay's backward search): the bound from `target` to every road.
   */
  return (
    compiled: CompiledCity,
    graph: RoadGraph,
    costs: LinkCosts,
    times: Float64Array,
    target: number,
    least: number,
    reverse = false,
  ): ((road: number) => number) | undefined => {
    let held = shapes.get(graph);
    if (held?.version !== compiled.version) {
      held = { version: compiled.version, shape: shapeOf(compiled, graph) };
      shapes.set(graph, held);
    }
    const shape = held.shape;
    let byCosts = bounds.get(graph);
    if (!byCosts) bounds.set(graph, (byCosts = new Map()));
    let entry = byCosts.get(costs);
    if (entry?.version !== costs.version) {
      const { x, y } = shape;
      const { edgeStart, edgeTo } = graph;
      let scale = Infinity;
      for (let road = 0; road + 1 < edgeStart.length; road++)
        for (let edge = edgeStart[road]!, end = edgeStart[road + 1]!; edge < end; edge++) {
          const next = edgeTo[edge]!;
          const d = Math.hypot(x[road]! - x[next]!, y[road]! - y[next]!);
          if (d > 0) scale = Math.min(scale, times[next]! / d);
        }
      if (!(scale > 0 && Number.isFinite(scale))) scale = 0;
      // Costs made for one route each (the lap check's) come and go: keep the last few only.
      if (byCosts.size > 4) byCosts.clear();
      entry = { costs, version: costs.version, scale, from: null, to: null, count: 0, uses: 0 };
      byCosts.set(costs, entry);
    }
    if (!entry.from && ++entry.uses >= USES_BEFORE_LANDMARKS && shape.landmarks.length) {
      const { edgeStart, edgeTo, edgePenalty } = graph;
      const weight = new Float64Array(edgeTo.length);
      for (let e = 0; e < edgeTo.length; e++) weight[e] = times[edgeTo[e]!]! + edgePenalty[e]!;
      const byRoad = (forward: boolean) => {
        const count = shape.landmarks.length;
        const rows = new Float64Array((edgeStart.length - 1) * count);
        shape.landmarks.forEach((l, i) => {
          const cost = costsFrom(graph, shape, weight, l, forward, queue);
          for (let road = 0; road < cost.length; road++) rows[road * count + i] = cost[road]!;
        });
        return rows;
      };
      entry.from = byRoad(true);
      entry.to = byRoad(false);
      entry.count = shape.landmarks.length;
    }
    // A margin of a billionth keeps the bound under the cost through rounding.
    const k = least * (1 - 1e-9);
    if (!(k > 0)) return undefined;
    const { x, y } = shape;
    const tx = x[target]!,
      ty = y[target]!;
    const straight = entry.scale * k;
    const { from, to } = entry;
    // TASK-523: `Math.hypot` written out (the builtin allocates its arguments; this runs for
    // every road a search relaxes): the larger magnitude times the root of the sum of the squared
    // ratios, V8's own two-term algorithm, so the bound is the same to the bit (`hypot2`).
    const gap = (road: number) => {
      const dx = Math.abs(x[road]! - tx),
        dy = Math.abs(y[road]! - ty),
        max = dx > dy ? dx : dy;
      if (!(max > 0 && max < Infinity)) return Math.hypot(dx, dy);
      const f = dx / max,
        g = dy / max;
      return Math.sqrt(f * f + g * g) * max;
    };
    if (!from || !to) {
      if (!(straight > 0)) return undefined;
      return (road) => Math.max(0, straight * gap(road) - 1e-6);
    }
    const n = entry.count;
    const fromTarget = from.slice(target * n, target * n + n);
    const toTarget = to.slice(target * n, target * n + n);
    if (reverse)
      return (road) => {
        let best = straight * gap(road);
        const row = road * n;
        for (let i = 0; i < n; i++) {
          const ls = fromTarget[i]!,
            lv = from[row + i]!;
          // d(L, v) <= d(L, s) + d(s, v); a road L cannot reach, s (reached by L) cannot either.
          if (ls !== Infinity) {
            if (lv === Infinity) return Infinity;
            if ((lv - ls) * k > best) best = (lv - ls) * k;
          }
          const sl = toTarget[i]!,
            vl = to[row + i]!;
          // d(s, L) <= d(s, v) + d(v, L); s reaches no road that reaches L when it cannot reach L.
          if (sl !== Infinity) {
            if (vl !== Infinity && (sl - vl) * k > best) best = (sl - vl) * k;
          } else if (vl !== Infinity) return Infinity;
        }
        return best > 1e-6 ? best - 1e-6 : 0;
      };
    return (road) => {
      let best = straight * gap(road);
      const row = road * n;
      for (let i = 0; i < n; i++) {
        const lt = fromTarget[i]!,
          lv = from[row + i]!;
        // d(L, t) <= d(L, v) + d(v, t); with t out of L's reach, so is every road L reaches.
        if (lt !== Infinity) {
          if (lv !== Infinity && (lt - lv) * k > best) best = (lt - lv) * k;
        } else if (lv !== Infinity) return Infinity;
        const tl = toTarget[i]!,
          vl = to[row + i]!;
        // d(v, L) <= d(v, t) + d(t, L); a road that cannot reach L cannot reach t either.
        if (tl !== Infinity) {
          if (vl === Infinity) return Infinity;
          if ((vl - tl) * k > best) best = (vl - tl) * k;
        }
      }
      // And a microsecond off, for the rounding of the landmarks' sums.
      return best > 1e-6 ? best - 1e-6 : 0;
    };
  };
}
