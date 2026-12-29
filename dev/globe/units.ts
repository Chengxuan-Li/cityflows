// Prototype (not for main): the ground of a unit of near detail: a zoom-14 tile, or a quarter of one. It
// is what both halves of the work on it go by, so it knows nothing of the importer. The rules by which
// units beside each other agree are in seams.ts. No DOM, no three.js.
import type { Vec2 } from '../../src/geo/vec2';
import { EXTENT, type TileId } from './overture';

/** Units: west, north, east, south. */
export type Box = [number, number, number, number];

/** The ground of a unit: a tile, or a quarter of it (0 north-west, 1 north-east, 2 south-west, 3
 * south-east). */
export function boxOfUnit({ x, y }: TileId, quarter?: number): Box {
  if (quarter === undefined) return [x * EXTENT, y * EXTENT, (x + 1) * EXTENT, (y + 1) * EXTENT];
  const half = EXTENT / 2;
  const [west, north] = [(2 * x + (quarter & 1)) * half, (2 * y + (quarter >> 1)) * half];
  return [west, north, west + half, north + half];
}

/** Steps to a unit of the lattice on which places are compared: 1 to 2 cm. */
const STEPS = 32;

/** A place in the world, in units, on that lattice. Two builds of the same street round origins of
 * their own have a lamp of it a hair apart: rounded, one that lies on the line between them is the same
 * number for both, since the edges of all units are on the lattice. */
export const settled = ({ x, y }: Vec2): Vec2 => ({
  x: Math.round(x * STEPS) / STEPS,
  y: Math.round(y * STEPS) / STEPS,
});

/** Whether a settled place belongs to a unit. Its west and north edges do, the others do not, so that
 * every place on Earth belongs to one tile, and to one quarter. */
export const holds = ([west, north, east, south]: Box, { x, y }: Vec2) =>
  x >= west && x < east && y >= north && y < south;

export const boxOf = (points: readonly Vec2[]) => {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y } of points) {
    if (x < box.minX) box.minX = x;
    if (y < box.minY) box.minY = y;
    if (x > box.maxX) box.maxX = x;
    if (y > box.maxY) box.maxY = y;
  }
  return box;
};
export type Limits = ReturnType<typeof boxOf>;

export const meets = (a: Limits, [west, north, east, south]: Box) =>
  a.maxX >= west && a.minX <= east && a.maxY >= north && a.minY <= south;

/** A unit reads nothing further than this from the middle of its tile, metres: the importer takes 50 square
 * kilometres. */
export const MOST_M = 3500;

/** The ground whose facts a unit reads. */
export interface Region {
  own: Box;
  /** The unit with its margin. */
  near: Box;
  /** Boxes along what crosses its edge and is followed past the margin. */
  along: Box[];
  /** The box round them all. */
  read: Box;
}
