// Prototype (not for main): one smooth flight of the camera from where it is to a place, over the
// globe and into the 3D view alike. The path is plain numbers; the page drives the side it shows.
import type { GeoPose } from './handover';

const rad = Math.PI / 180;
const EARTH_R = 6378137;
const STEPS = 64;

/** The shorter way round, degrees. */
const turn = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;

const unit = (share: number) => Math.min(1, Math.max(0, share));
/** The share of the path at a share of the time: slow at both ends. */
const eased = (share: number) => {
  const t = unit(share);
  return t * t * (3 - 2 * t);
};

/** The path from one camera to another. Its distance changes by ratios and rises on the way until
 * the whole way is about in view; it goes over the ground in proportion to that distance, so that
 * the picture moves evenly. */
export function flightPath(from: GeoPose, to: GeoPose) {
  const dLon = turn(from.lon, to.lon),
    dLat = to.lat - from.lat;
  const midLat = ((from.lat + to.lat) / 2) * rad;
  const way = EARTH_R * rad * Math.hypot(dLon * Math.cos(midLat), dLat);
  const a = Math.log(from.distance),
    b = Math.log(to.distance);
  const rise = Math.max(0, Math.log(Math.max(1, way)) - Math.max(a, b));
  const logAt = (s: number) => a + (b - a) * s + rise * 4 * s * (1 - s);
  /** Where the path is the highest: its distance's logarithm is a parabola. */
  const top = rise ? unit(0.5 + (b - a) / (8 * rise)) : Number(b > a);
  /** The share of the way that is behind at each step. */
  const behind = [0];
  for (let i = 0; i < STEPS; i++) behind.push(behind[i]! + Math.exp(logAt((i + 0.5) / STEPS)));
  const wayAt = (s: number) => {
    const i = Math.min(STEPS - 1, Math.floor(s * STEPS));
    return (behind[i]! + (behind[i + 1]! - behind[i]!) * (s * STEPS - i)) / behind[STEPS]!;
  };
  return {
    /** The camera's largest distance on the way, metres. */
    highestM: Math.exp(logAt(top)),
    /** Whether the highest point is behind at a share of the time. */
    pastTop: (share: number) => eased(share) >= top,
    /** Milliseconds: longer the more the picture changes. */
    ms: Math.min(9000, 2500 + 600 * (Math.abs(b - a) + 2 * rise)),
    at(share: number): GeoPose {
      const t = unit(share);
      if (t === 1) return { ...to };
      const s = eased(t),
        w = wayAt(s);
      return {
        lon: turn(0, from.lon + dLon * w),
        lat: from.lat + dLat * w,
        distance: Math.exp(logAt(s)),
        pitch: from.pitch + (to.pitch - from.pitch) * s,
        bearing: from.bearing + turn(from.bearing, to.bearing) * s,
      };
    },
  };
}
