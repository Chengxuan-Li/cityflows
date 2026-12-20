/**
 * Traffic cells, the demo camera (note section 20): a virtual perspective camera over the cells
 * map whose view decides which cells show their records as puppets, while the owner's own view
 * only watches. All of it is display state on the page: it never reaches a decision of the run.
 *
 * World frame as the map's: x east, y south, metres. `headingDeg` is a compass bearing (0 north,
 * 90 east); `pitchDeg` the optical axis below the horizon (90 straight down).
 */
import type { Vec2 } from '../geo/vec2';

export interface DemoCameraPose {
  x: number;
  y: number;
  heightM: number;
  headingDeg: number;
  pitchDeg: number;
}

/** The camera's lens: 70 degrees across, 45 up and down. */
export const DEMO_HFOV_DEG = 70;
export const DEMO_VFOV_DEG = 45;
/** The near zone: the footprint up to this far ahead of the camera's ground point. */
export const DEMO_NEAR_M = 500;
/** Above this height nothing is activated. */
export const DEMO_CUTOFF_M = 1200;
/** A cell out of the near zone stays activated this long (wall time). */
export const DEMO_HOLD_MS = 3000;
/** How far the footprint reaches at most (a view near the horizon). */
const FAR_LIMIT_M = 30_000;
const DEG = Math.PI / 180;

const forward = (headingDeg: number): Vec2 => ({
  x: Math.sin(headingDeg * DEG),
  y: -Math.cos(headingDeg * DEG),
});

/** A point `ahead` metres along the heading and `right` metres to its right of the ground point. */
function local(pose: DemoCameraPose, ahead: number, right: number): Vec2 {
  const f = forward(pose.headingDeg);
  // Right of the heading, with y south: (-f.y, f.x).
  return { x: pose.x + f.x * ahead - f.y * right, y: pose.y + f.y * ahead + f.x * right };
}

/** Where a ray `depressionDeg` below the horizon (in the camera's vertical plane) meets the ground,
 * ahead of the ground point (behind it past 90 degrees), and half the footprint's width there. */
function groundRow(pose: DemoCameraPose, depressionDeg: number, offAxisDeg: number) {
  const a = Math.max(depressionDeg, 0.5) * DEG;
  const ahead = Math.min(FAR_LIMIT_M, pose.heightM / Math.tan(a));
  // The depth along the optical axis gives the half width of a pinhole camera's row.
  const slant = Math.min(FAR_LIMIT_M, pose.heightM / Math.sin(a));
  const half = slant * Math.cos(offAxisDeg * DEG) * Math.tan((DEMO_HFOV_DEG / 2) * DEG);
  return { ahead, half };
}

/** The camera's view on the ground (a trapezoid: near left, near right, far right, far left) and
 * its near zone (that trapezoid cut at `DEMO_NEAR_M` ahead; empty when the whole view lies
 * beyond it). */
export function demoFootprint(pose: DemoCameraPose) {
  const half = DEMO_VFOV_DEG / 2;
  const near = groundRow(pose, pose.pitchDeg + half, half);
  const far = groundRow(pose, pose.pitchDeg - half, half);
  const trapezoid = [
    local(pose, near.ahead, -near.half),
    local(pose, near.ahead, near.half),
    local(pose, far.ahead, far.half),
    local(pose, far.ahead, -far.half),
  ];
  let zone: Vec2[] = [];
  if (near.ahead < DEMO_NEAR_M) {
    const cutAhead = Math.min(far.ahead, DEMO_NEAR_M);
    const t = far.ahead > near.ahead ? (cutAhead - near.ahead) / (far.ahead - near.ahead) : 1;
    const cutHalf = near.half + (far.half - near.half) * t;
    zone = [
      local(pose, near.ahead, -near.half),
      local(pose, near.ahead, near.half),
      local(pose, cutAhead, cutHalf),
      local(pose, cutAhead, -cutHalf),
    ];
  }
  return { trapezoid, zone };
}

/** The footprint's bounding box: the snapshots' view (`coarseView`) while the demo runs. */
export function demoBounds(pose: DemoCameraPose) {
  const { trapezoid } = demoFootprint(pose);
  const xs = trapezoid.map((p) => p.x).concat(pose.x);
  const ys = trapezoid.map((p) => p.y).concat(pose.y);
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
}

/** Whether two convex polygons overlap (separating axes; touching counts). */
export function convexOverlap(a: readonly Vec2[], b: readonly Vec2[]) {
  if (!a.length || !b.length) return false;
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!,
        q = poly[(i + 1) % poly.length]!;
      const nx = q.y - p.y,
        ny = p.x - q.x;
      if (!nx && !ny) continue;
      let aMin = Infinity,
        aMax = -Infinity,
        bMin = Infinity,
        bMax = -Infinity;
      for (const v of a) {
        const d = v.x * nx + v.y * ny;
        aMin = Math.min(aMin, d);
        aMax = Math.max(aMax, d);
      }
      for (const v of b) {
        const d = v.x * nx + v.y * ny;
        bMin = Math.min(bMin, d);
        bMax = Math.max(bMax, d);
      }
      if (aMax < bMin || bMax < aMin) return false;
    }
  return true;
}

/** The cells whose hull (convex, by cell) meets the camera's near zone, none above the cut-off. */
export function cellsInNearZone(pose: DemoCameraPose, hulls: readonly (readonly Vec2[])[]) {
  const inside: number[] = [];
  if (pose.heightM >= DEMO_CUTOFF_M) return inside;
  const { zone } = demoFootprint(pose);
  if (!zone.length) return inside;
  hulls.forEach((hull, c) => {
    if (hull.length && convexOverlap(hull, zone)) inside.push(c);
  });
  return inside;
}

