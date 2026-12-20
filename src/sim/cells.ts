import { MinHeap } from '../geo/heap';
import type { CompiledCity } from '../network';
import { corridorRoads, partitionCells } from '../network/cells';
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
 * none. Cells with a lane in the focus are micro (lane by lane, as today), and the `pinned` ones;
 * `ring` rings of cells round them and the corridor roads outside the focus are the queue tier
 * (`meso.ts`, with the far field's rules: a junction group's roads, the roads its paths cross and
 * those by an airside stay in the lanes); every other cell is the cell tier.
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
  queuePenalties: 0,
  exitShare: 1,
  queueDischarge: 1,
  exitBurstS: 60,
  dwellS: 60,
  lookahead: 0,
  parkingGuard: false,
  pinned: [],
  spillback: false,
  spillbackFloor: 0.05,
  departuresPerStep: 0,
  departureFacilities: 0,
  followCamera: false,
  allCoarse: false,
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
  /** The roads' discharge: what left a road while cars waited at its end in the reference runs,
   * veh/h for the whole road (every road with enough such time, and the cut roads, those leading
   * into another cell, that let out more than generic); a cell's exit road without an entry takes
   * `generic`, veh/h a lane, by the control at its end. */
  discharge?: { generic: [signal: number, other: number]; roads: number[]; vph: number[] };
  /** Spillback (`CellParams.spillback`): by cell, the most cars it took in 5 minutes (`peak`) and
   * the share of its storage (lane metres / 7.5) in records at which it would take none (`xj`),
   * fitted on the reference bins with cars waiting to enter it (bench/cells-chain.ts). */
  supply?: { peak: number[]; xj: number[] };
}

/** How far down an exit's FIFO a step looks past records held for room (their way blocked). */
const EXIT_SCAN = 32;

/** Until a place has its exits fitted: the region's cut roads, veh/h a lane while cars waited at
 * their end (bench/cells-fit.ts on its references, the roads' median). */
export const GENERIC_EXIT_VPH: [signal: number, other: number] = [280, 280];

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
  /** Each node's cell; a road's is its downstream node's (-1 on the corridor layer). */
  cellOfNode: Int32Array;
  neighbours: readonly (readonly number[])[];
  laneM: Float64Array;
  byAirside: Uint8Array;
}

export function cellLayout(compiled: CompiledCity, params: CellParams): CellLayout {
  const partition = partitionCells(roadBasis(compiled), { targetLaneKm: params.laneKm });
  const level = partition.levels[0]!;
  return layoutOn(compiled, level.count, level.node, partition.corridor, params);
}

/** Traffic cells, phase 5: the layout of `next`, an edit of the city `layout` was made for, on the
 * same cells. An edit never partitions the city again: the cell model's calibration, the overlay's
 * tables and the tiers stand on the cells. A node keeps its cell; a node the edit adds takes the
 * cell of the nearest node it kept. */
export function extendLayout(
  layout: CellLayout,
  before: CompiledCity,
  next: CompiledCity,
  params: CellParams,
): CellLayout {
  const cellOfNode = new Int32Array(next.nodes.length).fill(-1);
  const added: number[] = [];
  for (const node of next.nodes) {
    const old = before.index.node.get(node.id);
    if (old === undefined) added.push(node.idx);
    else cellOfNode[node.idx] = layout.cellOfNode[old]!;
  }
  const kept = next.nodes.filter((node) => cellOfNode[node.idx]! >= 0);
  for (const n of added) {
    const { x, y } = next.nodes[n]!.pos;
    let best = Infinity;
    for (const node of kept) {
      const d = (node.pos.x - x) ** 2 + (node.pos.y - y) ** 2;
      if (d < best) {
        best = d;
        cellOfNode[n] = cellOfNode[node.idx]!;
      }
    }
  }
  return layoutOn(next, layout.cellCount, cellOfNode, corridorRoads(next), params);
}

