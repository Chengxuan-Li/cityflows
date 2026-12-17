import { add, dist, dot, sub, type Point } from './geometry';
import type { Network, NetworkStreet, StreetRole } from './types';

/**
 * TASK-559: streets drawn as point lists, joined to one another, then numbered into a planar
 * `Network`. A street that another meets part-way records the meeting point (`join`); `network()`
 * inserts each such point into its segment in order along it, and streets share a point wherever
 * their coordinates agree to the millimetre. The caller keeps streets from crossing except where
 * they meet.
 */

export interface DraftStreet {
  role: StreetRole;
  line: Point[];
  name: string;
  joins: Point[];
}

export class StreetDrafts {
  readonly drafts: DraftStreet[] = [];

  add(role: StreetRole, line: Point[], name: string): DraftStreet {
    const d: DraftStreet = { role, line, name, joins: [] };
    this.drafts.push(d);
    return d;
  }

  /** Records that another street meets `d` at `p`, a point on it. */
  join(d: DraftStreet, p: Point): void {
    d.joins.push(p);
  }

  lines(): Point[][] {
    return this.drafts.map((d) => d.line);
  }

  network(): Network {
    const points: Point[] = [];
    const index = new Map<string, number>();
    const at = (q: Point) => {
      const key = `${Math.round(q.x * 1000)},${Math.round(q.y * 1000)}`;
      let i = index.get(key);
      if (i === undefined) {
        i = points.push(q) - 1;
        index.set(key, i);
      }
      return i;
    };
    const streets: NetworkStreet[] = this.drafts.map((d) => {
      const placed = d.line.map((p, k) => ({ p, a: arcAt(d.line, k, 0) }));
      for (const q of d.joins) {
        const { a, e } = project(d.line, q);
        if (e > 0.5) throw new Error(`A join ${e.toFixed(2)} m off its street`);
        placed.push({ p: q, a });
      }
      placed.sort((x, y) => x.a - y.a);
      const nodes: number[] = [];
      for (const { p } of placed) {
        const i = at(p);
        if (nodes.at(-1) !== i && !(nodes.length && dist(points[nodes.at(-1)!]!, p) < 0.01))
          nodes.push(i);
      }
      return { role: d.role, nodes, name: d.name };
    });
    return { points, streets };
  }
}

/** The arc length at vertex `k` of a polyline, plus `t` metres. */
function arcAt(line: Point[], k: number, t: number): number {
  let total = 0;
  for (let j = 1; j <= k; j++) total += dist(line[j - 1]!, line[j]!);
  return total + t;
}

/** Where `q` lies along a polyline: its arc length and its distance off it. */
export function project(line: Point[], q: Point): { a: number; e: number; seg: number } {
  let best = { a: 0, e: Infinity, seg: 0 };
  let start = 0;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1]!,
      d = sub(line[k]!, a);
    const l2 = dot(d, d);
    const l = Math.sqrt(l2);
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(q, a), d) / l2));
    const e = dist(q, add(a, d, t));
    if (e < best.e - 1e-9) best = { a: start + t * l, e, seg: k - 1 };
    start += l;
  }
  return best;
}

/** The point at arc length `a` along a polyline, and its unit direction there. */
export function pointAlong(line: Point[], a: number): { p: Point; u: Point; seg: number } {
  let rest = Math.max(0, a);
  for (let k = 1; k < line.length; k++) {
    const l = dist(line[k - 1]!, line[k]!);
    if (rest <= l || k === line.length - 1) {
      const d = sub(line[k]!, line[k - 1]!);
      const u = { x: d.x / l, y: d.y / l };
      return { p: add(line[k - 1]!, u, Math.min(rest, l)), u, seg: k - 1 };
    }
    rest -= l;
  }
  throw new Error('A polyline of one point');
}

/** A cubic Bézier sampled about every `step` metres, ends included. */
export function bezier(p0: Point, p1: Point, p2: Point, p3: Point, step: number): Point[] {
  const rough = dist(p0, p1) + dist(p1, p2) + dist(p2, p3);
  const n = Math.max(2, Math.ceil(rough / step));
  return Array.from({ length: n + 1 }, (_, k) => {
    const t = k / n,
      s = 1 - t;
    return {
      x: s * s * s * p0.x + 3 * s * s * t * p1.x + 3 * s * t * t * p2.x + t * t * t * p3.x,
      y: s * s * s * p0.y + 3 * s * s * t * p1.y + 3 * s * t * t * p2.y + t * t * t * p3.y,
    };
  });
}
