import { MinHeap } from '../geo/heap';
import type { CompiledCity } from '../network';
import { partitionCells } from '../network/cells';
import { detailTest, type DetailArea } from '../network/detail';
import { roadBasis } from '../network/road-basis';
import type { CellParams } from '../schema';
import { airsideBox, farRoads } from './far-field';
import { MESO_SPACING_M } from './meso';

/**
 * Traffic cells, phase 2 (docs/decisions/2026-12-17-traffic-cells.md, sections 4.2 to 4.5;
 * `simParams.farField: 'cells'`): the tiers of the roads round a fixed focus, and the cell model.
 *
 * Tiers. The cells are phase 0's (`partitionCells`, as the overlay router's); a road belongs to the
 * cell of its downstream node, and the corridor layer (motorways, trunk roads, their ramps) to
 * none. Cells with a lane in the focus are micro (lane by lane, as today); `ring` rings of cells
 * round them and the corridor roads outside the focus are the queue tier (`meso.ts`, with the far
 * field's rules: a junction group's roads, the roads its paths cross and those by an airside stay
 * in the lanes); every other cell is the cell tier.
 *
 * The cell model. A car on a road of a cell-tier cell between the first and the last road of its
 * route (a trip departs and arrives in the lanes, as in the far field) is a record: its cell, the
 * route steps it takes there (to the last road of its route in the cell, its exit), when it came
 * in and when it is due out: the free-flow time of those roads x `g(cell, n)`, `n` the cell's
 * records. A record does not keep the `g` it came in with: every record of a cell goes on at the
 * cell's rate `1 / g(cell, n)` free-flow seconds a second, set on the cell clock (`clockS`) from
 * the records there then (a bathtub model, Vickrey; with `g` fixed at entry, a cell filling up
 * kept its early records fast and its late ones slow, and ran away from the reference). Due, it
 * joins its exit road's FIFO, which discharges at the road's
 * capacity from the compile (`dischargeS`) while the way on has room (`room`, or the queue's and
 * the lanes' own rules); otherwise it waits there and still counts in its cell, so spillback moves
 * upstream a cell at a time. The engine moves the records on (`engine.ts`, `stepCells`).
 */

export const MICRO = 0;
export const QUEUE = 1;
export const CELL = 2;

export const DEFAULT_CELL_PARAMS: CellParams = {
  laneKm: 25,
  ring: 1,
  updateS: 60,
  alpha: 0.3,
  rerouteShare: 0.15,
  jamShare: 0.3,
  clockS: 5,
  arterials: false,
  corridorQueues: true,
  queuePenalties: 0.5,
  exitShare: 1,
  dwellS: 60,
};

/** `g` fitted per cell on reference runs (bench/cells-fit.ts): each cell's travel-time factor at
 * accumulation breakpoints, linear between them and flat past the ends; cells without enough data
 * take the generic curve `g0 x (1 + a x (n / storage)^b)`, storage the cell's lane metres / 7.5. */
export interface CellsCalibration {
  /** The partition it was fitted on (`partitionCells`' target, cells, roads): a different city
   * has other cells, and the calibration does not apply. */
  laneKm: number;
  cells: number;
  roads: number;
  generic: { g0: number; a: number; b: number };
  /** By cell: accumulation breakpoints (ascending) and `g` at each. */
  g: Record<string, [n: number[], g: number[]]>;
}

/** Until a place has its fit: the region's reference at 100 % demand, through crossings at low
 * accumulation, took 1.45 times their free-flow time (bench/cells-trace.ts). */
export const GENERIC_G = { g0: 1.45, a: 2, b: 2 };

export interface CellTiers {
  cellCount: number;
  /** Each road's cell; -1 on the corridor layer. */
  cellOfRoad: Int32Array;
  /** Each cell's tier, and each road's (a road by an airside, or a corridor road near the focus,
   * may be micro in a cell of another tier). */
  cellTier: Uint8Array;
  tier: Uint8Array;
  /** Each cell's lane metres off the corridor. */
  laneM: Float64Array;
}

/** What the tiers stand on that no focus changes: the cells, their neighbours (by movements),
 * each cell's lane metres and the roads by an airside. Worked out once a run (the partition takes
 * about half a second on the region); `cellTiers` reads it for each focus. */
export interface CellLayout {
  cellCount: number;
  cellOfRoad: Int32Array;
  neighbours: readonly (readonly number[])[];
  laneM: Float64Array;
  byAirside: Uint8Array;
}

