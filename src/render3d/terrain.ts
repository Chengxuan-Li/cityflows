import {
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  ShapeUtils,
  Vector2,
} from 'three';
import { booleanOpD, ClipType, FillRule, areaD, simplifyPathD } from 'clipper2-ts';
import { computeVertexNormals, Floats, mergeVertices } from './buffers';
import Flatbush from 'flatbush';
import { pointInPolygon, preparePolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City, ContextFeature } from '../schema/city';
import type { Bounds } from '../render/camera';
import { waterBodies } from './water';

export interface Terrain {
  grid: City['terrain'];
  groundAt(x: number, y: number): number;
  surfaceAt(x: number, y: number): number;
  patches: {
    rings: Vec2[][];
    level: number;
    bounds: Bounds;
    building: boolean;
    /** Water (water.ts `waterBodies`): cut from the ground with no floor or sides, which
     * `buildWater` draws. */
    water?: boolean;
    /** A rail cutting (`openGround`): cut likewise, its floor and sides rail.ts's. */
    open?: boolean;
  }[];
  patchAreas?: PreparedAreas;
}

/** TASK-514: polygons (outer ring, then holes) prepared so that a triangle no polygon edge
 * touches is classified by its centre alone, wholly inside or outside each polygon; only the
 * triangles an edge touches need clipping. */
export interface PreparedAreas {
  /** The areas whose bounds overlap the box, in index order. */
  near(minX: number, minY: number, maxX: number, maxY: number): number[];
  /** The areas with an edge touching the closed triangle. */
  crossing(triangle: readonly Vec2[]): Set<number>;
  /** Even-odd over the area's rings. */
  contains(area: number, point: Vec2): boolean;
}

export function prepareAreas(areas: readonly (readonly (readonly Vec2[])[])[]): PreparedAreas {
  const edgeCount = areas.reduce(
    (sum, rings) => sum + rings.reduce((n, ring) => n + ring.length, 0),
    0,
  );
  const index = new Flatbush(Math.max(1, areas.length));
  for (const rings of areas) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of rings[0] ?? []) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    index.add(minX, minY, maxX, maxY);
  }
  if (!areas.length) index.add(0, 0, 0, 0);
  index.finish();
  const edges = new Flatbush(Math.max(1, edgeCount));
  const segments = new Float64Array(Math.max(1, edgeCount) * 4),
    owners = new Int32Array(Math.max(1, edgeCount));
  let e = 0;
  areas.forEach((rings, area) => {
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!,
          b = ring[(i + 1) % ring.length]!;
        segments.set([a.x, a.y, b.x, b.y], e * 4);
        owners[e++] = area;
        edges.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
      }
  });
  if (!edgeCount) edges.add(Infinity, Infinity, Infinity, Infinity);
  edges.finish();
  const testers: ((p: Vec2) => boolean)[][] = [];
  return {
    near: (minX, minY, maxX, maxY) =>
      areas.length ? index.search(minX, minY, maxX, maxY).sort((a, b) => a - b) : [],
    crossing(triangle) {
      const found = new Set<number>();
      if (!edgeCount) return found;
      const [p, q, r] = triangle as [Vec2, Vec2, Vec2];
      for (const i of edges.search(
        Math.min(p.x, q.x, r.x),
        Math.min(p.y, q.y, r.y),
        Math.max(p.x, q.x, r.x),
        Math.max(p.y, q.y, r.y),
      ))
        if (!found.has(owners[i]!) && segmentTouches(segments, i * 4, p, q, r))
          found.add(owners[i]!);
      return found;
    },
    contains(area, point) {
      testers[area] ??= areas[area]!.map((ring) => preparePolygon([...ring, ring[0]!]));
      let inside = false;
      for (const test of testers[area]!) if (test(point)) inside = !inside;
      return inside;
    },
  };
}

/** Separating axes of a segment and a closed triangle; a margin keeps near touches as touches. */
function segmentTouches(s: Float64Array, at: number, p: Vec2, q: Vec2, r: Vec2) {
  const ax = s[at]!,
    ay = s[at + 1]!,
    bx = s[at + 2]!,
    by = s[at + 3]!;
  const separated = (nx: number, ny: number) => {
    const margin = 1e-7 * Math.hypot(nx, ny);
    if (!margin) return false;
    const s0 = nx * ax + ny * ay,
      s1 = nx * bx + ny * by;
    const t0 = nx * p.x + ny * p.y,
      t1 = nx * q.x + ny * q.y,
      t2 = nx * r.x + ny * r.y;
    return (
      Math.max(s0, s1) < Math.min(t0, t1, t2) - margin ||
      Math.max(t0, t1, t2) < Math.min(s0, s1) - margin
    );
  };
  return !(
    separated(ay - by, bx - ax) ||
    separated(p.y - q.y, q.x - p.x) ||
    separated(q.y - r.y, r.x - q.x) ||
    separated(r.y - p.y, p.x - r.x)
  );
}

/** Share vertices before GPU upload; the clipped triangles otherwise repeat every corner. */
export function indexTerrain(geometry: BufferGeometry) {
  geometry.deleteAttribute('normal');
  const indexed = mergeVertices(geometry);
  geometry.dispose();
  computeVertexNormals(indexed);
  return indexed;
}

/** TASK-514: the grid's heights decoded once into metres above `baseM`, by row; every 3D vertex
 * on terrain reads them. */
