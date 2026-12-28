import type { CSignal } from '../network';
import { signalStateAt } from '../network/signals';
import { PUPPET_CAP, packPuppets, type PuppetEntry } from '../sim/puppets';
import type { CellDetailMeta, MapTileMeta } from './build';
import { arraysOf, type TiledFile } from './format';

/**
 * Tiled region, phase B: what the page makes of the tiles it loads, for display only. A map tile
 * as lines by road; a cell's detail package as lanes, movements and signal programs; and the
 * puppets of a cell's records on its lanes (`packPuppets`): the lane is one whose movement goes
 * onto the record's next road, the place its share of the road at free flow over that lane and
 * movement, held at the stop line while the movement's signal is not green in the package's fixed
 * program at the clock time, or while the record waits at its exit.
 */

/** The kinds of the map tiles and the cells' detail packages (`build.ts` writes them; Frankfurt's
 * traffic files, kept out of the shared container format.ts since TASK-709). */
export const MAP_KIND = 'cityflows-tiled-map';
export const CELL_KIND = 'cityflows-tiled-cell';

/** Cumulative lengths of the polylines `offsets` cut from `xy`, one per point. */
function cumulative(offsets: Uint32Array, xy: Float32Array) {
  const out = new Float32Array(xy.length / 2);
  for (let l = 0; l + 1 < offsets.length; l++) {
    const [a, b] = [offsets[l]!, offsets[l + 1]!];
    for (let k = a + 1; k < b; k++)
      out[k] =
        out[k - 1]! + Math.hypot(xy[2 * k]! - xy[2 * k - 2]!, xy[2 * k + 1]! - xy[2 * k - 1]!);
  }
  return out;
}

/** The point `atM` along line `l` (clamped to its ends), and its heading. */
export function pointOnLine(
  offsets: Uint32Array,
  xy: Float32Array,
  cum: Float32Array,
  l: number,
  atM: number,
  out: { x: number; y: number; heading: number },
) {
  const a = offsets[l]!;
  const b = offsets[l + 1]! - 1;
  if (b <= a) {
    out.x = xy[2 * a]!;
    out.y = xy[2 * a + 1]!;
    out.heading = 0;
    return out;
  }
  const from = cum[a]!;
  let k = a;
  while (k < b - 1 && cum[k + 1]! - from < atM) k++;
  const span = cum[k + 1]! - cum[k]!;
  const t = span > 0 ? Math.min(1, Math.max(0, (atM - (cum[k]! - from)) / span)) : 0;
  const dx = xy[2 * k + 2]! - xy[2 * k]!;
  const dy = xy[2 * k + 3]! - xy[2 * k + 1]!;
  out.x = xy[2 * k]! + dx * t;
  out.y = xy[2 * k + 1]! + dy * t;
  out.heading = Math.atan2(dy, dx);
  return out;
}

export interface MapTile {
  key: string;
  meta: MapTileMeta;
  road: Int32Array;
  cell: Int32Array;
  offsets: Uint32Array;
  xy: Float32Array;
  cum: Float32Array;
}

export function mapTile(key: string, file: TiledFile): MapTile {
  if (file.kind !== MAP_KIND) throw new Error(`Not a map tile: ${file.kind}`);
  const a = arraysOf(file, {
    road: Int32Array,
    cell: Int32Array,
    offsets: Uint32Array,
    xy: Float32Array,
  });
  return { key, meta: file.meta as MapTileMeta, ...a, cum: cumulative(a.offsets, a.xy) };
}

export interface CellDetail {
  cell: number;
  meta: CellDetailMeta;
  lane: Int32Array;
  /** By movement slot, its compiled index (the programs list those). */
  movement: Int32Array;
  laneRoad: Int32Array;
  laneLengthM: Float32Array;
  laneStopM: Float32Array;
  laneOffsets: Uint32Array;
  laneXy: Float32Array;
  laneCum: Float32Array;
  movementFromLane: Int32Array;
  movementLengthM: Float32Array;
  movementOffsets: Uint32Array;
  movementXy: Float32Array;
  movementCum: Float32Array;
  /** The lane slots of a road, by lane index. */
  lanesOfRoad: Map<number, number[]>;
  /** The movement slots from a road onto another, by `<from>><to>`, by their from-lane's index. */
  moves: Map<string, number[]>;
  laneSlot: Map<number, number>;
  /** By movement slot: the program (index in `programs`) of the signal whose phases serve it, -1
   * for none. */
  movementSignal: Int32Array;
  programs: CSignal[];
}

