import type { CompiledCity } from '../network';
import { detailTest, type DetailArea } from '../network/detail';
import { createMesoQueues, type MesoQueues } from './meso';

/**
 * TASK-523 (sim speed): which roads are the far field, where a passing car drives as a point
 * queue (`meso.ts`). A road is near when one of its lanes reaches into the walk detail's cells,
 * or it joins such a road at a junction (one road of margin, so a car changes over on a road the
 * camera does not watch closely), or it is part of a junction group (whose paths are planned as
 * one), or a group's path crosses it before the path's exit (a car holds its path until the exit
 * lane). Every other road is far. A place without a walk detail has no far field.
 */
export function farRoads(
  compiled: CompiledCity,
  focus: DetailArea | undefined = compiled.detail,
): Uint8Array {
  const far = new Uint8Array(compiled.roads.length);
  if (!focus) return far;
  const inDetail = detailTest(focus);
  const near = new Uint8Array(compiled.roads.length);
  for (const lane of compiled.lanes)
    if (!near[lane.road] && lane.polyline.some(inDetail)) near[lane.road] = 1;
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

/** Where a far road's queue hands a car back to the lanes: this far before the road's end at
 * most, and from half way along a shorter road. */
export const HANDOVER_M = 60;

export interface FarField {
  far: Uint8Array;
  queues: MesoQueues;
  /** The lane a car entered its far road by (it is drawn moving across to its exit lane). */
  entryLane: Int32Array;
  /** How far before its road's end a car on it leaves the queue for the lanes. */
  handoverM(road: number, toMicro: boolean): number;
  /** The signed lateral distance from lane `to` to lane `from` of one road (the lane-change
   * offset's convention: positive towards a higher lane number). */
  lateralM(from: number, to: number): number;
}

export function createFarField(
  compiled: CompiledCity,
  vehicleCount: number,
  focus: DetailArea | undefined = compiled.detail,
): FarField {
  const far = farRoads(compiled, focus);
  const queues = createMesoQueues(
    vehicleCount,
    compiled.roads.map((road) => ({
      lanes: Math.max(1, road.lanes.length),
      lengthM: road.lengthM,
      greenShare: compiled.nodes[road.to]?.signal ? 0.5 : 1,
    })),
  );
  return {
    far,
    queues,
    entryLane: new Int32Array(vehicleCount).fill(-1),
    handoverM(road, toMicro) {
      const lengthM = compiled.roads[road]!.lengthM;
      return toMicro ? Math.min(HANDOVER_M, lengthM / 2) : 0;
    },
    lateralM(from, to) {
      const a = compiled.lanes[from]!;
      const b = compiled.lanes[to]!;
      if (a.road !== b.road || a.lane === b.lane) return 0;
      const lanes = compiled.roads[a.road]!.lanes.map((idx) => compiled.lanes[idx]!);
      const width = (n: number) => lanes.find((lane) => lane.lane === n)?.widthM ?? 3.25;
      const step = Math.sign(a.lane - b.lane);
      let offset = 0;
      for (let n = b.lane; n !== a.lane; n += step) offset += (width(n) + width(n + step)) / 2;
      return step * offset;
    },
  };
}
