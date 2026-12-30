/** Outlines in the units of a vector tile, and the pieces of one outline joined. The units are
 * whole numbers and the same lines in every tile, so pieces cut by a tile's edge meet exactly. */
import { FillRule, intersect, union, type Paths64 } from 'clipper2-ts';
import { frameOf, type TileId } from '../contract';
import type { Vec2 } from '../../geo/vec2';

/** Units to a tile's side. */
export const EXTENT = 4096;

export type Unit = [number, number];
/** An outer ring and its holes, open (the first point is not repeated). */
export type Polygon = Unit[][];
export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** What one tile holds of an outline, in that tile's units (its north-west corner is 0, 0). */
export interface Piece {
  polygons: Polygon[];
  box: Box;
  /** How far past its edges the tile holds outlines, units. */
  reach: number;
  /** The tile cut it off: there is more of it in another tile. */
  cut: boolean;
}

export function boxOf(rings: Iterable<Unit[]>): Box {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const ring of rings)
    for (const [x, y] of ring) {
      if (x < box.minX) box.minX = x;
      if (y < box.minY) box.minY = y;
      if (x > box.maxX) box.maxX = x;
      if (y > box.maxY) box.maxY = y;
    }
  return box;
}

/** Whether an outline touches the line where its tile cuts. One that only ends there is taken for
 * cut too, which costs a join and changes nothing. */
export const isCut = (box: Box, reach: number) =>
  box.minX <= -reach ||
  box.minY <= -reach ||
  box.maxX >= EXTENT + reach ||
  box.maxY >= EXTENT + reach;

/** The neighbours, as steps, that hold what the tile cut off. */
export function stepsOn({ box, reach }: Piece): [number, number][] {
  const steps: [number, number][] = [];
  if (box.minX <= -reach) steps.push([-1, 0]);
  if (box.maxX >= EXTENT + reach) steps.push([1, 0]);
  if (box.minY <= -reach) steps.push([0, -1]);
  if (box.maxY >= EXTENT + reach) steps.push([0, 1]);
  return steps;
}

/** How many tiles east and south of its own tile the owner of an outline lies (`ownerOf`,
 * ../contract.ts), worked out in whole units, so that every tile names the same owner. */
export const ownerStep = ({ minX, minY, maxX, maxY }: Box) => ({
  dx: Math.floor((minX + maxX) / 2 / EXTENT),
  dy: Math.floor((minY + maxY) / 2 / EXTENT),
});
export const isOwn = (box: Box) => {
  const { dx, dy } = ownerStep(box);
  return dx === 0 && dy === 0;
};

export const shiftBox = (box: Box, dx: number, dy: number): Box => ({
  minX: box.minX + dx * EXTENT,
  minY: box.minY + dy * EXTENT,
  maxX: box.maxX + dx * EXTENT,
  maxY: box.maxY + dy * EXTENT,
});
export const shift = (polygons: Polygon[], dx: number, dy: number): Polygon[] =>
  dx || dy
    ? polygons.map((rings) =>
        rings.map((ring) => ring.map(([x, y]): Unit => [x + dx * EXTENT, y + dy * EXTENT])),
      )
    : polygons;

const area2 = (ring: Unit[]) => {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    sum += (ring[j]![0] - ring[i]![0]) * (ring[j]![1] + ring[i]![1]);
  return sum;
};
/** Square units. */
export const areaOf = (polygon: Polygon) =>
  polygon.reduce((sum, ring, i) => sum + (i ? -1 : 1) * Math.abs(area2(ring)), 0) / 2;

/** Whether a place lies in a ring. */
export const inside = ([x, y]: Unit, ring: Unit[]) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i]!,
      [bx, by] = ring[j]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit;
  }
  return hit;
};

/** Rings sorted into polygons: each outer ring with the holes that lie in it. The largest ring is
 * an outer one, and so are those wound as it is. */