export function terrainHeights(grid?: City['terrain']) {
  const binary = grid ? atob(grid.heights) : '';
  const heights = new Float64Array(binary.length / 2);
  for (let i = 0; i < heights.length; i++) {
    const value = binary.charCodeAt(2 * i) | (binary.charCodeAt(2 * i + 1) << 8);
    heights[i] = ((value << 16) >> 16) / 10;
  }
  return heights;
}

export function createTerrain(
  grid?: City['terrain'],
  features: readonly ContextFeature[] = [],
  /** The grid's heights (`terrainHeights`), or the ground graded for its roads (heights.ts
   * `gradedGround`). */
  heights: Float64Array = terrainHeights(grid),
): Terrain {
  const groundAt = (x: number, y: number): number => {
    if (!grid) return 0;
    const col = Math.max(0, Math.min(grid.cols - 1, (x - grid.originM.x) / grid.cellM));
    const row = Math.max(0, Math.min(grid.rows - 1, (y - grid.originM.y) / grid.cellM));
    const c = Math.min(grid.cols - 2, Math.floor(col)),
      r = Math.min(grid.rows - 2, Math.floor(row));
    const dx = col - c,
      dy = row - r;
    const i = r * grid.cols + c;
    return (
      grid.baseM +
      (heights[i]! * (1 - dx) + heights[i + 1]! * dx) * (1 - dy) +
      (heights[i + grid.cols]! * (1 - dx) + heights[i + grid.cols + 1]! * dx) * dy
    );
  };
  // A grid node's height, clamped to the grid as `groundAt` clamps it.
  const node = (col: number, row: number) =>
    grid!.baseM +
    heights[
      Math.max(0, Math.min(grid!.rows - 1, row)) * grid!.cols +
        Math.max(0, Math.min(grid!.cols - 1, col))
    ]!;
  const surfaceAt = (x: number, y: number) => {
    if (!grid) return 0;
    const col = Math.floor((x - grid.originM.x) / grid.cellM),
      row = Math.floor((y - grid.originM.y) / grid.cellM);
    const x0 = grid.originM.x + col * grid.cellM,
      y0 = grid.originM.y + row * grid.cellM;
    const dx = (x - x0) / grid.cellM,
      dy = (y - y0) / grid.cellM;
    if (dx + dy <= 1) {
      const h = node(col, row);
      return h + (node(col + 1, row) - h) * dx + (node(col, row + 1) - h) * dy;
    }
    const h = node(col + 1, row + 1);
    return h + (node(col, row + 1) - h) * (1 - dx) + (node(col + 1, row) - h) * (1 - dy);
  };
  const patches: Terrain['patches'] = grid
    ? features.flatMap((feature) =>
        feature.kind === 'area' && feature.class === 'building'
          ? [
              {
                rings: feature.rings.map((ring, i) =>
                  areaD(ring) > 0 === (i === 0) ? ring : [...ring].reverse(),
                ),
                level: 0,
                bounds: ringBounds(feature.rings[0]!),
                building: feature.class === 'building',
              },
            ]
          : [],
      )
    : [];
  if (grid)
    for (const { outer, holes } of waterBodies(features))
      patches.push({
        rings: [outer, ...holes],
        level: 0,
        bounds: ringBounds(outer),
        building: false,
        water: true,
      });
  const terrain: Terrain = { grid, groundAt, surfaceAt, patches };
  if (patches.length) {
    for (const area of patches) area.level = lowestGround(area.rings, terrain, area.building);
    terrain.patchAreas = prepareAreas(patches.map((patch) => patch.rings));
  }
  return terrain;
}

/** TASK-509: opens the ground over `rings` (outer rings wound positive and holes negative, as
 * `booleanOpD` gives them), the rail cuttings that rail.ts floors and sides: every ground mesh made
 * after this leaves them out. Each outer ring is a patch of its own, with the holes inside it. */
export function openGround(terrain: Terrain, rings: Vec2[][]) {
  if (!terrain.grid || !rings.length) return;
  const outers = rings.filter((ring) => areaD(ring) > 0).sort((a, b) => areaD(a) - areaD(b));
  const holes = outers.map((): Vec2[][] => []);
  for (const hole of rings.filter((ring) => areaD(ring) < 0)) {
    const i = outers.findIndex((outer) => pointInPolygon(hole[0]!, [...outer, outer[0]!]));
    if (i >= 0) holes[i]!.push(hole);
  }
  outers.forEach((outer, i) =>
    terrain.patches.push({
      rings: [outer, ...holes[i]!],
      level: 0,
      bounds: ringBounds(outer),
      building: false,
      open: true,
    }),
  );
  terrain.patchAreas = prepareAreas(terrain.patches.map((patch) => patch.rings));
}

/** The fractions along `a`-`b`, 0 and 1 included and in order, where it crosses the grid's lines
 * and its cells' folds (x + y constant): between two, the segment lies on one plane of the ground
 * (`surfaceAt`), so a surface whose edge takes the ground's height there meets the cut ground's
 * edge exactly. */
export function gridCrossings(a: Vec2, b: Vec2, grid: NonNullable<City['terrain']>) {
  const cuts = [0, 1];
  const cross = (u: number, v: number, origin: number) => {
    for (
      let k = Math.ceil((Math.min(u, v) - origin) / grid.cellM);
      origin + k * grid.cellM < Math.max(u, v);
      k++
    ) {
      const t = (origin + k * grid.cellM - u) / (v - u);
      if (t > 1e-9 && t < 1 - 1e-9) cuts.push(t);
    }
  };
  cross(a.x, b.x, grid.originM.x);
  cross(a.y, b.y, grid.originM.y);
  cross(a.x + a.y, b.x + b.y, grid.originM.x + grid.originM.y);
  return cuts.sort((p, q) => p - q);
}

