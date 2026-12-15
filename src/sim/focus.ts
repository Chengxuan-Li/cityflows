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
/** TASK-523 (Phase E): the focus is the view plus a margin that shrinks as the view grows, so the
 * focus is about this wide (a multiple of the cell); a view wider than `FOCUS_CAP_FROM_M` is cut to
 * it round its centre. Without it a view of a whole region put all of it in the focus, and the far
 * field had no road left. */
export const FOCUS_MAX_M = 4000;
/** The least margin past the view: a street-level view never shows a far road. */
export const FOCUS_MIN_MARGIN_M = 500;
/** A view wider than this (on an axis) is cut to `FOCUS_MAX_M` round its centre. */
export const FOCUS_CAP_FROM_M = FOCUS_MAX_M - 2 * FOCUS_MIN_MARGIN_M;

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

/** The margin past a view `sideM` long on an axis: what fills it to `FOCUS_MAX_M`, between
 * `FOCUS_MIN_MARGIN_M` and `FOCUS_MARGIN_M`. */
const marginFor = (sideM: number) =>
  Math.min(FOCUS_MARGIN_M, Math.max(FOCUS_MIN_MARGIN_M, (FOCUS_MAX_M - sideM) / 2));

/**
 * The focus for a camera view, given the current one: the current focus while the view (plus
 * `FOCUS_KEEP_M`, no more than the margin) stays inside it, it is no wider than `FOCUS_MAX_M` (plus
 * the cell the snap can add) on either axis and not more than four times the area the view needs; else the view plus its margin (`marginFor`), on whole cells, and on an axis
 * where the view is wider than `FOCUS_CAP_FROM_M`, `FOCUS_MAX_M` round the view's centre.
 */
export function nextFocus(view: Bounds, current: Bounds | null, cellM = DETAIL_CELL_M): Bounds {
  const axis = (min: number, max: number) => {
    const side = max - min;
    const centre = (min + max) / 2;
    if (side > FOCUS_CAP_FROM_M) {
      const low = Math.round((centre - FOCUS_MAX_M / 2) / cellM) * cellM;
      const keep = FOCUS_MAX_M / 2 - FOCUS_KEEP_M;
      return { low, high: low + FOCUS_MAX_M, keepLow: centre - keep, keepHigh: centre + keep };
    }
    const margin = marginFor(side);
    const keep = Math.min(FOCUS_KEEP_M, margin);
    return {
      low: Math.floor((min - margin) / cellM) * cellM,
      high: Math.ceil((max + margin) / cellM) * cellM,
      keepLow: min - keep,
      keepHigh: max + keep,
    };
  };
  const x = axis(view.minX, view.maxX);
  const y = axis(view.minY, view.maxY);
  const wanted = { minX: x.low, minY: y.low, maxX: x.high, maxY: y.high };
  const keep = { minX: x.keepLow, minY: y.keepLow, maxX: x.keepHigh, maxY: y.keepHigh };
  // A focus over the cap is never kept (one from before the cap, or the walk detail's). The cap
  // here allows the one cell that growing the margin out to whole cells can add.
  const capped = (b: Bounds) =>
    b.maxX - b.minX <= FOCUS_MAX_M + cellM && b.maxY - b.minY <= FOCUS_MAX_M + cellM;
  if (current && capped(current) && contains(current, keep) && area(current) <= 4 * area(wanted))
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
