import type { CompiledCity } from '../src/network';
import { partitionCells } from '../src/network/cells';
import { roadBasis } from '../src/network/road-basis';
import type { Route } from '../src/routing';
import { freeFlowLinkCosts } from '../src/routing';
import type { createEngine } from '../src/sim/engine';
import { COMPLETED, DRIVING, IN_LOT, QUEUED_DESTINATION } from '../src/sim/vehicle';

// Traffic cells, phase 2: what a run does cell by cell, observed from outside the engine
// (`engine.probe()`), the same way for every tier, so the reference (all micro) and the candidate
// (cells) are measured alike. Every call of `observe` (the bench calls it each simulated second):
// - passes: a car passes a road when its route step moves past it, or when it arrives (all the
//   roads of its route it moved past since the last call count, so none is missed between calls);
// - cell crossings: a car's cell is its road's cell (phase 0's, 25 lane-km; corridor roads -1);
//   a crossing runs from the call that first sees it in the cell to the one that sees it in the
//   next, with the free-flow time of the roads it took there and the cell's accumulation (cars on
//   its roads) when it came in, all of them and those between their first and last road (the
//   cars the cell tier holds as records: a trip departs and arrives in the lanes);
// - accumulation: each cell's cars, all and between their first and last road, summed over the
//   calls of each bin;
// - queues: per road, cars slower than 0.5 m/s within 50 m of their lane's end (the recorder's
//   rule), summed over the calls of each bin;
// - exit queues (step 2): per road, the cell tier's records waiting at it, their cell's exit, for
//   the way on (none without cells), summed over the calls of each bin.

export const TRACE_CELL_LANE_KM = 25;
/** A crossing's flags. */
export const FROM_DEPARTURE = 1;
export const TO_ARRIVAL = 2;
export const ENDED_OTHERWISE = 4;
/** Numbers in a crossing's row (`crossings`). */
export const ROW = 8;
const QUEUE_NEAR_END_M = 50;
const QUEUE_SPEED_MPS = 0.5;

type Engine = ReturnType<typeof createEngine>;

export function cellOfRoads(compiled: CompiledCity, targetLaneKm = TRACE_CELL_LANE_KM) {
  const partition = partitionCells(roadBasis(compiled), { targetLaneKm });
  const level = partition.levels[0]!;
  return {
    count: level.count,
    cell: Int32Array.from(level.road, (c, r) => (partition.corridor[r] ? -1 : c)),
  };
}