/** The activated cells with hysteresis: a cell activates as it enters the near zone and stays
 * until it has been out of it `DEMO_HOLD_MS`; above the cut-off none at once. `lastInMs`: by
 * cell, when it was last inside (updated in place). Returns the activated cells, ascending. */
export function activateCells(
  lastInMs: Map<number, number>,
  inside: readonly number[],
  nowMs: number,
  aboveCutoff: boolean,
): number[] {
  if (aboveCutoff) {
    lastInMs.clear();
    return [];
  }
  for (const c of inside) lastInMs.set(c, nowMs);
  for (const [c, at] of lastInMs) if (nowMs - at > DEMO_HOLD_MS) lastInMs.delete(c);
  return [...lastInMs.keys()].sort((a, b) => a - b);
}

/** A stop of the tour: where the camera is at `atS` seconds into the loop. */
interface TourStop extends DemoCameraPose {
  atS: number;
  /** The leg from here runs at an even pace (a cruise), not eased in and out. */
  cruise?: boolean;
}

/** The scripted tour of the Lübeck region, 100 s a loop, low most of the time: it opens over the
 * old town at 500 m; down to street height and along Schwartauer Allee; across to Bad Schwartau
 * and along its Lübecker Straße; then up to 3,500 m, above the cut-off, for a short while
 * (nothing activated), and back down to the start. Other places fly the same shape round their
 * own middle (`tourFor`). */
const LUEBECK_TOUR: TourStop[] = [
  { atS: 0, x: -900, y: 150, heightM: 500, headingDeg: -30, pitchDeg: 55 },
  { atS: 8, x: -1900, y: 120, heightM: 90, headingDeg: 20, pitchDeg: 30 },
  { atS: 14, x: -1857, y: -107, heightM: 60, headingDeg: 22, pitchDeg: 28, cruise: true },
  { atS: 19, x: -1703, y: -480, heightM: 60, headingDeg: 32, pitchDeg: 28, cruise: true },
  { atS: 24, x: -1480, y: -835, heightM: 60, headingDeg: 8, pitchDeg: 28, cruise: true },
  { atS: 29, x: -1427, y: -1240, heightM: 60, headingDeg: 13, pitchDeg: 28, cruise: true },
  { atS: 34, x: -1332, y: -1651, heightM: 60, headingDeg: 35, pitchDeg: 28 },
  { atS: 39, x: -1093, y: -1998, heightM: 120, headingDeg: 20, pitchDeg: 35 },
  { atS: 50, x: -600, y: -4250, heightM: 600, headingDeg: 15, pitchDeg: 45 },
  { atS: 56, x: -552, y: -4408, heightM: 80, headingDeg: 16, pitchDeg: 30, cruise: true },
  { atS: 61, x: -411, y: -4889, heightM: 80, headingDeg: 25, pitchDeg: 30, cruise: true },
  { atS: 66, x: -224, y: -5297, heightM: 80, headingDeg: 18, pitchDeg: 30, cruise: true },
  { atS: 71, x: -95, y: -5678, heightM: 80, headingDeg: 18, pitchDeg: 30 },
  { atS: 82, x: -400, y: -1800, heightM: 3500, headingDeg: 0, pitchDeg: 70 },
  { atS: 90, x: -400, y: -1800, heightM: 3500, headingDeg: 0, pitchDeg: 70 },
  { atS: 100, x: -900, y: 150, heightM: 500, headingDeg: -30, pitchDeg: 55 },
];
export const DEMO_TOUR_S = LUEBECK_TOUR.at(-1)!.atS;

/** The tour for a place whose nodes span `extent`: Lübeck's where the region is (its extent
 * holds the old town), else the same shape moved to the place's middle. */
export function tourFor(extent: { minX: number; minY: number; maxX: number; maxY: number }) {
  const holds = extent.minX < -2000 && extent.maxX > 0 && extent.minY < -5700 && extent.maxY > 200;
  if (holds) return LUEBECK_TOUR;
  const cx = (extent.minX + extent.maxX) / 2 + 400;
  const cy = (extent.minY + extent.maxY) / 2 + 1800;
  return LUEBECK_TOUR.map((stop) => ({ ...stop, x: stop.x + cx, y: stop.y + cy }));
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const turn = (from: number, to: number, t: number) => {
  const delta = ((((to - from) % 360) + 540) % 360) - 180;
  return from + delta * t;
};

/** The camera on `tour` at `timeS` (looped): positions eased between stops, height
 * geometrically. */
export function tourPose(timeS: number, tour: readonly TourStop[] = LUEBECK_TOUR): DemoCameraPose {
  const length = tour.at(-1)!.atS;
  const t = ((timeS % length) + length) % length;
  let i = 0;
  while (i < tour.length - 2 && tour[i + 1]!.atS <= t) i++;
  const a = tour[i]!,
    b = tour[i + 1]!;
  const linear = Math.min(1, Math.max(0, (t - a.atS) / Math.max(1e-9, b.atS - a.atS)));
  const k = a.cruise ? linear : smooth(linear);
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    heightM: a.heightM * (b.heightM / a.heightM) ** k,
    headingDeg: turn(a.headingDeg, b.headingDeg, k),
    pitchDeg: a.pitchDeg + (b.pitchDeg - a.pitchDeg) * k,
  };
}