export function polygonsOf(rings: readonly Unit[][]): Polygon[] {
  const open: Unit[][] = [],
    areas: number[] = [];
  let largest = 0;
  for (const ring of rings) {
    const [first, last] = [ring[0], ring.at(-1)];
    const closed = first && last && first[0] === last[0] && first[1] === last[1];
    const points = closed ? ring.slice(0, -1) : ring;
    const area = points.length < 3 ? 0 : area2(points);
    if (!area) continue;
    open.push(points);
    areas.push(area);
    if (Math.abs(area) > Math.abs(largest)) largest = area;
  }
  const polygons: Polygon[] = [];
  const holes: { ring: Unit[]; after: Polygon | undefined }[] = [];
  open.forEach((ring, i) => {
    if (areas[i]! > 0 === largest > 0) polygons.push([ring]);
    else holes.push({ ring, after: polygons.at(-1) });
  });
  for (const { ring, after } of holes) {
    const holds = (polygon: Polygon) => inside(ring[0]!, polygon[0]!);
    // A tile gives a polygon's holes right after its outer ring, so the rest are seldom looked at.
    (after && holds(after) ? after : polygons.find(holds))?.push(ring);
  }
  return polygons;
}

const pathsOf = (polygons: Polygon[]): Paths64 =>
  polygons.flat().map((ring) => ring.map(([x, y]) => ({ x, y })));

/** Farthest a point that a cut put on an outline lies from the line as it was, units: its own
 * rounding and that of the two ends. */
const ROUNDING = 2;

/** The pieces of one outline as it was before tiles cut it: their union, without the points that
 * the cuts made. `dx` and `dy`: how many tiles east and south a piece lies. */
export function joinPieces(pieces: readonly (Piece & { dx: number; dy: number })[]): Polygon[] {
  const mapped = new Set<number>();
  const key = (x: number, y: number) => (x + 2 ** 20) * 2 ** 22 + y;
  const all: Polygon[] = [];
  for (const { polygons, reach, dx, dy } of pieces) {
    const lines = [-reach, EXTENT + reach];
    for (const polygon of polygons)
      for (const ring of polygon)
        for (const [x, y] of ring)
          if (!lines.includes(x) && !lines.includes(y))
            mapped.add(key(x + dx * EXTENT, y + dy * EXTENT));
    all.push(...shift(polygons, dx, dy));
  }
  const joined = union(pathsOf(all), FillRule.NonZero);
  return polygonsOf(
    joined.map((path) => {
      const ring = path.map(({ x, y }): Unit => [x, y]);
      for (let i = 0; i < ring.length && ring.length > 3;) {
        const p = ring[i]!;
        if (mapped.has(key(...p)) || !near(p, ring.at(i - 1)!, ring[(i + 1) % ring.length]!)) i++;
        else ring.splice(i, 1);
      }
      return ring;
    }),
  );
}

function near([x, y]: Unit, [ax, ay]: Unit, [bx, by]: Unit) {
  const dx = bx - ax,
    dy = by - ay;
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ax + t * dx - x, ay + t * dy - y) <= ROUNDING;
}

/** The area two sets of polygons share, square units. */
export function sharedArea(a: Polygon[], b: Polygon[]) {
  const paths = intersect(pathsOf(a), pathsOf(b), FillRule.NonZero);
  return polygonsOf(paths.map((path) => path.map(({ x, y }): Unit => [x, y]))).reduce(
    (sum, polygon) => sum + areaOf(polygon),
    0,
  );
}

/** Metres to a unit in a tile's frame. */
export const metresPerUnit = (tile: TileId) => frameOf(tile).sideM / EXTENT;

/** A tile's polygon in its frame: metres from its centre, rings closed. */
export const toFrame = (polygon: Polygon, mPerUnit: number): Vec2[][] =>
  polygon.map((ring) => {
    const points = ring.map(([x, y]) => ({
      x: (x - EXTENT / 2) * mPerUnit,
      y: (y - EXTENT / 2) * mPerUnit,
    }));
    points.push({ ...points[0]! });
    return points;
  });

/** What of some polygons lies in the square that a tile holds: its own and `reach` round it, the
 * tile lying `dx` and `dy` tiles east and south. */
export function clipTo(polygons: Polygon[], reach: number, dx = 0, dy = 0): Polygon[] {
  const [x0, y0] = [dx * EXTENT - reach, dy * EXTENT - reach],
    side = EXTENT + 2 * reach;
  const box = boxOf(polygons.map(([outer]) => outer!));
  if (box.minX >= x0 && box.minY >= y0 && box.maxX <= x0 + side && box.maxY <= y0 + side)
    return polygons;
  const square: Unit[] = [
    [x0, y0],
    [x0 + side, y0],
    [x0 + side, y0 + side],
    [x0, y0 + side],
  ];
  const paths = intersect(pathsOf(polygons), pathsOf([[square]]), FillRule.NonZero);
  return polygonsOf(paths.map((path) => path.map(({ x, y }): Unit => [x, y])));
}