function ringBounds(ring: readonly Vec2[]): Bounds {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}
/** The ids of the patches whose bounds overlap the box. */
const nearbyPatches = (terrain: Terrain, b: Bounds) =>
  terrain.patchAreas?.near(b.minX, b.minY, b.maxX, b.maxY) ?? [];
const centreOf = ([a, b, c]: readonly Vec2[]) => ({
  x: (a!.x + b!.x + c!.x) / 3,
  y: (a!.y + b!.y + c!.y) / 3,
});

/** Beyond the sampled extent each axis is constant; retain only its two outer strips. */
function gridAxis(min: number, max: number, origin: number, count: number, step: number) {
  const values = [min];
  for (
    let n = Math.max(0, Math.floor((min - origin) / step) + 1);
    n < count && origin + n * step < max;
    n++
  )
    values.push(origin + n * step);
  values.push(max);
  return values;
}

export function triangulate(rings: Vec2[][], simplify = true): Vec2[][] {
  if (simplify) rings = rings.map((ring) => simplifyPathD(ring, 0.00001));
  const outer = rings.filter((ring) => areaD(ring) > 0),
    holes = rings.filter((ring) => areaD(ring) < 0);
  return outer.flatMap((ring) => {
    // `pointInPolygon` takes a closed ring: the open one missed its closing edge, and with it
    // holes inside (and found some outside) the ring.
    const closed = [...ring, ring[0]!];
    const inside = holes.filter((hole) => pointInPolygon(hole[0]!, closed));
    const points = [...ring, ...inside.flat()];
    return ShapeUtils.triangulateShape(
      ring.map((p) => new Vector2(p.x, p.y)),
      inside.map((hole) => hole.map((p) => new Vector2(p.x, p.y))),
    ).map((triangle) => triangle.map((i) => points[i]!));
  });
}

/** Union flat asphalt within each terrain triangle, avoiding the strip seams that
 * would otherwise multiply into thousands of tiny clipped triangles. Each nearby area is first
 * cut to the cell (Sutherland-Hodgman, exact for any ring against a rectangle), so the union
 * sees a few vertices instead of whole road outlines (TASK-514: 5 s in Sindelfingen). */
export function terrainAreas(rings: Vec2[][], terrain: Terrain) {
  rings = rings.map((ring) => (areaD(ring) < 0 ? [...ring].reverse() : ring));
  const positions = new Floats();
  if (rings.length) {
    const index = new Flatbush(rings.length);
    for (const ring of rings) {
      const b = ringBounds(ring);
      index.add(b.minX, b.minY, b.maxX, b.maxY);
    }
    index.finish();
    const grid = terrain.grid!,
      step = grid.cellM;
    const xs = gridAxis(index.minX, index.maxX, grid.originM.x, grid.cols, step);
    const ys = gridAxis(index.minY, index.maxY, grid.originM.y, grid.rows, step);
    for (let row = 0; row < ys.length - 1; row++)
      for (let col = 0; col < xs.length - 1; col++) {
        const x = xs[col]!,
          y = ys[row]!,
          right = xs[col + 1]!,
          bottom = ys[row + 1]!;
        const nearby = index.search(x, y, right, bottom).flatMap((i) => {
          let ring = clipRing(rings[i]!, (p) => p.x - x);
          ring = clipRing(ring, (p) => right - p.x);
          ring = clipRing(ring, (p) => p.y - y);
          ring = clipRing(ring, (p) => bottom - p.y);
          ring = withoutTurns(ring);
          return ring.length >= 3 ? [ring] : [];
        });
        if (!nearby.length) continue;
        const cell = [
          { x, y },
          { x: right, y },
          { x: right, y: bottom },
          { x, y: bottom },
        ];
        const c = Math.floor(((x + right) / 2 - grid.originM.x) / step),
          r = Math.floor(((y + bottom) / 2 - grid.originM.y) / step);
        const gx = grid.originM.x + c * step,
          gy = grid.originM.y + r * step;
        const clips =
          c >= 0 && c < grid.cols - 1 && r >= 0 && r < grid.rows - 1
            ? [
                [
                  { x: gx, y: gy },
                  { x: gx + step, y: gy },
                  { x: gx, y: gy + step },
                ],
                [
                  { x: gx + step, y: gy },
                  { x: gx + step, y: gy + step },
                  { x: gx, y: gy + step },
                ],
              ]
            : [cell];
        for (const clip of clips) {
          const paths = booleanOpD(ClipType.Intersection, nearby, [clip], FillRule.NonZero, 5);
          for (const triangle of triangulate(paths))
            for (const p of triangle.reverse())
              positions.push(p.x, terrain.surfaceAt(p.x, p.y), p.y);
        }
      }
  }
  const geometry = new BufferGeometry().setAttribute(
    'position',
    new BufferAttribute(positions.array(), 3),
  );
  const merged = mergeGroundPlanes(geometry, terrain, 0);
  computeVertexNormals(merged);
  return merged;
}

/** Cuts a triangle by the grid's cells and, inside the grid, by each cell's fixed fold
 * (x + y constant), so each piece lies on one plane of the ground; the pieces keep the
 * triangle's winding. */
