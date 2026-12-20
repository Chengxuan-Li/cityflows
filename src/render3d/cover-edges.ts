import { BufferGeometry, Float32BufferAttribute } from 'three';
import { BoxGrid, insideRing } from '../geo/box-grid';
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
export type EdgeSide = CoverCategory | 'water' | 'open' | 'track';

/** A band: its width, m, and kind (0 none, 1 soft, 3 mown). */
export interface EdgeBand {
  readonly widthM: number;
  readonly kind: 0 | 1 | 3;
}
const NO_BAND: EdgeBand = { widthM: 0, kind: 0 },
  MOWN: EdgeBand = { widthM: 0.8, kind: 3 },
  WOODLAND: EdgeBand = { widthM: 3, kind: 1 },
  RURAL: EdgeBand = { widthM: 4, kind: 1 },
  TRACK: EdgeBand = { widthM: 0.6, kind: 1 };
const crisp = (s: EdgeSide) => s === 'built' || s === 'bare' || s === 'water';

/** The band for an area of `upper` against `lower` (shared, not copied). */
export function edgeBand(upper: EdgeSide, lower: EdgeSide): EdgeBand {
  if (crisp(upper) || crisp(lower) || upper === 'open') return NO_BAND;
  if (upper === 'track' || lower === 'track') return TRACK;
  if (upper === 'managed' || lower === 'managed') return MOWN;
  if (upper === 'woodland' || lower === 'woodland') return WOODLAND;
  return RURAL;
}

/** A ground area's side for its neighbours' edges. Areas of no land cover kind (residential and
 * other built land use, parking) are crisp. */
export function edgeSide(feature: ContextFeature): EdgeSide {
  if (feature.class === 'water' || feature.class === 'waterway') return 'water';
  if (feature.kind !== 'area') return 'built';
  // An allotment site's dirt tracks (src/render/allotments.ts) fade into their grass verges over
  // half a metre; its plots' lawns meet the verges as lawns do; its beds and terraces are crisp.
  if (feature.sub === 'allotments:path') return 'track';
  if (feature.sub === 'allotments:plot') return 'managed';
  if (feature.sub?.startsWith('allotments:')) return 'built';
  return landCoverOf(feature)?.type.category ?? 'built';
}

const soft = (s: EdgeSide) => s === 'rural' || s === 'woodland' || s === 'managed' || s === 'track';

/** Edges longer than this are probed and banded in pieces, m: a field's long side may meet two. */
const PIECE_M = 25;
/** How near another area's outline must pass an edge's middle to be its neighbour, m. OSM's
 * neighbours mostly share their nodes; this also takes those drawn a little apart. */
const NEAR_M = 1.5;

/** A growable scratch array, kept between calls: the bands allocate only what they return. */
class Scratch<T extends Float64Array | Float32Array | Uint8Array> {
  constructor(
    public array: T,
    private readonly make: (n: number) => T,
  ) {}
  /** At least `n` long, the first `keep` values kept. */
  ensure(n: number, keep = 0): T {
    if (this.array.length < n) {
      const grown = this.make(Math.max(n, this.array.length * 2));
      grown.set(this.array.subarray(0, keep));
      this.array = grown;
    }
    return this.array;
  }
}

/** The bands for `features` (the ground's areas, in draw order): `bandsOf(feature)` gives the
 * feature's band geometry at height 0 (position, normal and `coverEdge`), or nothing. Neighbours
 * are found once for all through grids of every area's outline and bounds, in typed arrays;
 * finding them and making the bands allocates nothing but the bands (TASK-523). */
export function coverEdges(features: readonly ContextFeature[]) {
  const steps = coverEdgesSteps(features);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** `coverEdges`, yielding between its indexes (steps.ts). */
export function* coverEdgesSteps(features: readonly ContextFeature[]) {
  const areas = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'area' }> =>
      f.kind === 'area' && f.class !== 'building',
  );
  const sides = areas.map(edgeSide);
  const stats = { probes: 0 };
  if (!sides.some(soft)) {
    const none: (feature: ContextFeature) => BufferGeometry | undefined = () => undefined;
    return { bandsOf: none, stats };
  }
  // The work is in plain functions: a generator's own numbers are boxed.
  const { seg, owner, segBoxes } = outlines(areas);
  yield 'cover edges: outlines';
  const segments = new BoxGrid(segBoxes, 8);
  yield 'cover edges: outline grid';
  const bounds = areaBounds(areas);
  const boxes = new BoxGrid(bounds, 64);
  yield 'cover edges: area grid';
  return bandMaker(areas, sides, seg, owner, segments, bounds, boxes, stats);
}

