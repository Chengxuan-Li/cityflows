import type { CoreRecords } from './core-run';
import { pointOnLine } from './detail';

/**
 * Tiled region: where a car stands in the 3D view, a box along its road's line from the loaded map
 * tiles, as an instance matrix (Frankfurt's traffic display; moved out of stream3d.ts when the
 * streaming order went to the shared tiled core, TASK-709).
 */

/** The instance matrix (column-major, three's order) at `out[at..at + 16]` of a box standing at
 * (x, y, z), its length turned to `heading` (radians, in the ground plane of x east and y south,
 * which is three's x and z). */
export function carMatrix(
  out: Float32Array,
  at: number,
  x: number,
  y: number,
  z: number,
  heading: number,
) {
  const c = Math.cos(heading),
    s = Math.sin(heading);
  // Local x (the length) to (cos, 0, sin); local z (the width) to (-sin, 0, cos); y up.
  out[at] = c;
  out[at + 1] = 0;
  out[at + 2] = s;
  out[at + 3] = 0;
  out[at + 4] = 0;
  out[at + 5] = 1;
  out[at + 6] = 0;
  out[at + 7] = 0;
  out[at + 8] = -s;
  out[at + 9] = 0;
  out[at + 10] = c;
  out[at + 11] = 0;
  out[at + 12] = x;
  out[at + 13] = y;
  out[at + 14] = z;
  out[at + 15] = 1;
}

/** Lines by road, as the map tiles carry them. */
export interface RoadLines {
  offsets: Uint32Array;
  xy: Float32Array;
  cum: Float32Array;
}

/**
 * TASK-590: the cars' places on their roads' lines for one snapshot's records, kept from frame to
 * frame (a snapshot comes ten times a second, frames many more): a record's place is found again
 * only when its road's line is another tile's; and the records by tile, so that a frame after the
 * snapshot's first looks only at the tiles that may show. At a 15 % share the morning has some
 * 85,000 cars, each placed on its line every frame: about 10 ms a frame over the region.
 */
export interface CarLines {
  records: object | null;
  tile: (RoadLines | null | undefined)[];
  x: Float64Array;
  z: Float64Array;
  heading: Float64Array;
  /** The snapshot's records by the tile their road's line is in (its first frame's). */
  groups: Map<RoadLines, number[]> | null;
  /** Each tile's lines' box: min x, min z, max x, max z. */
  boxes: WeakMap<RoadLines, Float64Array>;
}

export const createCarLines = (): CarLines => ({
  records: null,
  tile: [],
  x: new Float64Array(0),
  z: new Float64Array(0),
  heading: new Float64Array(0),
  groups: null,
  boxes: new WeakMap(),
});

function boxOf(lines: CarLines, tile: RoadLines) {
  let box = lines.boxes.get(tile);
  if (!box) {
    box = Float64Array.of(Infinity, Infinity, -Infinity, -Infinity);
    for (let k = 0; k < tile.xy.length; k += 2) {
      box[0] = Math.min(box[0]!, tile.xy[k]!);
      box[1] = Math.min(box[1]!, tile.xy[k + 1]!);
      box[2] = Math.max(box[2]!, tile.xy[k]!);
      box[3] = Math.max(box[3]!, tile.xy[k + 1]!);
    }
    lines.boxes.set(tile, box);
  }
  return box;
}

/**
 * The coarse cars: each record (but those `skip` marks, the puppets) whose road's line is loaded
 * (`roadTile`, its line there `roadLine`), at its share of that line, standing at `liftM` above its
 * road's surface there (`heightOf(road, share)`, 0 without: phase D's raised roads) over the
 * ground there (`groundOf(x, z)`, 0 without: a place with terrain), as an instance matrix in
 * `matrix` and its record in `record`. Returns how many; at most `record`'s length.
 */