function gridPieces(
  triangle: readonly Vec2[],
  grid: NonNullable<City['terrain']>,
  emit: (a: Vec2, b: Vec2, c: Vec2) => void,
) {
  const step = grid.cellM;
  const xs = gridAxis(
    Math.min(triangle[0]!.x, triangle[1]!.x, triangle[2]!.x),
    Math.max(triangle[0]!.x, triangle[1]!.x, triangle[2]!.x),
    grid.originM.x,
    grid.cols,
    step,
  );
  const ys = gridAxis(
    Math.min(triangle[0]!.y, triangle[1]!.y, triangle[2]!.y),
    Math.max(triangle[0]!.y, triangle[1]!.y, triangle[2]!.y),
    grid.originM.y,
    grid.rows,
    step,
  );
  for (let row = 0; row < ys.length - 1; row++)
    for (let col = 0; col < xs.length - 1; col++) {
      const left = xs[col]!,
        right = xs[col + 1]!,
        top = ys[row]!,
        bottom = ys[row + 1]!;
      let ring = clipRing(triangle, (p) => p.x - left);
      ring = clipRing(ring, (p) => right - p.x);
      ring = clipRing(ring, (p) => p.y - top);
      ring = clipRing(ring, (p) => bottom - p.y);
      if (ring.length < 3) continue;
      const c = Math.floor(((left + right) / 2 - grid.originM.x) / step),
        r = Math.floor(((top + bottom) / 2 - grid.originM.y) / step);
      const inside = c >= 0 && c < grid.cols - 1 && r >= 0 && r < grid.rows - 1;
      const x = grid.originM.x + c * step,
        y = grid.originM.y + r * step;
      for (const side of inside ? [-1, 1] : [0]) {
        const half = side ? clipRing(ring, (p) => side * (p.x - x + p.y - y - step)) : ring;
        for (let j = 1; j < half.length - 1; j++) {
          const a = half[0]!,
            b = half[j]!,
            c = half[j + 1]!;
          if (Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) < 1e-8) continue;
          emit(a, b, c);
        }
      }
    }
}

/** Sutherland-Hodgman: the part of a ring where the distance is not negative. A concave ring's
 * parts stay joined by slivers along the line of the cut (see `withoutTurns`). */
function clipRing(ring: readonly Vec2[], distance: (p: Vec2) => number) {
  const result: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!,
      da = distance(a),
      db = distance(b);
    if (da >= 0) result.push(a);
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return result;
}

/** A ring whose stretches of constant y never turn back on themselves: one that does keeps only its
 * two ends, which bound the same area; any other ring is returned as it is. For every outline cut
 * to a box before a boolean operation: the cut leaves such a stretch along the box's edge where the
 * outline crosses it more than once, and clipper2-ts 2.0.1-18 can go round it for ever, as its
 * `doHorizontalClosed` keeps the direction of the stretch's first edge. Compared at the 5 decimals
 * those operations round to. */
export function withoutTurns(ring: Vec2[]) {
  const n = ring.length;
  const units = (v: number) => Math.round(v * 1e5);
  const level = (i: number) => units(ring[i % n]!.y);
  let start = 0;
  while (start < n && level(start) === level(start + n - 1)) start++;
  if (start === n) return ring;
  const result: Vec2[] = [];
  let turned = false;
  for (let i = start, end: number; i < start + n; i = end + 1) {
    end = i;
    let right = false,
      left = false;
    while (end + 1 < start + n && level(end + 1) === level(i)) {
      const step = units(ring[(end + 1) % n]!.x) - units(ring[end % n]!.x);
      if (step > 0) right = true;
      if (step < 0) left = true;
      end++;
    }
    if (right && left) {
      turned = true;
      result.push(ring[i % n]!, ring[end % n]!);
    } else for (let j = i; j <= end; j++) result.push(ring[j % n]!);
  }
  return turned ? result : ring;
}

/** A ground triangle within about 3 degrees of the vertical (an excavation bank): its plane is
 * too near singular to carry heights to clipped pieces. `det` is twice its signed plan area. */
export function steep(
  a: Vec2 & { h: number },
  b: Vec2 & { h: number },
  c: Vec2 & { h: number },
  det: number,
) {
  const ux = b.x - a.x,
    uy = b.y - a.y,
    uh = b.h - a.h,
    vx = c.x - a.x,
    vy = c.y - a.y,
    vh = c.h - a.h;
  const nx = uy * vh - uh * vy,
    ny = uh * vx - ux * vh;
  return Math.abs(det) < 1e-8 || Math.abs(det) < 0.05 * Math.hypot(nx, ny, det);
}

/** TASK-514: `rings` cut to a box (each ring on its own, so holes stay holes). Within the box
 * the cut rings cover exactly what the rings cover; any slivers the cut leaves lie on the box's
 * edges, so a boolean operation on a shape `marginM` inside the box gives the same result
 * while clipping a few vertices rather than a whole land-use outline. Short rings are kept. */
export function cropRings(
  rings: Vec2[][],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  marginM = 1,
) {
  if (rings.every((ring) => ring.length <= 32)) return rings;
  const x0 = minX - marginM,
    y0 = minY - marginM,
    x1 = maxX + marginM,
    y1 = maxY + marginM;
  return rings.flatMap((ring) => {
    if (ring.length <= 32) return [ring];
    let cut = clipRing(ring, (p) => p.x - x0);
    cut = clipRing(cut, (p) => x1 - p.x);
    cut = clipRing(cut, (p) => p.y - y0);
    cut = clipRing(cut, (p) => y1 - p.y);
    cut = withoutTurns(cut);
    return cut.length >= 3 ? [cut] : [];
  });
}

