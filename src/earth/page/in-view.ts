/** Which buildings of the tiles in view are themselves in view, so that a count says what it is: a
 * tile is some 1.6 km wide in Freiburg, and most of one can lie beside the picture. */
import type { Vec2 } from '../../geo/vec2';
import { TILE_Z, frameOf, type Camera, type TileFeatures, type TileId } from '../contract';
import { footprint, middleOf } from './footprint';

const SIDE = 2 ** TILE_Z;

/** The middle of a building's outline, as its frame has it: metres, x east, y south. */
export function middleOfRing(ring: readonly Vec2[]): Vec2 {
  const xs = ring.map(({ x }) => x),
    ys = ring.map(({ y }) => y);
  const middle = (of: number[]) => (Math.min(...of) + Math.max(...of)) / 2;
  return { x: middle(xs), y: middle(ys) };
}

/** Tells whether a point of a tile's frame is on the ground that the camera sees. */
export function groundInView(camera: Camera) {
  const outline = footprint(camera);
  const { x: near } = middleOf(camera);
  return (tile: TileId, { x: east, y: south }: Vec2) => {
    const { sideM } = frameOf(tile);
    const y = tile.y + 0.5 + south / sideM;
    let x = tile.x + 0.5 + east / sideM;
    // The copy of the world that the camera is over.
    x += Math.round((near - x) / SIDE) * SIDE;
    // Inside a convex outline a point is on the same side of every edge.
    const sides = outline.map((a, i) => {
      const b = outline[(i + 1) % outline.length]!;
      return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    });
    return sides.every((side) => side >= 0) || sides.every((side) => side <= 0);
  };
}

export type Middles = ReadonlyMap<string, Vec2>;

/** The middle of each building of a tile, by its ref. */
export const middlesOf = ({ features }: TileFeatures): Middles =>
  new Map(
    features.flatMap((feature) =>
      feature.kind === 'area' && feature.class === 'building' && feature.ref && feature.rings[0]
        ? [[feature.ref, middleOfRing(feature.rings[0])] as const]
        : [],
    ),
  );
