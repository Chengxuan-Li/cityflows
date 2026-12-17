import { add, cross, dist, segmentDistance, sub, type Point } from './geometry';
import type { Network, NetworkStreet, StreetRole } from './types';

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
    const short = graph.edges.find(
      (e) =>
        dist(graph.points[e.a]!, graph.points[e.b]!) < minM && !(fixed.has(e.a) && fixed.has(e.b)),
    );
    if (!short) return;
    const [keep, drop] = fixed.has(short.a) ? [short.a, short.b] : [short.b, short.a];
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

/** Dead ends of lines that are not fixed are cut back to a junction. */
export function pruneDangling(graph: Graph, keep: (node: number) => boolean = () => false) {
  for (let guard = 0; guard < 10_000; guard++) {
    const at = incidence(graph);
    const end = graph.edges.find((e) =>
      [e.a, e.b].some((n) => at.get(n)!.length === 1 && !keep(n) && !graph.lines[e.line]!.fixed),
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
