import { BufferGeometry, Float32BufferAttribute } from 'three';
import { BoxGrid, insideRing } from '../geo/box-grid';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import { landCoverOf, type CoverCategory } from '../render/land-cover';

// The edges between land cover areas (docs/findings/2026-12-12-land-cover/README.md). Areas of one
// nature blend; areas of different natures meet crisply. An area's nature is what its ground is
// drawn as, not its land use class. Greenery (fields, meadows, wetland, woods, lawns, an
// allotment's dirt tracks): a field meets a meadow over a few metres, ragged; woodland meets them
// softly too; a lawn's edge is mown, fairly crisp, but plain grass meets fields and woods as they
// meet each other. Residential land is drawn as the open ground between areas is (a lawn where it
// is not built up), and takes greenery's bands as that ground does. Bare ground (rock, scree,
// sand, mud) runs into bare ground over a few metres. Built land (paving, hard land use: commercial,
// retail, industrial, railway, construction) and water meet everything crisply, their own kind
// too: paving and shores are real lines. The upper area (the later in `contextDrawOrder`)
// draws a band outward over its neighbour along each edge, in its own colour and pattern, whose
// `coverEdge` runs across it: the ground's shader fades it (`cfCoverFade`, land-cover.ts) with a
// noise that gives way where it would be finer than a pixel. 0 is no band (the areas themselves,
// and a mesh without the attribute); 1 to 2 a soft band, inner to outer; 3 to 4 a mown edge.

/** What an edge meets: a category, open water, or the place's own ground between areas. */
export type EdgeSide = CoverCategory | 'water' | 'open' | 'track' | 'grass';

/** A band: its width, m, and kind (0 none, 1 soft, 3 mown). */
export interface EdgeBand {
  readonly widthM: number;
  readonly kind: 0 | 1 | 3;
}
const NO_BAND: EdgeBand = { widthM: 0, kind: 0 },
  MOWN: EdgeBand = { widthM: 0.8, kind: 3 },
  WOODLAND: EdgeBand = { widthM: 6, kind: 1 },
  RURAL: EdgeBand = { widthM: 8, kind: 1 },
  TRACK: EdgeBand = { widthM: 0.6, kind: 1 },
  BARE: EdgeBand = { widthM: 3, kind: 1 };
/** A soft band is at most this share of the width of the area it lies over, and of its own. */
const THIN_SHARE = 0.4;
const greenery = (s: EdgeSide) =>
  s === 'rural' || s === 'woodland' || s === 'managed' || s === 'track' || s === 'grass';
/** Plain grass (a verge, the grass over a tunnel) meets fields and woods as a meadow does, and
 * lawns, parks and the open ground as a lawn does. */
const grassAgainst = (other: EdgeSide): EdgeSide =>
  other === 'rural' || other === 'woodland' ? 'rural' : 'managed';

/** The band for an area of `upper` against `lower` (shared, not copied). The open ground between
 * areas takes a band from greenery, not from bare ground. */
export function edgeBand(upper: EdgeSide, lower: EdgeSide): EdgeBand {
  if (upper === 'grass') upper = grassAgainst(lower);
  if (lower === 'grass') lower = grassAgainst(upper);
  if (upper === 'bare') return lower === 'bare' ? BARE : NO_BAND;
  if (!greenery(upper) || !(greenery(lower) || lower === 'open')) return NO_BAND;
  if (upper === 'track' || lower === 'track') return TRACK;
  if (upper === 'managed' || lower === 'managed') return MOWN;
  if (upper === 'woodland' || lower === 'woodland') return WOODLAND;
  return RURAL;
}

/** A ground area's side for its neighbours' edges, by what its ground is drawn as. Residential
 * land is the open ground's lawn where it is not built up (context.ts `surfaceOf`, style-looks.ts
 * `openGround`); other areas of no land cover kind (hard land use, parking, paths) are paving. */
export function edgeSide(feature: ContextFeature): EdgeSide {
  if (feature.class === 'water' || feature.class === 'waterway') return 'water';
  if (feature.kind !== 'area') return 'built';
  if (feature.class === 'landuse' && feature.sub === 'residential') return 'open';
  // An allotment site's dirt tracks (src/render/allotments.ts) fade into their grass verges over
  // half a metre; its plots' lawns meet the verges as lawns do; its beds and terraces are crisp.
  if (feature.sub === 'allotments:path') return 'track';
  if (feature.sub === 'allotments:plot') return 'managed';
  if (feature.sub?.startsWith('allotments:')) return 'built';
  const cover = landCoverOf(feature);
  if (cover?.key === 'grass') return 'grass';
  return cover?.type.category ?? 'built';
}

