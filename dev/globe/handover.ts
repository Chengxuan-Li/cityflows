// Prototype (not for main): the hand-over between the 3D view and MapLibre's globe. Far out the
// globe takes the 3D view's place, at the same camera and through a short fade; nearer, the reverse.
// The numbers and the rule are plain functions; `Handover` runs them on the page, once a frame.

/** The 3D view gives way above this distance of the camera from its target, metres... */
export const GLOBE_ABOVE_M = 150_000;
/** ...and comes back below this one. */
export const VIEW_BELOW_M = 120_000;
export const FADE_MS = 400;
/** The longest wait for the picture of the side that comes, before the fade. */
export const WAIT_MS = 2000;
/** The vertical field of view of both cameras, degrees. */
export const FOV_DEG = 42;

export type Mode = 'globe' | 'view';

/** A camera over the Earth: what it looks at, its distance in true metres there, its pitch above
 * the horizon (90 looks straight down), and the side of the target it stands on: degrees from south
 * towards east. */
export interface GeoPose {
  lon: number;
  lat: number;
  distance: number;
  pitch: number;
  bearing: number;
}

/** MapLibre's camera: pitch from straight down, bearing the compass direction that is up. */
export interface MapCamera {
  lon: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

const rad = Math.PI / 180;
const EARTH_M = 2 * Math.PI * 6378137;
/** Pixels round the equator at zoom 0. */
const MAP_PX = 512;

/** The distance in metres of MapLibre's camera at zoom 0. It stands half the map's height over
 * tan(fov / 2) from the centre, in pixels, and the Earth is `MAP_PX * 2^zoom` pixels round. */
const distanceAtZoom0 = (lat: number, heightPx: number) =>
  ((heightPx / 2 / Math.tan((FOV_DEG / 2) * rad)) * EARTH_M * Math.cos(lat * rad)) / MAP_PX;

export const mapOfPose = (pose: GeoPose, heightPx: number): MapCamera => ({
  lon: pose.lon,
  lat: pose.lat,
  zoom: Math.log2(distanceAtZoom0(pose.lat, heightPx) / pose.distance),
  pitch: 90 - pose.pitch,
  bearing: -pose.bearing,
});

export const poseOfMap = (map: MapCamera, heightPx: number): GeoPose => ({
  lon: map.lon,
  lat: map.lat,
  distance: distanceAtZoom0(map.lat, heightPx) / 2 ** map.zoom,
  pitch: 90 - map.pitch,
  bearing: -map.bearing,
});

/** When one side gives way to the other. A side that a button opened stays until the camera has
 * been on its own side of the threshold: the globe opened over a city is not taken away. */
export class Crossing {
  private mode?: Mode;
  private armed = false;

  /** The side to go to now, if any. `held` keeps the side that is there, until the next crossing. */
  next(mode: Mode, distance: number, held = false): Mode | undefined {
    if (mode !== this.mode) {
      this.mode = mode;
      this.armed = false;
    }
    const beyond = mode === 'view' ? distance > GLOBE_ABOVE_M : distance < VIEW_BELOW_M;
    if (!beyond) this.armed = true;
    else if (held) this.armed = false;
    if (!beyond || !this.armed) return undefined;
    return mode === 'view' ? 'globe' : 'view';
  }

