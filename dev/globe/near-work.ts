// Prototype (not for main): how much work a summary makes where a maker holds things against all others that lie
// at the same place, for its limits (near-limits.ts `MOST_TRIED`, `MOST_CLIPPED`). How much there is of each
// alone does not tell it.
//
// THE TREES (src/render/vegetation.ts): the app tries places in a wood, an orchard or along a street until there
// are enough, and in a wood that lies over another it hardly finds any. Each place is held against all corners of
// its own wood, and of all that no tree may stand on (`vegetationClearance`) and whose box it lies in.
//
// THE PATHS (src/render/walk-geometry.ts): from each all roads and junctions are cut out whose boxes its own
// meets.
import { polylineLength } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { coverAxis, landCoverOf } from '../../src/render/land-cover';
import type { ContextFeature } from '../../src/schema/city';
import type { Told } from './near-summary';
import { boxOf, type Limits } from './units';

/** Its `treeCap`, and how often it tries for each tree that there is to be. */
export const MOST_TREES = 60_000,
  A_TREE = 40;
/** What a try takes that is held against nothing, in units of some 20 ns. */
const A_TRY = 200;
/** A corner of its own wood: whether it is within, and how near it is to the edge. */
const OF_OWN = 2;
/** And of what no tree may stand on, of which most is passed by its box. */
const OF_OTHERS = 0.1;
/** The least that street trees stand apart, metres, and shrubs in a hedge. */
const STREET_M = 12,
  HEDGE_M = 1;