export function cellLayout(compiled: CompiledCity, params: CellParams): CellLayout {
  const partition = partitionCells(roadBasis(compiled), { targetLaneKm: params.laneKm });
  const level = partition.levels[0]!;
  const corridor = partition.corridor.slice();
  // With `arterials`, primary roads join the corridor (they drive as queues outside the focus);
  // the cells stay as the partition drew them.
  if (params.arterials)
    for (const road of compiled.roads) if (road.roadClass === 'primary') corridor[road.idx] = 1;
  const cellCount = level.count;
  const cellOfRoad = Int32Array.from(level.road, (c, r) => (corridor[r] ? -1 : c));
  const neighbours: Set<number>[] = Array.from({ length: cellCount }, () => new Set());
  for (const m of compiled.movements) {
    const a = cellOfRoad[compiled.lanes[m.fromLane]!.road]!;
    const b = cellOfRoad[compiled.lanes[m.toLane]!.road]!;
    if (a >= 0 && b >= 0 && a !== b) {
      neighbours[a]!.add(b);
      neighbours[b]!.add(a);
    }
  }
  const airside = airsideBox(compiled);
  const byAirside = new Uint8Array(compiled.roads.length);
  if (airside)
    for (const lane of compiled.lanes)
      if (
        lane.polyline.some(
          (p) =>
            p.x >= airside.minX &&
            p.x <= airside.maxX &&
            p.y >= airside.minY &&
            p.y <= airside.maxY,
        )
      )
        byAirside[lane.road] = 1;
  const laneM = new Float64Array(cellCount);
  for (const road of compiled.roads) {
    const c = cellOfRoad[road.idx]!;
    if (c >= 0) laneM[c]! += road.lanes.length * road.lengthM;
  }
  return {
    cellCount,
    cellOfRoad,
    neighbours: neighbours.map((set) => [...set].sort((x, y) => x - y)),
    laneM,
    byAirside,
  };
}

export function cellTiers(
  compiled: CompiledCity,
  focus: DetailArea,
  params: CellParams,
  layout: CellLayout = cellLayout(compiled, params),
): CellTiers {
  const { cellCount, cellOfRoad, neighbours, laneM, byAirside } = layout;
  const inFocus = detailTest(focus);
  const cellTier = new Uint8Array(cellCount).fill(CELL);
  for (const lane of compiled.lanes) {
    const c = cellOfRoad[lane.road]!;
    if (c >= 0 && cellTier[c] !== MICRO && lane.polyline.some(inFocus)) cellTier[c] = MICRO;
  }
  let frontier = [...cellTier.keys()].filter((c) => cellTier[c] === MICRO);
  for (let depth = 0; depth < params.ring; depth++) {
    const next: number[] = [];
    for (const c of frontier)
      for (const d of neighbours[c]!)
        if (cellTier[d] === CELL) {
          cellTier[d] = QUEUE;
          next.push(d);
        }
    frontier = next;
  }
  // The far field's rules decide which roads of the queue tier drive as queues.
  const far = farRoads(compiled, focus);
  const tier = new Uint8Array(compiled.roads.length);
  for (const road of compiled.roads) {
    const c = cellOfRoad[road.idx]!;
    if (c < 0 && !params.corridorQueues) tier[road.idx] = MICRO;
    else if (c < 0 || cellTier[c] === QUEUE) tier[road.idx] = far[road.idx] ? QUEUE : MICRO;
    else if (cellTier[c] === CELL) tier[road.idx] = byAirside[road.idx] ? MICRO : CELL;
    else tier[road.idx] = MICRO;
  }
  return { cellCount, cellOfRoad, cellTier, tier, laneM };
}

