import type { Vec2 } from '../geo/vec2';
import { detailBounds, type CompiledCity } from '../network';
import type { ContextFeature } from '../schema';
import type { CityGeometry } from './types';

/**
 * TASK-523 (plan Task 5): the 3D view of a place compiled by detail (one wider than 6 km,
 * `CompiledCity.detail`) builds streets, their paint and furniture, buildings and trees only
 * within this far of the camera's target, and again round the target once it has moved
 * `FOCUS_MOVE_M`. Beyond, the ground and the basemap carry on to the horizon.
 */
export const FOCUS_HALF_M = 2000;
export const FOCUS_MOVE_M = 1000;

export interface Focus {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  centre: Vec2;
}

/** Where the focus is built round: for a low camera, its ground point moved toward its target by
 * up to `reachM`, so a camera looking along a street has its surroundings in the focus, a
 * kilometre in from the edge, and its target too unless that is more than 3 km off. A camera
 * `heightM` over the ground looks down on its target, and from 1,200 m up builds round it; in
 * between the two are mixed. */
export function focusCentre(
  camera: Vec2,
  target: Vec2,
  heightM = 0,
  reachM = FOCUS_HALF_M / 2,
): Vec2 {
  const dx = target.x - camera.x,
    dy = target.y - camera.y;
  const d = Math.hypot(dx, dy);
  if (d <= reachM) return target;
  const low = { x: camera.x + (dx * reachM) / d, y: camera.y + (dy * reachM) / d };
  const t = Math.min(1, Math.max(0, (heightM - 400) / 800));
  const high = t * t * (3 - 2 * t);
  return { x: low.x + (target.x - low.x) * high, y: low.y + (target.y - low.y) * high };
}

export const focusAround = (centre: Vec2, halfM = FOCUS_HALF_M): Focus => ({
  minX: centre.x - halfM,
  minY: centre.y - halfM,
  maxX: centre.x + halfM,
  maxY: centre.y + halfM,
  centre,
});

/** The detail area of a place compiled by detail, as a focus: the 2D view places its trees and
 * street furniture only there, as the walk graph is compiled only there. */
export function detailFocus(city: CompiledCity): Focus | undefined {
  if (!city.detail) return undefined;
  const box = detailBounds(city.detail);
  return { ...box, centre: { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 } };
}

/** Whether the box of `points` meets `focus` (always, without a focus; never, without points). */
export function inFocus(focus: Focus | undefined, points: Iterable<Vec2>): boolean {
  if (!focus) return true;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return minX <= focus.maxX && maxX >= focus.minX && minY <= focus.maxY && maxY >= focus.minY;
}

const featurePoints = (f: ContextFeature): Iterable<Vec2> =>
  f.kind === 'area' ? f.rings[0]! : f.kind === 'line' ? f.line : [f.pos];

/** Each feature's box (min x, min y, max x, max y), once per feature list: a refocus filters a
 * region's features several times (TASK-523), and walking every point of each was half a second. */
const featureBoxes = new WeakMap<readonly ContextFeature[], Float64Array>();
function boxesOf(features: readonly ContextFeature[]) {
  let boxes = featureBoxes.get(features);
  if (boxes) return boxes;
  boxes = new Float64Array(features.length * 4);
  for (let i = 0; i < features.length; i++) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of featurePoints(features[i]!)) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    boxes.set([minX, minY, maxX, maxY], i * 4);
  }
  featureBoxes.set(features, boxes);
  return boxes;
}

/** `source` with only the context features that meet `focus` (as `inFocus` tests each). */
export function focusSource(source: CityGeometry, focus: Focus | undefined): CityGeometry {
  if (!focus || !source.context) return source;
  const boxes = boxesOf(source.context.features);
  return {
    ...source,
    context: {
      ...source.context,
      features: source.context.features.filter(
        (_, i) =>
          boxes[i * 4]! <= focus.maxX &&
          boxes[i * 4 + 2]! >= focus.minX &&
          boxes[i * 4 + 1]! <= focus.maxY &&
          boxes[i * 4 + 3]! >= focus.minY,
      ),
    },
  };
}

/** The trees and street furniture of `placeDetails` that stand in `focus`. */
export function focusDetails<T extends Details>(details: T, focus: Focus | undefined): T {
  const steps = focusDetailsSteps(details, focus);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

type Details = {
  trees: { trees: readonly { pos: Vec2 }[] };
  street: {
    lamps: readonly { pos: Vec2 }[];
    signs: readonly { pos: Vec2 }[];
    curbs: readonly { points: Vec2[] }[];
  };
};

/** `focusDetails` a few thousand at a time (render3d/steps.ts): a refocus does it while the
 * last focus draws. */
export function* focusDetailsSteps<T extends Details>(
  details: T,
  focus: Focus | undefined,
): Generator<unknown, T, unknown> {
  if (!focus) return details;
  const near = (p: Vec2) =>
    p.x >= focus.minX && p.x <= focus.maxX && p.y >= focus.minY && p.y <= focus.maxY;
  function* keep<I>(items: readonly I[], test: (item: I) => boolean) {
    const kept: I[] = [];
    for (let i = 0; i < items.length; i++) {
      if (i % 8000 === 7999) yield 'focusing';
      if (test(items[i]!)) kept.push(items[i]!);
    }
    return kept;
  }
  const trees = yield* keep(details.trees.trees, (t) => near(t.pos));
  const lamps = yield* keep(details.street.lamps, (l) => near(l.pos));
  const signs = yield* keep(details.street.signs, (s) => near(s.pos));
  const curbs = yield* keep(details.street.curbs, (c) => inFocus(focus, c.points));
  return {
    ...details,
    trees: { ...details.trees, trees },
    street: { ...details.street, lamps, signs, curbs },
  };
}