const areaOf = (ring: readonly Vec2[]) => {
  let twice = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    twice += a.x * b.y - b.x * a.y;
  });
  return Math.abs(twice) / 2;
};
/** The tries in an area, and how many corners each is held against at its edge. */
function planted(feature: ContextFeature & { kind: 'area' }) {
  const type = landCoverOf(feature)?.type;
  if (!type?.cover && !type?.edge) return undefined;
  const { cover, edge } = type,
    { rings } = feature,
    outer = rings[0]!;
  const corners = rings.reduce((sum, { length }) => sum + length, 0);
  let tries = 0;
  if (cover?.kind === 'rows') {
    const angle = coverAxis(outer),
      [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const turned = outer.map(({ x, y }) => ({ x: x * cos + y * sin, y: y * cos - x * sin }));
    const { minX, minY, maxX, maxY } = boxOf(turned);
    tries = ((maxX - minX) * (maxY - minY)) / (cover.rowM * cover.alongM);
  } else if (cover) tries = Math.min(MOST_TREES, areaOf(outer) / cover.m2) * A_TREE;
  // On either side of the margin, and first a place on it: its outline is gone through three times.
  const margin = edge ? (2 * polylineLength(outer)) / edge.spacingM : 0;
  return { tries: tries + margin, work: (tries + 3 * margin) * corners * OF_OWN };
}

/** Cells over the ground of a block, and past it those at its edge: what lies in one box lies in one cell. */
const CELL_M = 100,
  CELLS = 64;
const cellOf = (m: number) => Math.max(0, Math.min(CELLS - 1, Math.floor(m / CELL_M) + CELLS / 2));
const cellsOf = ({ minX, minY, maxX, maxY }: Limits) =>
  [cellOf(minX), cellOf(minY), cellOf(maxX) + 1, cellOf(maxY) + 1] as const;
const cellsIn = (box: Limits) => {
  const [x0, y0, x1, y1] = cellsOf(box);
  return (x1 - x0) * (y1 - y0);
};
/** Sums over boxes of cells: something is added to all cells of a box at once, and all are read together. */
function overCells() {
  const wide = CELLS + 1;
  const all = new Float64Array(wide * wide);
  /** Each cell gets the sum of all before it, along both ways. */
  const summed = () => {
    for (let y = 0; y < wide; y++)
      for (let x = 1; x < wide; x++) all[y * wide + x]! += all[y * wide + x - 1]!;
    for (let y = 1; y < wide; y++)
      for (let x = 0; x < wide; x++) all[y * wide + x]! += all[(y - 1) * wide + x]!;
  };
  return {
    add(box: Limits, n: number) {
      const [x0, y0, x1, y1] = cellsOf(box);
      all[y0 * wide + x0]! += n;
      all[y0 * wide + x1]! -= n;
      all[y1 * wide + x0]! -= n;
      all[y1 * wide + x1]! += n;
    },
    /** What the cells of a box have, and how many they are; to be asked once all is added. */
    sums() {
      summed();
      // And again, with a row and a column of none before: then a box is told by its four corners.
      const own = all.slice();
      all.fill(0);
      for (let y = 0; y < CELLS; y++)
        for (let x = 0; x < CELLS; x++) all[(y + 1) * wide + x + 1] = own[y * wide + x]!;
      summed();
      return (box: Limits) => {
        const [x0, y0, x1, y1] = cellsOf(box);
        const sum =
          all[y1 * wide + x1]! - all[y0 * wide + x1]! - all[y1 * wide + x0]! + all[y0 * wide + x0]!;
        return { sum, cells: cellsIn(box) };
      };
    },
  };
}

/** The corners that all trees which may be tried are held against, together. */
export function triedOf(told: Omit<Told, 'geo' | 'region' | 'ground' | 'rail'>) {
  const { land, waters, roads, nodes, strips, shut, tracks, platforms, islands } = told;
  const others = overCells();
  const tries: { box: Limits; tries: number }[] = [];
  let work = 0;
  const shutBy = (line: readonly Vec2[] | undefined) =>
    line?.length && others.add(boxOf(line), line.length);
  for (const { surface } of roads) {
    shutBy(surface);
    surface.forEach((b, i) => {
      const a = surface[Math.max(0, i - 1)]!;
      const m = Math.hypot(b.x - a.x, b.y - a.y);
      if (m) tries.push({ box: boxOf([a, b]), tries: m / STREET_M });
    });
  }
  for (const { outline } of nodes) shutBy(outline);
  for (const { ring } of islands) shutBy(ring);
  for (const { line } of tracks) shutBy(line);
  for (const { ring, line } of platforms) [ring, line].forEach(shutBy);
  for (const ring of [...strips, ...shut]) shutBy(ring);
  for (const feature of waters) if (feature.kind === 'area') feature.rings.forEach(shutBy);
  for (const feature of land)
    if (feature.kind === 'point') {
      if (feature.class === 'tree') tries.push({ box: boxOf([feature.pos]), tries: 1 });
    } else if (feature.kind === 'line') {
      shutBy(feature.line);
      if (feature.class === 'tree_row')
        tries.push({ box: boxOf(feature.line), tries: polylineLength(feature.line) / HEDGE_M });
    } else {
      const some = planted(feature);
      if (some) {
        tries.push({ box: boxOf(feature.rings[0]!), tries: some.tries });
        work += some.work;
      }
      if (!some || landCoverOf(feature)?.type.open) feature.rings.forEach(shutBy);
    }
  const sums = others.sums();
  for (const { box, tries: n } of tries) {
    const { sum, cells } = sums(box);
    work += n * (A_TRY + (sum / cells) * OF_OTHERS);
  }
  return work;
}

/** The corners of the roads and junctions that are cut out of all paths, together. */
export function clippedOf({
  roads,
  nodes,
  walkLinks,
}: Pick<Told, 'roads' | 'nodes' | 'walkLinks'>) {
  // What is wide lies over the whole of a path's box or of its part, and of what is small there may be some in
  // each cell of it.
  const wide = overCells(),
    small = overCells();
  for (const ring of [...roads.map((road) => road.surface), ...nodes.map((node) => node.outline)]) {
    if (!ring.length) continue;
    const box = boxOf(ring);
    wide.add(box, ring.length);
    small.add(box, ring.length / cellsIn(box));
  }
  const [ofWide, ofSmall] = [wide.sums(), small.sums()];
  let corners = 0;
  for (const { line } of walkLinks) {
    const box = boxOf(line);
    const { sum, cells } = ofWide(box);
    corners += Math.max(sum / cells, ofSmall(box).sum);
  }
  return corners;
}
