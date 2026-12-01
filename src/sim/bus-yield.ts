import type { CompiledCity } from '../network';
import type { SimParams } from '../schema';
import { createVehicleProfiles, DRIVING, type Vehicles } from './vehicle';

// TASK-452 phase 5: drivers let a bus out of its bay, as TASK-076's cooperative yield lets a car
// into a lane. A bus that has signalled for `cooperativeYieldS` without a gap asks the cars behind
// it on its lane and, where none of those can stop, the cars on each way into that lane, from where
// they see it: before the junction, as far as a car needs to stop. The first that can stop behind
// the bus at no more than `bMps2` does. One that has stood for it for `missedTurnAfterS` with room
// to drive on goes on.

/** A bus in a bay that would go. */
export interface BusAsking {
  id: number;
  lane: number;
  positionM: number;
  /** Since when it has not found a gap. */
  sinceS: number;
}

/** A way into a lane through the junction at its start. `lanes`, from the junction back: each with
 * its movement on, its end's distance to the lane and, along the way, to the junction. */
interface Approach {
  entry: number;
  /** The roads beyond the junction. */
  roads: number[];
  lanes: { lane: number; movement: number; toLaneM: number; toJunctionM: number }[];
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
  const { minGapM, bMps2 } = params.idm;
  const profiles = createVehicleProfiles(params);
  const profile = (id: number) => profiles[vehicles.vclass[id]!]!;
  /** The rear of the bus a car stops behind, along the car's own lane or movement: Infinity for
   * one that waits at its stop line, NaN for a car that lets no bus out. */
  const rearM = new Float64Array(vehicles.count).fill(NaN);
  const busOf = new Int32Array(vehicles.count).fill(-1);
  const yielders: number[] = [];
  const helped = new Set<number>();
  /** How long a car has stood for a bus that it could have passed, until it moves. */
  const stoodS = new Float64Array(vehicles.count);
  let approaches = new Map<number, Approach[]>();

  function approachesOf(lane: number): Approach[] {
    let known = approaches.get(lane);
    if (known) return known;
    known = [];
    const before = (to: number, path: number[], roads: number[], lengthM: number) => {
      for (const idx of compiled.lanes[to]!.in) {
        const movement = compiled.movements[idx]!;
        if (movement.neverGreen || path.includes(idx)) continue;
        const from = compiled.lanes[movement.fromLane]!;
        const beyond = [compiled.lanes[to]!.road, ...roads];
        const toLaneM = movement.lengthM + lengthM;
        // Over a junction's inner roads, back to the lanes that enter it.
        if (compiled.roads[from.road]!.group !== undefined) {
          before(from.idx, [idx, ...path], beyond, toLaneM + from.lengthM);
          continue;
        }
        const lanes: Approach['lanes'] = [];
        let seenM = from.speedLimitMps ** 2 / (2 * bMps2);
        let toJunctionM = 0;
        for (let at = from, on = idx; ;) {
          lanes.push({ lane: at.idx, movement: on, toLaneM: toLaneM + toJunctionM, toJunctionM });
          seenM -= at.lengthM;
          const [back, other] = at.in;
          if (seenM <= 0 || back === undefined || other !== undefined) break;
          if (!hooks.continuation(back) || lanes.some(({ movement }) => movement === back)) break;
          toJunctionM += at.lengthM + compiled.movements[back]!.lengthM;
          at = compiled.lanes[compiled.movements[back]!.fromLane]!;
          on = back;
        }
        known!.push({ entry: idx, roads: beyond, lanes });
      }
    };
    before(lane, [], [], 0);
    approaches.set(lane, known);
    return known;
  }

  const drives = (id: number) => vehicles.state[id] === DRIVING && !hooks.parking(id);
  const stops = (id: number, distanceM: number) =>
    distanceM >= -1e-6 &&
    vehicles.speed[id]! ** 2 <= Math.max(0.01, 2 * profile(id).idm.bMps2 * distanceM);

  /** Where the driver is out of patience he goes on, and the bus asks no one behind him. `roomM`:
   * before him, if he did. */
  function yieldTo(bus: BusAsking, id: number, rear: number, roomM: number) {
    const standing = vehicles.speed[id]! < 0.1;
    if (!standing) stoodS[id] = 0;
    if (stoodS[id]! >= params.missedTurnAfterS) return;
    if (busOf[id] === -1) {
      yielders.push(id);
      rearM[id] = rear;
      if (standing && roomM >= profile(id).lengthM + minGapM) stoodS[id] = stoodS[id]! + params.dtS;
    } else rearM[id] = Math.min(rearM[id]!, rear);
    busOf[id] = bus.id;
    helped.add(bus.id);
  }

  const rearOf = (id: number) => vehicles.position[id]! - profile(id).lengthM;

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
      const positionM = vehicles.position[id]!;
      if (!stops(id, standM - positionM) || !fits(id) || hooks.committed(id) || !drives(id))
        continue;
      const ahead = vehicles.previous[id]!;
      yieldTo(bus, id, rear, ahead === -1 ? Infinity : rearOf(ahead) - positionM);
      return;
    }
    const tail = vehicles.last(lane.idx);
    const roomM = tail === -1 ? Infinity : rearOf(tail);
    for (const approach of approachesOf(lane.idx)) onApproach(bus, approach, rear, roomM, fits);
  }

  function onApproach(
    bus: BusAsking,
    { entry, roads, lanes }: Approach,
    rear: number,
    roomM: number,
    fits: (id: number) => boolean,
  ) {
    const standM = rear - minGapM;
    const { toLane, lengthM, node } = compiled.movements[entry]!;
    if (toLane === bus.lane)
      for (let id = vehicles.first(-entry - 1); id !== -1; id = vehicles.next[id]!) {
        if (!fits(id) || !stops(id, lengthM + standM - vehicles.position[id]!) || !drives(id))
          continue;
        yieldTo(bus, id, lengthM + rear, roomM);
        return;
      }
    const { stopM, lengthM: entryM } = compiled.lanes[lanes[0]!.lane]!;
    for (const [i, { lane, movement, toLaneM, toJunctionM }] of lanes.entries()) {
      const from = compiled.lanes[lane]!;
      const way = [...lanes.slice(0, i)].reverse().map((at) => compiled.lanes[at.lane]!.road);
      way.push(...roads);
      for (let id = vehicles.first(lane); id !== -1; id = vehicles.next[id]!) {
        const route = vehicles.route[id];
        const step = vehicles.routeStep[id]! + 1;
        if (vehicles.movement[id] !== movement || !drives(id)) continue;
        if (!route || way.some((road, k) => route.roads[step + k] !== road)) continue;
        const aheadM = from.lengthM - vehicles.position[id]!;
        if (fits(id) || hooks.continuation(entry)) {
          if (!stops(id, aheadM + toLaneM + standM)) continue;
          yieldTo(bus, id, from.lengthM + toLaneM + rear, roomM);
          return;
        }
        // No room behind the bus: it waits before the junction. At a signal the green decides.
        if (compiled.nodes[node]!.signal) return;
        const toLineM = toJunctionM - (entryM - stopM);
        if (hooks.committed(id) || !stops(id, aheadM + toLineM)) continue;
        yieldTo(bus, id, i ? from.lengthM + toLineM + minGapM : Infinity, roomM);
        return;
      }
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
