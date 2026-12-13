import Flatbush from 'flatbush';
import { BufferGeometry, Float32BufferAttribute } from 'three';
import { pointInPolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import { landCoverOf, type CoverCategory } from '../render/land-cover';

// The edges between land cover areas (docs/findings/2026-12-12-land-cover/README.md). A field
// meets a meadow over a few metres, ragged; woodland meets them softly too; a lawn's edge is mown,
// fairly crisp; anything meets paving, buildings' ground, bare ground or water crisply. The upper
// area (the later in `contextDrawOrder`) draws a band outward over its neighbour along each edge,
// in its own colour and pattern, whose `coverEdge` runs across it: the ground's shader fades it
// (`cfCoverFade`, land-cover.ts) with a noise that gives way where it would be finer than a pixel.
// 0 is no band (the areas themselves, and a mesh without the attribute); 1 to 2 a soft band, inner
// to outer; 3 to 4 a mown edge.

/** What an edge meets: a category, open water, or the place's own ground between areas. */
export type EdgeSide = CoverCategory | 'water' | 'open';

/** The band's width, m, and kind (1 soft, 3 mown), for an area of `upper` against `lower`. */
export function edgeBand(upper: EdgeSide, lower: EdgeSide): { widthM: number; kind: 0 | 1 | 3 } {
  const none = { widthM: 0, kind: 0 as const };
  const crisp = (s: EdgeSide) => s === 'built' || s === 'bare' || s === 'water';
  if (crisp(upper) || crisp(lower) || upper === 'open') return none;
  if (upper === 'managed' || lower === 'managed') return { widthM: 0.8, kind: 3 };
  if (upper === 'woodland' || lower === 'woodland') return { widthM: 3, kind: 1 };
  return { widthM: 4, kind: 1 };
}

/** A ground area's side for its neighbours' edges. Areas of no land cover kind (residential and
 * other built land use, parking) are crisp. */
export function edgeSide(feature: ContextFeature): EdgeSide {
  if (feature.class === 'water' || feature.class === 'waterway') return 'water';
  if (feature.kind !== 'area') return 'built';
  return landCoverOf(feature)?.type.category ?? 'built';
}

/** Edges longer than this are probed and banded in pieces, m: a field's long side may meet two. */
const PIECE_M = 25;
/** How near another area's outline must pass an edge's middle to be its neighbour, m. OSM's
 * neighbours mostly share their nodes; this also takes those drawn a little apart. */
const NEAR_M = 1.5;

/** The bands for `features` (the ground's areas, in draw order): `bandsOf(feature)` gives the
 * feature's band geometry at height 0 (position, normal and `coverEdge`), or nothing. Neighbours
 * are found once for all through an index of every area's outline, in typed arrays. */
export function coverEdges(features: readonly ContextFeature[]) {
  const areas = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'area' }> =>
      f.kind === 'area' && f.class !== 'building',
  );
  const sides = areas.map(edgeSide);
  const soft = (s: EdgeSide) => s === 'rural' || s === 'woodland' || s === 'managed';
  if (!areas.some((_, i) => soft(sides[i]!)))
    return { bandsOf: () => undefined, stats: { probes: 0 } };
  // Every outline's segments: endpoints and owner.
  let count = 0;
  for (const f of areas) for (const ring of f.rings) count += ring.length;
  const seg = new Float64Array(count * 4),
    owner = new Int32Array(count);
  let n = 0;
  areas.forEach((f, i) => {
    for (const ring of f.rings)
      for (let k = 0; k + 1 < ring.length; k++) {
        const a = ring[k]!,
          b = ring[k + 1]!;
        seg.set([a.x, a.y, b.x, b.y], n * 4);
        owner[n++] = i;
      }
  });
  const segments = new Flatbush(Math.max(1, n), 16, Float32Array);
  for (let k = 0; k < n; k++) {
    const o = k * 4;
    segments.add(
      Math.min(seg[o]!, seg[o + 2]!),
      Math.min(seg[o + 1]!, seg[o + 3]!),
      Math.max(seg[o]!, seg[o + 2]!),
      Math.max(seg[o + 1]!, seg[o + 3]!),
    );
  }
  if (!n) segments.add(0, 0, 0, 0);
  segments.finish();
  // Each area's bounds, for the area that holds one whose edges meet no other.
  const bounds = new Float64Array(areas.length * 4);
  const boxes = new Flatbush(Math.max(1, areas.length), 16, Float32Array);
  areas.forEach((f, i) => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of f.rings[0]!) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    bounds.set([x0, y0, x1, y1], i * 4);
    boxes.add(x0, y0, x1, y1);
  });
  boxes.finish();
  const index = new Map<ContextFeature, number>(areas.map((f, i) => [f, i]));
  const stats = { probes: 0 };

  /** The side of the smallest other area holding area `i` (a point just inside its first edge, so
   * not on an outline it shares); open if none. */
  const around = (i: number): EdgeSide => {
    const ring = areas[i]!.rings[0]!;
    let twice = 0;
    for (let k = 1; k < ring.length; k++)
      twice += ring[k - 1]!.x * ring[k]!.y - ring[k]!.x * ring[k - 1]!.y;
    const a = ring[0]!,
      b = ring[1] ?? a;
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1,
      inward = (twice > 0 ? 0.25 : -0.25) / length;
    const p = {
      x: (a.x + b.x) / 2 - (b.y - a.y) * inward,
      y: (a.y + b.y) / 2 + (b.x - a.x) * inward,
    };
    let best = -1,
      size = Infinity;
    for (const j of boxes.search(p.x, p.y, p.x, p.y)) {
      if (j === i) continue;
      const o = j * 4;
      const s = (bounds[o + 2]! - bounds[o]!) * (bounds[o + 3]! - bounds[o + 1]!);
      if (s >= size || !pointInPolygon(p, areas[j]!.rings[0]!, -1)) continue;
      if (areas[j]!.rings.slice(1).some((hole) => pointInPolygon(p, hole, -1))) continue;
      best = j;
      size = s;
    }
    return best < 0 ? 'open' : sides[best]!;
  };

  /** The side of the nearest other outline within `NEAR_M` of (x, y), or undefined. */
  const near = (i: number, x: number, y: number): EdgeSide | undefined => {
    stats.probes++;
    let best = -1,
      distance = NEAR_M * NEAR_M;
    for (const k of segments.search(x - NEAR_M, y - NEAR_M, x + NEAR_M, y + NEAR_M)) {
      if (owner[k] === i) continue;
      const o = k * 4;
      const ax = seg[o]!,
        ay = seg[o + 1]!,
        dx = seg[o + 2]! - ax,
        dy = seg[o + 3]! - ay;
      const t = Math.max(
        0,
        Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)),
      );
      const d = (ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2;
      if (d < distance) {
        distance = d;
        best = owner[k]!;
      }
    }
    return best < 0 ? undefined : sides[best];
  };

  const bandsOf = (feature: ContextFeature): BufferGeometry | undefined => {
    const i = index.get(feature);
    if (i === undefined || !soft(sides[i]!)) return;
    const upper = sides[i]!;
    let outside: EdgeSide | undefined;
    const positions: number[] = [],
      edges: number[] = [];
    areas[i]!.rings.forEach((ring, r) => {
      const { points, split } = pieces(ring);
      const m = points.length / 2;
      if (m < 3) return;
      // Outward: away from the area, so into a hole.
      let twice = 0;
      for (let k = 0; k < m; k++) {
        const j = (k + 1) % m;
        twice += points[2 * k]! * points[2 * j + 1]! - points[2 * j]! * points[2 * k + 1]!;
      }
      const out = (twice > 0 ? 1 : -1) * (r === 0 ? 1 : -1);
      // Each edge's band and outward normal.
      const widths = new Float32Array(m),
        kinds = new Uint8Array(m),
        normals = new Float32Array(m * 2);
      for (let k = 0; k < m; k++) {
        const j = (k + 1) % m;
        const ax = points[2 * k]!,
          ay = points[2 * k + 1]!,
          dx = points[2 * j]! - ax,
          dy = points[2 * j + 1]! - ay;
        const length = Math.hypot(dx, dy) || 1;
        normals[2 * k] = (out * dy) / length;
        normals[2 * k + 1] = (-out * dx) / length;
        const side = near(i, ax + dx / 2, ay + dy / 2) ?? (outside ??= around(i));
        const band = edgeBand(upper, side);
        widths[k] = band.widthM;
        kinds[k] = band.kind;
      }
      // Each point's offset: the mitre of its edges' normals, at the narrower band's width (so a
      // band tapers out where its neighbour turns crisp), at most twice the width at a sharp turn.
      const offsets = new Float32Array(m * 2);
      for (let k = 0; k < m; k++) {
        const p = (k + m - 1) % m;
        const w = Math.min(widths[p]!, widths[k]!);
        if (!w) continue;
        let nx = normals[2 * p]! + normals[2 * k]!,
          ny = normals[2 * p + 1]! + normals[2 * k + 1]!;
        const l = Math.hypot(nx, ny);
        if (l < 1e-6) continue;
        nx /= l;
        ny /= l;
        const scale = w / Math.max(0.5, nx * normals[2 * k]! + ny * normals[2 * k + 1]!);
        offsets[2 * k] = nx * scale;
        offsets[2 * k + 1] = ny * scale;
      }
      for (let k = 0; k < m; k++) {
        if (!kinds[k]) continue;
        // The pieces of one edge with the same band make one quad.
        let end = k + 1;
        while (end < m && split[end] && kinds[end] === kinds[k] && widths[end] === widths[k]) end++;
        const j = end % m,
          from = k;
        k = end - 1;
        const ax = points[2 * from]!,
          ay = points[2 * from + 1]!,
          bx = points[2 * j]!,
          by = points[2 * j + 1]!;
        const cx = bx + offsets[2 * j]!,
          cy = by + offsets[2 * j + 1]!,
          ex = ax + offsets[2 * from]!,
          ey = ay + offsets[2 * from + 1]!;
        if (cx === bx && cy === by && ex === ax && ey === ay) continue;
        const inner = kinds[from]!,
          outer = inner + 1;
        // Two triangles, facing up (+y in 3D, where a point (x, y) is at (x, 0, y)).
        const quad: [number, number, number][] = [
          [ax, ay, inner],
          [bx, by, inner],
          [cx, cy, outer],
          [ax, ay, inner],
          [cx, cy, outer],
          [ex, ey, outer],
        ];
        for (let t = 0; t < 6; t += 3) {
          const [p0, p1, p2] = [quad[t]!, quad[t + 1]!, quad[t + 2]!];
          const up = (p1[1] - p0[1]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[1] - p0[1]);
          for (const q of up >= 0 ? [p0, p1, p2] : [p0, p2, p1]) {
            positions.push(q[0], 0, q[1]);
            edges.push(q[2]);
          }
        }
      }
    });
    if (!positions.length) return;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(positions), 3));
    const normal = new Float32Array(positions.length);
    for (let k = 1; k < normal.length; k += 3) normal[k] = 1;
    geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3));
    geometry.setAttribute('coverEdge', new Float32BufferAttribute(new Float32Array(edges), 1));
    return geometry;
  };
  return { bandsOf, stats };
}

/** A ring's points as x, y pairs, the closing point dropped and edges over `PIECE_M` cut; `split`
 * marks the points the cuts added. */
function pieces(ring: readonly Vec2[]) {
  const result: number[] = [],
    added: number[] = [];
  let m = ring.length;
  if (m > 1 && ring[0]!.x === ring[m - 1]!.x && ring[0]!.y === ring[m - 1]!.y) m--;
  for (let k = 0; k < m; k++) {
    const a = ring[k]!,
      b = ring[(k + 1) % m]!;
    const parts = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / PIECE_M));
    for (let s = 0; s < parts; s++) {
      result.push(a.x + ((b.x - a.x) * s) / parts, a.y + ((b.y - a.y) * s) / parts);
      added.push(s > 0 ? 1 : 0);
    }
  }
  return { points: result, split: Uint8Array.from(added) };
}