export function cellDetail(file: TiledFile): CellDetail {
  if (file.kind !== CELL_KIND) throw new Error(`Not a cell package: ${file.kind}`);
  const meta = file.meta as CellDetailMeta;
  const a = arraysOf(file, {
    lane: Int32Array,
    laneRoad: Int32Array,
    laneIndex: Uint8Array,
    laneLengthM: Float32Array,
    laneStopM: Float32Array,
    laneOffsets: Uint32Array,
    laneXy: Float32Array,
    movement: Int32Array,
    movementFromLane: Int32Array,
    movementFromRoad: Int32Array,
    movementToRoad: Int32Array,
    movementLengthM: Float32Array,
    movementOffsets: Uint32Array,
    movementXy: Float32Array,
    signalOffsetS: Float64Array,
    signalAmberS: Float64Array,
    signalAllRedS: Float64Array,
    signalCycleS: Float64Array,
    phaseOffsets: Uint32Array,
    phaseGreenS: Float64Array,
    phaseMovementOffsets: Uint32Array,
    phaseMovements: Int32Array,
  });
  const laneSlot = new Map<number, number>();
  const lanesOfRoad = new Map<number, number[]>();
  const order = Array.from(a.lane, (_, i) => i).sort(
    (p, q) => a.laneRoad[p]! - a.laneRoad[q]! || a.laneIndex[p]! - a.laneIndex[q]!,
  );
  for (const i of order) {
    laneSlot.set(a.lane[i]!, i);
    const road = a.laneRoad[i]!;
    let list = lanesOfRoad.get(road);
    if (!list) lanesOfRoad.set(road, (list = []));
    list.push(i);
  }
  const moves = new Map<string, number[]>();
  const movementSlot = new Map<number, number>();
  a.movement.forEach((m, i) => {
    movementSlot.set(m, i);
    const key = `${a.movementFromRoad[i]}>${a.movementToRoad[i]}`;
    let list = moves.get(key);
    if (!list) moves.set(key, (list = []));
    list.push(i);
  });
  // By the from-lane's index, so the choice is the same whatever order the package lists them.
  for (const list of moves.values())
    list.sort(
      (p, q) =>
        a.laneIndex[laneSlot.get(a.movementFromLane[p]!)!]! -
          a.laneIndex[laneSlot.get(a.movementFromLane[q]!)!]! || p - q,
    );
  const programs: CSignal[] = [];
  const movementSignal = new Int32Array(a.movement.length).fill(-1);
  for (let s = 0; s < a.signalCycleS.length; s++) {
    const phases: CSignal['phases'] = [];
    for (let p = a.phaseOffsets[s]!; p < a.phaseOffsets[s + 1]!; p++) {
      const movements = Array.from(
        a.phaseMovements.subarray(a.phaseMovementOffsets[p]!, a.phaseMovementOffsets[p + 1]!),
      );
      for (const m of movements) {
        const slot = movementSlot.get(m);
        if (slot !== undefined) movementSignal[slot] = s;
      }
      phases.push({ durationS: a.phaseGreenS[p]!, movements, walk: [] });
    }
    programs.push({
      offsetS: a.signalOffsetS[s]!,
      amberS: a.signalAmberS[s]!,
      allRedS: a.signalAllRedS[s]!,
      cycleS: a.signalCycleS[s]!,
      phases,
    });
  }
  return {
    cell: meta.cell,
    meta,
    lane: a.lane,
    movement: a.movement,
    laneRoad: a.laneRoad,
    laneLengthM: a.laneLengthM,
    laneStopM: a.laneStopM,
    laneOffsets: a.laneOffsets,
    laneXy: a.laneXy,
    laneCum: cumulative(a.laneOffsets, a.laneXy),
    movementFromLane: a.movementFromLane,
    movementLengthM: a.movementLengthM,
    movementOffsets: a.movementOffsets,
    movementXy: a.movementXy,
    movementCum: cumulative(a.movementOffsets, a.movementXy),
    lanesOfRoad,
    moves,
    laneSlot,
    movementSignal,
    programs,
  };
}

