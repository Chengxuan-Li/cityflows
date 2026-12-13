/**
 * TASK-523 (sim speed): the far field's roads as point queues (`simParams.farField: 'meso'`).
 *
 * A car on a far road is in no lane list: it joins its road's queue on entry and may leave once
 * its free-flow time has passed, first in first out, as the road's exit capacity allows and when
 * the way on has room. Nothing else is simulated there: no following, lane changes or junction
 * conflicts. The engine decides where a car goes next (`exit`).
 */

/** A queue's storage per lane metre: one car per 7.5 m (a car and its gap at a standstill). */
export const MESO_SPACING_M = 7.5;
/** Saturation flow per lane (1,800 veh/h). */
export const MESO_LANE_FLOW_VPS = 0.5;

export interface MesoRoadSpec {
  lanes: number;
  lengthM: number;
  /** The share of time the road's exits are green (1 without signals). */
  greenShare: number;
}

export interface MesoQueues {
  /** The road a car queues on, or -1. */
  readonly road: Int32Array;
  /** When it joined its queue, and the earliest time it may leave. */
  readonly enteredS: Float64Array;
  readonly readyS: Float64Array;
  /** Where along its road a car joined, and where it may leave (its free-flow time runs from one
   * to the other). */
  readonly fromM: Float64Array;
  readonly toM: Float64Array;
  /** Cars on `road`, front first. */
  cars(road: number): readonly number[];
  count(road: number): number;
  hasRoom(road: number): boolean;
  /** `dischargeS`: the time the car takes of its road's exit once at the front (by default the
   * road's saturation flow over all its lanes, at its green share). */
  enter(
    id: number,
    road: number,
    timeS: number,
    travelS: number,
    fromM?: number,
    toM?: number,
    dischargeS?: number,
  ): void;
  /** Takes a car out of its queue wherever it stands (a patch, a failed trip). */
  remove(id: number): void;
  /** Lets each queue's front cars leave in road order while they are ready, the road's
   * capacity allows and `exit` takes them (false: the way on is blocked, the queue waits). */
  step(timeS: number, dtS: number, exit: (id: number, road: number) => boolean): void;
  /** How far along its road a car is drawn: its free-flow progress from `fromM` to `toM`, held
   * behind the cars ahead of it at queue spacing. `ahead`: its place in the queue, when known. */
  positionM(id: number, timeS: number, ahead?: number): number;
  /** The roads with cars, ascending. */
  readonly active: readonly number[];
  /** `hash` with each queue's road, cars and their times (FNV-1a, as `sim/hash.ts`). */
  hash(hash: number): number;
}

function word(hash: number, value: number) {
  let h = hash;
  for (let shift = 0; shift < 32; shift += 8) {
    h ^= (value >>> shift) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function createMesoQueues(vehicleCount: number, roads: readonly MesoRoadSpec[]): MesoQueues {
  const road = new Int32Array(vehicleCount).fill(-1);
  const enteredS = new Float64Array(vehicleCount);
  const readyS = new Float64Array(vehicleCount);
  const fromM = new Float64Array(vehicleCount);
  const toM = new Float64Array(vehicleCount);
  const queues = roads.map((): number[] => []);
  const dischargeOf = new Float64Array(vehicleCount);
  // Each road's exit time in hand: it grows with the clock, at most to what its front car needs,
  // and each car leaving spends its own discharge time.
  const credit = new Float64Array(roads.length);
  const storage = roads.map((spec) =>
    Math.max(1, Math.floor((spec.lanes * spec.lengthM) / MESO_SPACING_M)),
  );
  const defaultDischargeS = roads.map(
    (spec) => 1 / (spec.lanes * MESO_LANE_FLOW_VPS * spec.greenShare),
  );
  const active: number[] = [];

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

  function leave(id: number) {
    const at = road[id]!;
    const queue = queues[at]!;
    const index = queue.indexOf(id);
    if (index !== -1) queue.splice(index, 1);
    if (!queue.length) {
      active.splice(rank(at), 1);
      credit[at] = 0;
    }
    road[id] = -1;
  }

  return {
    road,
    enteredS,
    readyS,
    fromM,
    toM,
    active,
    cars: (at) => queues[at]!,
    count: (at) => queues[at]!.length,
    hasRoom: (at) => queues[at]!.length < storage[at]!,
    enter(id, at, timeS, travelS, from = 0, to = roads[at]!.lengthM, dischargeS) {
      if (road[id] !== -1) leave(id);
      const queue = queues[at]!;
      if (!queue.length) active.splice(rank(at), 0, at);
      queue.push(id);
      road[id] = at;
      enteredS[id] = timeS;
      readyS[id] = timeS + Math.max(0, travelS);
      fromM[id] = from;
      toM[id] = Math.max(from, to);
      dischargeOf[id] = dischargeS ?? defaultDischargeS[at]!;
    },
    remove(id) {
      if (road[id] !== -1) leave(id);
    },
    step(timeS, dtS, exit) {
      // A snapshot of the active roads: a car may move on to a road later in the list, and
      // leaves it on a later step at the earliest (its free-flow time is positive).
      for (const at of active.slice()) {
        const queue = queues[at]!;
        // Unused time does not bank beyond the front car's (a queue starts at saturation flow).
        credit[at] = Math.min(credit[at]! + dtS, dischargeOf[queue[0]!]!);
        while (
          queue.length &&
          credit[at]! >= dischargeOf[queue[0]!]! - 1e-9 &&
          readyS[queue[0]!]! <= timeS
        ) {
          const id = queue[0]!;
          if (!exit(id, at)) break;
          // `exit` may have moved the car on (enter) or out (remove); either way it left.
          if (road[id] === at) leave(id);
          credit[at] = credit[at]! - dischargeOf[id]!;
        }
      }
    },
    hash(hash) {
      let h = hash;
      for (const at of active) {
        h = word(h, at);
        for (const id of queues[at]!) {
          h = word(h, id + 1);
          h = word(h, Math.round(readyS[id]! * 10));
          h = word(h, Math.round(toM[id]! * 100));
        }
      }
      return h;
    },
    positionM(id, timeS, rank) {
      const at = road[id]!;
      if (at === -1) return 0;
      const span = readyS[id]! - enteredS[id]!;
      const progress = span > 0 ? Math.min(1, (timeS - enteredS[id]!) / span) : 1;
      const ahead = rank ?? queues[at]!.indexOf(id);
      const lanes = Math.max(1, roads[at]!.lanes);
      const held = toM[id]! - Math.floor(ahead / lanes) * MESO_SPACING_M;
      const along = fromM[id]! + progress * (toM[id]! - fromM[id]!);
      return Math.max(fromM[id]!, Math.min(along, held));
    },
  };
}
