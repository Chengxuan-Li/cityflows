/** How high the water lies on ground with heights, and the ground beside it. No DOM: it runs in the workers.
 *
 * The elevation has the water's own height where the water is wide, but also whatever stood over it: a
 * bridge, a quay, a boat, trees. So the level at a place is found from the water round it, by a
 * morphological opening: the lowest height within some way along the water, and the highest of those.
 * What rises from the water for less than twice that way is gone, and a river that only falls is kept as
 * it is. Along the water, not across the land: a canal on a dike and the ditch below it each keep their
 * own. Where a stream begins, it comes out as low as it is that way further down, so for narrow water,
 * which may be steep, the way is short.
 *
 * The plain town's tiles and the full piece are made one by one and must meet. So the cells lie at fixed
 * places of the world, and nothing further than `WATER_OVER` from a place counts for it. */
import type { RawFeature } from './streets/facts';
import {
  EARTH_M,
  EXTENT,
  polygonsOf,
  recordOf,
  unitToLonLat,
  WORLD,
  type Box,
  type Unit,
} from './streets/facts';
import type { HeightAt } from './land';

/** A cell's side, units: 5 m in central Europe. */
const CELL = EXTENT / 320;
/** The way along brooks and narrow rivers, cells. */
const SPAN = 4;
/** And along all other water, which is not steep, pairs of cells: no more than so many metres are taken off
 * there, as a dock may end at a lower river. The sea is one: as much as it takes, where its shore as mapped
 * lies high on a beach. */
const LONG_SPAN = 20;
const LONG_MOST_M = 5;
/** Passes of smoothing along the water. */
const PASSES = 16;
/** So far from the water its level is still known, cells. */
const AROUND = 6;
/** So far out from the shore the piece's ground is still the banks', cells: further than its points lie from
 * one to the next, so that the top of a quay does not go down to the water. */
const QUAY = 3;
/** The ground beside the water counts for the ground in it from so far, cells. */
const ACROSS = 24;
/** And what rises from the bank for less than twice so many cells does not: a bridge goes on over it. */
const STUB = 3;
/** A mole's top is as high as its highest place within so many cells along it, and eased in so many passes:
 * the elevation sees a thing of one or two cells' width only here and there, so what it has lower is water
 * in part. */
const MOLE_SPAN = 60;
const MOLE_PASSES = 50;
/** And no lower over the water than this, metres: about the least that keeps the waves off. */
const MOLE_M = 1.5;
/** A shore that nobody built has no bank: the ground runs down into the water, over ten times as far as it
 * lies higher, as sand and mud lie, but over no less than the plain town's ground can show, whose points
 * lie 20 m apart, and over no more than is the shore's. Metres. */
const SHORE = { slope: 10, leastM: 30, mostM: 60 };
/** At the water's edge it lies so far over the water. */
const FOOT_M = 0.15;
/** A wooded or green shore is such a one only where within so many cells it is no higher over the water than
 * this, metres; a higher one is a steep bank, and the app's own (render3d/water.ts). */
const LOW_M = 5;
const LOW_WITHIN = 6;
/** From a shore with a bank to one without the bank goes down over so many cells along the water. */
const EASE = 4;
/** What is built at the water holds the shore for so many cells on; a mole, which goes out from a beach, only
 * beside itself. */
const HOLD = { works: 2, mole: 1 };
/** What lies further from a box than this does not count for it, units: read so far round it. */
export const WATER_OVER =
  CELL *
  Math.max(
    2 * (SPAN + 2 * LONG_SPAN + STUB) + PASSES + AROUND + ACROSS + 8,
    2 * MOLE_SPAN + MOLE_PASSES + 2,
  );

/** The water's surface lies so far under what the elevation has, metres, where it is wider than two cells
 * and where it is not: the elevation does not see a brook, nor the low water of a canal. */
const DEPTH = { wideM: 1, narrowM: 0.5 };
/** The ground beside the water is higher by this at least, metres. */
const BANK_M = 0.3;

/** The level of the water by place, on cells in some frame. */
export interface WaterGrid {
  /** The middle of the first cell, and the cells' side. */
  originM: { x: number; y: number };
  cellM: number;
  cols: number;
  rows: number;
  /** Row by row, metres above the sea; not a number where no water is near. */
  heights: Float32Array;
}

