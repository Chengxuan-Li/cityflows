import type { TurbineSite } from '../../../render3d/turbines';

/** Tiled region, step 3: what a `turbines` tile holds (build.ts makes it, view.ts draws it). */

export const TURBINES = 'turbines';
export const SITE_FLOATS = 8;

/** The sites of a tile's `sites` array, placed at its corner. */
export function sitesOf(array: ArrayLike<number>, origin: { x: number; z: number }): TurbineSite[] {
  const out: TurbineSite[] = [];
  for (let k = 0; k < array.length; k += SITE_FLOATS)
    out.push({
      x: array[k]! + origin.x,
      z: array[k + 1]! + origin.z,
      groundY: array[k + 2]!,
      baseY: array[k + 3]!,
      hubM: array[k + 4]!,
      rotorM: array[k + 5]!,
      phase: array[k + 6]!,
      jitterRad: array[k + 7]!,
    });
  return out;
}
