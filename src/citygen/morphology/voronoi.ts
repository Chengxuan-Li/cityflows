import { pseudoAngle } from '../streets';
import { centroid, clipConvex, sub, type Point } from './geometry';

/**
 * TASK-556: Voronoi cells of sites inside a convex boundary, from a Delaunay triangulation
 * (Bowyer–Watson), and Lloyd's relaxation. Exact operations only: circumcentres are quotients.
 */

interface Tri {
  a: number;
  b: number;
  c: number;
  centre: Point;
  r2: number;
}

function circum(p: Point[], a: number, b: number, c: number): Tri {
  const A = p[a]!,
    B = p[b]!,
    C = p[c]!;
  const bx = B.x - A.x,
    by = B.y - A.y,
    cx = C.x - A.x,
    cy = C.y - A.y;
  const d = 2 * (bx * cy - by * cx);
  const b2 = bx * bx + by * by,
    c2 = cx * cx + cy * cy;
  const ux = (cy * b2 - by * c2) / d,
    uy = (bx * c2 - cx * b2) / d;
  return { a, b, c, centre: { x: A.x + ux, y: A.y + uy }, r2: ux * ux + uy * uy };
}

/** Delaunay triangles of the points (indices), by Bowyer–Watson. */
export function delaunay(points: Point[]): Tri[] {
  let span = 1;
  for (const p of points) span = Math.max(span, Math.abs(p.x), Math.abs(p.y));
  const all = [
    ...points,
    { x: -20 * span, y: -20 * span },
    { x: 20 * span, y: -20 * span },
    { x: 0, y: 20 * span },
  ];
  const n = points.length;
  let tris: Tri[] = [circum(all, n, n + 1, n + 2)];
  for (let i = 0; i < n; i++) {
    const p = all[i]!;
    const bad: Tri[] = [],
      good: Tri[] = [];
    for (const t of tris) {
      const dx = p.x - t.centre.x,
        dy = p.y - t.centre.y;
      (dx * dx + dy * dy < t.r2 ? bad : good).push(t);
    }
    const edges = new Map<string, [number, number]>();
    for (const t of bad)
      for (const [u, v] of [
        [t.a, t.b],
        [t.b, t.c],
        [t.c, t.a],
      ] as const) {
        const key = u < v ? `${u},${v}` : `${v},${u}`;
        if (edges.has(key)) edges.delete(key);
        else edges.set(key, [u, v]);
      }
    tris = good;
    for (const [u, v] of edges.values()) tris.push(circum(all, u, v, i));
  }
  return tris.filter((t) => t.a < n && t.b < n && t.c < n);
}

/** Each site's Voronoi cell clipped by the convex `boundary`; `ghosts` sites beyond it bound
 * the cells at its edge. */
export function voronoiCells(sites: Point[], boundary: Point[], ghosts: Point[]): Point[][] {
  const all = [...sites, ...ghosts];
  const tris = delaunay(all);
  const around = sites.map((): Point[] => []);
  for (const t of tris)
    for (const v of [t.a, t.b, t.c]) if (v < sites.length) around[v]!.push(t.centre);
  return around.map((centres, i) => {
    const site = sites[i]!;
    const sorted = [...centres].sort(
      (p, q) => pseudoAngle(sub(p, site)) - pseudoAngle(sub(q, site)),
    );
    return clipConvex(sorted, boundary);
  });
}

/** Lloyd's relaxation: each site moved to its clipped cell's centroid, `rounds` times. */
export function relax(sites: Point[], boundary: Point[], ghosts: Point[], rounds: number): Point[] {
  let current = sites;
  for (let k = 0; k < rounds; k++) {
    const cells = voronoiCells(current, boundary, ghosts);
    current = cells.map((cell, i) => (cell.length >= 3 ? centroid(cell) : current[i]!));
  }
  return current;
}