const soft = (s: EdgeSide) => greenery(s) || s === 'bare';

/** Edges longer than this are probed and banded in pieces, m: a field's long side may meet two. */
const PIECE_M = 25;
/** How near another area's outline must pass an edge's middle to be its neighbour, m. OSM's
 * neighbours mostly share their nodes; this also takes those drawn a little apart. */
const NEAR_M = 1.5;

/** A growable scratch array, kept between calls: the bands allocate only what they return. */
class Scratch<T extends Float64Array | Float32Array | Uint8Array | Int32Array> {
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

/** A band's quad: inner edge a to b, outer c to e (c across from b), and its kind. */
type Quad = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  ex: number,
  ey: number,
  kind: number,
) => void;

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

  /** How far from (x, y) along (dx, dy) (a unit vector) the nearest outline lies beyond `from`
   * metres, up to `reach`: the room a band has there. */
  const ray = new Float64Array(6);
  const crossing = (k: number) => {
    const o = k * 4;
    const ax = seg[o]!,
      ay = seg[o + 1]!,
      ex = seg[o + 2]! - ax,
      ey = seg[o + 3]! - ay;
    const dx = ray[2]!,
      dy = ray[3]!;
    const det = ex * dy - ey * dx;
    if (Math.abs(det) < 1e-12) return;
    const wx = ax - ray[0]!,
      wy = ay - ray[1]!;
    // The ray's distance to the crossing, and where on the segment it is.
    const t = (ex * wy - ey * wx) / det,
      u = (dx * wy - dy * wx) / det;
    if (u >= 0 && u <= 1 && t > ray[4]! && t < ray[5]!) ray[5] = t;
  };
  const room = (x: number, y: number, dx: number, dy: number, from: number, reach: number) => {
    ray[0] = x;
    ray[1] = y;
    ray[2] = dx;
    ray[3] = dy;
    ray[4] = from;
    ray[5] = reach;
    const ex = x + dx * reach,
      ey = y + dy * reach;
    segments.forEach(Math.min(x, ex), Math.min(y, ey), Math.max(x, ex), Math.max(y, ey), crossing);
    return ray[5]!;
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

  /** The band of `feature` as geometry; or, given `quad`, as its quads, each from its inner edge
   * (a to b, on the area's outline) to its outer (c across from b, e from a). */
  const bandsOf = (feature: ContextFeature, quad?: Quad): BufferGeometry | undefined => {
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
        // A soft band over a thin area, or from one (a strip of meadow), at most `THIN_SHARE` of
        // its width there, in steps of a quarter metre so the pieces of one edge still join.
        if (band.kind === 1 && band.widthM > 1) {
          const mx = ax + dx / 2,
            my = ay + dy / 2,
            nx = normal[2 * k]!,
            ny = normal[2 * k + 1]!,
            reach = band.widthM / THIN_SHARE;
          const thin = Math.min(
            room(mx, my, nx, ny, NEAR_M, reach),
            room(mx, my, -nx, -ny, 0.05, reach),
          );
          if (thin < reach) w[k] = Math.floor(thin * THIN_SHARE * 4) / 4;
          if (!w[k]) kind[k] = 0;
        }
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
        // The pieces of one edge with the same band make one quad; but a piece that tapers (at a
        // point with no offset, where a crisp neighbour begins) stays one of its own, so the band
        // tapers over that piece rather than the whole edge (which, tapered at both ends, had none).
        const taper = (point: number) => offset[2 * point] === 0 && offset[2 * point + 1] === 0;
        let end = k + 1;
        if (!taper(k))
          while (
            end < m &&
            cut[end] &&
            kind[end] === kind[k] &&
            w[end] === w[k] &&
            !((end + 1 === m || !cut[end + 1]) && taper((end + 1) % m))
          )
            end++;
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
        if (quad) {
          quad(ax, ay, bx, by, cx, cy, ex, ey, kind[from]!);
          continue;
        }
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

/** Band pieces a ground triangle takes at most, topmost first: the work a triangle costs. */
const MOST_BANDS = 8;
/** The most points of a ground part `split` takes, and of a part it makes: one cut by the four
 * sides of each band piece it takes. */
export const MOST_GROUND_POINTS = 16;
const MOST_POINTS = MOST_GROUND_POINTS + 4 * MOST_BANDS;

/**
 * The bands on terrain (`buildTerrainGround`), whose ground is one mesh of the terrain's triangles
 * cut by the areas, not areas drawn over each other. `drawn` is that ground's areas and lines in
 * draw order; a band's owner is its area's place there. `gather` the bands meeting a ground
 * triangle's box; then `split` each triangle cut from it for the area drawn at `level` (-1, the
 * open ground) by the bands of the areas drawn after it, topmost first, as the flat ground's order
 * shows them. `piece` gets each part, convex, in the triangle's winding: a part no band covers
 * once (`edge` undefined); a covered part twice, the same points both times, first as the ground
 * (`edge` undefined) and then as the band of area `owner`, with each point's `coverEdge`. Being
 * the same points, the band passes the depth test of the ground under it and blends over it; no
 * two bands overlap. The parts are cut by the band pieces' sides, with no polygon operation.
 */
export function terrainBands(drawn: readonly ContextFeature[]) {
  const { bandsOf } = coverEdges(drawn);
  // Each piece: a convex quad (a, b, c, e), or where its mitre folds it, its two triangles
  // (a, b, c and a, c, e, the fourth point repeating the third); its kind and owner.
  const corners: number[] = [],
    kinds: number[] = [],
    owners: number[] = [];
  let owning = 0;
  const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const add: Quad = (ax, ay, bx, by, cx, cy, ex, ey, kind) => {
    const s0 = cross(ax, ay, bx, by, cx, cy),
      s1 = cross(bx, by, cx, cy, ex, ey),
      s2 = cross(cx, cy, ex, ey, ax, ay),
      s3 = cross(ex, ey, ax, ay, bx, by);
    if ((s0 > 0 && s1 > 0 && s2 > 0 && s3 > 0) || (s0 < 0 && s1 < 0 && s2 < 0 && s3 < 0)) {
      corners.push(ax, ay, bx, by, cx, cy, ex, ey);
      kinds.push(kind);
      owners.push(owning);
      return;
    }
    // Folded: its triangles, the outer points' kind marked by a half (a, b inner, c and e outer).
    if (Math.abs(s0) > 1e-9) {
      corners.push(ax, ay, bx, by, cx, cy, cx, cy);
      kinds.push(-kind);
      owners.push(owning);
    }
    if (Math.abs(cross(ax, ay, cx, cy, ex, ey)) > 1e-9) {
      corners.push(ax, ay, ex, ey, cx, cy, cx, cy);
      kinds.push(-kind - 0.5);
      owners.push(owning);
    }
  };
  drawn.forEach((feature, i) => {
    owning = i;
    bandsOf(feature, add);
  });
  const n = owners.length;
  const q = Float64Array.from(corners),
    kind = Float64Array.from(kinds),
    owner = Int32Array.from(owners);
  const boxes = new Float64Array(n * 4);
  for (let k = 0; k < n; k++) {
    const o = 8 * k;
    boxes[4 * k] = Math.min(q[o]!, q[o + 2]!, q[o + 4]!, q[o + 6]!);
    boxes[4 * k + 1] = Math.min(q[o + 1]!, q[o + 3]!, q[o + 5]!, q[o + 7]!);
    boxes[4 * k + 2] = Math.max(q[o]!, q[o + 2]!, q[o + 4]!, q[o + 6]!);
    boxes[4 * k + 3] = Math.max(q[o + 1]!, q[o + 3]!, q[o + 5]!, q[o + 7]!);
  }
  const grid = new BoxGrid(boxes, 16);

  /** The `coverEdge` at (x, y) in piece `k`: a quad's by its nearness to the inner and outer
   * edges; a triangle's across it (a folded quad's: a, b inner, or a inner, both others outer). */
  const edgeAt = (k: number, x: number, y: number) => {
    const o = 8 * k,
      value = kind[k]!;
    const ax = q[o]!,
      ay = q[o + 1]!,
      bx = q[o + 2]!,
      by = q[o + 3]!,
      cx = q[o + 4]!,
      cy = q[o + 5]!;
    if (value > 0) {
      const ex = q[o + 6]!,
        ey = q[o + 7]!;
      const inner = Math.abs(cross(ax, ay, bx, by, x, y)) / (Math.hypot(bx - ax, by - ay) || 1),
        outer = Math.abs(cross(ex, ey, cx, cy, x, y)) / (Math.hypot(cx - ex, cy - ey) || 1);
      return value + inner / (inner + outer || 1);
    }
    // Barycentric: the weight of a (always inner), b (inner for the first triangle), c (outer).
    const det = cross(ax, ay, bx, by, cx, cy);
    const wb = cross(ax, ay, x, y, cx, cy) / det,
      wc = cross(ax, ay, bx, by, x, y) / det;
    const first = value === Math.round(value);
    const base = first ? -value : -value - 0.5;
    return base + wc + (first ? 0 : wb);
  };

  // The gathered pieces, topmost first.
  const found = new Scratch(new Int32Array(64), (m) => new Int32Array(m));
  let count = 0;
  const collect = (k: number) => {
    found.ensure(count + 1, count)[count++] = k;
  };
  // The parts in the work and the next, as x, y pairs at a stride of `MOST_POINTS`; and scratch.
  const stride = 2 * MOST_POINTS;
  const make = (m: number) => new Float64Array(m);
  let parts = new Scratch(new Float64Array(stride * 8), make),
    next = new Scratch(new Float64Array(stride * 8), make),
    sizes = new Scratch(new Int32Array(8), (m) => new Int32Array(m)),
    nextSizes = new Scratch(new Int32Array(8), (m) => new Int32Array(m));
  let nextCount = 0;
  const inner = new Float64Array(stride),
    rest = new Float64Array(stride),
    out = new Float64Array(stride),
    edge = new Float64Array(MOST_POINTS);

  /** `from`'s `m` points clipped to where `sign` times the cross product with the side from
   * (sx, sy) along (dx, dy) is not negative, into `to`; their number. */
  const clip = (
    from: Float64Array,
    m: number,
    sx: number,
    sy: number,
    dx: number,
    dy: number,
    sign: number,
    to: Float64Array,
  ) => {
    let k = 0;
    for (let i = 0; i < m; i++) {
      const j = i + 1 === m ? 0 : i + 1;
      const px = from[2 * i]!,
        py = from[2 * i + 1]!,
        qx = from[2 * j]!,
        qy = from[2 * j + 1]!;
      const sp = sign * (dx * (py - sy) - dy * (px - sx)),
        sq = sign * (dx * (qy - sy) - dy * (qx - sx));
      if (sp >= 0) {
        to[2 * k] = px;
        to[2 * k + 1] = py;
        k++;
      }
      if (sp >= 0 !== sq >= 0) {
        const f = sp / (sp - sq);
        to[2 * k] = px + f * (qx - px);
        to[2 * k + 1] = py + f * (qy - py);
        k++;
      }
    }
    return k;
  };
  /** Whether `m` points of `p` make a part worth keeping (not a sliver of a point or line). */
  const real = (p: Float64Array, m: number) => {
    if (m < 3) return false;
    let twice = 0;
    for (let i = 0; i < m; i++) {
      const j = i + 1 === m ? 0 : i + 1;
      twice += p[2 * i]! * p[2 * j + 1]! - p[2 * j]! * p[2 * i + 1]!;
    }
    return Math.abs(twice) > 2e-6;
  };
  const keep = (p: Float64Array, m: number) => {
    next
      .ensure(stride * (nextCount + 1), stride * nextCount)
      .set(p.subarray(0, 2 * m), stride * nextCount);
    nextSizes.ensure(nextCount + 1, nextCount)[nextCount++] = m;
  };

  return {
    /** Whether there are bands at all. */
    any: n > 0,
    /** Calls `visit` for each band piece whose box meets the box given (any order): its owner,
     * whether it is soft (a soft band, not a mown edge), its corners (x, y four times: a convex
     * quad a, b inner and c, e outer, or a triangle, the fourth point the third), and its
     * `coverEdge` at a point in it. For a raster of the bands (tiled `ground-raster`). */
    pieces(
      minX: number,
      minY: number,
      maxX: number,
      maxY: number,
      visit: (
        owner: number,
        soft: boolean,
        corners: Float64Array,
        edge: (x: number, y: number) => number,
      ) => void,
    ) {
      if (!n) return;
      grid.forEach(minX, minY, maxX, maxY, (k) =>
        visit(owner[k]!, Math.abs(kind[k]!) < 2.5, q.subarray(8 * k, 8 * k + 8), (x, y) =>
          edgeAt(k, x, y),
        ),
      );
    },
    /** Gathers the bands meeting a box, topmost first; whether there are any. */
    gather(minX: number, minY: number, maxX: number, maxY: number) {
      count = 0;
      if (n) grid.forEach(minX, minY, maxX, maxY, collect);
      found.array.subarray(0, count).sort((a, b) => owner[b]! - owner[a]! || a - b);
      return count > 0;
    },
    /** Splits the convex part of `size` (at most `MOST_GROUND_POINTS`) points in `ground`. */
    split(
      ground: Float64Array,
      size: number,
      level: number,
      piece: (p: Float64Array, m: number, edge: Float64Array | undefined, owner: number) => void,
    ) {
      parts.array.set(ground.subarray(0, 2 * size));
      sizes.array[0] = size;
      let partCount = 1,
        used = 0;
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      for (let v = 0; v < size; v++) {
        x0 = Math.min(x0, ground[2 * v]!);
        y0 = Math.min(y0, ground[2 * v + 1]!);
        x1 = Math.max(x1, ground[2 * v]!);
        y1 = Math.max(y1, ground[2 * v + 1]!);
      }
      const ids = found.array;
      for (let f = 0; f < count && used < MOST_BANDS && partCount; f++) {
        const k = ids[f]!;
        if (owner[k]! <= level) break;
        const b = 4 * k;
        if (boxes[b]! > x1 || boxes[b + 2]! < x0 || boxes[b + 1]! > y1 || boxes[b + 3]! < y0)
          continue;
        used++;
        const o = 8 * k,
          sides = kind[k]! > 0 ? 4 : 3;
        const sign =
          cross(q[o]!, q[o + 1]!, q[o + 2]!, q[o + 3]!, q[o + 4]!, q[o + 5]!) > 0 ? 1 : -1;
        nextCount = 0;
        for (let i = 0; i < partCount; i++) {
          const part = parts.array.subarray(stride * i),
            size = sizes.array[i]!;
          // The part inside the band piece; if none, the part as it was.
          let m = size;
          inner.set(part.subarray(0, 2 * m));
          for (let s = 0; s < sides && m >= 3; s++) {
            const sx = q[o + 2 * s]!,
              sy = q[o + 2 * s + 1]!,
              e = s === sides - 1 ? o : o + 2 * s + 2;
            m = clip(inner, m, sx, sy, q[e]! - sx, q[e + 1]! - sy, sign, out);
            inner.set(out.subarray(0, 2 * m));
          }
          if (!real(inner, m)) {
            keep(part, size);
            continue;
          }
          // The rest: beyond each side, inside the sides before it, so the parts tile the old.
          let r = size;
          rest.set(part.subarray(0, 2 * r));
          for (let s = 0; s < sides && r >= 3; s++) {
            const sx = q[o + 2 * s]!,
              sy = q[o + 2 * s + 1]!,
              e = s === sides - 1 ? o : o + 2 * s + 2;
            const beyond = clip(rest, r, sx, sy, q[e]! - sx, q[e + 1]! - sy, -sign, out);
            if (real(out, beyond)) keep(out, beyond);
            r = clip(rest, r, sx, sy, q[e]! - sx, q[e + 1]! - sy, sign, out);
            rest.set(out.subarray(0, 2 * r));
          }
          for (let v = 0; v < m; v++) edge[v] = edgeAt(k, inner[2 * v]!, inner[2 * v + 1]!);
          // In this order, in one draw: the ground, then its band over it (blended, and passing
          // the depth test on the ground's own depth), so the band never draws before the ground.
          piece(inner, m, undefined, -1);
          piece(inner, m, edge, owner[k]!);
        }
        [parts, next] = [next, parts];
        [sizes, nextSizes] = [nextSizes, sizes];
        partCount = nextCount;
      }
      for (let i = 0; i < partCount; i++)
        piece(parts.array.subarray(stride * i), sizes.array[i]!, undefined, -1);
    },
  };
}