export function createCellsTrace(engine: Engine, compiled: CompiledCity) {
  const { count: cellCount, cell } = cellOfRoads(compiled);
  const freeFlowS = freeFlowLinkCosts(compiled).roadTravelTimeS;
  const probe = engine.probe();
  const n = probe.count;
  const tracked: (Route | null)[] = Array(n).fill(null);
  const trackedStep = new Int32Array(n);
  const inCell = new Int32Array(n).fill(-2);
  const enteredS = new Float64Array(n);
  const crossingFF = new Float64Array(n);
  const enteredN = new Int32Array(n);
  const enteredThrough = new Int32Array(n);
  const through = new Uint8Array(n);
  const flags = new Uint8Array(n);
  const started = new Uint8Array(n);
  // Accumulation counts corridor cars at index `cellCount`.
  const accumulation = new Int32Array(cellCount + 1);
  const throughAccumulation = new Int32Array(cellCount + 1);
  const passes = new Uint32Array(compiled.roads.length);
  const accumulationSum = new Float64Array(cellCount + 1);
  const throughSum = new Float64Array(cellCount + 1);
  const queueSum = new Float64Array(compiled.roads.length);
  const exitQueueSum = new Float64Array(compiled.roads.length);
  let observations = 0;
  let crossings = new Float32Array(1 << 20);
  let crossingCount = 0;
  const startS = engine.timeS;
  const slot = (c: number) => (c < 0 ? cellCount : c);

  function endCrossing(id: number, timeS: number, flag: number) {
    if (inCell[id] === -2) return;
    if (crossingCount * ROW + ROW > crossings.length) {
      const grown = new Float32Array(crossings.length * 2);
      grown.set(crossings);
      crossings = grown;
    }
    const at = crossingCount++ * ROW;
    crossings[at] = id;
    crossings[at + 1] = inCell[id]!;
    crossings[at + 2] = enteredS[id]! - startS;
    crossings[at + 3] = timeS - startS;
    crossings[at + 4] = crossingFF[id]!;
    crossings[at + 5] = enteredN[id]!;
    crossings[at + 6] = flags[id]! | flag;
    crossings[at + 7] = enteredThrough[id]!;
    accumulation[slot(inCell[id]!)]!--;
    if (through[id]) throughAccumulation[slot(inCell[id]!)]!--;
    through[id] = 0;
    inCell[id] = -2;
  }

  function enterRoad(id: number, route: Route, step: number, timeS: number, departure: boolean) {
    const road = route.roads[step]!;
    const c = cell[road]!;
    const between = Number(step > 0 && step < route.roads.length - 1);
    if (c !== inCell[id]) {
      endCrossing(id, timeS, 0);
      inCell[id] = c;
      enteredS[id] = timeS;
      crossingFF[id] = 0;
      enteredN[id] = accumulation[slot(c)]!;
      enteredThrough[id] = throughAccumulation[slot(c)]!;
      flags[id] = departure ? FROM_DEPARTURE : 0;
      accumulation[slot(c)]!++;
    }
    if (between !== through[id]) throughAccumulation[slot(c)]! += between ? 1 : -1;
    through[id] = between;
    crossingFF[id] = crossingFF[id]! + freeFlowS[road]!;
  }

  /** Passes the roads of `route` from `from` up to (not including) `to`, entering each next one. */
  function advance(id: number, route: Route, from: number, to: number, timeS: number) {
    for (let k = from; k < to; k++) {
      passes[route.roads[k]!]!++;
      enterRoad(id, route, k + 1, timeS, false);
    }
  }

  return {
    cellCount,
    cell,
    /** The cut roads: entered from a road of another cell (or of the corridor layer). */
    cut: () => {
      const out: number[] = [];
      const marked = new Uint8Array(compiled.roads.length);
      for (const m of compiled.movements) {
        const to = compiled.lanes[m.toLane]!.road;
        if (!marked[to] && cell[compiled.lanes[m.fromLane]!.road] !== cell[to]) {
          marked[to] = 1;
          out.push(to);
        }
      }
      return out.sort((a, b) => a - b);
    },
    observe() {
      const timeS = engine.timeS;
      const { state, route, routeStep, lane, position, speed } = probe;
      for (let id = 0; id < n; id++) {
        const st = state[id]!;
        const r = route[id];
        const active = (st === DRIVING || st === QUEUED_DESTINATION) && !!r;
        const before = tracked[id];
        if (!active) {
          if (!before) continue;
          if (st === COMPLETED || st === IN_LOT) {
            advance(id, before, trackedStep[id]!, before.roads.length - 1, timeS);
            passes[before.roads.at(-1)!]!++;
            endCrossing(id, timeS, TO_ARRIVAL);
          } else endCrossing(id, timeS, ENDED_OTHERWISE);
          tracked[id] = null;
          continue;
        }
        const step = routeStep[id]!;
        if (!before) {
          // A car is first seen at the start of its trip (or back from a lot, or respawned).
          const departure = !started[id];
          started[id] = 1;
          tracked[id] = r;
          trackedStep[id] = step;
          enterRoad(id, r, step, timeS, departure && step === 0);
        } else if (before === r) {
          if (step !== trackedStep[id]) advance(id, r, trackedStep[id]!, step, timeS);
        } else {
          // A new route starts on the road the car is on: pass the old route's roads up to it.
          const at = before.roads.indexOf(r.roads[0]!, trackedStep[id]!);
          if (at >= 0) advance(id, before, trackedStep[id]!, at, timeS);
          else {
            passes[before.roads[trackedStep[id]!]!]!++;
            enterRoad(id, r, 0, timeS, false);
          }
          tracked[id] = r;
          advance(id, r, 0, step, timeS);
        }
        trackedStep[id] = step;
        const field = lane[id]!;
        if (field >= 0 && speed[id]! < QUEUE_SPEED_MPS) {
          const l = compiled.lanes[field]!;
          if (position[id]! >= l.lengthM - QUEUE_NEAR_END_M) queueSum[l.road]!++;
        }
      }
      const { recordCell, recordWaiting, recordWaitRoad } = probe;
      if (recordCell && recordWaiting && recordWaitRoad)
        for (let id = 0; id < n; id++)
          if (recordWaiting[id] && recordCell[id] !== -1) exitQueueSum[recordWaitRoad[id]!]!++;
      for (let c = 0; c <= cellCount; c++) {
        accumulationSum[c]! += accumulation[c]!;
        throughSum[c]! += throughAccumulation[c]!;
      }
      observations++;
    },
    /** Each road's passes so far. */
    passes: () => Array.from(passes),
    /** Each cell's mean accumulation (the last entry: corridor roads) and each road's mean queue
     * (sparse) since the last call. */
    bin() {
      const k = Math.max(1, observations);
      const meanAccumulation = Array.from(accumulationSum, (s) => +(s / k).toFixed(2));
      const meanThrough = Array.from(throughSum, (s) => +(s / k).toFixed(2));
      const queues: Record<number, number> = {};
      for (let r = 0; r < queueSum.length; r++)
        if (queueSum[r]) queues[r] = +(queueSum[r]! / k).toFixed(3);
      const exitQueues: Record<number, number> = {};
      for (let r = 0; r < exitQueueSum.length; r++)
        if (exitQueueSum[r]) exitQueues[r] = +(exitQueueSum[r]! / k).toFixed(3);
      exitQueueSum.fill(0);
      accumulationSum.fill(0);
      throughSum.fill(0);
      queueSum.fill(0);
      observations = 0;
      return { meanAccumulation, meanThrough, queues, exitQueues };
    },
    /** Every crossing ended so far: rows of [car, cell, entered, left (s from the start), free-flow
     * time, accumulation on entry, flags, accumulation between first and last roads on entry]. */
    crossings: () => crossings.subarray(0, crossingCount * ROW),
  };
}
