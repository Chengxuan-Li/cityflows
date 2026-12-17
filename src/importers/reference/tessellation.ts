import {
  booleanOpD,
  ClipType,
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  type PathD,
  type PathsD,
} from 'clipper2-ts';
import Flatbush from 'flatbush';
import type { Vec2 } from '../../geo/vec2';

/**
 * TASK-562: plots where OSM has no parcels, by morphological tessellation (Fleischmann et al.
 * 2020, momepy's `Tessellation`): every point of a block belongs to the building whose outline is
 * nearest. Each outline is shrunk by `SHRINK_M` (so touching neighbours do not share points) and
 * sampled every `STEP_M`; a sample's cell is its Voronoi cell against the samples of the other
 * buildings only, so the union of a building's cells is the set of points nearer that building
 * than any other, within `REACH_M`; the union is clipped to the block.
 */

const SHRINK_M = 0.4;
const STEP_M = 3;
/** No plot reaches farther than this from its building (momepy's usual 100 m limit): open ground
 * beyond belongs to no plot, and a sparse block costs no more than a dense one. */
const REACH_M = 100;
const PRECISION = 2;

/** Points along a ring's edges at most `step` apart, the corners included. */
function sample(ring: PathD, step: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let k = 0; k < n; k++)
      out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/** The part of the convex polygon nearer `p` than `q` (Sutherland–Hodgman against the bisector). */
function clipNearer(poly: Vec2[], p: Vec2, q: Vec2): Vec2[] {
  const nx = q.x - p.x,
    ny = q.y - p.y;
  const c = (nx * (p.x + q.x) + ny * (p.y + q.y)) / 2;
  const side = (v: Vec2) => nx * v.x + ny * v.y - c;
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!,
      b = poly[(i + 1) % poly.length]!;
    const sa = side(a),
      sb = side(b);
    if (sa <= 0) out.push(a);
    if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) {
      const t = sa / (sa - sb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

/**
 * The plot of each building in the block: `block` is the block's rings (outer and holes, even-odd);
 * `buildings` each building's outer rings. Returns one plot (rings, possibly empty) per building,
 * in order.
 */
export function tessellate(block: PathsD, buildings: PathsD[]): PathsD[] {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const ring of block)
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  if (buildings.length === 0) return [];
  if (buildings.length === 1)
    return [booleanOpD(ClipType.Intersection, block, block, FillRule.EvenOdd, PRECISION)];
  const sites: Vec2[] = [];
  const owner: number[] = [];
  for (const [i, rings] of buildings.entries()) {
    const shrunk = inflatePathsD(rings, -SHRINK_M, JoinType.Miter, EndType.Polygon, 2, PRECISION);
    for (const ring of shrunk.length ? shrunk : rings)
      for (const p of sample(ring, STEP_M)) {
        sites.push(p);
        owner.push(i);
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
  }
  const index = new Flatbush(sites.length);
  for (const p of sites) index.add(p.x, p.y, p.x, p.y);
  index.finish();
  const frame: Vec2[] = [
    { x: minX - 1, y: minY - 1 },
    { x: maxX + 1, y: minY - 1 },
    { x: maxX + 1, y: maxY + 1 },
    { x: minX - 1, y: maxY + 1 },
  ];
  const cells: PathsD[] = buildings.map(() => []);
  for (const [s, p] of sites.entries()) {
    const others = (j: number) => owner[j] !== owner[s];
    let cell = frame;
    for (const [nx, ny] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const)
      cell = clipNearer(cell, p, { x: p.x + 2 * REACH_M * nx, y: p.y + 2 * REACH_M * ny });
    let k = 16;
    let done = 0;
    for (;;) {
      const near = index.neighbors(p.x, p.y, k, Infinity, others);
      let reach = 0;
      for (const v of cell) reach = Math.max(reach, Math.hypot(v.x - p.x, v.y - p.y));
      let closed = false;
      for (let n = done; n < near.length; n++) {
        const q = sites[near[n]!]!;
        // A site farther than twice the cell's reach cannot cut it, nor can any after it.
        if (Math.hypot(q.x - p.x, q.y - p.y) > 2 * reach) {
          closed = true;
          break;
        }
        cell = clipNearer(cell, p, q);
        if (cell.length < 3) break;
        reach = 0;
        for (const v of cell) reach = Math.max(reach, Math.hypot(v.x - p.x, v.y - p.y));
      }
      if (closed || cell.length < 3 || near.length < k) break;
      done = near.length;
      k *= 4;
    }
    if (cell.length >= 3) cells[owner[s]!]!.push(cell);
  }
  return cells.map((parts) =>
    parts.length
      ? booleanOpD(
          ClipType.Intersection,
          booleanOpD(ClipType.Union, parts, null, FillRule.NonZero, PRECISION),
          block,
          FillRule.EvenOdd,
          PRECISION,
        )
      : [],
  );
}
