import { Vector3, type PerspectiveCamera } from 'three';
import type { MapControls } from 'three/addons/controls/MapControls.js';
import {
  chaseAzimuth,
  FollowLabels,
  followPanPx,
  followSnapM,
  glideLeft,
  type FollowPose,
} from '../render/follow';

/**
 * TASK-710 (the A2 port): the tiled 3D view's camera following a vehicle, as the app's 3D view
 * follows one (render3d/scene.ts `applyFollow`, the rules in render/follow.ts): the camera and its
 * target move with the vehicle at its place in the frame, gliding onto it first; the user's
 * distance, pitch and bearing are kept (the chase view turns the bearing behind its heading while
 * the user does not hold the camera); a pan ends it; the labels are held while it carries the
 * camera and placed again now and then (`FollowLabels`).
 */
export function createCameraFollow(camera: PerspectiveCamera, controls: MapControls) {
  let lag: Vector3 | null = null;
  let lastMs = NaN;
  let panPx = 0;
  let labels = new FollowLabels();
  let hold = false;
  let place = false;
  const before = new Vector3();

  return {
    /** A new vehicle (or none): the glide starts again from where the view is. */
    reset() {
      lag = null;
      lastMs = NaN;
      panPx = 0;
      labels = new FollowLabels();
      hold = place = false;
    },
    /** Before the controls' update: what the target is now. */
    beforeControls() {
      before.copy(controls.target);
    },
    /** After the controls' update: whether a pan (the target moved by the user's gesture, zoom to
     * the cursor being off) has taken the view from the vehicle. */
    panned(heightPx: number) {
      const m =
        (2 * camera.position.distanceTo(controls.target) * Math.tan((camera.fov * Math.PI) / 360)) /
        Math.max(1, heightPx);
      panPx += before.distanceTo(controls.target) / m;
      return panPx > followPanPx;
    },
    /** Moves the camera with `pose` at `now` (ms); `held`: the user holds the camera. */
    move(pose: FollowPose, now: number, chase: boolean, held: boolean, heightPx: number) {
      const dtS = Number.isFinite(lastMs) ? Math.min(0.1, (now - lastMs) / 1000) : 0;
      lastMs = now;
      const target = controls.target;
      const at = new Vector3(pose.x, pose.heightM, pose.y);
      if (!lag) lag = target.clone().sub(at);
      else {
        lag.multiplyScalar(glideLeft(dtS));
        if (lag.length() < followSnapM) lag.set(0, 0, 0);
      }
      const next = at.add(lag);
      const offset = camera.position.clone().sub(target);
      let turned = false;
      if (chase && !held) {
        const across = Math.hypot(offset.x, offset.z),
          azimuth = Math.atan2(offset.z, offset.x);
        const turn = chaseAzimuth(azimuth, pose.heading, dtS);
        if (Math.abs(turn - azimuth) * across > 1e-3) {
          offset.set(across * Math.cos(turn), offset.y, across * Math.sin(turn));
          turned = true;
        }
      }
      const carried = next.distanceToSquared(target) > 1e-8;
      if (carried || turned) {
        target.copy(next);
        camera.position.copy(next).add(offset);
        if (turned) camera.lookAt(target);
        camera.updateMatrixWorld();
      }
      const m =
        (2 * offset.length() * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, heightPx);
      const paced = labels.frame(now, carried || turned, next.x, next.z, m);
      hold = paced.hold;
      if (paced.place) place = true;
    },
    /** The labels are held for the follow. */
    get hold() {
      return hold;
    },
    /** Whether the labels should be placed this frame (once asked). */
    takePlace() {
      const p = place;
      place = false;
      return p;
    },
    /** The labels were placed at `now`. */
    placed(now: number) {
      labels.placed(now, controls.target.x, controls.target.z);
    },
  };
}
