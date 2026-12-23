import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { createMinCut, nearestPoint } from '../../src/network/cells';

// The partition's pieces made fast for large regions (docs/decisions/2026-12-20-large-regions-plan.md,
// "A2 results"): they give what the plain versions they replaced gave.

/** A seeded generator (mulberry32). */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('nearestPoint', () => {
  /** The scan it replaced: every candidate in order, the first of the nearest. */
  const scan = (candidates: number[], points: Vec2[], x: number, y: number) => {
    let best = Infinity;
    let found = -1;
    for (const p of candidates) {
      const d = Math.hypot(points[p]!.x - x, points[p]!.y - y);
      if (d < best) {
        best = d;
        found = p;
      }
    }
    return found;
  };

  it('finds what a scan of every candidate finds, ties to the first', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const next = random(seed);
      const n = 1 + Math.floor(next() * 400);
      // Clustered, on a coarse lattice (many ties and points in one place), and a few far away.
      const points: Vec2[] = Array.from({ length: n }, (_, i) =>
        i % 50 === 49
          ? { x: 1e5 * next(), y: -1e5 * next() }
          : { x: Math.round(next() * 20) * 10, y: Math.round(next() * 20) * 10 },
      );
      const candidates = points.map((_, i) => i).filter(() => next() < 0.6);
      const nearest = nearestPoint(candidates, points);
      for (let q = 0; q < 200; q++) {
        const x = q % 4 === 0 ? Math.round(next() * 20) * 10 : (next() - 0.3) * 3000;
        const y = q % 4 === 0 ? Math.round(next() * 20) * 10 : (next() - 0.3) * 3000;
        expect(nearest(x, y)).toBe(scan(candidates, points, x, y));
      }
    }
  });

  it('gives -1 without candidates, and the one there is in one place', () => {
    expect(nearestPoint([], [{ x: 0, y: 0 }])(5, 5)).toBe(-1);
    const points = [
      { x: 3, y: 4 },
      { x: 3, y: 4 },
    ];
    expect(nearestPoint([0, 1], points)(-100, 7)).toBe(0);
    expect(nearestPoint([1], points)(3, 4)).toBe(1);
  });
});

/** The minimum cut the partition used before (Dinic on the whole set, the sources and the sinks
 * joined to the super source and sink by infinite arcs), as it was. */
function plainMinCut(
  members: Int32Array,
  local: Int32Array,
  adjStart: Int32Array,
  adjTo: Int32Array,
  adjCost: Float64Array,
  role: Uint8Array,
  weight: Float64Array,
  target: number,
): { cut: number; side: Uint8Array } {
  const m = members.length;
  const s = m;
  const t = m + 1;
  const vertices = m + 2;
  const head = new Int32Array(vertices + 1);
  for (let i = 0; i < m; i++) {
    const u = members[i]!;
    for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++)
      if (local[adjTo[e]!]! >= 0) head[i + 1]!++;
    if (role[i]) {
      head[i + 1]!++;
      head[(role[i] === 1 ? s : t) + 1]!++;
    }
  }
  for (let v = 0; v < vertices; v++) head[v + 1]! += head[v]!;
  const arcs = head[vertices]!;
  const to = new Int32Array(arcs);
  const cap = new Float64Array(arcs);
  const rev = new Int32Array(arcs);
  const next = head.slice(0, vertices);
  const add = (a: number, b: number, ab: number, ba: number) => {
    const x = next[a]!++;
    const y = next[b]!++;
    to[x] = b;
    cap[x] = ab;
    rev[x] = y;
    to[y] = a;
    cap[y] = ba;
    rev[y] = x;
  };
  const INF = 1e15;
  for (let i = 0; i < m; i++) {
    const u = members[i]!;
    for (let e = adjStart[u]!; e < adjStart[u + 1]!; e++) {
      const j = local[adjTo[e]!]!;
      if (j > i) add(i, j, adjCost[e]!, adjCost[e]!);
    }
    if (role[i] === 1) add(s, i, INF, 0);
    else if (role[i] === 2) add(i, t, INF, 0);
  }
  const level = new Int32Array(vertices);
  const it = new Int32Array(vertices);
  const queue = new Int32Array(vertices);
  const path = new Int32Array(vertices);
  let flow = 0;
  for (;;) {
    level.fill(-1);
    level[s] = 0;
    let qh = 0;
    let qt = 0;
    queue[qt++] = s;
    while (qh < qt) {
      const v = queue[qh++]!;
      for (let a = head[v]!; a < head[v + 1]!; a++)
        if (cap[a]! > 0 && level[to[a]!]! < 0) {
          level[to[a]!] = level[v]! + 1;
          queue[qt++] = to[a]!;
        }
    }
    if (level[t]! < 0) break;
    it.set(head.subarray(0, vertices));
    let depth = 0;
    let v = s;
    for (;;) {
      if (v === t) {
        let bottleneck = INF;
        for (let d = 0; d < depth; d++) bottleneck = Math.min(bottleneck, cap[path[d]!]!);
        for (let d = 0; d < depth; d++) {
          cap[path[d]!]! -= bottleneck;
          cap[rev[path[d]!]!]! += bottleneck;
        }
        flow += bottleneck;
        depth = 0;
        v = s;
        continue;
      }
      let advanced = false;
      for (; it[v]! < head[v + 1]!; it[v]!++) {
        const a = it[v]!;
        if (cap[a]! > 0 && level[to[a]!] === level[v]! + 1) {
          path[depth++] = a;
          v = to[a]!;
          advanced = true;
          break;
        }
      }
      if (advanced) continue;
      if (v === s) break;
      level[v] = -1;
      v = to[rev[path[--depth]!]!]!;
      it[v]!++;
    }
  }
  const reach = (from: number, forward: boolean) => {
    const seen = new Uint8Array(vertices);
    seen[from] = 1;
    let qh = 0;
    let qt = 0;
    queue[qt++] = from;
    while (qh < qt) {
      const v = queue[qh++]!;
      for (let a = head[v]!; a < head[v + 1]!; a++) {
        const w = to[a]!;
        if (!seen[w] && (forward ? cap[a]! : cap[rev[a]!]!) > 0) {
          seen[w] = 1;
          queue[qt++] = w;
        }
      }
    }
    return seen;
  };
  const fromS = reach(s, true);
  const toT = reach(t, false);
  let near = 0;
  let far = 0;
  for (let i = 0; i < m; i++) {
    if (fromS[i]) near += weight[members[i]!]!;
    if (!toT[i]) far += weight[members[i]!]!;
  }
  const side = new Uint8Array(m);
  const useNear = Math.abs(near - target) <= Math.abs(far - target);
  for (let i = 0; i < m; i++) side[i] = useNear ? (fromS[i] ? 0 : 1) : toT[i] ? 1 : 0;
  return { cut: flow, side };
}

