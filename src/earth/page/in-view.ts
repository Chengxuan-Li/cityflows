/** Which buildings of the tiles in view are themselves in view, so that a count says what it is: a
 * tile is some 1.6 km wide in Freiburg, and most of one can lie beside the picture. */
import type { Vec2 } from '../../geo/vec2';
import { mappedHeightM } from '../../render/building-height';
import {
  TILE_Z,
  frameOf,
  type Buildings,
  type Camera,
  type TileFeatures,
  type TileId,
} from '../contract';
import { footprint, middleOf } from './footprint';
import { mappedRoofs } from './mapped-roofs';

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
    let [left, right] = [false, false];
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i]!,
        b = outline[(i + 1) % outline.length]!;
      const side = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
      left ||= side > 0;
      right ||= side < 0;
    }
    return !(left && right);
  };
}

export function buildingsOf(tile: TileFeatures): Buildings {
  const roofs = mappedRoofs(tile);
  const refs: string[] = [],
    middles: number[] = [],
    mapped: number[] = [];
  for (const feature of tile.features) {
    if (feature.kind !== 'area' || feature.class !== 'building') continue;
    if (!feature.ref || !feature.rings[0]) continue;
    const { x, y } = middleOfRing(feature.rings[0]);
    refs.push(feature.ref);
    middles.push(x, y);
    const pieces = [feature, ...(feature.parts ?? [])];
    const coloured = pieces.some(
      (p) => p.colour || p.material || p.roof?.colour || p.roof?.material,
    );
    mapped.push(
      (roofs.has(feature.ref) ? 1 : 0) |
        (pieces.some((p) => mappedHeightM(p) !== undefined) ? 2 : 0) |
        (coloured ? 4 : 0),
    );
  }
  return {
    refs,
    middles: Float32Array.from(middles),
    mapped: Uint8Array.from(mapped),
  };
}
