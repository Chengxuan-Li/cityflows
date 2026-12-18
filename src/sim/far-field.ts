import type { CompiledCity } from '../network';
import { detailTest, type DetailArea } from '../network/detail';
import { createMesoQueues, type MesoQueues } from './meso';

/**
 * TASK-523 (sim speed): which roads are the far field, where a passing car drives as a point
 * queue (`meso.ts`). A road is near when one of its lanes reaches into the walk detail's cells,
 * or it joins such a road at a junction (one road of margin, so a car changes over on a road the
 * camera does not watch closely), or it is part of a junction group (whose paths are planned as
 * one), or a group's path crosses it before the path's exit (a car holds its path until the exit
 * lane), or it lies by an airport's airside (its road traffic gives way to aircraft, so it stays
 * microscopic all day). Every other road is far. A place without a walk detail has no far field.
 */
export function farRoads(
  compiled: CompiledCity,
  focus: DetailArea | undefined = compiled.detail,
): Uint8Array {
  const far = new Uint8Array(compiled.roads.length);
  if (!focus) return far;
  const inDetail = detailTest(focus);
  const near = new Uint8Array(compiled.roads.length);
  const airside = airsideBox(compiled);
  const nearAirside = (p: { x: number; y: number }) =>
    !!airside &&
    p.x >= airside.minX &&
    p.x <= airside.maxX &&
    p.y >= airside.minY &&
    p.y <= airside.maxY;
  for (const lane of compiled.lanes)
    if (!near[lane.road] && lane.polyline.some((p) => inDetail(p) || nearAirside(p)))
      near[lane.road] = 1;
  const margin = near.slice();
  for (const movement of compiled.movements) {
    const from = compiled.lanes[movement.fromLane]!.road;
    const to = compiled.lanes[movement.toLane]!.road;
    if (near[from] || near[to]) margin[from] = margin[to] = 1;
  }
  for (const group of compiled.groups ?? [])
    for (const chain of group.chains)
      for (const m of chain.movements.slice(0, -1))
        margin[compiled.lanes[compiled.movements[m]!.toLane]!.road] = 1;
  for (const road of compiled.roads)
    far[road.idx] = Number(!margin[road.idx] && road.group === undefined);
  return far;
}

/** How far round an airside's nodes its roads stay microscopic. */
export const AIRSIDE_MARGIN_M = 300;

/** The box round an airside's nodes, `AIRSIDE_MARGIN_M` wider on each side. */
export function airsideBox(compiled: CompiledCity) {
  const nodes = compiled.airside?.nodes;
  if (!nodes?.length) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const { pos } of nodes) {
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x);
    maxY = Math.max(maxY, pos.y);
  }
  const m = AIRSIDE_MARGIN_M;
  return { minX: minX - m, minY: minY - m, maxX: maxX + m, maxY: maxY + m };
}

/** Where a far road's queue hands a car back to the lanes: this far before the road's end at
 * most, and from half way along a shorter road. */
export const HANDOVER_M = 60;

/** How a far road's exit discharges, by the class of the movement its front car takes. */
export type DischargeClass = 'signal' | 'minor' | 'against' | 'straight' | 'right';

/**
 * Saturation flow a lane, in vehicles a second (a signal's: a green second), by class. All 0.5
 * (round 0 of the calibration, the closest to micro): the rates measured from micro's own queues
 * (0.07 to 0.19) and each road's busiest 5 minutes in micro both made the far field jam where
 * micro does not (docs/findings/2026-12-13-sim-speed).
 */
export const DISCHARGE_VPS: Record<DischargeClass, number> = {
  signal: 0.5,
  minor: 0.5,
  against: 0.5,
  straight: 0.5,
  right: 0.5,
};

/** A signal's green share at a far road's end (its exits' cycle is not modelled). */
export const SIGNAL_GREEN_SHARE = 0.5;

export function dischargeClass(compiled: CompiledCity, movement: number): DischargeClass {
  const m = compiled.movements[movement]!;
  if (compiled.nodes[m.node]!.control === 'signal') return 'signal';
  // The compiler encodes minor approaches with rank zero (priority = rank * 10 + turn rank).
  if (m.priority < 10) return 'minor';
  if ((m.turn === 'left' || m.turn === 'uturn') && m.conflicts.length) return 'against';
  return m.turn === 'right' ? 'right' : 'straight';
}