/** The level at a place; undefined where no water is near. */
export function levelIn({ originM, cellM, cols, rows, heights }: WaterGrid) {
  return (x: number, y: number): number | undefined => {
    const [px, py] = [(x - originM.x) / cellM, (y - originM.y) / cellM];
    const [col, row] = [Math.floor(px), Math.floor(py)];
    const [u, v] = [px - col, py - row];
    let sum = 0,
      weight = 0;
    for (let k = 0; k < 4; k++) {
      const [c, r] = [col + (k & 1), row + (k >> 1)];
      if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
      const h = heights[r * cols + c]!;
      if (h !== h) continue;
      const w = (k & 1 ? u : 1 - u) * (k >> 1 ? v : 1 - v) + 1e-9;
      sum += w * h;
      weight += w;
    }
    return weight ? sum / weight : undefined;
  };
}

const tagsOf = (feature: RawFeature) =>
  recordOf<Record<string, string>>(feature.props.source_tags) ?? {};
/** The walls and heaps of stone that are built out into the water. Piers and pontoons are not: they stand
 * and swim on it (render3d/water.ts). */
const MOLES = new Set(['breakwater', 'groyne', 'mole']);
/** Bare or wet land: a shore of it runs into the water whatever water it is. */
const BEACHES = new Set(['beach', 'sand', 'shingle', 'dune', 'shoal', 'mud', 'wetland']);
/** What the app cuts out of the water it lies in (render/style.ts `overWater`). */
const isOverWater = ({ natural = '', wetland }: Record<string, string>) =>
  ['beach', 'sand', 'shingle', 'dune', 'mud'].includes(natural) ||
  (natural === 'wetland' && wetland === 'tidalflat');
/** Other land that grows by itself: its shore does, too, but for water that is built. */
const GREENS = new Set(['wood', 'scrub', 'heath', 'grassland', 'moor', 'tundra']);
const GREEN_USES = new Set(['forest', 'meadow']);
const BUILT_WATER = new Set(
  ['harbour', 'dock', 'marina', 'basin', 'lock', 'canal', 'moat', 'reservoir', 'wastewater'].concat(
    ['reflecting_pool', 'fountain', 'fish_pass'],
  ),
);
/** What is built at a shore. */
const WORKS = new Set(['quay', 'embankment', 'dyke']);
const BARRIERS = new Set(['retaining_wall', 'city_wall', 'wall']);
const DAMS = new Set(['dam', 'weir', 'lock_gate', 'dock']);
const yes = (value = 'no') => value !== 'no';
/** What a feature of the base's land or infrastructure makes of a shore, if anything. */
function shoreOf(feature: RawFeature): 'works' | 'mole' | 'beach' | 'green' | undefined {
  if (feature.type === 1) return undefined;
  const tags = tagsOf(feature);
  if (MOLES.has(tags.man_made ?? '')) return 'mole';
  if (
    WORKS.has(tags.man_made ?? '') ||
    BARRIERS.has(tags.barrier ?? '') ||
    DAMS.has(tags.waterway ?? '') ||
    // Its abutments stand on the bank. A pier goes over a beach.
    (yes(tags.bridge) && (tags.highway ?? tags.railway))
  )
    return 'works';
  if (feature.type !== 3) return undefined;
  if (BEACHES.has(tags.natural ?? '')) return 'beach';
  return GREENS.has(tags.natural ?? '') || GREEN_USES.has(tags.landuse ?? '') ? 'green' : undefined;
}
export const isShoreFact = (feature: RawFeature) => shoreOf(feature) !== undefined;

const LINES = new Set(['river', 'stream', 'canal']);
const RUNNING = new Set(['river', 'stream']);
/** What the importer draws as water (importers/osm/context.ts): areas, and the lines of waterways, those
 * that may be steep apart. */
function waterOf(facts: readonly RawFeature[]) {
  const none = () => ({ areas: [] as Unit[][][], lines: [] as Unit[][] });
  const all = { level: none(), running: none() };
  const built: Unit[][][] = [],
    sea: Unit[][][] = [];
  for (const feature of facts) {
    const { type, props, geometry } = feature;
    const tags = tagsOf(feature);
    const { areas, lines } = all[RUNNING.has(String(props.subtype)) ? 'running' : 'level'];
    if (
      type === 3 &&
      (BUILT_WATER.has(tags.water ?? '') || BUILT_WATER.has(tags.landuse ?? '') || tags.harbour)
    )
      built.push(...polygonsOf(geometry));
    if (type === 3 && props.subtype === 'ocean') sea.push(...polygonsOf(geometry));
    if (type === 3) {
      if (
        props.subtype === 'ocean' ||
        tags.natural === 'water' ||
        tags.waterway === 'riverbank' ||
        ['reservoir', 'basin'].includes(tags.landuse ?? '')
      )
        areas.push(...polygonsOf(geometry));
    } else if (type === 2 && LINES.has(tags.waterway ?? '') && (tags.tunnel ?? 'no') === 'no')
      lines.push(...geometry);
  }
  return { ...all, built, sea };
}

