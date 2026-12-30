import { Matrix4, type Box3 } from 'three';

/** How a model stands about its place: metres to the east, north and up, degrees clockwise seen from
 * above, and times its own size. */
export interface Standing {
  east: number;
  north: number;
  up: number;
  turn: number;
  size: number;
}

/** From the model's own coordinates to the scene's (metres about its place: x east, y up, z south).
 * It turns and grows about the middle of its box, and stands on the lowest point of it. */
export function standingMatrix({ min, max }: Box3, { east, north, up, turn, size }: Standing) {
  return new Matrix4()
    .makeTranslation(east, up, -north)
    .multiply(new Matrix4().makeRotationY((-turn * Math.PI) / 180))
    .multiply(new Matrix4().makeScale(size, size, size))
    .multiply(new Matrix4().makeTranslation(-(min.x + max.x) / 2, -min.y, -(min.z + max.z) / 2));
}