describe('createMinCut', () => {
  /** A random road-like graph: a jittered lattice of `n` units with some edges dropped and a few
   * long ones, whole-number costs from 1 to 12, symmetric adjacency. */
  function graph(n: number, next: () => number) {
    const width = Math.ceil(Math.sqrt(n));
    const pairs = new Map<number, number>();
    const join = (a: number, b: number) => {
      if (a === b || a >= n || b >= n) return;
      const key = Math.min(a, b) * n + Math.max(a, b);
      pairs.set(key, (pairs.get(key) ?? 0) + 1 + Math.floor(next() * 12));
    };
    for (let u = 0; u < n; u++) {
      if (u % width < width - 1 && next() < 0.8) join(u, u + 1);
      if (next() < 0.8) join(u, u + width);
      if (next() < 0.05) join(u, Math.floor(next() * n));
    }
    const adjStart = new Int32Array(n + 1);
    for (const key of pairs.keys()) {
      adjStart[Math.floor(key / n) + 1]!++;
      adjStart[(key % n) + 1]!++;
    }
    for (let u = 0; u < n; u++) adjStart[u + 1]! += adjStart[u]!;
    const adjTo = new Int32Array(adjStart[n]!);
    const adjCost = new Float64Array(adjStart[n]!);
    const fill = adjStart.slice(0, n);
    for (const [key, cost] of pairs) {
      const a = Math.floor(key / n);
      const b = key % n;
      adjTo[fill[a]!] = b;
      adjCost[fill[a]!++] = cost;
      adjTo[fill[b]!] = a;
      adjCost[fill[b]!++] = cost;
    }
    return { adjStart, adjTo, adjCost, width };
  }

  it('gives the value and the side of the plain Dinic on the whole set', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const next = random(seed);
      const n = 2 + Math.floor(next() * (seed % 3 ? 300 : 2500));
      const { adjStart, adjTo, adjCost, width } = graph(n, next);
      const weight = Float64Array.from({ length: n }, () => (next() < 0.1 ? 0 : next() * 3));
      const cut = createMinCut(n, adjStart, adjTo, adjCost);
      const local = new Int32Array(n).fill(-1);
      // Several sets on one cut (its scratch reused), from the whole place to a few units.
      for (let round = 0; round < 4; round++) {
        const keep = round === 0 ? 1 : 0.3 + next() * 0.7;
        const members = Int32Array.from(
          Array.from({ length: n }, (_, u) => u).filter(() => next() < keep),
        );
        const m = members.length;
        if (m < 2) continue;
        members.forEach((u, i) => (local[u] = i));
        // Sources to the west, sinks to the east, by column, and a band between; now and then a
        // source next to a sink.
        const band = 0.1 + next() * 0.5;
        const role = Uint8Array.from(members, (u) => {
          const at = (u % width) / width;
          if (next() < 0.02) return 1 + Math.floor(next() * 2);
          return at < 0.5 - band / 2 ? 1 : at > 0.5 + band / 2 ? 2 : 0;
        });
        role[0] = 1;
        role[m - 1] = 2;
        let total = 0;
        for (const u of members) total += weight[u]!;
        const target = total * next();
        const side = new Uint8Array(m);
        const value = cut(members, local, role, weight, target, side);
        const plain = plainMinCut(members, local, adjStart, adjTo, adjCost, role, weight, target);
        expect(value).toBe(plain.cut);
        expect(side).toEqual(plain.side);
        for (const u of members) local[u] = -1;
      }
    }
  });
});