function word(hash: number, value: number) {
  let h = hash;
  for (let shift = 0; shift < 32; shift += 8) {
    h ^= (value >>> shift) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function createCellModel(
  compiled: CompiledCity,
  vehicleCount: number,
  tiers: CellTiers,
  params: CellParams,
  calibration?: CellsCalibration,
) {
  const { cellCount } = tiers;
  if (
    calibration &&
    (calibration.cells !== cellCount ||
      calibration.roads !== compiled.roads.length ||
      calibration.laneKm !== params.laneKm)
  )
    throw new Error(
      `The cells' calibration is for ${calibration.cells} cells of ${calibration.laneKm} lane-km on ${calibration.roads} roads; this city has ${cellCount} on ${compiled.roads.length}`,
    );
  const fullStorage = Float64Array.from(tiers.laneM, (m) => Math.max(1, m / MESO_SPACING_M));
  const storage = Float64Array.from(fullStorage, (s) => Math.max(1, s * params.jamShare));
  const generic = calibration?.generic ?? GENERIC_G;
  const tables = Array.from({ length: cellCount }, (_, c) => calibration?.g[c]);
  /** Records in each cell (those waiting at its exits too). */
  const count = new Int32Array(cellCount);
  const cell = new Int32Array(vehicleCount).fill(-1);
  const endStep = new Int32Array(vehicleCount);
  const enteredS = new Float64Array(vehicleCount);
  /** When a record is due out, once its cell's clock has it within the current tick (Infinity
   * before). */
  const dueS = new Float64Array(vehicleCount);
  const freeFlowS = new Float64Array(vehicleCount);
  /** Each cell's progress clock (free-flow seconds gone by at its rate) at `clockAtS`, its rate
   * till the next tick, and its records by the progress at which each is due out. */
  const progress = new Float64Array(cellCount);
  const rate = new Float64Array(cellCount);
  let clockAtS = -Infinity;
  const pending = Array.from({ length: cellCount }, () => new MinHeap());
  /** The cell's progress clock when a record came in, and when it is due out. */
  const startProgress = new Float64Array(vehicleCount);
  const targetProgress = new Float64Array(vehicleCount);
  /** The free-flow time of the record's roads before its route step now (`advance`). */
  const passedS = new Float64Array(vehicleCount);
  const waiting = new Uint8Array(vehicleCount);
  const listed = new Int32Array(vehicleCount).fill(-1);
  const records: number[] = [];
  /** Records due out in the current tick, by due time. */
  const heap = new MinHeap();
  // The exits' FIFOs, by exit key (the engine's: a road and the road it leads to, so the ways off
  // a road discharge side by side, as its lanes do); the keys with cars, ascending; each exit's
  // time in hand.
  const exits = new Map<number, number[]>();
  const active: number[] = [];
  const credit = new Map<number, number>();
  const dischargeOf = new Float64Array(vehicleCount);
  const waitRoad = new Float64Array(vehicleCount).fill(-1);

  function rank(value: number) {
    let low = 0;
    let high = active.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (active[mid]! < value) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  function g(c: number, n: number) {
    const table = tables[c];
    if (!table) return generic.g0 * (1 + generic.a * (n / fullStorage[c]!) ** generic.b);
    const [at, values] = table;
    if (n <= at[0]!) return values[0]!;
    for (let i = 1; i < at.length; i++)
      if (n <= at[i]!)
        return (
          values[i - 1]! +
          ((values[i]! - values[i - 1]!) * (n - at[i - 1]!)) / (at[i]! - at[i - 1]!)
        );
    return values.at(-1)!;
  }

  const progressAt = (c: number, timeS: number) => progress[c]! + (timeS - clockAtS) * rate[c]!;

  /** A record due by the end of the current tick gets its due time and joins the due heap. */
  function schedule(c: number, endS: number) {
    const queue = pending[c]!;
    const horizon = progressAt(c, endS);
    while (queue.peekCost() <= horizon) {
      const target = queue.peekCost();
      const id = queue.pop()!;
      if (cell[id] !== c || targetProgress[id] !== target) continue;
      dueS[id] = clockAtS + (target - progress[c]!) / rate[c]!;
      heap.push(id, dueS[id]!);
    }
  }

  return {
    tiers,
    count: count as Readonly<Int32Array>,
    storage: storage as Readonly<Float64Array>,
    cell: cell as Readonly<Int32Array>,
    endStep: endStep as Readonly<Int32Array>,
    enteredS: enteredS as Readonly<Float64Array>,
    dueS: dueS as Readonly<Float64Array>,
    freeFlowS: freeFlowS as Readonly<Float64Array>,
    passedS,
    waiting: waiting as Readonly<Uint8Array>,
    records: records as readonly number[],
    activeExits: active as readonly number[],
    g,
    room: (c: number) => count[c]! < storage[c]!,
    /** The cell clock's tick at `timeS`: each cell's rate from its records now, till `timeS +
     * clockS`. */
    tick(timeS: number) {
      for (let c = 0; c < cellCount; c++) {
        if (clockAtS > -Infinity) progress[c]! += (timeS - clockAtS) * rate[c]!;
        rate[c] = 1 / g(c, count[c]!);
      }
      clockAtS = timeS;
      for (let c = 0; c < cellCount; c++) schedule(c, timeS + params.clockS);
    },
    /** A record's route was renumbered (a new route from its exit road): its exit is step `end`. */
    renumber(id: number, end: number) {
      endStep[id] = end;
    },
    /** The free-flow time a record has gone along its roads by `timeS`. */
    gone: (id: number, timeS: number) =>
      Math.min(freeFlowS[id]!, progressAt(cell[id]!, timeS) - startProgress[id]!),
    /** Makes car `id` a record of cell `c` to route step `end`, `travelS` its roads' free-flow
     * time. */
    enter(id: number, c: number, end: number, travelS: number, timeS: number) {
      count[c]!++;
      cell[id] = c;
      endStep[id] = end;
      enteredS[id] = timeS;
      dueS[id] = Infinity;
      freeFlowS[id] = travelS;
      passedS[id] = 0;
      waiting[id] = 0;
      listed[id] = records.push(id) - 1;
      startProgress[id] = progressAt(c, timeS);
      targetProgress[id] = startProgress[id]! + travelS;
      pending[c]!.push(id, targetProgress[id]!);
      schedule(c, clockAtS + params.clockS);
    },
    /** Takes a record out of its cell (and its exit's FIFO, when it waits there). */
    leave(id: number) {
      const c = cell[id]!;
      if (c === -1) return;
      count[c]!--;
      cell[id] = -1;
      const at = listed[id]!;
      const last = records.pop()!;
      if (last !== id) {
        records[at] = last;
        listed[last] = at;
      }
      listed[id] = -1;
      if (waiting[id]) {
        waiting[id] = 0;
        const key = waitRoad[id]!;
        const queue = exits.get(key)!;
        queue.splice(queue.indexOf(id), 1);
        if (!queue.length) {
          exits.delete(key);
          active.splice(rank(key), 1);
          credit.delete(key);
        }
      }
    },
    /** The records due by `timeS`, in due order (stale heap entries skipped). */
    due(timeS: number, out: number[]) {
      out.length = 0;
      while (heap.peekCost() <= timeS) {
        const cost = heap.peekCost();
        const id = heap.pop()!;
        if (cell[id] !== -1 && !waiting[id] && dueS[id] === cost) out.push(id);
      }
      return out;
    },
    /** A due record joins the FIFO of exit `key` (a non-negative integer), taking `dischargeS`
     * of it at the front. */
    wait(id: number, key: number, dischargeS: number) {
      let queue = exits.get(key);
      if (!queue) {
        exits.set(key, (queue = []));
        active.splice(rank(key), 0, key);
        // An exit nobody waits at lets its first car straight on: the junction's own delay is in
        // `g` (fitted on whole crossings), so only a queue at the exit waits for its capacity.
        credit.set(key, dischargeS);
      }
      queue.push(id);
      waiting[id] = 1;
      waitRoad[id] = key;
      dischargeOf[id] = dischargeS;
    },
    /** Lets each exit's front records leave in key order while its capacity allows and `exit`
     * takes them (false: the way on has no room, the FIFO waits). */
    stepExits(dtS: number, exit: (id: number) => boolean) {
      for (const key of active.slice()) {
        const queue = exits.get(key)!;
        let inHand = Math.min(credit.get(key)! + dtS, dischargeOf[queue[0]!]!);
        while (inHand >= dischargeOf[queue[0]!]! - 1e-9) {
          const id = queue[0]!;
          if (!exit(id)) break;
          // `exit` took it out of its cell (`leave`), which dropped it from the FIFO.
          inHand -= dischargeOf[id]!;
          if (!exits.has(key)) break;
        }
        if (exits.has(key)) credit.set(key, inHand);
      }
    },
    hash(hash: number) {
      let h = hash;
      for (let c = 0; c < cellCount; c++) h = word(h, count[c]!);
      for (const key of active) {
        h = word(h, key % 4294967296);
        for (const id of exits.get(key)!) h = word(h, id + 1);
      }
      for (const id of records.slice().sort((a, b) => a - b)) {
        h = word(h, id + 1);
        h = word(h, Math.round(targetProgress[id]! * 10));
      }
      return h;
    },
  };
}

export type CellModel = ReturnType<typeof createCellModel>;