export interface FarField {
  far: Uint8Array;
  queues: MesoQueues;
  /** The lane a car entered its far road by (it is drawn moving across to its exit lane). */
  entryLane: Int32Array;
  /** Marks the roads again for another focus (none: no road is far), keeping the queues. */
  refocus(focus: DetailArea | undefined): void;
  /** How far before its road's end a car on it leaves the queue for the lanes. */
  handoverM(road: number, toMicro: boolean): number;
  /** The time a car at a far road's front takes of its exit by `movement` into a further far
   * road: one lane's discharge for the movement's class over the lanes that lead its way. */
  dischargeS(movement: number): number;
  /** The signed lateral distance from lane `to` to lane `from` of one road (the lane-change
   * offset's convention: positive towards a higher lane number). */
  lateralM(from: number, to: number): number;
}

export function createFarField(
  compiled: CompiledCity,
  vehicleCount: number,
  focus: DetailArea | undefined = compiled.detail,
  capacity?: Record<string, number>,
  /** The far roads, when another rule marks them (traffic cells: the queue tier). */
  far = farRoads(compiled, focus),
  /** Traffic cells: a road's fitted discharge, veh/h for the whole road (0: none), in place of the
   * movement class's and `capacity`'s: its queue is one FIFO (`meso.ts`), so each car takes the
   * road's time whichever way it goes on. */
  roadVph?: Float64Array,
): FarField {
  const roadVps = compiled.roads.map((road) => capacity?.[road.id] ?? 0);
  const queues = createMesoQueues(
    vehicleCount,
    compiled.roads.map((road) => ({
      lanes: Math.max(1, road.lanes.length),
      lengthM: road.lengthM,
      greenShare: compiled.nodes[road.to]?.signal ? SIGNAL_GREEN_SHARE : 1,
    })),
  );
  // The lanes of each road that lead on to each next road.
  const ways = new Map<number, Set<number>>();
  for (const movement of compiled.movements) {
    const from = compiled.lanes[movement.fromLane]!.road;
    const key = from * compiled.roads.length + compiled.lanes[movement.toLane]!.road;
    let lanes = ways.get(key);
    if (!lanes) ways.set(key, (lanes = new Set()));
    lanes.add(movement.fromLane);
  }
  return {
    far,
    queues,
    entryLane: new Int32Array(vehicleCount).fill(-1),
    refocus(next) {
      // (`farRoads` takes an absent focus for the walk detail; here it means none.)
      if (next) far.set(farRoads(compiled, next));
      else far.fill(0);
    },
    dischargeS(movement) {
      const m = compiled.movements[movement]!;
      const from = compiled.lanes[m.fromLane]!.road;
      const lanes =
        ways.get(from * compiled.roads.length + compiled.lanes[m.toLane]!.road)?.size ?? 1;
      const fitted = roadVph?.[from];
      if (fitted) return 3600 / fitted;
      const kind = dischargeClass(compiled, movement);
      const share = kind === 'signal' ? SIGNAL_GREEN_SHARE : 1;
      return 1 / (Math.max(DISCHARGE_VPS[kind] * share, roadVps[from]!) * lanes);
    },
    handoverM(road, toMicro) {
      const lengthM = compiled.roads[road]!.lengthM;
      return toMicro ? Math.min(HANDOVER_M, lengthM / 2) : 0;
    },
    lateralM(from, to) {
      const a = compiled.lanes[from]!;
      const b = compiled.lanes[to]!;
      if (a.road !== b.road || a.lane === b.lane) return 0;
      // TASK-523 (Phase E): the road's lanes looked up in place (the snapshot asks this for every
      // queued car): the same widths, summed in the same order.
      const lanes = compiled.roads[a.road]!.lanes;
      const width = (n: number) => {
        for (const idx of lanes) {
          const lane = compiled.lanes[idx]!;
          if (lane.lane === n) return lane.widthM ?? 3.25;
        }
        return 3.25;
      };
      const step = Math.sign(a.lane - b.lane);
      let offset = 0;
      for (let n = b.lane; n !== a.lane; n += step) offset += (width(n) + width(n + step)) / 2;
      return step * offset;
    },
  };
}