/** The water round a box of units: its level, and the ground with the water's place in it. */
export interface Waters {
  /** The level in a frame whose zero lies at `origin` in units, of `unitM` metres each. */
  gridIn(origin: Unit, unitM: number): WaterGrid;
  level: (x: number, y: number) => number | undefined;
  /** The ground without the water: in it the height of the banks goes on from one to the other, so that
   * they are even up to the shore, and beside it no ground is lower than the water. */
  ground: HeightAt;
  /** The same, but far enough from the shore as low as the elevation has the water, without what rises from
   * it: the full piece's bridges find their height over it. */
  bed: HeightAt;
}

/** `facts`: the base's water for `WATER_OVER` round the box, as the heights must be. Undefined where there
 * is none. `beside`: what the base has on its shores (`isShoreFact`), as far. */
export function watersOf(
  facts: readonly RawFeature[],
  box: Box,
  raw: HeightAt,
  beside: readonly RawFeature[] = [],
): Waters | undefined {
  // Whole pairs of cells.
  const [col0, row0] = [box.minX, box.minY].map(
    (at) => 2 * Math.floor((at - WATER_OVER) / CELL / 2),
  ) as [number, number];
  const cols = 2 * Math.ceil((box.maxX + WATER_OVER) / CELL / 2) - col0,
    rows = 2 * Math.ceil((box.maxY + WATER_OVER) / CELL / 2) - row0;
  const { level: flat, running, built, sea } = waterOf(facts);
  const wet = new Uint8Array(cols * rows);
  const mark = ({ areas, lines }: typeof flat) => {
    for (const rings of areas) fill(wet, cols, rows, rings, col0, row0);
    for (const line of lines) trace(wet, cols, rows, line, col0, row0);
  };
  mark(flat);
  const ocean = new Uint8Array(wet.length);
  for (const rings of sea) fill(ocean, cols, rows, rings, col0, row0);
  const long = wet.slice();
  mark(running);
  // A tidal beach lies in the sea as mapped; its shore is where it ends.
  const dry = new Uint8Array(wet.length);
  for (const feature of beside)
    if (feature.type === 3 && isOverWater(tagsOf(feature)))
      for (const rings of polygonsOf(feature.geometry)) fill(dry, cols, rows, rings, col0, row0);
  dry.forEach((on, i) => on && (wet[i] = long[i] = 0));
  // The edge is left dry: every cell of the water has eight neighbours.
  for (let c = 0; c < cols; c++) wet[c] = wet[(rows - 1) * cols + c] = 0;
  for (let r = 0; r < rows; r++) wet[r * cols] = wet[r * cols + cols - 1] = 0;
  const cells: number[] = [];
  for (let i = 0; i < wet.length; i++) if (wet[i]) cells.push(i);
  if (!cells.length) return undefined;
  const around = roundOf(cols);
  const rawAt = (i: number) =>
    raw(((i % cols) + col0 + 0.5) * CELL, (Math.floor(i / cols) + row0 + 0.5) * CELL);

  const open = all(wet, cells, around);
  const wide = spread(open.map(Number), cells, wet, cols, 2, high);
  const depth = wide.map((w) => (w ? DEPTH.wideM : DEPTH.narrowM));

  let now = new Float32Array(wet.length).fill(NaN);
  for (const i of cells) now[i] = rawAt(i);
  // A single cell that is too low is an error of the survey, and would spread.
  now = spread(spread(now, cells, wet, cols, 1, high), cells, wet, cols, 1, low);
  now = spread(spread(now, cells, wet, cols, SPAN, low), cells, wet, cols, SPAN, high);
  lowerLong(
    now,
    cells.filter((i) => long[i] || wide[i]),
    cols,
    rows,
    ocean,
  );
  for (const i of cells) now[i]! -= depth[i]!;
  let next = now.slice();
  for (let n = 0; n < PASSES; n++) {
    for (const i of cells) {
      let sum = now[i]!,
        count = 1;
      for (const d of around)
        if (wet[i + d]) {
          sum += now[i + d]!;
          count++;
        }
      next[i] = sum / count;
    }
    [now, next] = [next, now];
  }

  // The level goes on over the shore, and with it how far a cell lies from the water.
  const heights = now;
  const off = new Uint8Array(wet.length).fill(255);
  for (const i of cells) off[i] = 0;
  let edge = cells;
  for (let n = 1; n <= AROUND; n++) {
    const sums = new Map<number, [number, number]>();
    for (const i of edge)
      for (const d of around) {
        const k = i + d;
        if (k < 0 || k >= off.length || off[k]! < n) continue;
        const sum = sums.get(k);
        if (sum) {
          sum[0] += heights[i]!;
          sum[1]++;
        } else sums.set(k, [heights[i]!, 1]);
        off[k] = n;
      }
    for (const [k, [sum, count]] of sums) heights[k] = sum / count;
    edge = [...sums.keys()];
  }

  const shore = shoresOf();
  const level = levelIn({
    originM: { x: (col0 + 0.5) * CELL, y: (row0 + 0.5) * CELL },
    ...{ cellM: CELL, cols, rows, heights },
  });
  // What the elevation has one and two cells from the water is the bank; nearer it is half water.
  const near = new Uint8Array(off.length);
  /** The bank's cells, and by row, in order. */
  const list: number[] = [];
  const banks: number[][] = Array.from({ length: rows }, () => []);
  let bank = new Float32Array(off.length);
  off.forEach((n, i) => {
    if (n !== 1 && n !== 2) return;
    const [c, r] = [i % cols, Math.floor(i / cols)];
    if (!c || !r || c === cols - 1 || r === rows - 1) return;
    near[i] = 1;
    list.push(i);
    banks[r]!.push(c);
    bank[i] = Math.max(rawAt(i), heights[i]! + BANK_M);
  });
  bank = spread(
    spread(bank, list, near, cols, STUB, low),
    ...([list, near, cols, STUB, high] as const),
  );
  const moles = molesOf(beside);
  for (const [i, top] of moles) {
    bank[i] = top;
    if (!near[i]) banks[Math.floor(i / cols)]!.push(i % cols);
  }
  /** The shores that nobody built (`shoreOf`): how far a place lies from them, the level of their water, and
   * how much they count there beside those that are built or of which the map says nothing. */
  function shoresOf() {
    const none = () => new Uint8Array(off.length);
    const marks = { works: none(), mole: none(), beach: none(), green: none() };
    for (const feature of beside) {
      const kind = shoreOf(feature);
      if (!kind) continue;
      if (feature.type === 3)
        for (const rings of polygonsOf(feature.geometry))
          fill(marks[kind], cols, rows, rings, col0, row0);
      if (kind === 'works' || kind === 'mole')
        for (const line of feature.geometry) trace(marks[kind], cols, rows, line, col0, row0);
    }
    const basin = new Uint8Array(off.length);
    for (const rings of built) fill(basin, cols, rows, rings, col0, row0);
    /** Whether one of the cells within so many of one is marked. */
    const some = (i: number, by: number, is: (k: number) => boolean) => {
      for (let r = -by; r <= by; r++)
        for (let c = -by; c <= by; c++) {
          const k = i + r * cols + c;
          if (k >= 0 && k < off.length && is(k)) return true;
        }
      return false;
    };
    const soft: number[] = [],
      hard: number[] = [];
    for (const i of cells) {
      if (open[i]) continue;
      const land = (of: Uint8Array) => some(i, 2, (k) => !wet[k] && !!of[k]);
      const free =
        !some(i, HOLD.works, (k) => !!marks.works[k]) &&
        !some(i, HOLD.mole, (k) => !!marks.mole[k]) &&
        (land(marks.beach) ||
          (!basin[i] &&
            land(marks.green) &&
            !some(i, LOW_WITHIN, (k) => !wet[k] && rawAt(k) > heights[i]! + LOW_M)));
      (free ? soft : hard).push(i);
    }
    if (!soft.length) return undefined;
    /** So many cells it reaches, by the whole degree of latitude, as tiles beside each other must agree. */
    const metresAt = (lat: number) => ((CELL * EARTH_M) / WORLD) * Math.cos((lat * Math.PI) / 180);
    const latAt = (y: number) => unitToLonLat(0, y).lat;
    const run = Math.min(
      ACROSS,
      Math.ceil(SHORE.mostM / metresAt(Math.round(latAt((box.minY + box.maxY) / 2)))) + 2,
    );
    /** How far the nearest of them lies from a cell, cells, and its level. */
    const reach = (from: readonly number[]) => {
      const away = new Float32Array(off.length).fill(run + 1);
      const of = new Float32Array(off.length);
      for (const i of from) {
        const [c0, r0] = [i % cols, Math.floor(i / cols)];
        for (let r = Math.max(0, r0 - run); r <= Math.min(rows - 1, r0 + run); r++)
          for (let c = Math.max(0, c0 - run); c <= Math.min(cols - 1, c0 + run); c++) {
            const d = Math.hypot(c - c0, r - r0);
            const k = r * cols + c;
            if (d < away[k]!) [away[k], of[k]] = [d, heights[i]!];
          }
      }
      return { away, of };
    };
    const [near, other] = [reach(soft), reach(hard)];
    return {
      at: (x: number, y: number) => {
        const [px, py] = [x / CELL - col0 - 0.5, y / CELL - row0 - 0.5];
        const [col, row] = [Math.floor(px), Math.floor(py)];
        if (col < 0 || row < 0 || col >= cols - 1 || row >= rows - 1) return undefined;
        const [u, v] = [px - col, py - row];
        let away = 0,
          hardAway = 0,
          level = 0,
          weight = 0;
        for (let k = 0; k < 4; k++) {
          const i = (row + (k >> 1)) * cols + col + (k & 1);
          const w = (k & 1 ? u : 1 - u) * (k >> 1 ? v : 1 - v);
          // The edge lies between a cell of the water and one of the land.
          away += w * (wet[i] && near.away[i]! <= run ? -0.5 : near.away[i]! - 0.5);
          hardAway += w * other.away[i]!;
          if (near.away[i]! > run) continue;
          level += w * near.of[i]!;
          weight += w;
        }
        if (!weight || away >= run) return undefined;
        // From a built shore to a free one the bank goes down over some metres along the water.
        const own = Math.max(0, away);
        const k = Math.min(1, Math.max(0, (hardAway - own) / EASE));
        const none = Math.min(1, Math.max(0, (hardAway - run) / 4 + 1));
        return {
          ...{ awayM: own * metresAt(latAt(y)), level: level / weight },
          share: Math.max(none, k * k * (3 - 2 * k)),
        };
      },
    };
  }
  /** The cells of the moles with the height of their tops: even along them, and where they leave the land
   * eased to its height. */
  function molesOf(facts: readonly RawFeature[]) {
    const marked = new Uint8Array(off.length);
    for (const feature of facts) {
      if (!MOLES.has(tagsOf(feature).man_made ?? '')) continue;
      if (feature.type === 3)
        for (const rings of polygonsOf(feature.geometry))
          fill(marked, cols, rows, rings, col0, row0);
      // A cell may lie outside of a narrow one, whose outline is on it all the same.
      for (const line of feature.geometry) trace(marked, cols, rows, line, col0, row0);
    }
    const own: number[] = [];
    marked.forEach((on, i) => {
      const [c, r] = [i % cols, Math.floor(i / cols)];
      if (on && c && r && c < cols - 1 && r < rows - 1) own.push(i);
      else marked[i] = 0;
    });
    const tops = new Float32Array(off.length);
    for (const i of own) tops[i] = rawAt(i);
    let now = spread(
      spread(tops, own, marked, cols, MOLE_SPAN, high),
      ...([own, marked, cols, MOLE_SPAN, low] as const),
    );
    const least = (i: number) => (off[i]! <= AROUND ? heights[i]! + MOLE_M : -Infinity);
    for (const i of own) now[i] = Math.max(now[i]!, least(i));
    // The land it leaves from holds it.
    for (const i of own)
      for (const d of around)
        if (!marked[i + d] && !wet[i + d]) now[i + d] = Math.max(rawAt(i + d), least(i));
    let next = now.slice();
    for (let n = 0; n < MOLE_PASSES; n++) {
      for (const i of own) {
        let sum = now[i]!,
          count = 1;
        for (const d of around)
          if (marked[i + d] || !wet[i + d]) {
            sum += now[i + d]!;
            count++;
          }
        next[i] = sum / count;
      }
      [now, next] = [next, now];
    }
    return new Map(own.map((i) => [i, now[i]!]));
  }
  const cellOf = (x: number, y: number) => {
    const col = Math.floor(x / CELL) - col0,
      row = Math.floor(y / CELL) - row0;
    const from = col < 0 || row < 0 || col >= cols || row >= rows ? 255 : off[row * cols + col]!;
    return { col, row, from };
  };
  const leastAt = (x: number, y: number) => (level(x, y) ?? -Infinity) + BANK_M;
  /** The top of a mole at a place on it or next to it, and how much it counts there. */
  const moleAt = (x: number, y: number, col: number, row: number) => {
    let weight = 0,
      sum = 0,
      least = Infinity;
    for (let r = row - 1; r <= row + 1; r++)
      for (let c = col - 1; c <= col + 1; c++) {
        const top = c < 0 || c >= cols ? undefined : moles.get(r * cols + c);
        if (top === undefined) continue;
        const d2 = (x / CELL - col0 - c - 0.5) ** 2 + (y / CELL - row0 - r - 0.5) ** 2;
        const w = 1 / (d2 + 0.1) ** 2;
        sum += w * top;
        weight += w;
        least = Math.min(least, d2);
      }
    return weight && { top: sum / weight, share: Math.min(1, Math.max(0, 1.7 - Math.sqrt(least))) };
  };
  const ground: HeightAt = (x, y) => {
    const { col, row } = cellOf(x, y);
    const mole = moles.size && moleAt(x, y, col, row);
    if (!mole) return landAt(x, y);
    return mole.share === 1 ? mole.top : landAt(x, y) * (1 - mole.share) + mole.top * mole.share;
  };
  /** The ground with its shores run down into the water where nothing holds them. */
  const landAt: HeightAt = (x, y) => {
    const held = heldAt(x, y);
    const run = shore?.at(x, y);
    if (!run) return held;
    const over = held - run.level - FOOT_M;
    const wide = Math.min(SHORE.mostM, Math.max(SHORE.leastM, SHORE.slope * over));
    const t = Math.min(1, run.awayM / wide);
    // Flat at the water and flat where it meets the land.
    return held - run.share * Math.max(0, over) * (1 - t * t * (3 - 2 * t));
  };
  const heldAt: HeightAt = (x, y) => {
    const { col, row, from } = cellOf(x, y);
    if (from > AROUND) return raw(x, y);
    const least = leastAt(x, y);
    if (from > 1) return Math.max(raw(x, y), least);
    // The nearest cells of the bank count most. Far out on the water none does.
    let weight = 1e-5,
      sum = weight * least;
    for (let r = Math.max(0, row - ACROSS); r <= Math.min(rows - 1, row + ACROSS); r++)
      for (const c of banks[r]!) {
        const d2 = (c - col) ** 2 + (r - row) ** 2;
        const fade = 1 - d2 / ACROSS ** 2;
        if (fade <= 0) continue;
        const w = (fade / (d2 + 1)) ** 2;
        sum += w * bank[r * cols + c]!;
        weight += w;
      }
    return Math.max(sum / weight, least);
  };
  /** The cells of the water that have no shore within `QUAY`. */
  const far = spread(open.map(Number), cells, wet, cols, QUAY - 1, low);
  for (const i of moles.keys()) for (const d of [0, ...around]) far[i + d] = 0;
  const bed: HeightAt = (x, y) => {
    const { col, row } = cellOf(x, y);
    const i = row * cols + col;
    if (!far[i]) return ground(x, y);
    const least = leastAt(x, y);
    return Math.min(Math.max(raw(x, y), least), least + DEPTH.wideM - BANK_M);
  };
  return {
    ...{ level, ground, bed },
    gridIn: ([ox, oy], unitM) => ({
      originM: { x: ((col0 + 0.5) * CELL - ox) * unitM, y: ((row0 + 0.5) * CELL - oy) * unitM },
      ...{ cellM: CELL * unitM, cols, rows, heights },
    }),
  };
}

