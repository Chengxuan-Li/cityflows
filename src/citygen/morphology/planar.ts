import { add, cross, dist, dot, segmentDistance, sub, type Point } from './geometry';
import { blocksOf, ROLES } from './network';
import type { Block, Network, NetworkStreet, StreetRole } from './types';

/**
 * TASK-558: overlaid street lines made into a planar graph, for morphologies that cut one street
 * pattern with another (Haussmann's boulevards through an older fabric). Every crossing of two
 * lines becomes a node of both; ends and crossings within `snap` of a node share it. The graph's
 * edges remember their line and their order along it, so that the lines come back as streets
 * (`toNetwork`) after edges have been removed or short ones collapsed.
 */

export interface Line {
  points: Point[];
  role: StreetRole;
  name: string;
  /** Kept as drawn: never removed or moved by a clean-up (boulevards, the frame). */
  fixed?: boolean;
  /** A dead end by design: its open end is not cut back. */
  deadEnd?: boolean;
}

export interface Edge {
  a: number;
  b: number;
  line: number;
  order: number;
}

export interface Graph {
  points: Point[];
  edges: Edge[];
  lines: Line[];
}

export function planarize(lines: Line[], snap = 0.5): Graph {
  const points: Point[] = [];
  const cells = new Map<string, number[]>();
  const cellOf = (p: Point) => [Math.floor(p.x / snap), Math.floor(p.y / snap)] as const;
  const node = (p: Point) => {
    const [cx, cy] = cellOf(p);
    let best = -1,
      bestD = snap;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const i of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          const d = dist(points[i]!, p);
          if (d <= bestD) [best, bestD] = [i, d];
        }
    if (best >= 0) return best;
    const i = points.push(p) - 1;
    const key = `${cx},${cy}`;
    cells.set(key, [...(cells.get(key) ?? []), i]);
    return i;
  };
  const segments = lines.flatMap((line, l) =>
    line.points.slice(1).map((b, k) => ({
      line: l,
      a: line.points[k]!,
      b,
      cuts: [] as { t: number; p: Point }[],
    })),
  );
  for (let i = 0; i < segments.length; i++)
    for (let j = i + 1; j < segments.length; j++) {
      const g = segments[i]!,
        h = segments[j]!;
      if (g.line === h.line) continue;
      const d1 = sub(g.b, g.a),
        d2 = sub(h.b, h.a);
      const den = cross(d1, d2);
      if (Math.abs(den) < 1e-9) continue;
      const s = cross(sub(h.a, g.a), d2) / den,
        t = cross(sub(h.a, g.a), d1) / den;
      const e1 = snap / dist(g.a, g.b),
        e2 = snap / dist(h.a, h.b);
      if (s < -e1 || s > 1 + e1 || t < -e2 || t > 1 + e2) continue;
      const p = add(g.a, d1, Math.min(1, Math.max(0, s)));
      g.cuts.push({ t: s, p });
      h.cuts.push({ t, p });
    }
  const edges: Edge[] = [];
  const seen = new Set<string>();
  const order = lines.map(() => 0);
  // Where two lines share a stretch, a fixed line keeps it.
  const fixedFirst = [
    ...segments.filter((g) => lines[g.line]!.fixed),
    ...segments.filter((g) => !lines[g.line]!.fixed),
  ];
  for (const g of fixedFirst) {
    const stops = [
      { t: 0, p: g.a },
      ...g.cuts.filter((c) => c.t > 0 && c.t < 1),
      { t: 1, p: g.b },
      // A crossing at an end (a T) is the end itself.
      ...g.cuts.filter((c) => c.t <= 0 || c.t >= 1),
    ].sort((x, y) => x.t - y.t);
    const ids = stops.map((c) => node(c.p));
    for (let k = 1; k < ids.length; k++) {
      const a = ids[k - 1]!,
        b = ids[k]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (a === b || seen.has(key)) continue;
      seen.add(key);
      edges.push({ a, b, line: g.line, order: order[g.line]!++ });
    }
  }
  return { points, edges, lines };
}

