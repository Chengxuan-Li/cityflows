import Flatbush from 'flatbush';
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

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Focus extends Box {
  centre: Vec2;
  /** TASK-523 (tiles): a tile's own square. With it, `inFocus` keeps what this tile alone draws,
   * the things whose box's middle lies in it (`owns`), while `focusSource` keeps all that meet
   * the focus's wider box, which its things are built beside. */
  own?: Box;
  /** TASK-523 (tiles, rim): with `own`, the rim piece of an edge tile of the focus `rim`: the
   * things that meet `rim` but whose middle lies outside it (no tile's), each the piece's whose
   * tile holds its middle moved onto `rim` (`rimOwns`). A focus built whole draws them; its
   * tiles and their rim pieces draw the same. */
  rim?: Box;
}

/** TASK-523 (tiles): the side of a tile of the focus. The focus is built a tile at a time, the
 * nearest first; a move builds only the tiles it has not built (scene.ts). */
export const TILE_M = 500;
/** How far beyond its tile a tile's build looks at what its own things are built beside. */
export const TILE_MARGIN_M = 250;

/** Whether a thing whose box runs from (minX, minY) to (maxX, maxY) is `own`'s: its middle lies
 * in it, its lower edges included and its upper not, so each thing is one tile's. */
export function ownsBox(own: Box, minX: number, minY: number, maxX: number, maxY: number) {
  const x = (minX + maxX) / 2,
    y = (minY + maxY) / 2;
  return x >= own.minX && x < own.maxX && y >= own.minY && y < own.maxY;
}

/** TASK-523 (tiles, rim): whether a thing whose box runs from (minX, minY) to (maxX, maxY) is
 * the rim piece's of the tile `own` in the focus `rim`: it meets `rim`, its middle lies outside
 * (no tile's), and that middle moved onto `rim`'s edge lies in `own` (an upper edge of `own`
 * on `rim`'s counted in). */
export function rimOwns(
  own: Box,
  rim: Box,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
) {
  if (minX > rim.maxX || maxX < rim.minX || minY > rim.maxY || maxY < rim.minY) return false;
  if (ownsBox(rim, minX, minY, maxX, maxY)) return false;
  const x = Math.min(Math.max((minX + maxX) / 2, rim.minX), rim.maxX),
    y = Math.min(Math.max((minY + maxY) / 2, rim.minY), rim.maxY);
  const inX = x >= own.minX && (x < own.maxX || (own.maxX === rim.maxX && x === rim.maxX)),
    inY = y >= own.minY && (y < own.maxY || (own.maxY === rim.maxY && y === rim.maxY));
  return inX && inY;
}

/** TASK-523 (tiles, rim): the rim piece's focus of tile (i, j) in the focus `rim` (a box of
 * whole tiles): as the tile's, its things those `rimOwns` gives it. */
export function rimFocus(origin: Vec2, i: number, j: number, rim: Box): Focus {
  const focus = tileFocus(origin, i, j);
  return { ...focus, rim: { minX: rim.minX, minY: rim.minY, maxX: rim.maxX, maxY: rim.maxY } };
}

/** TASK-523 (tiles, rim): the sides of `rim` (a box of whole tiles) tile (i, j) lies on, as
 * letters (west, south, east, north); none for an inner tile. A rim piece depends on these
 * alone: its things meet `rim` across those sides only. */
export function rimSides(origin: Vec2, i: number, j: number, rim: Box) {
  const own = tileBox(origin, i, j);
  return (
    (own.minX === rim.minX ? 'w' : '') +
    (own.minY === rim.minY ? 's' : '') +
    (own.maxX === rim.maxX ? 'e' : '') +
    (own.maxY === rim.maxY ? 'n' : '')
  );
}

/** Tile (i, j) of the grid laid from `origin` (tiles `sizeM` a side: large regions' global grid,
 * src/tiled/grid.ts, lays them smaller). */
export function tileBox(origin: Vec2, i: number, j: number, sizeM = TILE_M): Box {
  return {
    minX: origin.x + i * sizeM,
    minY: origin.y + j * sizeM,
    maxX: origin.x + (i + 1) * sizeM,
    maxY: origin.y + (j + 1) * sizeM,
  };
}

/** The tiles whose middles lie in `box`: those of a focus round its centre. */
export function tilesIn(origin: Vec2, box: Box): { i: number; j: number }[] {
  const tiles: { i: number; j: number }[] = [];
  const from = (v: number, o: number) => Math.ceil((v - o) / TILE_M - 0.5) || 0;
  const to = (v: number, o: number) => Math.floor((v - o) / TILE_M - 0.5);
  for (let j = from(box.minY, origin.y); j <= to(box.maxY, origin.y); j++)
    for (let i = from(box.minX, origin.x); i <= to(box.maxX, origin.x); i++) tiles.push({ i, j });
  return tiles;
}