/** Excavate water and building footprints, retaining island/courtyard holes. */
function cutGround(geometry: BufferGeometry, terrain: Terrain, offset = 0) {
  if (!terrain.patches.length) return geometry;
  const input = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = input.getAttribute('position'),
    color = input.getAttribute('color');
  const positions = new Floats(),
    colors = new Floats();
  for (let i = 0; i < p.count; i += 3) {
    const triangle = [0, 1, 2].map((j) => ({ x: p.getX(i + j), y: p.getZ(i + j) }));
    const nearby = nearbyPatches(terrain, ringBounds(triangle));
    let pieces = [triangle];
    if (nearby.length) {
      // A patch no edge touches holds the whole triangle or none of it; only the patches that
      // cross it cut it, wound as the clipping winds its pieces.
      const crossing = terrain.patchAreas!.crossing(triangle);
      const centre = centreOf(triangle);
      if (nearby.some((id) => !crossing.has(id) && terrain.patchAreas!.contains(id, centre)))
        continue;
      if (!crossing.size) {
        if (areaD(triangle) > 0) triangle.reverse();
      } else {
        if (areaD(triangle) < 0) triangle.reverse();
        const rings = booleanOpD(
          ClipType.Difference,
          [triangle],
          [...crossing].flatMap((id) => terrain.patches[id]!.rings),
          FillRule.NonZero,
          5,
        );
        pieces = triangulate(rings).map((triangle) => triangle.reverse());
      }
    }
    for (const part of pieces)
      for (const vertex of part) {
        positions.push(vertex.x, terrain.surfaceAt(vertex.x, vertex.y) + offset, vertex.y);
        if (color) colors.push(color.getX(i), color.getY(i), color.getZ(i));
      }
  }
  if (input !== geometry) input.dispose();
  geometry.dispose();
  const result = new BufferGeometry().setAttribute(
    'position',
    new BufferAttribute(positions.array(), 3),
  );
  if (color) result.setAttribute('color', new BufferAttribute(colors.array(), 3));
  return result;
}

/** The decimetre grid gives each cell triangle an exact, quantized plane. Merge
 * matching planes only after verifying all corners against that plane. */
function mergeGroundPlanes(geometry: BufferGeometry, terrain: Terrain, offset: number) {
  const grid = terrain.grid!;
  const input = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = input.getAttribute('position'),
    positions = new Floats();
  // TASK-514: planes and corners keyed by numbers (nested maps), not joined strings.
  interface Plane {
    id: number;
    sx: number;
    sy: number;
    k: number;
    rings: Vec2[][];
  }
  const planes: Plane[] = [];
  const planeIndex = new Map<number, Map<number, Map<number, Plane>>>();
  type Corner = Vec2 & { h: number; plane: number; shared: boolean };
  const corners = new Map<number, Map<number, Corner[]>>();
  const cornersAt = (p: Vec2) => corners.get(Math.round(p.x * 1e5))?.get(Math.round(p.y * 1e5));
  const step = 0.1 / grid.cellM;
  let unmerged = 0;
  for (let i = 0; i < p.count; i += 3) {
    const vertices = [0, 1, 2].map((j) => ({
      x: p.getX(i + j),
      y: p.getZ(i + j),
      h: p.getY(i + j),
    }));
    const [a, b, c] = vertices as [
      (typeof vertices)[number],
      (typeof vertices)[number],
      (typeof vertices)[number],
    ];
    const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    const sx =
      Math.round(((b.h - a.h) * (c.y - a.y) - (c.h - a.h) * (b.y - a.y)) / det / step) * step;
    const sy =
      Math.round(((b.x - a.x) * (c.h - a.h) - (c.x - a.x) * (b.h - a.h)) / det / step) * step;
    const k =
      sx === 0 && sy === 0
        ? a.h
        : grid.baseM +
          offset +
          Math.round(
            (vertices.reduce(
              (sum, v) => sum + v.h - sx * (v.x - grid.originM.x) - sy * (v.y - grid.originM.y),
              0,
            ) /
              3 -
              grid.baseM -
              offset) *
              10,
          ) /
            10;
    const valid =
      Number.isFinite(k) &&
      !vertices.some(
        (v) =>
          Math.abs(v.h - k - sx * (v.x - grid.originM.x) - sy * (v.y - grid.originM.y)) > 0.0001,
      );
    let plane: Plane | undefined;
    if (valid) {
      // As the joined-string key did, -0 and 0 are one slope.
      let bySy = planeIndex.get(sx + 0);
      if (!bySy) planeIndex.set(sx + 0, (bySy = new Map()));
      let byK = bySy.get(sy + 0);
      if (!byK) bySy.set(sy + 0, (byK = new Map()));
      plane = byK.get(k);
      if (!plane) {
        plane = { id: planes.length, sx, sy, k, rings: [] };
        byK.set(k, plane);
        planes.push(plane);
      }
    }
    const id = plane ? plane.id : -++unmerged;
    for (const v of vertices) {
      const kx = Math.round(v.x * 1e5),
        ky = Math.round(v.y * 1e5);
      let column = corners.get(kx);
      if (!column) corners.set(kx, (column = new Map()));
      let list = column.get(ky);
      if (!list) column.set(ky, (list = []));
      const stored = list.find((p) => p.h === v.h);
      if (stored) {
        if (stored.plane !== id) stored.shared = true;
      } else list.push({ ...v, plane: id, shared: false });
    }
    if (!plane) {
      for (const v of vertices) positions.push(v.x, v.h, v.y);
      continue;
    }
    const ring = vertices.map(({ x, y }) => ({ x, y }));
    if (areaD(ring) < 0) ring.reverse();
    plane.rings.push(ring);
  }
  for (const { sx, sy, k, rings } of planes) {
    const height = (v: Vec2) => k + sx * (v.x - grid.originM.x) + sy * (v.y - grid.originM.y);
    const corner = (v: Vec2) => {
      let closest: Corner | undefined;
      let distance = 0.0002;
      for (const c of cornersAt(v) ?? []) {
        const d = Math.abs(c.h - height(v));
        if (d < distance) {
          closest = c;
          distance = d;
        }
      }
      return closest;
    };
    const union =
      rings.length > 1 ? booleanOpD(ClipType.Union, rings, [], FillRule.NonZero, 5) : rings;
    const paths = union.map((ring) =>
      ring.filter((v, i) => {
        if (corner(v)?.shared) return true;
        const a = ring[(i + ring.length - 1) % ring.length]!,
          b = ring[(i + 1) % ring.length]!;
        return Math.abs((v.x - a.x) * (b.y - v.y) - (v.y - a.y) * (b.x - v.x)) > 1e-8;
      }),
    );
    // A lone triangle triangulates to itself (wound positive, as triangulating winds it).
    const triangles =
      paths.length === 1 && paths[0]!.length === 3 && union[0]!.length === 3
        ? [areaD(paths[0]!) > 0 ? [...paths[0]!] : [...paths[0]!].reverse()]
        : triangulate(paths, false);
    for (const triangle of triangles)
      for (const v of triangle.reverse()) {
        const original = corner(v);
        positions.push(original?.x ?? v.x, original?.h ?? height(v), original?.y ?? v.y);
      }
  }
  if (input !== geometry) input.dispose();
  geometry.dispose();
  return new BufferGeometry().setAttribute('position', new BufferAttribute(positions.array(), 3));
}

