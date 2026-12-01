import type { CompiledCity } from '../network';
import type { SimParams } from '../schema';
import { createVehicleProfiles, DRIVING, type Vehicles } from './vehicle';

// TASK-452 phase 5: drivers let a bus out of its bay, as TASK-076's cooperative yield lets a car
// into a lane. A bus that has signalled for `cooperativeYieldS` without a gap asks the cars behind
// it on its lane and, where none of those can stop, the cars on each way into that lane, from the
// last lane before the junction: no driver farther back sees it. The first that can stop behind the
// bus at no more than `bMps2` does, and after `missedTurnAfterS` of standing goes on.

/** A bus in a bay that would go. */
export interface BusAsking {
  id: number;
  lane: number;
  positionM: number;
  /** Since when it has not found a gap. */
  sinceS: number;
}

/** A way into a lane through the junction at its start: the movements, the roads they lead onto,
 * and its length. */
interface Approach {
  fromLane: number;
  movements: number[];
  roads: number[];
  lengthM: number;
}

export function createBusYield(
  compiled: CompiledCity,
  vehicles: Vehicles,
  params: SimParams,
  hooks: {
    /** It may enter the junction ahead, or is on its way over one's inner roads. */
    committed(id: number): boolean;
    parking(id: number): boolean;
    continuation(movement: number): boolean;
  },
) {
  const { minGapM } = params.idm;
  const profiles = createVehicleProfiles(params);
  const profile = (id: number) => profiles[vehicles.vclass[id]!]!;
  /** The rear of the bus a car stops behind, along the car's own lane or movement: Infinity for
   * one that waits at its stop line, NaN for a car that lets no bus out. */
  const rearM = new Float64Array(vehicles.count).fill(NaN);
  const busOf = new Int32Array(vehicles.count).fill(-1);
  const yielders: number[] = [];
  const helped = new Set<number>();
  /** How long a car has stood for a bus, until it moves. */
  const stoodS = new Float64Array(vehicles.count);
  let approaches = new Map<number, Approach[]>();

  /** Back through a junction's inner roads, to the lanes that enter it. */
  function approachesOf(lane: number): Approach[] {
    let known = approaches.get(lane);
    if (known) return known;
    known = [];
    const walk = (to: number, movements: number[], roads: number[], lengthM: number) => {
      for (const idx of compiled.lanes[to]!.in) {
        const movement = compiled.movements[idx]!;
        if (movement.neverGreen || movements.includes(idx)) continue;
        const from = compiled.lanes[movement.fromLane]!;
        const approach = {
          fromLane: from.idx,
          movements: [idx, ...movements],
          roads: [compiled.lanes[to]!.road, ...roads],
          lengthM: movement.lengthM + lengthM,
        };
        if (compiled.roads[from.road]!.group === undefined) known!.push(approach);
        else walk(from.idx, approach.movements, approach.roads, approach.lengthM + from.lengthM);
      }
    };
    walk(lane, [], [], 0);
    approaches.set(lane, known);
    return known;
  }

  function willing(id: number) {
    if (vehicles.speed[id]! >= 0.1) stoodS[id] = 0;
    return (
      vehicles.state[id] === DRIVING && !hooks.parking(id) && stoodS[id]! < params.missedTurnAfterS
    );
  }
  const stops = (id: number, distanceM: number) =>
    distanceM >= -1e-6 &&
    vehicles.speed[id]! ** 2 <= Math.max(0.01, 2 * profile(id).idm.bMps2 * distanceM);

  function yieldTo(bus: BusAsking, id: number, rear: number) {
    if (busOf[id] === -1) {
      yielders.push(id);
      rearM[id] = rear;
      if (vehicles.speed[id]! < 0.1) stoodS[id] = stoodS[id]! + params.dtS;
    } else rearM[id] = Math.min(rearM[id]!, rear);
    busOf[id] = bus.id;
    helped.add(bus.id);
  }

  function ask(bus: BusAsking) {
    const lane = compiled.lanes[bus.lane]!;
    const rear = bus.positionM - profile(bus.id).lengthM;
    const standM = rear - minGapM;
    const crossings = (compiled.rail?.facilities ?? []).flatMap(({ spans = [] }) =>
      spans.filter(({ segment }) => segment === bus.lane),
    );
    /** Standing behind the bus it is clear of the junction it came from, and of rail crossings. */
    const fits = (id: number) => {
      const tailM = standM - profile(id).lengthM;
      return (
        (tailM >= 0 || !lane.in.length) &&
        crossings.every(({ fromM, toM }) => standM < fromM || tailM > toM)
      );
    };
    for (let id = vehicles.first(lane.idx); id !== -1; id = vehicles.next[id]!) {
      if (!stops(id, standM - vehicles.position[id]!) || !fits(id)) continue;
      if (hooks.committed(id) || !willing(id)) continue;
      yieldTo(bus, id, rear);
      return;
    }
    for (const approach of approachesOf(lane.idx)) onApproach(bus, approach, rear, fits);
  }

  function onApproach(
    bus: BusAsking,
    { fromLane, movements, roads, lengthM }: Approach,
    rear: number,
    fits: (id: number) => boolean,
  ) {
    const standM = rear - minGapM;
    const entry = compiled.movements[movements[0]!]!;
    if (movements.length === 1)
      for (let id = vehicles.first(-entry.idx - 1); id !== -1; id = vehicles.next[id]!) {
        if (!fits(id) || !stops(id, lengthM + standM - vehicles.position[id]!)) continue;
        if (!willing(id)) continue;
        yieldTo(bus, id, lengthM + rear);
        return;
      }
    const from = compiled.lanes[fromLane]!;
    const toLaneM = from.lengthM + lengthM;
    for (let id = vehicles.first(fromLane); id !== -1; id = vehicles.next[id]!) {
      const { roads: way } = vehicles.route[id] ?? { roads: [] };
      const step = vehicles.routeStep[id]! + 1;
      if (vehicles.movement[id] !== entry.idx || roads.some((road, i) => way[step + i] !== road))
        continue;
      if (!willing(id)) continue;
      const positionM = vehicles.position[id]!;
      if (fits(id) || hooks.continuation(entry.idx)) {
        if (!stops(id, toLaneM + standM - positionM)) continue;
        yieldTo(bus, id, toLaneM + rear);
        return;
      }
      // No room behind the bus: it waits before the junction. At a signal the green decides.
      if (compiled.nodes[entry.node]!.signal) return;
      if (hooks.committed(id) || !stops(id, from.stopM - positionM)) continue;
      yieldTo(bus, id, Infinity);
      return;
    }
  }

  return {
    rearM,
    busOf,
    /** Whether a car lets this bus out now. */
    letsOut: (bus: number) => helped.has(bus),
    /** Each step, with the step's lanes. */
    update(asking: BusAsking[], timeS: number) {
      for (const id of yielders) {
        rearM[id] = NaN;
        busOf[id] = -1;
      }
      yielders.length = 0;
      helped.clear();
      for (const bus of asking) if (timeS - bus.sinceS >= params.cooperativeYieldS - 1e-9) ask(bus);
    },
    patch(next: CompiledCity) {
      compiled = next;
      approaches = new Map();
      this.update([], 0);
    },
  };
}
