import type { Vec2 } from '../geo/vec2';

/**
 * TASK-523 (plan Task 5a, lever 1): a large place compiles its pedestrian detail (the walk graph)
 * only on the cells of this grid near the focus; the lane network is compiled everywhere. Phase D's
 * simulation by level of detail uses the same cells, so their seams fall in the same places.
 */
export const DETAIL_CELL_M = 1000;
/** A place whose longer side exceeds this compiles its detail by cell; a smaller one in full. */
export const DETAIL_FROM_M = 6000;
/** The detail reaches this far from the focus, in each axis. */
export const DETAIL_RADIUS_M = 3000;

/** The cells with detail, as keys (`cellKey`); plain data, so it crosses to the worker. */
export interface DetailArea {
  cellM: number;
  cells: number[];
}

const OFFSET = 32768;
export const cellKey = (ix: number, iy: number) => (ix + OFFSET) * 65536 + (iy + OFFSET);

/** Whether a point lies on a cell with detail. */
export function detailTest(area: DetailArea): (p: Vec2) => boolean {
  const cells = new Set(area.cells);
  const size = area.cellM;
  return (p) => cells.has(cellKey(Math.floor(p.x / size), Math.floor(p.y / size)));
}

/** The cells within `radiusM` of `focus` in each axis. */
export function detailAround(focus: Vec2, radiusM = DETAIL_RADIUS_M, cellM = DETAIL_CELL_M) {
  const cells: number[] = [];
  const [x0, x1] = [
    Math.floor((focus.x - radiusM) / cellM),
    Math.ceil((focus.x + radiusM) / cellM) - 1,
  ];
  const [y0, y1] = [
    Math.floor((focus.y - radiusM) / cellM),
    Math.ceil((focus.y + radiusM) / cellM) - 1,
  ];
  for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) cells.push(cellKey(ix, iy));
  return { cellM, cells } satisfies DetailArea;
}

/** The detail a place opens with: none (all of it) when it is small, else the cells around the
 * middle of its extent. */
export function openingDetail(points: Iterable<Vec2>): DetailArea | undefined {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  if (!(Math.max(x1 - x0, y1 - y0) > DETAIL_FROM_M)) return undefined;
  return detailAround({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
}

/** The middle of an area's cells. */
export function detailCentre(area: DetailArea): Vec2 {
  let x = 0,
    y = 0;
  for (const key of area.cells) {
    x += Math.floor(key / 65536) - OFFSET + 0.5;
    y += (key % 65536) - OFFSET + 0.5;
  }
  const n = Math.max(1, area.cells.length);
  return { x: (x / n) * area.cellM, y: (y / n) * area.cellM };
}

/** The box round an area's cells. */
export function detailBounds(area: DetailArea) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const key of area.cells) {
    const ix = Math.floor(key / 65536) - OFFSET,
      iy = (key % 65536) - OFFSET;
    minX = Math.min(minX, ix * area.cellM);
    minY = Math.min(minY, iy * area.cellM);
    maxX = Math.max(maxX, (ix + 1) * area.cellM);
    maxY = Math.max(maxY, (iy + 1) * area.cellM);
  }
  return { minX, minY, maxX, maxY };
}