type GroundArea = Extract<ContextFeature, { kind: 'area' }>;

/** Every outline's segments: endpoints, owner, and box. */
function outlines(areas: readonly GroundArea[]) {
  let count = 0;
  for (const f of areas) for (const ring of f.rings) count += ring.length;
  const seg = new Float64Array(count * 4),
    owner = new Int32Array(count);
  let n = 0;
  for (let i = 0; i < areas.length; i++)
    for (const ring of areas[i]!.rings)
      for (let k = 0; k + 1 < ring.length; k++) {
        const a = ring[k]!,
          b = ring[k + 1]!,
          o = n * 4;
        seg[o] = a.x;
        seg[o + 1] = a.y;
        seg[o + 2] = b.x;
        seg[o + 3] = b.y;
        owner[n++] = i;
      }
  const segBoxes = new Float64Array(n * 4);
  for (let k = 0; k < n * 4; k += 4) {
    segBoxes[k] = Math.min(seg[k]!, seg[k + 2]!);
    segBoxes[k + 1] = Math.min(seg[k + 1]!, seg[k + 3]!);
    segBoxes[k + 2] = Math.max(seg[k]!, seg[k + 2]!);
    segBoxes[k + 3] = Math.max(seg[k + 1]!, seg[k + 3]!);
  }
  return { seg: seg.subarray(0, n * 4), owner: owner.subarray(0, n), segBoxes };
}

/** Each area's bounds, for the area that holds one whose edges meet no other. */
function areaBounds(areas: readonly GroundArea[]) {
  const bounds = new Float64Array(areas.length * 4);
  for (let i = 0; i < areas.length; i++) {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of areas[i]!.rings[0]!) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    bounds[i * 4] = x0;
    bounds[i * 4 + 1] = y0;
    bounds[i * 4 + 2] = x1;
    bounds[i * 4 + 3] = y1;
  }
  return bounds;
}

