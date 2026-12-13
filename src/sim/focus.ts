import { cellKey, DETAIL_CELL_M, type DetailArea } from '../network/detail';

/**
 * TASK-523 (plan Task 8): the simulation's focus from the camera. Roads in the focus (and one
 * road beyond it, `farRoads`) drive lane by lane; with `farField: 'meso'` the rest drive as point
 * queues. The focus is the camera's view on the ground plus a margin of at least 2 km, on the walk
 * detail's 1 km cells so the two seams fall in the same places. It holds still while the view
 * moves inside it (hysteresis), so a pan does not re-mark the roads every second.
 */

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The focus reaches this far past the view on each side. */
export const FOCUS_MARGIN_M = 2000;
/** The focus stays while the view, this much wider on each side, lies inside it. */
export const FOCUS_KEEP_M = 1000;

const area = (b: Bounds) => Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);

const contains = (outer: Bounds, inner: Bounds) =>
  inner.minX >= outer.minX &&
  inner.minY >= outer.minY &&
  inner.maxX <= outer.maxX &&
  inner.maxY <= outer.maxY;

/** `bounds` widened by `byM` on each side. */
export const widen = (bounds: Bounds, byM: number): Bounds => ({
  minX: bounds.minX - byM,
  minY: bounds.minY - byM,
  maxX: bounds.maxX + byM,
  maxY: bounds.maxY + byM,
});

/** `bounds` grown outwards to whole cells. */
export function snapToCells(bounds: Bounds, cellM = DETAIL_CELL_M): Bounds {
  return {
    minX: Math.floor(bounds.minX / cellM) * cellM,
    minY: Math.floor(bounds.minY / cellM) * cellM,
    maxX: Math.ceil(bounds.maxX / cellM) * cellM,
    maxY: Math.ceil(bounds.maxY / cellM) * cellM,
  };
}

/**
 * The focus for a camera view, given the current one: the current focus while the view (plus
 * `FOCUS_KEEP_M`) stays inside it and it is not more than four times the area the view needs;
 * else the view plus `FOCUS_MARGIN_M`, on whole cells.
 */
export function nextFocus(view: Bounds, current: Bounds | null, cellM = DETAIL_CELL_M): Bounds {
  const wanted = snapToCells(widen(view, FOCUS_MARGIN_M), cellM);
  if (current && contains(current, widen(view, FOCUS_KEEP_M)) && area(current) <= 4 * area(wanted))
    return current;
  return wanted;
}

/** The cells a focus covers, as the walk detail keeps its own (`DetailArea`). */
export function focusArea(bounds: Bounds, cellM = DETAIL_CELL_M): DetailArea {
  const cells: number[] = [];
  const x0 = Math.floor(bounds.minX / cellM),
    x1 = Math.ceil(bounds.maxX / cellM) - 1;
  const y0 = Math.floor(bounds.minY / cellM),
    y1 = Math.ceil(bounds.maxY / cellM) - 1;
  for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) cells.push(cellKey(ix, iy));
  return { cellM, cells };
}

export const sameBounds = (a: Bounds | null, b: Bounds | null) =>
  a === b ||
  (!!a && !!b && a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY);
