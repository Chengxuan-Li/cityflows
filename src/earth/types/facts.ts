/** What is measured of each building, once, by the reader of its tile (docs/building-types.md): the
 * choice of its type rests on it. Nowhere later: the detailed scene has the outlines in another frame, and
 * a building near a limit would change its type. No DOM: it runs in the reader's worker. */
import type { TileId } from '../contract';
import type { TypedBuilding } from './index';
import {
  EXTENT,
  areaOf,
  boxOf,
  metresPerUnit,
  shift,
  type Box,
  type Polygon,
  type Unit,
} from '../tiles/shapes';

export interface BuildingFacts {
  areaM2: number;
  /** The sides of the narrowest box round the outline, metres, and how much of that box it fills, 0 to
   * 1. */
  widthM: number;
  lengthM: number;
  fills: number;
  /** How much of its outline stands against other buildings, 0 to 1. */
  touches: number;
  /** How the walls that do run: a compass bearing, 0 to 180. Absent where there are none. */
  sidesDeg?: number;
  /** How much of the ground round it is built on, 0 to 1. */
  built: number;
  /** Its middle, degrees. */
  lon: number;
  lat: number;
}

/** An outline in a tile's units, and the building it is of. */
export interface Outlined {
  id: string;
  polygon: Polygon;
}

/** Walls stand against another building where that is this far out from them, metres. Looked for on a line
 * beside the wall: so the corner of a front is not taken to stand against the next house in the row. */
const AGAINST_M = 0.8;
/** Squares to a tile's side, in which the built ground is summed: those of zoom 17. */
const SQUARES = 8;
/** The side of a cell of the grid in which neighbours are looked for, units. */
const CELL = 64;

const squareOf = (units: number) =>
  Math.max(0, Math.min(SQUARES - 1, Math.floor((units / EXTENT) * SQUARES)));
const middleOf = (polygon: Polygon): Unit => {
  const { minX, minY, maxX, maxY } = boxOf(polygon.slice(0, 1));
  return [(minX + maxX) / 2, (minY + maxY) / 2];
};

/** How much of each square of a tile is built on. Of the tile's own data alone, so that it is the same
 * whoever asks; an outline counts where its middle lies. */
export function builtSquares(outlines: readonly Outlined[]): number[] {
  const squares = new Array<number>(SQUARES * SQUARES).fill(0);
  const square = (EXTENT / SQUARES) ** 2;
  for (const { polygon } of outlines) {
    const [x, y] = middleOf(polygon);
    if (x < 0 || y < 0 || x >= EXTENT || y >= EXTENT) continue;
    squares[squareOf(y) * SQUARES + squareOf(x)]! += areaOf(polygon) / square;
  }
  return squares.map((share) => Math.min(1, share));
}

interface Laid {
  id: string;
  ring: Unit[];
  box: Box;
}
const meets = (a: Box, b: Box) =>
  a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

/** The outlines by where they lie. */
class Grid {
  private readonly cells = new Map<number, Laid[]>();
  constructor(outlines: readonly Outlined[]) {
    for (const { id, polygon } of outlines) {
      const laid = { id, ring: polygon[0]!, box: boxOf(polygon.slice(0, 1)) };
      Grid.each(laid.box, (key) => {
        const cell = this.cells.get(key);
        if (cell) cell.push(laid);
        else this.cells.set(key, [laid]);
      });
    }
  }
  private static each({ minX, minY, maxX, maxY }: Box, visit: (key: number) => void) {
    for (let i = Math.floor(minX / CELL); i <= Math.floor(maxX / CELL); i++)
      for (let j = Math.floor(minY / CELL); j <= Math.floor(maxY / CELL); j++)
        visit((i + 2 ** 20) * 2 ** 21 + j + 2 ** 20);
  }
  /** Those whose box meets this one, but not those of the same building. */
  near(box: Box, id: string): Laid[] {
    const found = new Set<Laid>();
    Grid.each(box, (key) => {
      for (const one of this.cells.get(key) ?? [])
        if (one.id !== id && meets(one.box, box)) found.add(one);
    });
    return [...found];
  }
}

/** Where a line from `a` on by `dx`, `dy` lies within a ring, as parts of its length. */
function within(ring: Unit[], ax: number, ay: number, dx: number, dy: number): [number, number][] {
  const at: number[] = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [cx, cy] = ring[j]!,
      [ex, ey] = ring[i]!;
    const from = dx * (cy - ay) - dy * (cx - ax),
      to = dx * (ey - ay) - dy * (ex - ax);
    if (from > 0 === to > 0) continue;
    const k = from / (from - to);
    at.push(
      ((cx + (ex - cx) * k - ax) * dx + (cy + (ey - cy) * k - ay) * dy) / (dx * dx + dy * dy),
    );
  }
  at.sort((a, b) => a - b);
  const parts: [number, number][] = [];
  for (let i = 0; i + 1 < at.length; i += 2) {
    const [from, to] = [Math.max(0, at[i]!), Math.min(1, at[i + 1]!)];
    if (to > from) parts.push([from, to]);
  }
  return parts;
}