/** `bandsOf` over the indexes. */
function bandMaker(
  areas: readonly GroundArea[],
  sides: readonly EdgeSide[],
  seg: Float64Array,
  owner: Int32Array,
  segments: BoxGrid,
  bounds: Float64Array,
  boxes: BoxGrid,
  stats: { probes: number },
) {
  const index = new Map<ContextFeature, number>();
  areas.forEach((f, i) => index.set(f, i));

  // The queries' state, in typed arrays (a closure's numbers would be boxed): the point and the
  // best size so far; the asking area and the best found. One visitor each, made once.
  const q = new Float64Array(3),
    who = new Int32Array(2);
  const holding = (j: number) => {
    if (j === who[0]) return;
    const o = j * 4;
    const s = (bounds[o + 2]! - bounds[o]!) * (bounds[o + 3]! - bounds[o + 1]!);
    const rings = areas[j]!.rings;
    if (s >= q[2]! || !insideRing(q[0]!, q[1]!, rings[0]!)) return;
    for (let h = 1; h < rings.length; h++) if (insideRing(q[0]!, q[1]!, rings[h]!)) return;
    who[1] = j;
    q[2] = s;
  };
  const nearest = (k: number) => {
    if (owner[k] === who[0]) return;
    const o = k * 4;
    const px = q[0]!,
      py = q[1]!;
    const ax = seg[o]!,
      ay = seg[o + 1]!,
      dx = seg[o + 2]! - ax,
      dy = seg[o + 3]! - ay;
    const t = Math.max(
      0,
      Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)),
    );
    const ex = ax + t * dx - px,
      ey = ay + t * dy - py;
    const d = ex * ex + ey * ey;
    // Two outlines as near (a shared outline drawn twice): the upper area, the one that shows.
    if (d < q[2]! || (d === q[2]! && owner[k]! > who[1]!)) {
      q[2] = d;
      who[1] = owner[k]!;
    }
  };

  /** The side of the smallest other area holding area `i` (a point just inside its first edge, so
   * not on an outline it shares); open if none. */
  const around = (i: number): EdgeSide => {
    const ring = areas[i]!.rings[0]!;
    let twice = 0;
    for (let k = 1; k < ring.length; k++)
      twice += ring[k - 1]!.x * ring[k]!.y - ring[k]!.x * ring[k - 1]!.y;
    const a = ring[0]!,
      b = ring[1] ?? a;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const inward = (twice > 0 ? 0.25 : -0.25) / (Math.sqrt(dx * dx + dy * dy) || 1);
    const px = (a.x + b.x) / 2 - dy * inward,
      py = (a.y + b.y) / 2 + dx * inward;
    who[0] = i;
    who[1] = -1;
    q[0] = px;
    q[1] = py;
    q[2] = Infinity;
    boxes.forEach(px, py, px, py, holding);
    return who[1]! < 0 ? 'open' : sides[who[1]!]!;
  };

  /** The side of the nearest other outline within `NEAR_M` of (x, y), or undefined. */
  const near = (i: number, x: number, y: number): EdgeSide | undefined => {
    stats.probes++;
    who[0] = i;
    who[1] = -1;
    q[0] = x;
    q[1] = y;
    q[2] = NEAR_M * NEAR_M;
    segments.forEach(x - NEAR_M, y - NEAR_M, x + NEAR_M, y + NEAR_M, nearest);
    return who[1]! < 0 ? undefined : sides[who[1]!];
  };

  // Scratch, grown as needed: a ring's points and cuts, its edges' bands, normals and offsets,
  // and the band's vertices (x, y, z, coverEdge).
  const points = new Scratch(new Float64Array(256), (m) => new Float64Array(m)),
    split = new Scratch(new Uint8Array(128), (m) => new Uint8Array(m)),
    widths = new Scratch(new Float32Array(128), (m) => new Float32Array(m)),
    kinds = new Scratch(new Uint8Array(128), (m) => new Uint8Array(m)),
    normals = new Scratch(new Float32Array(256), (m) => new Float32Array(m)),
    offsets = new Scratch(new Float32Array(256), (m) => new Float32Array(m)),
    out = new Scratch(new Float32Array(1024), (m) => new Float32Array(m));
  let vertices = 0;
  const vertex = (x: number, y: number, edge: number) => {
    const o = out.ensure((vertices + 1) * 4, vertices * 4);
    o[vertices * 4] = x;
    o[vertices * 4 + 1] = 0;
    o[vertices * 4 + 2] = y;
    o[vertices * 4 + 3] = edge;
    vertices++;
  };
  /** A triangle, wound to face up (+y in 3D, where a point (x, y) is at (x, 0, y)). */
  const triangle = (
    x0: number,
    y0: number,
    e0: number,
    x1: number,
    y1: number,
    e1: number,
    x2: number,
    y2: number,
    e2: number,
  ) => {
    vertex(x0, y0, e0);
    if ((y1 - y0) * (x2 - x0) - (x1 - x0) * (y2 - y0) >= 0) {
      vertex(x1, y1, e1);
      vertex(x2, y2, e2);
    } else {
      vertex(x2, y2, e2);
      vertex(x1, y1, e1);
    }
  };

  const bandsOf = (feature: ContextFeature): BufferGeometry | undefined => {
    const i = index.get(feature);
    if (i === undefined || !soft(sides[i]!)) return;
    const upper = sides[i]!;
    let outside: EdgeSide | undefined;
    vertices = 0;
    const rings = areas[i]!.rings;
    for (let r = 0; r < rings.length; r++) {
      const m = pieces(rings[r]!, points, split);
      if (m < 3) continue;
      const pt = points.array,
        cut = split.array;
      // Outward: away from the area, so into a hole.
      let twice = 0;
      for (let k = 0; k < m; k++) {
        const j = (k + 1) % m;
        twice += pt[2 * k]! * pt[2 * j + 1]! - pt[2 * j]! * pt[2 * k + 1]!;
      }
      const outward = (twice > 0 ? 1 : -1) * (r === 0 ? 1 : -1);
      // Each edge's band and outward normal.
      const w = widths.ensure(m),
        kind = kinds.ensure(m),
        normal = normals.ensure(m * 2),
        offset = offsets.ensure(m * 2);
      for (let k = 0; k < m; k++) {
        const j = (k + 1) % m;
        const ax = pt[2 * k]!,
          ay = pt[2 * k + 1]!,
          dx = pt[2 * j]! - ax,
          dy = pt[2 * j + 1]! - ay;
        const length = Math.sqrt(dx * dx + dy * dy) || 1;
        normal[2 * k] = (outward * dy) / length;
        normal[2 * k + 1] = (-outward * dx) / length;
        const band = edgeBand(upper, near(i, ax + dx / 2, ay + dy / 2) ?? (outside ??= around(i)));
        w[k] = band.widthM;
        kind[k] = band.kind;
      }
      // Each point's offset: the mitre of its edges' normals, at the narrower band's width (so a
      // band tapers out where its neighbour turns crisp), at most twice the width at a sharp turn.
      for (let k = 0; k < m; k++) {
        offset[2 * k] = offset[2 * k + 1] = 0;
        const p = (k + m - 1) % m;
        const width = Math.min(w[p]!, w[k]!);
        if (!width) continue;
        let nx = normal[2 * p]! + normal[2 * k]!,
          ny = normal[2 * p + 1]! + normal[2 * k + 1]!;
        const l = Math.sqrt(nx * nx + ny * ny);
        if (l < 1e-6) continue;
        nx /= l;
        ny /= l;
        const scale = width / Math.max(0.5, nx * normal[2 * k]! + ny * normal[2 * k + 1]!);
        offset[2 * k] = nx * scale;
        offset[2 * k + 1] = ny * scale;
      }
      for (let k = 0; k < m; k++) {
        if (!kind[k]) continue;
        // The pieces of one edge with the same band make one quad.
        let end = k + 1;
        while (end < m && cut[end] && kind[end] === kind[k] && w[end] === w[k]) end++;
        const j = end % m,
          from = k;
        k = end - 1;
        const ax = pt[2 * from]!,
          ay = pt[2 * from + 1]!,
          bx = pt[2 * j]!,
          by = pt[2 * j + 1]!;
        const cx = bx + offset[2 * j]!,
          cy = by + offset[2 * j + 1]!,
          ex = ax + offset[2 * from]!,
          ey = ay + offset[2 * from + 1]!;
        if (cx === bx && cy === by && ex === ax && ey === ay) continue;
        const inner = kind[from]!,
          outer = inner + 1;
        triangle(ax, ay, inner, bx, by, inner, cx, cy, outer);
        triangle(ax, ay, inner, cx, cy, outer, ex, ey, outer);
      }
    }
    if (!vertices) return;
    const o = out.array;
    const position = new Float32Array(vertices * 3),
      normal = new Float32Array(vertices * 3),
      edge = new Float32Array(vertices);
    for (let v = 0; v < vertices; v++) {
      position[3 * v] = o[4 * v]!;
      position[3 * v + 1] = o[4 * v + 1]!;
      position[3 * v + 2] = o[4 * v + 2]!;
      normal[3 * v + 1] = 1;
      edge[v] = o[4 * v + 3]!;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3));
    geometry.setAttribute('coverEdge', new Float32BufferAttribute(edge, 1));
    return geometry;
  };
  return { bandsOf, stats };
}

/** A ring's points as x, y pairs into `points`, the closing point dropped and edges over
 * `PIECE_M` cut, with `split` marking the points the cuts added; their number. */
function pieces(
  ring: readonly Vec2[],
  points: Scratch<Float64Array>,
  split: Scratch<Uint8Array>,
): number {
  let m = ring.length;
  if (m > 1 && ring[0]!.x === ring[m - 1]!.x && ring[0]!.y === ring[m - 1]!.y) m--;
  let count = 0;
  for (let k = 0; k < m; k++) {
    const a = ring[k]!,
      b = ring[(k + 1) % m]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const parts = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) / PIECE_M));
    const pt = points.ensure((count + parts) * 2, count * 2),
      cut = split.ensure(count + parts, count);
    for (let s = 0; s < parts; s++) {
      pt[2 * count] = a.x + (dx * s) / parts;
      pt[2 * count + 1] = a.y + (dy * s) / parts;
      cut[count++] = s > 0 ? 1 : 0;
    }
  }
  return count;
}