function layoutOn(
  compiled: CompiledCity,
  cellCount: number,
  cellOfNode: Int32Array,
  corridorOf: Uint8Array,
  params: CellParams,
): CellLayout {
  const corridor = corridorOf.slice();
  // With `arterials`, primary roads join the corridor (they drive as queues outside the focus);
  // the cells stay as the partition drew them.
  if (params.arterials)
    for (const road of compiled.roads) if (road.roadClass === 'primary') corridor[road.idx] = 1;
  const cellOfRoad = Int32Array.from(compiled.roads, (road) =>
    corridor[road.idx] ? -1 : cellOfNode[road.to]!,
  );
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
    cellOfNode,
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
  for (const c of params.pinned) if (c >= 0 && c < cellCount) cellTier[c] = MICRO;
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

/** Spillback: the supply's period (the calibration's `peak` is cars in it). */
const SUPPLY_BIN_S = 300;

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
  given: CellTiers,
  params: CellParams,
  calibration?: CellsCalibration,
) {
  let tiers = given;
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
  const storageOf = (laneM: Float64Array) => {
    const full = Float64Array.from(laneM, (m) => Math.max(1, m / MESO_SPACING_M));
    return [full, Float64Array.from(full, (s) => Math.max(1, s * params.jamShare))] as const;
  };
  let [fullStorage, storage] = storageOf(tiers.laneM);
  const generic = calibration?.generic ?? GENERIC_G;
  const tables = Array.from({ length: cellCount }, (_, c) => calibration?.g[c]);
  // Spillback (`CellParams.spillback`): each cell's cars in hand to take in from other cells' roads,
  // filled at its supply, peak x max(floor, 1 - records / (xj x storage)) cars a 5 minutes (set at
  // each tick of the clock, as g), up to the supply of `exitBurstS` (at least one car); none at
  // the start.
  const supply = params.spillback ? calibration?.supply : undefined;
  if (params.spillback && (!supply || supply.peak.length !== cellCount))
    throw new Error("Spillback needs the calibration's supply for every cell");
  const intake = new Float64Array(cellCount);
  const intakeRate = new Float64Array(cellCount);
  const supplyPerS = (c: number) =>
    (supply!.peak[c]! *
      Math.max(params.spillbackFloor, 1 - count[c]! / (supply!.xj[c]! * fullStorage[c]!))) /
    SUPPLY_BIN_S;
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
  // The exits' FIFOs, by exit road (the road a record leaves its cell from: its ways on share the
  // road's capacity); the roads with records waiting, ascending; each road's time in hand; and
  // each waiting record's road and way on.
  const exits = new Map<number, number[]>();
  const active: number[] = [];
  const credit = new Map<number, number>();
  /** Each exit road's time in hand when its FIFO last emptied, and the exits' clock then (it
   * refills while nobody waits, up to `exitBurstS`). */
  let bank = new Float64Array(compiled.roads.length).fill(Infinity);
  let bankAtS = new Float64Array(compiled.roads.length);
  let exitClockS = 0;
  const dischargeOf = new Float64Array(vehicleCount);
  const waitRoad = new Int32Array(vehicleCount).fill(-1);
  const waitNext = new Int32Array(vehicleCount).fill(-1);
  /** Each road's time between two cars out of its cell while they queue at its end, and its
   * fitted discharge for the queue tier (veh/h; a cell's road times `queueDischarge`, a corridor
   * road's as fitted; 0 without one: the far field's queues keep their own). */
  let exitS = new Float64Array(compiled.roads.length);
  let dischargeVph = new Float64Array(compiled.roads.length);
  const [signalVph, otherVph] = calibration?.discharge?.generic ?? GENERIC_EXIT_VPH;
  /** A road's time between two cars out by the generic rate a lane for the control at its end. */
  const genericExitS = (city: CompiledCity, r: number) => {
    const road = city.roads[r]!;
    const control = city.nodes[road.to]?.control === 'signal' ? signalVph : otherVph;
    return 3600 / (control * Math.max(1, road.lanes.length));
  };
  {
    for (let r = 0; r < exitS.length; r++) exitS[r] = genericExitS(compiled, r);
    const fitted = calibration?.discharge;
    fitted?.roads.forEach((r, i) => {
      exitS[r] = 3600 / fitted.vph[i]!;
      dischargeVph[r] = fitted.vph[i]! * (tiers.cellOfRoad[r]! < 0 ? 1 : params.queueDischarge);
    });
    for (let r = 0; r < exitS.length; r++) exitS[r]! /= params.exitShare;
  }
  /** The ways on a front record found without room this step (`stepExits`). */
  const blocked: number[] = [];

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
    get tiers(): CellTiers {
      return tiers;
    },
    count: count as Readonly<Int32Array>,
    get storage(): Readonly<Float64Array> {
      return storage;
    },
    cell: cell as Readonly<Int32Array>,
    endStep: endStep as Readonly<Int32Array>,
    enteredS: enteredS as Readonly<Float64Array>,
    dueS: dueS as Readonly<Float64Array>,
    freeFlowS: freeFlowS as Readonly<Float64Array>,
    passedS,
    waiting: waiting as Readonly<Uint8Array>,
    /** Each waiting record's exit road (stale once it has left: read with `waiting`). */
    waitRoad: waitRoad as Readonly<Int32Array>,
    records: records as readonly number[],
    activeExits: active as readonly number[],
    get dischargeVph(): Readonly<Float64Array> {
      return dischargeVph;
    },
    g,
    room: (c: number) => count[c]! < storage[c]!,
    /** Whether cell `c` takes a car in from a road of cell `from` (-1: the corridor): its room, and
     * with spillback its supply when `from` is another cell (a car's own cell takes it on, as from
     * its first road, without). */
    accepts: (c: number, from: number) =>
      count[c]! < storage[c]! && (!supply || from === c || intake[c]! >= 1),
    /** Spillback: cell `c`'s supply now, cars a second (null without spillback). Read only. */
    supplyRate: (c: number) => (supply ? intakeRate[c]! : null),
    /** A car came into cell `c` from a road of cell `from`: with spillback, one of its supply. */
    take(c: number, from: number) {
      if (supply && from !== c) intake[c]!--;
    },
    /** The cell clock's tick at `timeS`: each cell's rate from its records now, till `timeS +
     * clockS`. */
    tick(timeS: number) {
      if (supply)
        for (let c = 0; c < cellCount; c++) {
          const perS = supplyPerS(c);
          const cap = Math.max(1, perS * params.exitBurstS);
          intake[c] =
            clockAtS > -Infinity
              ? Math.min(cap, intake[c]! + (timeS - clockAtS) * intakeRate[c]!)
              : 0;
          intakeRate[c] = perS;
        }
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
        const road = waitRoad[id]!;
        const queue = exits.get(road)!;
        queue.splice(queue.indexOf(id), 1);
        if (!queue.length) {
          exits.delete(road);
          active.splice(rank(road), 1);
          bank[road] = credit.get(road)!;
          bankAtS[road] = exitClockS;
          credit.delete(road);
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
    /** The time between two records out of their cells by `road` while they queue at its end. */
    exitS: (road: number) => exitS[road]!,
    /** A due record joins the FIFO at the end of its exit road `road`, to go on to road `next`,
     * taking `dischargeS` of the road's time at the front. */
    wait(id: number, road: number, next: number, dischargeS = exitS[road]!) {
      let queue = exits.get(road);
      if (!queue) {
        exits.set(road, (queue = []));
        active.splice(rank(road), 0, road);
        // An exit nobody waits at lets its first car straight on, and a burst of them while it has
        // time in hand (`exitBurstS`, banked while nobody waits): the junction's own delay is in
        // `g` (fitted on whole crossings), so only a queue beyond its capacity waits for it.
        credit.set(
          road,
          Math.min(
            Math.max(dischargeS, params.exitBurstS),
            bank[road]! + exitClockS - bankAtS[road]!,
          ),
        );
      }
      queue.push(id);
      waiting[id] = 1;
      waitRoad[id] = road;
      waitNext[id] = next;
      dischargeOf[id] = dischargeS;
    },
    /** Lets each exit road's records leave in due order, in road order, while the road's capacity
     * allows and `exit` takes them (false: the way on has no room; the records after it for the
     * same way wait, those for other ways may pass, as in their own lanes). */
    stepExits(dtS: number, exit: (id: number) => boolean) {
      exitClockS += dtS;
      for (const road of active.slice()) {
        const queue = exits.get(road)!;
        let inHand = Math.min(
          credit.get(road)! + dtS,
          Math.max(dischargeOf[queue[0]!]!, params.exitBurstS),
        );
        blocked.length = 0;
        for (let i = 0; i < queue.length && i < EXIT_SCAN;) {
          const id = queue[i]!;
          if (inHand < dischargeOf[id]! - 1e-9) break;
          if (blocked.includes(waitNext[id]!)) {
            i++;
            continue;
          }
          if (!exit(id)) {
            blocked.push(waitNext[id]!);
            i++;
            continue;
          }
          // `exit` took it out of its cell (`leave`), which dropped it from the FIFO.
          inHand -= dischargeOf[id]!;
          if (!exits.has(road)) break;
        }
        if (exits.has(road)) credit.set(road, inHand);
        else {
          bank[road] = inHand;
          bankAtS[road] = exitClockS;
        }
      }
    },
    /** Traffic cells, phase 5: the city was edited, `roads` each old road's index in `next` (-1:
     * removed), and `next` stands on the same cells with the tiers `nextTiers`. The records stay as
     * they are: the engine has taken back to the lanes every record whose way the edit changed, so
     * none waits at or for a road it removed. The exits' FIFOs and the roads' rates move to the new
     * indices (a new road at the generic rate), and each cell's storage follows its lane metres. */
    patch(next: CompiledCity, roads: readonly number[], nextTiers: CellTiers) {
      const n = next.roads.length;
      const moved = <T extends Float64Array>(from: Float64Array, to: T): T => {
        roads.forEach((r, old) => {
          if (r >= 0) to[r] = from[old]!;
        });
        return to;
      };
      const at = (road: number) => {
        const r = roads[road]!;
        if (r < 0) throw new Error(`A record waits at road ${road}, which the edit removed`);
        return r;
      };
      exitS = moved(
        exitS,
        Float64Array.from({ length: n }, (_, r) => genericExitS(next, r) / params.exitShare),
      );
      dischargeVph = moved(dischargeVph, new Float64Array(n));
      bank = moved(bank, new Float64Array(n).fill(Infinity));
      bankAtS = moved(bankAtS, new Float64Array(n));
      const queues = [...exits];
      exits.clear();
      for (const [road, queue] of queues) exits.set(at(road), queue);
      const credits = [...credit];
      credit.clear();
      for (const [road, value] of credits) credit.set(at(road), value);
      active.splice(0, active.length, ...[...exits.keys()].sort((a, b) => a - b));
      for (const id of records)
        if (waiting[id]) {
          waitRoad[id] = at(waitRoad[id]!);
          waitNext[id] = at(waitNext[id]!);
        }
      tiers = nextTiers;
      [fullStorage, storage] = storageOf(tiers.laneM);
    },
    hash(hash: number) {
      let h = hash;
      for (let c = 0; c < cellCount; c++) h = word(h, count[c]!);
      if (supply) for (let c = 0; c < cellCount; c++) h = word(h, Math.round(intake[c]! * 1000));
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