/** Shared-vertex mesh, also used for draped basemap tiles (with their UVs). */
export function groundMesh(terrain: Terrain, bounds: Bounds, offset = 0) {
  const step =
    terrain.grid?.cellM ?? Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  const xs = gridAxis(
    bounds.minX,
    bounds.maxX,
    terrain.grid?.originM.x ?? bounds.minX,
    terrain.grid?.cols ?? 2,
    step,
  );
  const ys = gridAxis(
    bounds.minY,
    bounds.maxY,
    terrain.grid?.originM.y ?? bounds.minY,
    terrain.grid?.rows ?? 2,
    step,
  );
  const cols = xs.length - 1,
    rows = ys.length - 1;
  const positions: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  for (let row = 0; row <= rows; row++)
    for (let col = 0; col <= cols; col++) {
      const x = xs[col]!,
        y = ys[row]!;
      positions.push(x, terrain.surfaceAt(x, y) + offset, y);
      uvs.push(
        (x - bounds.minX) / (bounds.maxX - bounds.minX),
        1 - (y - bounds.minY) / (bounds.maxY - bounds.minY),
      );
      if (row < rows && col < cols) {
        const a = row * (cols + 1) + col,
          b = a + cols + 1;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  let geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  computeVertexNormals(geometry);
  if (terrain.grid) {
    const grid = terrain.grid;
    const onLine = (v: number, origin: number, count: number) => {
      const n = (v - origin) / grid.cellM;
      return n <= 0 || n >= count - 1 || Number.isInteger(n);
    };
    // TASK-514: with every edge on or beyond the grid's lines the mesh is the grid's own
    // triangles, which only the patches cut; a basemap tile's partial cells are draped.
    if (
      ![
        onLine(bounds.minX, grid.originM.x, grid.cols),
        onLine(bounds.maxX, grid.originM.x, grid.cols),
        onLine(bounds.minY, grid.originM.y, grid.rows),
        onLine(bounds.maxY, grid.originM.y, grid.rows),
      ].every(Boolean)
    )
      geometry = drape(geometry, terrain, offset);
    else if (terrain.patches.length) geometry = cutGround(geometry, terrain, offset);
    const p = geometry.getAttribute('position'),
      uv: number[] = [];
    for (let i = 0; i < p.count; i++)
      uv.push(
        (p.getX(i) - bounds.minX) / (bounds.maxX - bounds.minX),
        1 - (p.getZ(i) - bounds.minY) / (bounds.maxY - bounds.minY),
      );
    geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  }
  const patches = nearbyPatches(terrain, bounds);
  if (patches.length) {
    const cut = geometry,
      p = cut.getAttribute('position');
    const positions = Array.from(p.array);
    const rectangle = [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY },
    ];
    for (const id of patches) {
      const area = terrain.patches[id]!;
      if (area.water || area.open) continue;
      const rings = booleanOpD(ClipType.Intersection, area.rings, [rectangle], FillRule.EvenOdd, 5);
      for (const triangle of triangulate(rings))
        for (const p of triangle.reverse()) positions.push(p.x, area.level + offset, p.y);
    }
    cut.setAttribute('position', new Float32BufferAttribute(positions, 3));
    const uv: number[] = [];
    for (let i = 0; i < positions.length; i += 3)
      uv.push(
        (positions[i]! - bounds.minX) / (bounds.maxX - bounds.minX),
        1 - (positions[i + 2]! - bounds.minY) / (bounds.maxY - bounds.minY),
      );
    cut.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    computeVertexNormals(cut);
    geometry = cut;
  }
  if (!terrain.grid) return geometry;
  geometry = mergeGroundPlanes(geometry, terrain, offset);
  // Excavation sides belong to the ground, even when Buildings/Surroundings is hidden.
  const positionsWithBanks = Array.from(geometry.getAttribute('position').array);
  const grid = terrain.grid;
  // The grid lines from first to last that can lie between two values, a line either side.
  const lines = (u: number, v: number, origin: number, first: number, last: number) => [
    Math.max(first, Math.ceil((Math.min(u, v) - origin) / grid.cellM) - 1),
    Math.min(last, Math.floor((Math.max(u, v) - origin) / grid.cellM) + 1),
  ];
  for (const patch of patches.map((id) => terrain.patches[id]!))
    for (const ring of patch.water || patch.open ? [] : patch.rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!,
          b = ring[(i + 1) % ring.length]!;
        const dx = b.x - a.x,
          dy = b.y - a.y;
        const cuts = [0, 1];
        const crossing = (value: number, start: number, delta: number) => {
          const t = (value - start) / delta;
          if (t > 0 && t < 1) cuts.push(t);
        };
        const [c0, c1] = lines(a.x, b.x, grid.originM.x, 0, grid.cols - 1);
        for (let c = c0!; c <= c1!; c++) crossing(grid.originM.x + c * grid.cellM, a.x, dx);
        const [r0, r1] = lines(a.y, b.y, grid.originM.y, 0, grid.rows - 1);
        for (let r = r0!; r <= r1!; r++) crossing(grid.originM.y + r * grid.cellM, a.y, dy);
        // The fixed diagonal folds at x+y = origin.x+origin.y + k*cellM.
        const diagonal = grid.originM.x + grid.originM.y;
        const [k0, k1] = lines(a.x + a.y, b.x + b.y, diagonal, 1, grid.cols + grid.rows - 3);
        for (let k = k0!; k <= k1!; k++) crossing(diagonal + k * grid.cellM, a.x + a.y, dx + dy);
        for (const x of [bounds.minX, bounds.maxX]) crossing(x, a.x, dx);
        for (const y of [bounds.minY, bounds.maxY]) crossing(y, a.y, dy);
        cuts.sort((a, b) => a - b);
        for (let j = 1; j < cuts.length; j++) {
          const t0 = cuts[j - 1]!,
            t1 = cuts[j]!;
          if (t1 - t0 < 1e-10) continue;
          const x = a.x + (dx * (t0 + t1)) / 2,
            y = a.y + (dy * (t0 + t1)) / 2;
          if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) continue;
          const p = { x: a.x + dx * t0, y: a.y + dy * t0 };
          const q = { x: a.x + dx * t1, y: a.y + dy * t1 };
          const low = patch.level + offset;
          const ph = terrain.surfaceAt(p.x, p.y) + offset;
          const qh = terrain.surfaceAt(q.x, q.y) + offset;
          // Ring winding is outer-positive/inner-negative; normals face the excavation.
          positionsWithBanks.push(
            p.x,
            low,
            p.y,
            q.x,
            qh,
            q.y,
            p.x,
            ph,
            p.y,
            p.x,
            low,
            p.y,
            q.x,
            low,
            q.y,
            q.x,
            qh,
            q.y,
          );
        }
      }
  geometry.setAttribute('position', new Float32BufferAttribute(positionsWithBanks, 3));
  const p = geometry.getAttribute('position'),
    uv: number[] = [];
  for (let i = 0; i < p.count; i++)
    uv.push(
      (p.getX(i) - bounds.minX) / (bounds.maxX - bounds.minX),
      1 - (p.getZ(i) - bounds.minY) / (bounds.maxY - bounds.minY),
    );
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  return indexTerrain(geometry);
}