const low = (a: number, b: number) => (b < a ? b : a),
  high = (a: number, b: number) => (b > a ? b : a);
const roundOf = (cols: number) => [-1, 1, -cols, cols, -cols - 1, -cols + 1, cols - 1, cols + 1];
/** Whether a cell and all those round it are marked. */
function all(marked: Uint8Array, cells: readonly number[], around: readonly number[]) {
  const out = new Uint8Array(marked.length);
  for (const i of cells) out[i] = around.every((d) => marked[i + d]) ? 1 : 0;
  return out;
}
/** The lowest or the highest (`pick`) of the cells within so many steps along the water. */
function spread(
  from: ArrayLike<number>,
  cells: readonly number[],
  wet: Uint8Array,
  cols: number,
  steps: number,
  pick: (a: number, b: number) => number,
) {
  let now = Float32Array.from(from);
  let next = now.slice();
  const around = roundOf(cols);
  for (let n = 0; n < steps; n++) {
    for (const i of cells) {
      let own = now[i]!;
      for (const d of around) if (wet[i + d]) own = pick(own, now[i + d]!);
      next[i] = own;
    }
    [now, next] = [next, now];
  }
  return now;
}

/** The same opening once more over a longer way, in pairs of cells, for the `cells` of water that is not
 * steep: some surveys have no heights of it, and what was made up between its banks rises and falls by
 * metres. */
