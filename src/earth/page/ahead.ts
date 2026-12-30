/** Where the camera will be in a moment, from how it moved until now. While it moves in fast most
 * of what is in view leaves it before it could be built: only what will still be seen is worth the
 * work. Pure numbers. */
import type { Camera } from '../contract';
import { middleOf } from './footprint';

/** How far ahead: about the time from asking for a tile until it stands, ms. */
const AHEAD_MS = 1200;
/** The movement of the last so many ms counts. */
const PAST_MS = 350;
/** A change of zoom this small in that time is a pan. */
const STEADY = 0.04;
/** No further than so many zooms, and so many views aside. */
const MOST_ZOOM = 2;
const MOST_VIEWS = 0.5;

const SIDE = 2 ** 14;
type Seen = { at: number; x: number; y: number; zoom: number };

const lonOf = (x: number) => (x / SIDE) * 360 - 180;
const latOf = (y: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * Math.max(0, Math.min(SIDE, y))) / SIDE))) * 180) /
  Math.PI;

export class Ahead {
  private past: Seen[] = [];

  /** The camera stands still, or jumped. */
  rest() {
    this.past = [];
  }

  /** The camera of `now`, ms, as it will be a moment later; itself while too little is known. */
  of(camera: Camera, now: number): Camera {
    const here: Seen = { at: now, ...middleOf(camera), zoom: camera.zoom };
    this.past = [...this.past.filter(({ at }) => now - at <= PAST_MS), here];
    const [first] = this.past as [Seen];
    const took = now - first.at;
    if (took < 50) return camera;
    const steps = AHEAD_MS / took;
    const zoomed = here.zoom - first.zoom;
    const more = Math.max(-MOST_ZOOM, Math.min(MOST_ZOOM, zoomed * steps));
    // A tile's side is so many pixels.
    const most = (MOST_VIEWS * camera.widthPx) / (512 * 2 ** (camera.zoom - 14));
    const held = (n: number) => Math.max(-most, Math.min(most, n));
    let [dx, dy] = [(here.x - first.x) * steps, (here.y - first.y) * steps];
    if (Math.abs(zoomed) > STEADY) {
      // A zoom leaves one place on the ground where it is, under the pointer: from two views it is
      // known, and the middle goes on towards it.
      const shrunk = 2 ** -zoomed;
      const still = (from: number, to: number) => (to - shrunk * from) / (1 - shrunk);
      const on = 1 - 2 ** -more;
      dx = (still(first.x, here.x) - here.x) * on;
      dy = (still(first.y, here.y) - here.y) * on;
    }
    return {
      ...camera,
      zoom: camera.zoom + more,
      lon: lonOf(here.x + held(dx)),
      lat: latOf(here.y + held(dy)),
    };
  }
}