  /** The next crossing counts from here, wherever the camera is: the hand-over to a side is
   * complete, or a flight that shows on it will not rise again (`Handover.follow`). */
  arm(mode: Mode) {
    this.mode = mode;
    this.armed = true;
  }
}

/** One of the two views, as the hand-over drives it (`View` and `Globe`). */
export interface Side {
  readonly element: { style: { display: string; opacity: string; pointerEvents: string } };
  /** Its picture for the last `goTo` is complete enough to show. */
  readonly ready: boolean;
  at(): GeoPose;
  goTo(pose: GeoPose): void;
}

/** How far a camera may be from another and still show the same picture: an angle seen from it, in
 * radians, a quarter of a pixel in a view 900 pixels high. The end of a damped pan changes the pose
 * by less for seconds, and a side that is set again each time would never be ready. */
const STILL = 0.0002;

const same = (a: GeoPose, b: GeoPose) => {
  const turn = (from: number, to: number) => Math.abs(2 * Math.sin(((to - from) * rad) / 2));
  /** The Earth's radius, in distances of the camera. */
  const radius = EARTH_M / (2 * Math.PI) / a.distance;
  return (
    turn(a.lon, b.lon) * Math.cos(a.lat * rad) * radius <= STILL &&
    turn(a.lat, b.lat) * radius <= STILL &&
    Math.abs(a.distance - b.distance) <= STILL * a.distance &&
    turn(a.pitch, b.pitch) <= STILL &&
    turn(a.bearing, b.bearing) <= STILL
  );
};

export interface HandoverOptions {
  view: Side;
  globe: Side;
  /** The side the page shows, whoever chose it. */
  mode: () => Mode;
  /** Makes a side the page's: called at the end of the fade. */
  show: (mode: Mode) => void;
  /** True while the page must not leave the side it shows (a region is being drawn). */
  held?: () => boolean;
}

/** The hand-over on the page. The side that goes leads until the end of the fade: it keeps the
 * pointer, and the side that comes follows its camera. The 3D view lies over the globe, so it is
 * the one that is faded, both ways. */
export class Handover {
  private readonly crossing = new Crossing();
  private move?: { from: Mode; to: Mode; asked: number; fadeAt?: number; pose?: GeoPose };

  constructor(private readonly options: HandoverOptions) {}

  /** The side that shows is on a flight, `share` of its time gone: called before each `update`. The
   * flight may have left from a globe that a button opened near the ground, and no frame may have
   * been drawn where its height arms the crossing: it never rises so far, or the page was hidden
   * then. The crossing is armed here once nothing higher is to come; before that, the 3D view would
   * come only to give way again on the way up. */
  follow(path: { highestM: number; pastTop(share: number): boolean }, share: number) {
    if (path.highestM <= GLOBE_ABOVE_M || path.pastTop(share))
      this.crossing.arm(this.options.mode());
  }

  /** One side is giving way to the other. */
  get moving() {
    return this.move !== undefined;
  }

  /** Called once a frame with the page's clock. */
  update(now: number) {
    const { view, globe } = this.options;
    const mode = this.options.mode();
    const pose = (mode === 'view' ? view : globe).at();
    // A button chose a side in the meantime.
    if (this.move && this.move.from !== mode) this.clear();
    const held = this.options.held?.() ?? false;
    const to = this.crossing.next(mode, pose.distance, held);
    if (!this.move) {
      if (!to) return;
      this.move = { from: mode, to, asked: now };
      view.element.style.display = globe.element.style.display = 'block';
      view.element.style.opacity = to === 'globe' ? '1' : '0';
      if (to === 'view') view.element.style.pointerEvents = 'none';
    }
    const { move } = this;
    const turnedBack =
      move.from === 'view' ? pose.distance < VIEW_BELOW_M : pose.distance > GLOBE_ABOVE_M;
    // Also during the fade: a place entered from the panel, or a region being drawn, ends it.
    if (turnedBack || held) return this.clear();
    const next = move.to === 'view' ? view : globe;
    if (!move.pose || !same(move.pose, pose)) {
      next.goTo(pose);
      move.pose = pose;
    }
    if (move.fadeAt === undefined && (next.ready || now - move.asked >= WAIT_MS)) move.fadeAt = now;
    const share = move.fadeAt === undefined ? 0 : Math.min(1, (now - move.fadeAt) / FADE_MS);
    view.element.style.opacity = String(move.to === 'view' ? share : 1 - share);
    if (share < 1) return;
    this.crossing.arm(move.to);
    this.options.show(move.to);
    this.clear();
  }

  private clear() {
    this.move = undefined;
    for (const { element } of [this.options.view, this.options.globe])
      element.style.display = element.style.opacity = element.style.pointerEvents = '';
  }
}