/** Each node's edges. */
export function incidence(graph: Graph): Map<number, Edge[]> {
  const at = new Map<number, Edge[]>();
  for (const e of graph.edges) for (const n of [e.a, e.b]) at.set(n, [...(at.get(n) ?? []), e]);
  return at;
}

/** Nodes on a fixed line. */
export function fixedNodes(graph: Graph): Set<number> {
  const out = new Set<number>();
  for (const e of graph.edges)
    if (graph.lines[e.line]!.fixed) {
      out.add(e.a);
      out.add(e.b);
    }
  return out;
}

/**
 * Edges shorter than `minM` with a free end (on no fixed line) are collapsed: the free end moves
 * onto the other, so a fabric junction a few metres off a boulevard becomes the boulevard's.
 */
export function collapseShort(graph: Graph, minM: number) {
  for (let guard = 0; guard < 1000; guard++) {
    const fixed = fixedNodes(graph);
    // The fixed lines through each node: a node on one fixed line only may slide along it.
    const lines = new Map<number, Set<number>>();
    for (const e of graph.edges)
      if (graph.lines[e.line]!.fixed)
        for (const n of [e.a, e.b]) lines.set(n, (lines.get(n) ?? new Set()).add(e.line));
    const slides = (n: number, e: Edge) => lines.get(n)!.size === 1 && lines.get(n)!.has(e.line);
    const short = graph.edges.find(
      (e) =>
        dist(graph.points[e.a]!, graph.points[e.b]!) < minM &&
        (!(fixed.has(e.a) && fixed.has(e.b)) || slides(e.a, e) || slides(e.b, e)),
    );
    if (!short) return;
    const [keep, drop] = !fixed.has(short.b)
      ? [short.a, short.b]
      : !fixed.has(short.a)
        ? [short.b, short.a]
        : slides(short.b, short)
          ? [short.a, short.b]
          : [short.b, short.a];
    // Where two edges come to join the same nodes, a fixed line's stays.
    const fixedFirst = [
      ...graph.edges.filter((e) => graph.lines[e.line]!.fixed),
      ...graph.edges.filter((e) => !graph.lines[e.line]!.fixed),
    ];
    const seen = new Set<string>();
    graph.edges = fixedFirst.flatMap((e) => {
      const a = e.a === drop ? keep : e.a,
        b = e.b === drop ? keep : e.b;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (a === b || seen.has(key)) return [];
      seen.add(key);
      return [{ ...e, a, b }];
    });
  }
}

/** A dead-end street shorter than this from its junction is cut back: a stub that pokes into a
 * block lines no houses, only wraps the block round its turning head. */
export const MIN_DEAD_END_M = 45;

/** Dead ends of lines that are not fixed are cut back to a junction; a dead-end street's only
 * where its last piece is shorter than `MIN_DEAD_END_M`. */
export function pruneDangling(graph: Graph, keep: (node: number) => boolean = () => false) {
  const p = graph.points;
  for (let guard = 0; guard < 10_000; guard++) {
    const at = incidence(graph);
    const end = graph.edges.find((e) =>
      [e.a, e.b].some(
        (n) =>
          at.get(n)!.length === 1 &&
          !keep(n) &&
          !graph.lines[e.line]!.fixed &&
          (!graph.lines[e.line]!.deadEnd || dist(p[e.a]!, p[e.b]!) < MIN_DEAD_END_M),
      ),
    );
    if (!end) return;
    graph.edges = graph.edges.filter((e) => e !== end);
  }
}

/**
 * A line that runs on through a node no other line meets (its cross street taken out) runs
 * straight from its neighbours, where that comes near no other edge: the jitter of a junction
 * that is gone leaves no kink.
 */