export function placeCars(
  records: Pick<CoreRecords, 'count' | 'road' | 'along'>,
  roadTile: readonly (RoadLines | null | undefined)[],
  roadLine: ReadonlyMap<number, number>,
  skip: Uint8Array | null,
  liftM: number,
  matrix: Float32Array,
  record: Int32Array,
  heightOf?: (road: number, share: number) => number,
  groundOf?: (x: number, z: number) => number,
  /** Whether a car at (x, z) may show (the view's frustum): the others are left out. */
  shows?: (x: number, z: number) => boolean,
  /** TASK-590: the places kept for these records (`CarLines`), and whether any car in a box
   * (min x, min z, max x, max z) may show: with both, a car is placed only if its tile's box may
   * show, and a frame after a snapshot's first looks only at the records of those tiles. A tile
   * loaded since the snapshot's first frame has its cars with the next snapshot. */
  lines?: CarLines,
  showsBox?: (box: Float64Array) => boolean,
) {
  const point = { x: 0, y: 0, heading: 0 };
  const grouped = !!lines && lines.records === records && !!lines.groups && !!showsBox;
  if (lines && lines.records !== records) {
    lines.records = records;
    if (lines.x.length < records.count) {
      const size = Math.ceil(records.count * 1.25);
      lines.x = new Float64Array(size);
      lines.z = new Float64Array(size);
      lines.heading = new Float64Array(size);
    }
    lines.tile = new Array<RoadLines | null | undefined>(records.count);
    lines.groups = null;
  }
  const groups = lines && !grouped ? new Map<RoadLines, number[]>() : null;
  let n = 0;
  const place = (i: number, road: number, tile: RoadLines) => {
    if (!lines || lines.tile[i] !== tile) {
      const line = roadLine.get(road)!;
      const total = tile.cum[tile.offsets[line + 1]! - 1]! - tile.cum[tile.offsets[line]!]!;
      pointOnLine(tile.offsets, tile.xy, tile.cum, line, records.along[i]! * total, point);
      if (lines) {
        lines.tile[i] = tile;
        lines.x[i] = point.x;
        lines.z[i] = point.y;
        lines.heading[i] = point.heading;
      }
    } else {
      point.x = lines.x[i]!;
      point.y = lines.z[i]!;
      point.heading = lines.heading[i]!;
    }
    if (shows && !shows(point.x, point.y)) return;
    const y =
      liftM +
      (heightOf ? heightOf(road, records.along[i]!) : 0) +
      (groundOf ? groundOf(point.x, point.y) : 0);
    carMatrix(matrix, 16 * n, point.x, y, point.y, point.heading);
    record[n++] = i;
  };
  if (grouped) {
    for (const [tile, list] of lines.groups!) {
      if (!showsBox!(boxOf(lines, tile))) continue;
      for (const i of list) {
        if (n >= record.length) break;
        const road = records.road[i]!;
        if (skip?.[i] || roadTile[road] !== tile) continue;
        place(i, road, tile);
      }
    }
    return n;
  }
  // The snapshot's first frame: every record grouped by tile, and placed if its tile's box may
  // show (each tile's box looked at once).
  // One look-up a record: its tile's list and whether its box may show.
  const byTile = new Map<RoadLines, { list: number[]; may: boolean }>();
  let last: RoadLines | null = null;
  let entry: { list: number[]; may: boolean } | undefined;
  for (let i = 0; i < records.count && n < record.length; i++) {
    const road = records.road[i]!;
    const tile = roadTile[road];
    if (!tile) continue;
    if (tile !== last) {
      entry = byTile.get(tile);
      if (!entry) {
        entry = { list: [], may: !lines || !showsBox || showsBox(boxOf(lines, tile)) };
        byTile.set(tile, entry);
        groups?.set(tile, entry.list);
      }
      last = tile;
    }
    if (groups) entry!.list.push(i);
    if (skip?.[i] || !entry!.may) continue;
    place(i, road, tile);
  }
  if (lines && groups) lines.groups = groups;
  return n;
}

/** The share of line `l` (of `offsets`, `xy`, `cum`, as the map tiles carry them) at its point
 * nearest (`x`, `y`), 0 to 1. */
export function shareOnLine(
  offsets: Uint32Array,
  xy: Float32Array,
  cum: Float32Array,
  l: number,
  x: number,
  y: number,
) {
  const a = offsets[l]!,
    b = offsets[l + 1]! - 1;
  const total = cum[b]! - cum[a]!;
  if (b <= a || total <= 0) return 0;
  let best = Infinity,
    at = 0;
  for (let k = a; k < b; k++) {
    const x0 = xy[2 * k]!,
      y0 = xy[2 * k + 1]!;
    const dx = xy[2 * k + 2]! - x0,
      dy = xy[2 * k + 3]! - y0;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / len2)) : 0;
    const d = (x0 + dx * t - x) ** 2 + (y0 + dy * t - y) ** 2;
    if (d < best) {
      best = d;
      at = cum[k]! - cum[a]! + t * (cum[k + 1]! - cum[k]!);
    }
  }
  return at / total;
}
