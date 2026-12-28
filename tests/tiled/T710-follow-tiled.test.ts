import { PerspectiveCamera, Vector3 } from 'three';
import type { MapControls } from 'three/addons/controls/MapControls.js';
import { expect, test } from 'vitest';
import { followLabelMs, type FollowPose } from '../../src/render/follow';
import { createCameraFollow } from '../../src/tiled/follow-camera';

// TASK-710 (the A2 port): the tiled 3D view's camera following a vehicle.

const heightPx = 900;
function rig() {
  const camera = new PerspectiveCamera(45, 16 / 9, 1, 50_000);
  const controls = { target: new Vector3(0, 0, 0) } as unknown as MapControls;
  // 300 m back to the south and 300 m up: 45 degrees, bearing 0.
  camera.position.set(0, 300, 300);
  camera.lookAt(controls.target);
  return { camera, controls, follow: createCameraFollow(camera, controls) };
}
/** A car driving east at 10 m/s from (500, -200), 2 m up, at `t` seconds. */
const car = (t: number): FollowPose => ({
  x: 500 + 10 * t,
  y: -200,
  heightM: 2,
  heading: 0,
  speedMps: 10,
});

test('T710 the tiled camera glides onto the vehicle and keeps the distance, pitch and bearing', () => {
  const { camera, controls, follow } = rig();
  for (let k = 0; k <= 4 * 60; k++)
    follow.move(car(k / 60), (1000 * k) / 60, false, false, heightPx);
  const at = car(4);
  expect(controls.target.distanceTo(new Vector3(at.x, at.heightM, at.y))).toBeLessThan(0.01);
  const offset = camera.position.clone().sub(controls.target);
  expect(offset.x).toBeCloseTo(0, 6);
  expect(offset.y).toBeCloseTo(300, 6);
  expect(offset.z).toBeCloseTo(300, 6);
  // While it carries the camera the labels are held, and placed about every followLabelMs.
  expect(follow.hold).toBe(true);
});

test('T710 the tiled chase view turns behind the heading; a pan ends the follow', () => {
  const { camera, controls, follow } = rig();
  for (let k = 0; k <= 8 * 60; k++)
    follow.move(car(k / 60), (1000 * k) / 60, true, false, heightPx);
  const offset = camera.position.clone().sub(controls.target);
  // Heading east: the camera west of the car, as high and as far as before.
  expect(offset.x).toBeLessThan(-299);
  expect(Math.abs(offset.z)).toBeLessThan(5);
  expect(offset.length()).toBeCloseTo(Math.hypot(300, 300), 3);
  // Held by the user, the chase leaves the bearing alone.
  const before = camera.position.clone().sub(controls.target);
  follow.move({ ...car(9), heading: Math.PI / 2 }, 9000, true, true, heightPx);
  const held = camera.position.clone().sub(controls.target);
  expect(held.distanceTo(before)).toBeLessThan(1e-6);
  // A target moved a few centimetres by the controls is no pan; 20 m is.
  follow.beforeControls();
  controls.target.x += 0.01;
  expect(follow.panned(heightPx)).toBe(false);
  follow.beforeControls();
  controls.target.x += 20;
  expect(follow.panned(heightPx)).toBe(true);
});

test('T710 the tiled follow asks for the labels now and then, not every frame', () => {
  const { follow } = rig();
  let asked = 0;
  for (let k = 0; k <= 9 * 60; k++) {
    const now = (1000 * k) / 60;
    // Fast enough to move the view far between placements.
    follow.move({ ...car(k / 60), x: 500 + 200 * (k / 60) }, now, false, false, heightPx);
    if (follow.takePlace()) {
      asked++;
      follow.placed(now);
    }
  }
  expect(asked).toBeGreaterThanOrEqual(Math.floor(9000 / followLabelMs) - 1);
  expect(asked).toBeLessThanOrEqual(Math.ceil(9000 / followLabelMs));
});