/** The length of some parts of a line together, where they overlap once. */
function lengthOf(parts: [number, number][]) {
  let sum = 0,
    end = 0;
  for (const [from, to] of parts.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    sum += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return sum;
}

/** Above 0 where the ring runs clockwise on the map. */
const signedOf = (ring: Unit[]) =>
  ring.reduce((sum, [ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length]!;
    return sum + ax * by - bx * ay;
  }, 0);

/** How much of a ring stands against the others, and how those walls run. */
function against(ring: Unit[], others: readonly Laid[], reach: number) {
  // To the side that is not the building's own.
  const out = signedOf(ring) > 0 ? reach : -reach;
  let whole = 0,
    part = 0,
    // Of the doubled angle, in which a wall and its other way are one.
    east = 0,
    north = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const length = Math.hypot(dx, dy);
    whole += length;
    if (!length) return;
    const [x, y] = [a[0] + (dy / length) * out, a[1] - (dx / length) * out];
    const wall = {
      ...{ minX: Math.min(x, x + dx), maxX: Math.max(x, x + dx) },
      ...{ minY: Math.min(y, y + dy), maxY: Math.max(y, y + dy) },
    };
    const held =
      length *
      lengthOf(
        others.flatMap((other) => (meets(other.box, wall) ? within(other.ring, x, y, dx, dy) : [])),
      );
    if (!held) return;
    part += held;
    const doubled = 2 * Math.atan2(dx, -dy);
    east += held * Math.sin(doubled);
    north += held * Math.cos(doubled);
  });
  const sidesDeg = ((Math.atan2(east, north) * 90) / Math.PI + 180) % 180;
  return { touches: whole ? part / whole : 0, ...(part && { sidesDeg }) };
}

/** The corners of a ring that a string round it would touch. */
function hullOf(ring: Unit[]): Unit[] {
  const points = [...ring].sort(([ax, ay], [bx, by]) => ax - bx || ay - by);
  const half = (list: Unit[]) => {
    const out: Unit[] = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out.at(-2)!, out.at(-1)!];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(points), ...half(points.reverse())];
}

/** The sides of the smallest box round a ring, the shorter first. */
function boxRound(ring: Unit[]): [number, number] {
  const hull = hullOf(ring);
  let best: [number, number] = [0, 0],
    least = Infinity;
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) return;
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    let [from, to, deep] = [Infinity, -Infinity, 0];
    for (const [x, y] of hull) {
      const along = (x - a[0]) * ux + (y - a[1]) * uy;
      from = Math.min(from, along);
      to = Math.max(to, along);
      deep = Math.max(deep, Math.abs((y - a[1]) * ux - (x - a[0]) * uy));
    }
    const area = (to - from) * deep;
    if (area < least - 1e-9)
      [least, best] = [area, [Math.min(to - from, deep), Math.max(to - from, deep)]];
  });
  return best;
}

/** To so many digits: the facts go from worker to worker as text. */
const round = (value: number, digits: number) => Number(value.toFixed(digits));

/** The facts of `own`, each in the tile's units, `around` being all outlines that may stand against them,
 * themselves too. `squares`: `builtSquares` of the tile. */
export function measure(
  own: readonly Outlined[],
  around: readonly Outlined[],
  tile: TileId,
  squares: readonly number[],
): BuildingFacts[] {
  const mPerUnit = metresPerUnit(tile),
    side = 2 ** tile.z;
  const grid = new Grid(around);
  return own.map(({ id, polygon }) => {
    const ring = polygon[0]!;
    const { minX, minY, maxX, maxY } = boxOf([ring]);
    const reach = AGAINST_M / mPerUnit;
    const nearby = {
      minX: minX - reach,
      minY: minY - reach,
      maxX: maxX + reach,
      maxY: maxY + reach,
    };
    const { touches, sidesDeg } = against(ring, grid.near(nearby, id), reach);
    const [width, length] = boxRound(ring);
    const area = areaOf(polygon);
    const [x, y] = middleOf(polygon);
    const north = Math.PI * (1 - (2 * (tile.y + y / EXTENT)) / side);
    return {
      areaM2: round(area * mPerUnit ** 2, 1),
      widthM: round(width * mPerUnit, 2),
      lengthM: round(length * mPerUnit, 2),
      fills: round(width * length ? Math.min(1, areaOf([ring]) / (width * length)) : 0, 3),
      touches: round(touches, 3),
      ...(sidesDeg !== undefined && { sidesDeg: round(sidesDeg, 1) }),
      built: round(squares[squareOf(y) * SQUARES + squareOf(x)] ?? 0, 3),
      lon: round(((tile.x + x / EXTENT) / side) * 360 - 180, 6),
      lat: round((Math.atan(Math.sinh(north)) * 180) / Math.PI, 6),
    };
  });
}

/** An outline, and the building that was made of it. */
export type Made = Outlined & { building: TypedBuilding };

/** Writes their facts on buildings that were just made; the rest is as for `measure`. */
export function giveFacts(
  made: readonly Made[],
  around: readonly Outlined[],
  tile: TileId,
  squares: readonly number[],
) {
  measure(made, around, tile, squares).forEach((facts, i) => {
    made[i]!.building.facts = facts;
  });
}

/** Of the outlines of a tile that lies `dx` and `dy` tiles east and south, those that may stand against
 * one of `made`, in the units of their tile. */
export function outlinesNear(
  made: readonly Outlined[],
  outlines: readonly Outlined[],
  dx: number,
  dy: number,
): Outlined[] {
  const { minX, minY, maxX, maxY } = boxOf(made.map(({ polygon }) => polygon[0]!));
  // More than `AGAINST_M` on any ground that is mapped.
  const more = 8;
  const round = {
    ...{ minX: minX - dx * EXTENT - more, maxX: maxX - dx * EXTENT + more },
    ...{ minY: minY - dy * EXTENT - more, maxY: maxY - dy * EXTENT + more },
  };
  return outlines.flatMap((one) =>
    meets(boxOf(one.polygon.slice(0, 1)), round)
      ? [{ id: one.id, polygon: shift([one.polygon], dx, dy)[0]! }]
      : [],
  );
}
