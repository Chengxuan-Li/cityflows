import { MinHeap } from '../geo/heap';
import type { CompiledCity } from '../network';
import { CELL, createCellModel, type CellTiers } from '../sim/cells';
import type { Core } from './core';

/**
 * Tiled region: the core runner. The traffic of the demo camera's run (`CellParams.allCoarse`,
 * note section 20) from the core package alone: the cell model (`createCellModel`, unchanged) on a
 * stand-in for the compiled city made from the core, driven as the engine drives it
 * (`engine.ts`, `stepCells`, `enterCell`, `advanceRecord`, `leaveCell`), and every other road at
 * its free-flow time. It never reads a tile, so whatever the views load, the traffic is the same.
 *
 * A trip departs at the time it left in the run its route was taken from. A road of its route
 * other than its first and last, of a cell and not by an airside (the engine's cell tier with no
 * cell in focus), is driven as a record of its cell, as the engine's `drivesCell`; its first and
 * last road, the corridor's roads and those by an airside, which the engine drives in its lanes or
 * queues, are driven here at free flow, the first from where it started and the last to where it
 * ends. A record due joins its exit road's FIFO and leaves it into another cell while that cell has
 * room (or after the gridlock time), or onto a free-flow road at once. A trip going from a
 * free-flow road into a cell without room waits at that road's end, as long. Not modelled:
 * rerouting, parking, the lanes' and queues' own capacity, walkers, rail, buses, aircraft.
 */

const WAITING = 0;
const FREE = 1;
const IN_CELL = 2;
const ENTERING = 3;
const DONE = 4;

