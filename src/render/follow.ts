// TASK-710: the camera following a moving vehicle, in 2D and 3D: what can be followed, the glide
// onto it, the chase view's turn behind it, and when labels are placed while it carries the
// camera. The views place the camera; these are the rules they share.
import type { Pick } from './types';

/** A vehicle the camera can follow: a road vehicle, a train (tram, S-Bahn, main line) or an
 * aircraft. */
export type FollowTarget = Extract<Pick, { kind: 'vehicle' | 'train' | 'aircraft' }>;

export const followTargetOf = (pick: Pick | null): FollowTarget | null =>
  pick?.kind === 'vehicle' || pick?.kind === 'train' || pick?.kind === 'aircraft' ? pick : null;

/** The same vehicle (a selection is copied after an edit; its kind and id stay). */
export const sameFollow = (a: Pick | null, b: Pick | null) =>
  !!a && !!b && a.kind === b.kind && 'id' in a && 'id' in b && a.id === b.id;

/** Where a followed vehicle is drawn in the frame: ground place (x east, y south), height above
 * the city's datum, heading (radians from east towards south) and speed. */
export interface FollowPose {
  x: number;
  y: number;
  heightM: number;
  heading: number;
  speedMps: number;
}

/** A pose carried on along its heading at its speed for `seconds` (negative: back), at most a
 * second either way. Trains drawn from the run's snapshots step from one to the next (about 12 a
 * second); the camera follows them carried to the shown moment instead, so the view glides. */
export function carried(pose: FollowPose, seconds: number): FollowPose {
  const s = Math.max(-1, Math.min(1, seconds)) * pose.speedMps;
  return {
    ...pose,
    x: pose.x + s * Math.cos(pose.heading),
    y: pose.y + s * Math.sin(pose.heading),
  };
}

/** The time constant of the glide from where the view was onto the vehicle, in seconds: after a
 * second about 2 % of the way is left. Then the view holds the vehicle exactly. */
export const followGlideS = 0.25;
/** The lag below which the glide is done, in metres. */
export const followSnapM = 0.01;

/** The share of the glide's lag left after `dtS` seconds (the same at any frame rate). */
export const glideLeft = (dtS: number) => Math.exp(-Math.max(0, dtS) / followGlideS);

/** A pan of the view by this many pixels takes it from the followed vehicle (a touch's pinch moves
 * the view a little as it zooms). */
export const followPanPx = 6;

/** The time constant of the chase view's turn behind the vehicle, in seconds: slow enough that a
 * turn at a junction swings the view round, not snaps it. */
export const chaseTurnS = 1.2;

/** The chase view's azimuth after `dtS`: the direction from the vehicle to the camera on the
 * ground, as atan2(dy, dx) in the map's frame, turned towards behind the vehicle (`heading` +
 * pi) the short way round. */
export function chaseAzimuth(azimuth: number, heading: number, dtS: number) {
  let delta = (heading + Math.PI - azimuth) % (2 * Math.PI);
  if (delta > Math.PI) delta -= 2 * Math.PI;
  if (delta <= -Math.PI) delta += 2 * Math.PI;
  return azimuth + delta * (1 - Math.exp(-Math.max(0, dtS) / chaseTurnS));
}

/** While a moving vehicle carries the camera, the labels are placed again at most this often (in
 * milliseconds)... */
export const followLabelMs = 1500;
/** ...and only once the view has moved this many pixels since they were last placed. */
export const followLabelPx = 120;
/** A vehicle that has not carried the camera for this long stands: the labels settle as for a
 * still camera. */
export const followStillMs = 250;

/** When the labels are placed while the camera follows a vehicle. Labels are not placed while the
 * camera moves (Labels3D, da3fe374), and a followed vehicle moves it for minutes: never placed,
 * the labels the vehicle drives towards would never show; placed whenever slow enough, they would
 * be placed every few frames, tens of milliseconds each on a large city. So while the vehicle
 * carries the camera the labels are held (`hold`, as during a drag) and placed (`place`) once
 * `followLabelMs` has passed and the view has moved `followLabelPx`; a vehicle that stands lets
 * them settle by the usual rule. */
export class FollowLabels {
  private placedAt = -Infinity;
  private placedX = NaN;
  private placedY = NaN;
  private carriedAt = -Infinity;

  /** The frame at `now` (ms): `carried`, whether the vehicle moved the camera in it; `x`, `y`, the
   * view's centre on the ground; `metresPerPx` at that centre. */
  frame(now: number, carried: boolean, x: number, y: number, metresPerPx: number) {
    if (carried) this.carriedAt = now;
    const hold = now - this.carriedAt < followStillMs;
    const driftPx = Number.isNaN(this.placedX)
      ? Infinity
      : Math.hypot(x - this.placedX, y - this.placedY) / Math.max(1e-9, metresPerPx);
    const place = hold && now - this.placedAt >= followLabelMs && driftPx >= followLabelPx;
    return { hold, place };
  }

  /** The labels were placed at `now` for the view centred at `x`, `y`. */
  placed(now: number, x: number, y: number) {
    this.placedAt = now;
    this.placedX = x;
    this.placedY = y;
  }
}