/** TASK-201: the ground inside a polygon import's boundary ring (local metres, open), each
 * triangle cut where the ring crosses it and kept on its own plane. */
export function clipGround(ground: BufferGeometry, ring: Vec2[]) {
  const boundary = prepareAreas([[ring]]);
  const p = ground.getAttribute('position');
  const count = ground.index?.count ?? p.count;
  const positions = new Floats();
  for (let i = 0; i < count; i += 3) {
    const ids = [0, 1, 2].map((j) => ground.index?.getX(i + j) ?? i + j);
    const [a, b, c] = ids.map((j) => ({ x: p.getX(j), y: p.getZ(j), h: p.getY(j) })) as [
      Vec2 & { h: number },
      Vec2 & { h: number },
      Vec2 & { h: number },
    ];
    const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    if (steep(a, b, c, det) || !boundary.crossing([a, b, c]).size) {
      // Wholly inside or outside; a vertical bank goes with its midpoint.
      if (boundary.contains(0, centreOf([a, b, c])))
        for (const v of [a, b, c]) positions.push(v.x, v.h, v.y);
      continue;
    }
    const triangle = [a, b, c].map(({ x, y }) => ({ x, y }));
    if (areaD(triangle) < 0) triangle.reverse();
    for (const piece of triangulate(
      booleanOpD(
        ClipType.Intersection,
        [triangle],
        cropRings(
          [ring],
          Math.min(a.x, b.x, c.x),
          Math.min(a.y, b.y, c.y),
          Math.max(a.x, b.x, c.x),
          Math.max(a.y, b.y, c.y),
        ),
        FillRule.NonZero,
        5,
      ),
      false,
    ))
      for (const v of areaD(piece) * det > 0 ? piece : piece.reverse()) {
        const u = ((v.x - a.x) * (c.y - a.y) - (v.y - a.y) * (c.x - a.x)) / det;
        const w = ((b.x - a.x) * (v.y - a.y) - (b.y - a.y) * (v.x - a.x)) / det;
        positions.push(v.x, a.h + u * (b.h - a.h) + w * (c.h - a.h), v.y);
      }
  }
  ground.dispose();
  return indexTerrain(
    new BufferGeometry().setAttribute('position', new BufferAttribute(positions.array(), 3)),
  );
}

