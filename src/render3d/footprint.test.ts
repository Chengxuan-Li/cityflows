import { PerspectiveCamera, Vector3 } from 'three';
import { expect, test } from 'vitest';
import { FOOTPRINT_MAX_M, groundFootprint } from './footprint';

// TASK-523 (plan Task 8): the 3D view's box on the ground, for the simulation's focus.

function camera(target: Vector3, distanceM: number, pitchDeg: number) {
  const c = new PerspectiveCamera(45, 1.5, 0.2, 50000);
  const pitch = (pitchDeg * Math.PI) / 180;
  // Pitch from the ground: 90 looks straight down; the camera is south of its target (+z).
  c.position.set(
    target.x,
    target.y + distanceM * Math.sin(pitch),
    target.z + distanceM * Math.cos(pitch),
  );
  c.lookAt(target);
  c.updateMatrixWorld();
  c.updateProjectionMatrix();
  return c;
}

test('looking straight down, the footprint is the view on the ground', () => {
  const target = new Vector3(1000, 0, 2000);
  const box = groundFootprint(camera(target, 800, 89.999), target);
  const halfY = 800 * Math.tan((22.5 * Math.PI) / 180);
  expect(box.maxY - box.minY).toBeCloseTo(2 * halfY, 0);
  expect(box.maxX - box.minX).toBeCloseTo(2 * halfY * 1.5, 0);
  expect((box.minX + box.maxX) / 2).toBeCloseTo(1000, 1);
  expect((box.minY + box.maxY) / 2).toBeCloseTo(2000, 1);
});

test('a tilted view reaches no further than the cap, even above the horizon', () => {
  const target = new Vector3(0, 20, 0);
  // Pitched 10 degrees: the view's top half looks above the horizon.
  const tilted = camera(target, 500, 10);
  const box = groundFootprint(tilted, target);
  for (const v of [box.minX, box.maxX, box.minY, box.maxY])
    expect(Math.abs(v)).toBeLessThanOrEqual(FOOTPRINT_MAX_M + 1e-6);
  // It looks north (towards -z): the top corners, above the horizon, go out to the cap along
  // their headings; the near edge is close by.
  expect(Math.hypot(box.maxX, box.minY)).toBeCloseTo(FOOTPRINT_MAX_M, 0);
  expect(box.minY).toBeLessThan(-FOOTPRINT_MAX_M / 2);
  expect(box.maxY).toBeGreaterThan(0);
  expect(box.maxY).toBeLessThan(500);
  // A steeper view sees a smaller box.
  const steep = groundFootprint(camera(target, 500, 50), target);
  expect(steep.maxY - steep.minY).toBeLessThan(box.maxY - box.minY);
  expect(steep.minY).toBeGreaterThan(-FOOTPRINT_MAX_M);
});