function lowerLong(
  level: Float32Array,
  cells: readonly number[],
  cols: number,
  rows: number,
  ocean: Uint8Array,
) {
  const half = cols / 2;
  const pairs = new Uint8Array(half * (rows / 2));
  const lowest = new Float32Array(pairs.length).fill(Infinity);
  const pairOf = (i: number) => (Math.floor(i / cols) >> 1) * half + ((i % cols) >> 1);
  for (const i of cells) {
    const k = pairOf(i);
    pairs[k] = 1;
    lowest[k] = Math.min(lowest[k]!, level[i]!);
  }
  // As for the cells: none at the edge.
  const list: number[] = [];
  pairs.forEach((marked, k) => {
    const c = k % half,
      r = Math.floor(k / half);
    if (!marked) return;
    if (c && r && c < half - 1 && r < rows / 2 - 1) list.push(k);
    else pairs[k] = 0;
  });
  const opened = spread(
    spread(lowest, list, pairs, half, LONG_SPAN, low),
    ...([list, pairs, half, LONG_SPAN, high] as const),
  );
  for (const i of cells) {
    const k = pairOf(i);
    const most = ocean[i] ? Infinity : LONG_MOST_M;
    if (pairs[k]) level[i] = Math.min(level[i]!, Math.max(opened[k]!, level[i]! - most));
  }
}