/** Clip to the ground's grid triangles so overlapping areas share exactly the same plane. */
export function drape(
  geometry: BufferGeometry,
  terrain: Terrain,
  offset = -0.025,
  relative = false,
  fillPatches = false,
) {
  // TASK-523: typed lists, outside the JS heap; a city's draped paint and place tints ran to
  // millions of vertices, and their number[] copies took the tab's heap past its limit.
  const patchPositions = new Floats(),
    patchColors = new Floats();
  if (fillPatches && !relative) {
    const source = geometry.index ? geometry.toNonIndexed() : geometry;
    const p = source.getAttribute('position'),
      colors = source.getAttribute('color');
    for (let i = 0; i < p.count; i += 3) {
      const triangle = [0, 1, 2].map((j) => ({ x: p.getX(i + j), y: p.getZ(i + j) }));
      if (areaD(triangle) < 0) triangle.reverse();
      const nearby = nearbyPatches(terrain, ringBounds(triangle));
      const crossing = nearby.length ? terrain.patchAreas!.crossing(triangle) : undefined;
      const centre = centreOf(triangle);
      for (const id of nearby) {
        const area = terrain.patches[id]!;
        if (area.water || area.open) continue;
        // A patch no edge touches holds the whole triangle or none of it.
        const rings = crossing!.has(id)
          ? booleanOpD(ClipType.Intersection, [triangle], area.rings, FillRule.EvenOdd, 5)
          : terrain.patchAreas!.contains(id, centre)
            ? [triangle]
            : [];
        for (const part of rings.length === 1 && rings[0] === triangle
          ? [[...triangle]]
          : triangulate(rings))
          for (const vertex of part.reverse()) {
            patchPositions.push(vertex.x, area.level + offset, vertex.y);
            if (colors) patchColors.push(colors.getX(i), colors.getY(i), colors.getZ(i));
          }
      }
    }
    if (source !== geometry) source.dispose();
  }
  if (!relative) geometry = cutGround(geometry, terrain);
  const input = geometry.index ? geometry.toNonIndexed() : geometry;
  const position = input.getAttribute('position');
  const values = new Floats();
  const inputColors = input.getAttribute('color'),
    colors = new Floats();
  for (let i = 0; i < position.count; i += 3) {
    const at = (j: number) => ({ x: position.getX(j), y: position.getZ(j) });
    const triangle = [at(i), at(i + 1), at(i + 2)];
    const [a, b, c] = triangle as [Vec2, Vec2, Vec2];
    const denominator = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    if (Math.abs(denominator) < 1e-10) continue;
    const heights = relative
      ? triangle.map((p, j) => position.getY(i + j) - terrain.surfaceAt(p.x, p.y))
      : [];
    const relativeHeight = (p: Vec2) => {
      if (!relative) return 0;
      const u = ((b.y - c.y) * (p.x - c.x) + (c.x - b.x) * (p.y - c.y)) / denominator;
      const v = ((c.y - a.y) * (p.x - c.x) + (a.x - c.x) * (p.y - c.y)) / denominator;
      return heights[0]! * u + heights[1]! * v + heights[2]! * (1 - u - v);
    };
    const color = inputColors
      ? [inputColors.getX(i), inputColors.getY(i), inputColors.getZ(i)]
      : [];
    gridPieces(triangle, terrain.grid!, (a, b, c) => {
      for (const p of [a, b, c]) {
        values.push(p.x, terrain.surfaceAt(p.x, p.y) + offset + relativeHeight(p), p.y);
        if (inputColors) colors.push(color[0]!, color[1]!, color[2]!);
      }
    });
  }
  if (input !== geometry) input.dispose();
  geometry.dispose();
  values.append(patchPositions);
  colors.append(patchColors);
  const result = new BufferGeometry().setAttribute(
    'position',
    new BufferAttribute(values.array(), 3),
  );
  if (inputColors) result.setAttribute('color', new BufferAttribute(colors.array(), 3));
  computeVertexNormals(result);
  return result;
}

export function lowestGround(rings: readonly Vec2[][], terrain: Terrain, includeInterior = false) {
  let lowest = Infinity;
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!,
        b = ring[i]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / terrain.grid!.cellM));
      for (let j = 0; j <= steps; j++)
        lowest = Math.min(
          lowest,
          terrain.groundAt(a.x + ((b.x - a.x) * j) / steps, a.y + ((b.y - a.y) * j) / steps),
        );
    }
  if (includeInterior) {
    const bounds = ringBounds(rings[0]!),
      grid = terrain.grid!;
    const firstCol = Math.max(0, Math.ceil((bounds.minX - grid.originM.x) / grid.cellM));
    const lastCol = Math.min(
      grid.cols - 1,
      Math.floor((bounds.maxX - grid.originM.x) / grid.cellM),
    );
    const firstRow = Math.max(0, Math.ceil((bounds.minY - grid.originM.y) / grid.cellM));
    const lastRow = Math.min(
      grid.rows - 1,
      Math.floor((bounds.maxY - grid.originM.y) / grid.cellM),
    );
    for (let row = firstRow; row <= lastRow; row++)
      for (let col = firstCol; col <= lastCol; col++) {
        const p = { x: grid.originM.x + col * grid.cellM, y: grid.originM.y + row * grid.cellM };
        if (pointInPolygon(p, rings[0]!) && !rings.slice(1).some((ring) => pointInPolygon(p, ring)))
          lowest = Math.min(lowest, terrain.groundAt(p.x, p.y));
      }
  }
  return lowest;
}