function word(hash: number, value: number) {
  let h = hash;
  for (let shift = 0; shift < 32; shift += 8) {
    h ^= (value >>> shift) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface CoreMetrics {
  timeS: number;
  trips: number;
  departed: number;
  onRoad: number;
  done: number;
  /** Of the trips done: their travel time (arrival less departure), mean and 90th percentile. */
  meanTravelS: number;
  p90TravelS: number;
  /** Records in each cell (those waiting at its exits too), records waiting at exits, and trips
   * waiting to enter a cell from a free-flow road. */
  recordsPerCell: Int32Array;
  waitingAtExits: number;
  entering: number;
}

/** What the views draw of the traffic, by trip, ascending. Read only. */
export interface CoreRecords {
  count: number;
  id: Int32Array;
  road: Int32Array;
  /** How far along its road, as a share of the road, at free flow. */
  along: Float32Array;
  /** The next road of its route, -1 on its last (the puppets' lane: one with a movement onto it). */
  next: Int32Array;
  /** Its cell as a record, -1 on a free-flow road. */
  cell: Int32Array;
  /** Waiting at an exit's FIFO, or to enter a cell. */
  waiting: Uint8Array;
  /** Its delay against its schedule (note 2026-12-17, section 19). */
  delayS: Float32Array;
}

/** What a run may report as it goes, for the offline assignment (`assign.ts`); none on the page. */
export interface CoreObserver {
  /** A record left cell `cell` by road `exit` at `outS`: it asked to enter at `sinceS` (its wait
   * to enter included), was due at the exit at `dueS` (then waited in its FIFO), over roads of
   * `freeFlowS` free-flow time. */
  cellLeft(
    cell: number,
    exit: number,
    sinceS: number,
    dueS: number,
    outS: number,
    freeFlowS: number,
  ): void;
}

export function createCoreRunner(core: Core, observer?: CoreObserver) {
  const { meta, roadFreeFlowS: ff, roadCell: cellOfRoad, trips } = core;
  const { startS, dtS, respawnS, cellParams } = meta;
  const roadCount = ff.length;
  const n = trips.count;
  const { offsets, roads } = trips;
  const cellCount = core.cellLaneM.length;
  // The cell tier as the engine has it with no cell in focus (`cellTiers`): every cell coarse, a
  // road of a cell at the cell tier unless it lies by an airside.
  const tier = new Uint8Array(roadCount);
  for (let r = 0; r < roadCount; r++)
    tier[r] = cellOfRoad[r]! >= 0 && !core.roadByAirside[r] ? CELL : 0;
  const tiers: CellTiers = {
    cellCount,
    cellOfRoad,
    cellTier: new Uint8Array(cellCount).fill(CELL),
    tier,
    laneM: core.cellLaneM,
  };
  // What `createCellModel` reads of the compiled city: the roads' end nodes and lane counts, and
  // whether a node is signalled.
  const standIn = {
    roads: Array.from({ length: roadCount }, (_, r) => ({
      to: core.roadTo[r]!,
      lanes: { length: core.roadLanes[r]! },
    })),
    nodes: Array.from(core.nodeSignal, (s) => ({ control: s ? 'signal' : 'uncontrolled' })),
  } as unknown as CompiledCity;
  const model = createCellModel(standIn, n, tiers, cellParams, core.calibration);
  // The cells' clock starts at the start: a record taken in at the first step, before its tick
  // (a trip departing then whose first road takes no time), would otherwise start its progress at
  // the clock's -Infinity (NaN) and stop its cell's records from ever coming due. With no record
  // in yet the tick sets the rates the first step's tick sets again.
  model.tick(startS);

  const phase = new Uint8Array(n);
  const step = new Int32Array(n);
  const legStartS = new Float64Array(n);
  const legEndS = new Float64Array(n);
  const sinceS = new Float64Array(n);
  const arrivalS = new Float64Array(n).fill(NaN);
  /** The free-flow time of the roads behind the trip (as the engine's `ffBehindS`). */
  const behindS = new Float64Array(n);
  /** The trips on the road (departed, not done), and each one's place in the list. */
  const onRoad: number[] = [];
  const listed = new Int32Array(n).fill(-1);
  const legs = new MinHeap();
  let entering: number[] = [];
  const dueRecords: number[] = [];
  let tick = 0;
  let next = 0;
  let done = 0;
  let nextClockS = startS;

  const time = () => startS + tick * dtS;
  const length = (id: number) => offsets[id + 1]! - offsets[id]!;
  const roadAt = (id: number, s: number) => roads[offsets[id]! + s]!;
  const drivesCell = (id: number, s: number) =>
    s > 0 && s < length(id) - 1 && tier[roadAt(id, s)] === CELL;

  /** The share of road `s` of its route a trip drives (its first from its start, its last to its
   * end). */
  function share(id: number, s: number) {
    const last = length(id) - 1;
    if (s === 0 && last === 0) return Math.max(0, trips.endFrac[id]! - trips.startFrac[id]!);
    if (s === 0) return 1 - trips.startFrac[id]!;
    return s === last ? trips.endFrac[id]! : 1;
  }

  function arrive(id: number, timeS: number) {
    phase[id] = DONE;
    arrivalS[id] = timeS;
    done++;
    const at = listed[id]!;
    const last = onRoad.pop()!;
    if (last !== id) {
      onRoad[at] = last;
      listed[last] = at;
    }
    listed[id] = -1;
  }

  /** The record of cell-tier road `s` over the steps on in the same cell (`enterCell`). */
  function enterCell(id: number, s: number, timeS: number) {
    const c = cellOfRoad[roadAt(id, s)]!;
    const last = length(id) - 1;
    let end = s;
    let travelS = ff[roadAt(id, s)]!;
    while (
      end + 1 < last &&
      tier[roadAt(id, end + 1)] === CELL &&
      cellOfRoad[roadAt(id, end + 1)] === c
    ) {
      end++;
      travelS += ff[roadAt(id, end)]!;
    }
    model.take(c, cellOfRoad[roadAt(id, s - 1)]!);
    model.enter(id, c, end, travelS, timeS);
    // Read only in the ENTERING phase (and the hash only then): for the observer, when it asked.
    if (phase[id] !== ENTERING) sinceS[id] = timeS;
    phase[id] = IN_CELL;
    step[id] = s;
  }

  /** The trip goes on to step `s` of its route: `fromS` when its last road ended, `nowS` the
   * step's time (a cell takes it at the step, as in the engine). */
  function begin(id: number, s: number, fromS: number, nowS: number) {
    if (s >= length(id)) return arrive(id, fromS);
    step[id] = s;
    if (drivesCell(id, s)) {
      const road = roadAt(id, s);
      if (model.accepts(cellOfRoad[road]!, cellOfRoad[roadAt(id, s - 1)]!))
        return enterCell(id, s, nowS);
      phase[id] = ENTERING;
      sinceS[id] = nowS;
      entering.push(id);
      return;
    }
    phase[id] = FREE;
    legStartS[id] = fromS;
    legEndS[id] = fromS + ff[roadAt(id, s)]! * share(id, s);
    legs.push(id, legEndS[id]!);
  }

  /** A record's route steps on as far as its cell's clock has taken it (`advanceRecord`). */
  function advance(id: number, timeS: number, toEnd: boolean) {
    const end = model.endStep[id]!;
    let s = step[id]!;
    if (s >= end) return;
    const reachedS = toEnd ? Infinity : model.gone(id, timeS);
    while (s < end) {
      const road = roadAt(id, s);
      const passed = model.passedS[id]! + ff[road]!;
      if (passed > reachedS) break;
      model.passedS[id] = passed;
      behindS[id]! += ff[road]!;
      s++;
    }
    step[id] = s;
  }

  /** A record at the front of its exit's FIFO goes on (`leaveCell`): into another cell with room
   * (or after the gridlock time), or onto a free-flow road. */
  function leaveCell(id: number, nowS: number) {
    const end = model.endStep[id]!;
    const road = roadAt(id, end);
    const s = end + 1;
    if (drivesCell(id, s)) {
      const forced = nowS - model.dueS[id]! >= respawnS;
      if (!forced && !model.accepts(cellOfRoad[roadAt(id, s)]!, cellOfRoad[road]!)) return false;
      observer?.cellLeft(
        model.cell[id]!,
        road,
        sinceS[id]!,
        model.dueS[id]!,
        nowS,
        model.freeFlowS[id]!,
      );
      model.leave(id);
      behindS[id]! += ff[road]!;
      enterCell(id, s, nowS);
      return true;
    }
    observer?.cellLeft(
      model.cell[id]!,
      road,
      sinceS[id]!,
      model.dueS[id]!,
      nowS,
      model.freeFlowS[id]!,
    );
    model.leave(id);
    behindS[id]! += ff[road]!;
    begin(id, s, nowS, nowS);
    return true;
  }

  function stepOnce() {
    const nowS = time();
    while (next < n && trips.startS[next]! <= nowS + 1e-9) {
      const id = next++;
      listed[id] = onRoad.push(id) - 1;
      begin(id, 0, trips.startS[id]!, nowS);
    }
    while (legs.peekCost() <= nowS + 1e-9) {
      const endS = legs.peekCost();
      const id = legs.pop()!;
      behindS[id]! += ff[roadAt(id, step[id]!)]!;
      begin(id, step[id]! + 1, endS, nowS);
    }
    if (entering.length) {
      const still: number[] = [];
      for (const id of entering) {
        const s = step[id]!;
        const c = cellOfRoad[roadAt(id, s)]!;
        if (nowS - sinceS[id]! >= respawnS || model.accepts(c, cellOfRoad[roadAt(id, s - 1)]!))
          enterCell(id, s, nowS);
        else still.push(id);
      }
      entering = still;
    }
    if (nowS + 1e-9 >= nextClockS) {
      model.tick(nowS);
      for (const id of model.records) if (!model.waiting[id]) advance(id, nowS, false);
      while (nowS + 1e-9 >= nextClockS) nextClockS += cellParams.clockS;
    }
    for (const id of model.due(nowS, dueRecords)) {
      advance(id, nowS, true);
      const end = model.endStep[id]!;
      model.wait(id, roadAt(id, end), roadAt(id, end + 1));
    }
    model.stepExits(dtS, (id) => leaveCell(id, nowS));
    tick++;
  }

  /** Where trip `id` is now: its route's step, its road, the share along it, and the free-flow
   * time covered. */
  function place(id: number, nowS: number) {
    const s = step[id]!;
    switch (phase[id]) {
      case FREE: {
        const road = roadAt(id, s);
        const spanS = legEndS[id]! - legStartS[id]!;
        const p = spanS > 0 ? Math.min(1, Math.max(0, (nowS - legStartS[id]!) / spanS)) : 1;
        const from = s === 0 ? trips.startFrac[id]! : 0;
        const along = from + share(id, s) * p;
        return { at: s, road, along, coveredS: behindS[id]! + ff[road]! * along };
      }
      case ENTERING:
        return { at: s - 1, road: roadAt(id, s - 1), along: 1, coveredS: behindS[id]! };
      default: {
        if (model.waiting[id]) {
          const end = model.endStep[id]!;
          return {
            at: end,
            road: roadAt(id, end),
            along: 1,
            coveredS: behindS[id]! - model.passedS[id]! + model.freeFlowS[id]!,
          };
        }
        const gone = model.gone(id, nowS);
        let rest = Math.min(model.freeFlowS[id]!, gone) - model.passedS[id]!;
        let at = s;
        const end = model.endStep[id]!;
        while (at < end && rest >= ff[roadAt(id, at)]!) {
          rest -= ff[roadAt(id, at)]!;
          at++;
        }
        const road = roadAt(id, at);
        const roadS = ff[road]!;
        return {
          at,
          road,
          along: roadS > 0 ? Math.min(1, Math.max(0, rest / roadS)) : 1,
          coveredS: behindS[id]! - model.passedS[id]! + gone,
        };
      }
    }
  }

  return {
    get timeS() {
      return time();
    },
    /** Steps on `seconds` of simulated time, a step of the core's `dtS` at a time. */
    step(seconds: number) {
      for (let k = Math.round(seconds / dtS); k > 0; k--) stepOnce();
    },
    /** Steps on to the clock time `toS`. */
    warmUp(toS: number) {
      while (time() + 1e-8 < toS) stepOnce();
    },
    hash() {
      let h = word(0x811c9dc5, tick);
      h = word(h, next);
      h = word(h, done);
      for (let id = 0; id < n; id++) {
        const p = phase[id]!;
        if (p === WAITING) continue;
        h = word(h, id + 1);
        h = word(h, p);
        h = word(h, step[id]!);
        if (p === FREE) h = word(h, Math.round(legEndS[id]! * 10));
        if (p === ENTERING) h = word(h, Math.round(sinceS[id]! * 10));
        if (p === DONE) h = word(h, Math.round(arrivalS[id]! * 10));
      }
      for (const id of entering) h = word(h, id + 1);
      return model.hash(h);
    },
    metrics(): CoreMetrics {
      const travel: number[] = [];
      for (let id = 0; id < n; id++)
        if (phase[id] === DONE) travel.push(arrivalS[id]! - trips.startS[id]!);
      travel.sort((a, b) => a - b);
      const sum = travel.reduce((s, t) => s + t, 0);
      return {
        timeS: time(),
        trips: n,
        departed: next,
        onRoad: onRoad.length,
        done,
        meanTravelS: travel.length ? sum / travel.length : NaN,
        p90TravelS: travel.length
          ? travel[Math.min(travel.length - 1, Math.floor(travel.length * 0.9))]!
          : NaN,
        recordsPerCell: Int32Array.from(model.count),
        waitingAtExits: model.records.reduce((k, id) => k + model.waiting[id]!, 0),
        entering: entering.length,
      };
    },
    /** TASK-587: each trip on the road now with the free-flow time it has covered along its
     * route (as `records()` places it) and whether it waits (at an exit or to enter a cell), for
     * the day's replay built offline (day.ts). */
    sample(each: (id: number, coveredS: number, waiting: boolean) => void) {
      const nowS = time();
      for (const id of onRoad)
        each(id, place(id, nowS).coveredS, phase[id] === ENTERING || model.waiting[id] === 1);
    },
    /** Each trip's arrival time (NaN until it arrives). Read only. */
    arrivals: arrivalS as Readonly<Float64Array>,
    records(): CoreRecords {
      const nowS = time();
      const ids = onRoad.slice().sort((a, b) => a - b);
      const count = ids.length;
      const out: CoreRecords = {
        count,
        id: Int32Array.from(ids),
        road: new Int32Array(count),
        along: new Float32Array(count),
        next: new Int32Array(count),
        cell: new Int32Array(count),
        waiting: new Uint8Array(count),
        delayS: new Float32Array(count),
      };
      ids.forEach((id, i) => {
        const { at, road, along, coveredS } = place(id, nowS);
        out.road[i] = road;
        out.along[i] = along;
        out.next[i] = at + 1 < length(id) ? roadAt(id, at + 1) : -1;
        out.cell[i] = phase[id] === IN_CELL ? model.cell[id]! : -1;
        out.waiting[i] = phase[id] === ENTERING || model.waiting[id] ? 1 : 0;
        out.delayS[i] = nowS - trips.departS[id]! - coveredS;
      });
      return out;
    },
  };
}

export type CoreRunner = ReturnType<typeof createCoreRunner>;