/** The lane (slot) a record on `road` stands on and the movement (slot, -1 none) it takes: of the
 * movements from `road` onto `next`, the one picked by the record's id; with none, a lane of
 * `road` picked the same way. Null when the package has no lane of `road`. */
export function puppetLane(detail: CellDetail, road: number, next: number, id: number) {
  const moves = next >= 0 ? detail.moves.get(`${road}>${next}`) : undefined;
  if (moves?.length) {
    const movement = moves[id % moves.length]!;
    return { lane: detail.laneSlot.get(detail.movementFromLane[movement]!)!, movement };
  }
  const lanes = detail.lanesOfRoad.get(road);
  if (!lanes?.length) return null;
  return { lane: lanes[id % lanes.length]!, movement: -1 };
}

/** Whether movement slot `movement`'s signal shows anything but green at `timeS` (no signal:
 * false). */
export function movementRed(detail: CellDetail, movement: number, timeS: number) {
  const s = movement >= 0 ? detail.movementSignal[movement]! : -1;
  if (s < 0) return false;
  const program = detail.programs[s]!;
  const { phase, state } = signalStateAt(program, timeS);
  return !(
    state === 'green' && program.phases[phase]!.movements.includes(detail.movement[movement]!)
  );
}

export interface SnapshotRecords {
  count: number;
  id: Int32Array;
  road: Int32Array;
  along: Float32Array;
  next: Int32Array;
  cell: Int32Array;
  waiting: Uint8Array;
  delayS: Float32Array;
}

export const PUPPET_LENGTH_M = 4.5;

/** The puppets of the records in the cells of `details` (at most `PUPPET_CAP`, in record order):
 * where each stands, its heading, whether a red light or its exit holds it, and its record's
 * index in `records`. */
export function placePuppets(
  details: ReadonlyMap<number, CellDetail>,
  records: SnapshotRecords,
  timeS: number,
) {
  const index: number[] = [];
  const where: { detail: CellDetail; lane: number; movement: number }[] = [];
  const entries: PuppetEntry[] = [];
  for (let i = 0; i < records.count && index.length < PUPPET_CAP; i++) {
    const detail = details.get(records.cell[i]!);
    if (!detail) continue;
    const id = records.id[i]!;
    const choice = puppetLane(detail, records.road[i]!, records.next[i]!, id);
    if (!choice) continue;
    const laneM = detail.laneLengthM[choice.lane]!;
    const waiting = records.waiting[i]! === 1;
    const pathM = laneM + (choice.movement >= 0 ? detail.movementLengthM[choice.movement]! : 0);
    const stopM = detail.laneStopM[choice.lane]!;
    index.push(i);
    where.push({ detail, ...choice });
    entries.push({
      id,
      lane: detail.cell * 1_000_000 + choice.lane,
      freeM: waiting ? laneM : records.along[i]! * pathM,
      limitM: waiting || movementRed(detail, choice.movement, timeS) ? stopM : Infinity,
      lengthM: PUPPET_LENGTH_M,
      dueS: 0,
    });
  }
  const { atM, held } = packPuppets(entries);
  const n = index.length;
  const out = {
    count: n,
    record: Int32Array.from(index),
    x: new Float32Array(n),
    y: new Float32Array(n),
    heading: new Float32Array(n),
    held,
  };
  const pose = { x: 0, y: 0, heading: 0 };
  for (let k = 0; k < n; k++) {
    const { detail, lane, movement } = where[k]!;
    const at = atM[k]!;
    const laneM = detail.laneLengthM[lane]!;
    if (movement >= 0 && at > laneM)
      pointOnLine(
        detail.movementOffsets,
        detail.movementXy,
        detail.movementCum,
        movement,
        at - laneM,
        pose,
      );
    else {
      pointOnLine(detail.laneOffsets, detail.laneXy, detail.laneCum, lane, Math.max(0, at), pose);
      // Back past the lane's start: on along its first stretch's line.
      if (at < 0) {
        pose.x += Math.cos(pose.heading) * at;
        pose.y += Math.sin(pose.heading) * at;
      }
    }
    out.x[k] = pose.x;
    out.y[k] = pose.y;
    out.heading[k] = pose.heading;
  }
  return out;
}