export function straighten(graph: Graph) {
  const p = graph.points;
  for (let changed = true, guard = 0; changed && guard < 10_000; guard++) {
    changed = false;
    const at = incidence(graph);
    for (const [node, list] of at) {
      if (list.length !== 2) continue;
      const [e, f] = list as [Edge, Edge];
      if (e.line !== f.line || graph.lines[e.line]!.fixed) continue;
      const [first, second] = e.order < f.order ? [e, f] : [f, e];
      if (first.b !== node || second.a !== node) continue;
      const a = first.a,
        b = second.b;
      if (a === b) continue;
      const clear = graph.edges.every(
        (g) =>
          g === first ||
          g === second ||
          g.a === a ||
          g.b === a ||
          g.a === b ||
          g.b === b ||
          segmentDistance(p[a]!, p[b]!, p[g.a]!, p[g.b]!) > 1,
      );
      if (!clear) continue;
      graph.edges = graph.edges.filter((g) => g !== second);
      first.b = b;
      changed = true;
      break;
    }
  }
}

/** Pairs of edges that cross or touch away from a shared node; the second of each is not fixed
 * where one of the two is not. */
export function crossings(graph: Graph): [Edge, Edge][] {
  const out: [Edge, Edge][] = [];
  const p = graph.points;
  for (let i = 0; i < graph.edges.length; i++)
    for (let j = i + 1; j < graph.edges.length; j++) {
      const e = graph.edges[i]!,
        f = graph.edges[j]!;
      if (e.a === f.a || e.a === f.b || e.b === f.a || e.b === f.b) continue;
      if (segmentDistance(p[e.a]!, p[e.b]!, p[f.a]!, p[f.b]!) > 0.05) continue;
      out.push(graph.lines[f.line]!.fixed ? [e, f] : [f, e]);
    }
  return out;
}

/** The graph as streets: each line's edges in order, a street for each unbroken run. */
export function toNetwork(graph: Graph): Network {
  const streets: NetworkStreet[] = [];
  const byLine = new Map<number, Edge[]>();
  for (const e of graph.edges) byLine.set(e.line, [...(byLine.get(e.line) ?? []), e]);
  for (const [l, edges] of [...byLine].sort((x, y) => x[0] - y[0])) {
    const line = graph.lines[l]!;
    edges.sort((x, y) => x.order - y.order);
    let nodes: number[] = [];
    const flush = () => {
      if (nodes.length >= 2) streets.push({ role: line.role, nodes, name: line.name });
      nodes = [];
    };
    for (const e of edges) {
      if (nodes.length && nodes.at(-1) !== e.a) flush();
      if (!nodes.length) nodes.push(e.a);
      nodes.push(e.b);
    }
    flush();
  }
  return { points: graph.points, streets };
}

const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
/** A street this near another it does not meet grazes it. */
const GRAZE_M = 10;

/**
 * Faces that make a poor block (`small`: no lot, a scrap beside a main road, a sliver) lose the
 * longest street on them that is not fixed, merging them with a neighbour, until none can.
 */
export function mergeSmallFaces(graph: Graph, small: (block: Block) => boolean) {
  for (let round = 0; round < 30; round++) {
    const network = toNetwork(graph);
    const index = new Map(graph.points.map((q, i) => [q, i]));
    const byKey = new Map(graph.edges.map((e) => [key(e.a, e.b), e]));
    const gone = new Set<Edge>();
    for (const block of blocksOf(network, 400)) {
      if (!small(block)) continue;
      // A face with no lot for all its size has a street grazing it (`network.ts` clears none
      // there): its own street nearest another goes. Otherwise its longest goes.
      const grazed = !block.lot && block.area >= 400;
      const score = (e: Edge) => {
        const p = graph.points[e.a]!,
          q = graph.points[e.b]!;
        if (!grazed) return dist(p, q);
        let near = Infinity;
        for (const f of graph.edges)
          if (f.a !== e.a && f.a !== e.b && f.b !== e.a && f.b !== e.b)
            near = Math.min(near, segmentDistance(p, q, graph.points[f.a]!, graph.points[f.b]!));
        return -near;
      };
      let worst: Edge | null = null,
        best = -Infinity;
      for (let k = 0; k < block.face.length; k++) {
        const a = index.get(block.face[k]!)!,
          b = index.get(block.face[(k + 1) % block.face.length]!)!;
        const e = byKey.get(key(a, b));
        if (!e || graph.lines[e.line]!.fixed || gone.has(e)) continue;
        const v = score(e);
        if (v > best) [worst, best] = [e, v];
      }
      // A grazing street elsewhere, not one of the face's own: none of them goes.
      if (worst && (!grazed || best > -GRAZE_M)) gone.add(worst);
    }
    if (!gone.size) return;
    graph.edges = graph.edges.filter((e) => !gone.has(e));
    pruneDangling(graph);
  }
}