/** The focus a tile is built in: its own square, and round it what its things are built beside. */
export function tileFocus(origin: Vec2, i: number, j: number, sizeM = TILE_M): Focus {
  const own = tileBox(origin, i, j, sizeM);
  return {
    minX: own.minX - TILE_MARGIN_M,
    minY: own.minY - TILE_MARGIN_M,
    maxX: own.maxX + TILE_MARGIN_M,
    maxY: own.maxY + TILE_MARGIN_M,
    centre: { x: (own.minX + own.maxX) / 2, y: (own.minY + own.maxY) / 2 },
    own,
  };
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

/** Whether the box of `points` meets `focus` (always, without a focus; never, without points);
 * in a tile's (`Focus.own`), whether its middle lies in the tile. */
export function inFocus(focus: Focus | undefined, points: Iterable<Vec2>): boolean {
  if (!focus) return true;
  if (focus.own) {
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
    return focus.rim
      ? rimOwns(focus.own, focus.rim, minX, minY, maxX, maxY)
      : ownsBox(focus.own, minX, minY, maxX, maxY);
  }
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

/** An index of boxes (min x, min y, max x, max y each), made once per list. */
function boxIndex(boxes: Float64Array) {
  const count = boxes.length / 4;
  const index = new Flatbush(Math.max(1, count));
  for (let i = 0; i < count; i++)
    index.add(boxes[i * 4]!, boxes[i * 4 + 1]!, boxes[i * 4 + 2]!, boxes[i * 4 + 3]!);
  if (!count) index.add(0, 0, 0, 0);
  index.finish();
  return index;
}

/** The indices, in order, of the boxes that meet `box` (TASK-523 tiles: a tile's build looks at
 * the few near it, not the whole place's). */
function boxesMeeting(boxes: Float64Array, index: Flatbush, box: Box) {
  const count = boxes.length / 4;
  return index
    .search(box.minX, box.minY, box.maxX, box.maxY)
    .filter((i) => i < count)
    .sort((a, b) => a - b);
}

const featureIndices = new WeakMap<readonly ContextFeature[], Flatbush>();

/** `source` with only the context features that meet `focus` (as `inFocus` tests each, but for
 * a tile's: all that meet its wider box), in their order. */
export function focusSource(source: CityGeometry, focus: Focus | undefined): CityGeometry {
  if (!focus || !source.context) return source;
  const features = source.context.features;
  const boxes = boxesOf(features);
  let index = featureIndices.get(features);
  if (!index) featureIndices.set(features, (index = boxIndex(boxes)));
  return {
    ...source,
    context: {
      ...source.context,
      features: boxesMeeting(boxes, index, focus).map((i) => features[i]!),
    },
  };
}

/** TASK-523 (close-up first): `focusSource(source, focus)` with only the context features that
 * also meet `near`, in their order, and each one's index in the former's list (`wholeIndex`), so
 * a placement round `near` alone draws for each as the whole focus's does (render/street.ts
 * `placeDetailsNearSteps`). The whole focus's list is kept for the next call with it. */
export function focusSourceNear(source: CityGeometry, focus: Focus, near: Box) {
  const features = source.context?.features ?? [];
  const boxes = boxesOf(features);
  let index = featureIndices.get(features);
  if (!index) featureIndices.set(features, (index = boxIndex(boxes)));
  const key = `${focus.minX},${focus.minY},${focus.maxX},${focus.maxY}`;
  let whole = wholeLists.get(features);
  if (whole?.key !== key) wholeLists.set(features, (whole = { key, list: [] }));
  if (!whole.list.length) whole.list = boxesMeeting(boxes, index, focus);
  const list = whole.list;
  const kept: ContextFeature[] = [],
    wholeIndex: number[] = [];
  for (const i of boxesMeeting(boxes, index, near)) {
    // The list is in order: where `i` stands in it, if it is there.
    let lo = 0,
      hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]! < i) lo = mid + 1;
      else hi = mid;
    }
    if (list[lo] !== i) continue;
    kept.push(features[i]!);
    wholeIndex.push(lo);
  }
  return {
    source: source.context ? { ...source, context: { ...source.context, features: kept } } : source,
    wholeIndex,
    /** The whole focus's features, in order. */
    whole: () => list.map((i) => features[i]!),
  };
}
const wholeLists = new WeakMap<readonly ContextFeature[], { key: string; list: number[] }>();

/** Whether a tile's focus draws `feature` (its middle in the tile; always, outside a tile's). */
export function ownsFeature(focus: Focus | undefined, feature: ContextFeature) {
  return !focus?.own || inFocus(focus, featurePoints(feature));
}

const roadIndices = new WeakMap<CompiledCity['roads'], { boxes: Float64Array; index: Flatbush }>();
const nodeIndices = new WeakMap<CompiledCity['nodes'], { boxes: Float64Array; index: Flatbush }>();

/** The city's roads whose surface meets `focus` (all, without one), in order: a tile's build
 * looks at those near it only (`inFocus` decides which it draws). */
export function roadsNear(city: CompiledCity, focus: Focus | undefined) {
  if (!focus) return city.roads;
  let entry = roadIndices.get(city.roads);
  if (!entry) {
    const boxes = new Float64Array(city.roads.length * 4);
    city.roads.forEach((road, i) => {
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of road.surface) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      boxes.set([minX, minY, maxX, maxY], i * 4);
    });
    roadIndices.set(city.roads, (entry = { boxes, index: boxIndex(boxes) }));
  }
  return boxesMeeting(entry.boxes, entry.index, focus).map((i) => city.roads[i]!);
}

/** The city's nodes in `focus` (all, without one), in order. */
export function nodesNear(city: CompiledCity, focus: Focus | undefined) {
  if (!focus) return city.nodes;
  let entry = nodeIndices.get(city.nodes);
  if (!entry) {
    const boxes = new Float64Array(city.nodes.length * 4);
    city.nodes.forEach((node, i) =>
      boxes.set([node.pos.x, node.pos.y, node.pos.x, node.pos.y], i * 4),
    );
    nodeIndices.set(city.nodes, (entry = { boxes, index: boxIndex(boxes) }));
  }
  return boxesMeeting(entry.boxes, entry.index, focus).map((i) => city.nodes[i]!);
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
