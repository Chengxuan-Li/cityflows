import { Vector3, type Camera } from 'three';
import type { Bounds } from '../sim/focus';

/** How far from the camera's target a corner of the view reaches at most (a ray at or above the
 * horizon, or one meeting the ground further out). */
export const FOOTPRINT_MAX_M = 6000;

/**
 * TASK-523 (plan Task 8): the box on the ground (world x, y; the scene's x, z) the 3D view sees:
 * each canvas corner's ray meets the ground's plane through the target, no further than `maxM`
 * from the target; a ray at or above the horizon reaches `maxM` along its heading. The camera's
 * matrices must be current (as after a render).
 */
export function groundFootprint(camera: Camera, target: Vector3, maxM = FOOTPRINT_MAX_M): Bounds {
  let minX = target.x,
    minY = target.z,
    maxX = target.x,
    maxY = target.z;
  const ray = new Vector3();
  for (const [x, y] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ] as const) {
    ray.set(x, y, 0.5).unproject(camera).sub(camera.position);
    let dx: number, dz: number;
    if (ray.y < -1e-9) {
      const t = (target.y - camera.position.y) / ray.y;
      dx = camera.position.x + ray.x * t - target.x;
      dz = camera.position.z + ray.z * t - target.z;
    } else {
      dx = ray.x;
      dz = ray.z;
      const length = Math.hypot(dx, dz) || 1;
      dx = (dx / length) * maxM;
      dz = (dz / length) * maxM;
    }
    const reach = Math.hypot(dx, dz);
    if (reach > maxM) {
      dx *= maxM / reach;
      dz *= maxM / reach;
    }
    minX = Math.min(minX, target.x + dx);
    maxX = Math.max(maxX, target.x + dx);
    minY = Math.min(minY, target.z + dz);
    maxY = Math.max(maxY, target.z + dz);
  }
  return { minX, minY, maxX, maxY };
}