/** The clean-up every overlay takes: short edges collapsed, crossings and dead ends removed,
 * poor faces merged, kinks straightened. */
export function cleanGraph(graph: Graph, minEdgeM: number, small: (block: Block) => boolean) {
  collapseShort(graph, minEdgeM);
  for (const [e] of crossings(graph)) graph.edges = graph.edges.filter((x) => x !== e);
  pruneDangling(graph);
  removeSlivers(graph);
  mergeSmallFaces(graph, small);
  straighten(graph);
}

/** Streets side by side for less than this make no strip. */
const MIN_STRIP_M = 10;
/** The sine of the narrowest angle two streets may meet at (20°). */
const MIN_SINE = 0.34;

/**
 * Two streets leaving a node at a sliver angle leave a spike of a block no lot line fits: the one
 * not fixed goes (the shorter, if neither is).
 */
export function removeSlivers(graph: Graph) {
  for (let guard = 0; guard < 1000; guard++) {
    const at = incidence(graph);
    let gone: Edge | null = null;
    search: for (const [node, list] of at) {
      const o = graph.points[node]!;
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const e = list[i]!,
            f = list[j]!;
          const u = sub(graph.points[e.a === node ? e.b : e.a]!, o),
            v = sub(graph.points[f.a === node ? f.b : f.a]!, o);
          const lu = Math.sqrt(dot(u, u)),
            lv = Math.sqrt(dot(v, v));
          if (dot(u, v) <= 0 || Math.abs(cross(u, v)) >= MIN_SINE * lu * lv) continue;
          const fe = graph.lines[e.line]!.fixed,
            ff = graph.lines[f.line]!.fixed;
          if (fe && ff) continue;
          gone = fe ? f : ff ? e : lu < lv ? e : f;
          break search;
        }
    }
    // A street running alongside another, nearer than their clearances: a strip no lot fits.
    if (!gone)
      search2: for (const e of graph.edges) {
        if (graph.lines[e.line]!.fixed) continue;
        const pa = graph.points[e.a]!,
          pb = graph.points[e.b]!;
        const u = sub(pb, pa),
          lu = Math.sqrt(dot(u, u));
        for (const f of graph.edges) {
          if (f.line === e.line || f.a === e.a || f.a === e.b || f.b === e.a || f.b === e.b)
            continue;
          const qa = graph.points[f.a]!,
            qb = graph.points[f.b]!;
          const v = sub(qb, qa),
            lv = Math.sqrt(dot(v, v));
          if (Math.abs(cross(u, v)) >= MIN_SINE * lu * lv) continue;
          const gap =
            ROLES[graph.lines[e.line]!.role].clearance + ROLES[graph.lines[f.line]!.role].clearance;
          if (segmentDistance(pa, pb, qa, qb) >= gap) continue;
          // Side by side for a stretch, not end to end.
          const s0 = dot(sub(qa, pa), u) / lu,
            s1 = dot(sub(qb, pa), u) / lu;
          if (Math.min(lu, Math.max(s0, s1)) - Math.max(0, Math.min(s0, s1)) < MIN_STRIP_M)
            continue;
          gone = graph.lines[f.line]!.fixed || lu < lv ? e : f;
          break search2;
        }
      }
    if (!gone) return;
    graph.edges = graph.edges.filter((x) => x !== gone);
    pruneDangling(graph);
  }
}