/** Marks the cells whose middle lies in a polygon. */
function fill(
  cells: Uint8Array,
  cols: number,
  rows: number,
  rings: readonly Unit[][],
  col0: number,
  row0: number,
) {
  const cuts = new Map<number, number[]>();
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j]!,
        [bx, by] = ring[i]!;
      if (ay === by) continue;
      const from = Math.max(0, Math.ceil(Math.min(ay, by) / CELL - 0.5) - row0),
        to = Math.min(rows, Math.ceil(Math.max(ay, by) / CELL - 0.5) - row0);
      for (let r = from; r < to; r++) {
        const y = (r + row0 + 0.5) * CELL;
        const x = ax + ((y - ay) / (by - ay)) * (bx - ax);
        const row = cuts.get(r);
        if (row) row.push(x);
        else cuts.set(r, [x]);
      }
    }
  for (const [r, row] of cuts) {
    row.sort((a, b) => a - b);
    for (let i = 0; i + 1 < row.length; i += 2) {
      const from = Math.max(0, Math.ceil(row[i]! / CELL - 0.5) - col0),
        to = Math.min(cols, Math.ceil(row[i + 1]! / CELL - 0.5) - col0);
      if (to > from) cells.fill(1, r * cols + from, r * cols + to);
    }
  }
}

/** Marks the cells a line goes through: a stream may be narrower than one. */
function trace(
  cells: Uint8Array,
  cols: number,
  rows: number,
  line: readonly Unit[],
  col0: number,
  row0: number,
) {
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1]!,
      [bx, by] = line[i]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL / 2)));
    for (let n = 0; n <= steps; n++) {
      const c = Math.floor((ax + ((bx - ax) * n) / steps) / CELL) - col0,
        r = Math.floor((ay + ((by - ay) * n) / steps) / CELL) - row0;
      if (c >= 0 && r >= 0 && c < cols && r < rows) cells[r * cols + c] = 1;
    }
  }
}
