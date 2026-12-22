import { createRandom, type Random } from '../geo/random';
import type { CConnector, CompiledCity } from '../network';
import { carService } from '../network/car-service';
import type { Scenario, SimParams, TripRequest } from '../schema';
import type { createAccounting } from './metrics';
import { COMPLETED, FAILED, QUEUED_ORIGIN, type Vehicles } from './vehicle';
import type { createParking } from './parking';

function pickConnector(
  compiled: CompiledCity,
  choices: number[],
  random: Random,
  share = (idx: number) => compiled.connectors[idx]!.throughputPerMin,
): number {
  if (choices.length === 0) return -1;
  if (choices.length === 1) return choices[0]!;
  const total = choices.reduce((sum, idx) => sum + share(idx), 0);
  let weight = random.uniform(0, total);
  for (const idx of choices) {
    weight -= share(idx);
    if (weight < 0) return idx;
  }
  return choices.at(-1)!;
}

export function createConnectors(
  compiled: CompiledCity,
  trips: TripRequest[],
  scenario: Scenario,
  params: SimParams,
  vehicles: Vehicles,
  accounting: ReturnType<typeof createAccounting>,
  parking: ReturnType<typeof createParking>,
  persons?: {
    handlesWalk(id: number): boolean;
    ready(id: number): boolean;
    drives(id: number): boolean;
  },
  /** TASK-230: check each trip's mode flag against the trip (the engine's `debugSkips`). */
  checkCaches = false,
) {
  let queues = compiled.connectors.map((): number[] => []);
  let head = new Uint32Array(queues.length);
  let ready = new Uint32Array(queues.length);
  // Lead (TASK-103 merge): when a connector's queue next needs a look, 0 while cars are ready
  // to leave. Parked stock queues one car per slot connector, so skipping idle queues keeps the
  // step from walking thousands of them; a skipped queue would have done nothing that step.
  let wake = new Float64Array(queues.length);
  let nextAdmission = new Float64Array(queues.length).fill(-Infinity);
  let inside = new Uint32Array(compiled.places.length);
  let admitted = new Uint32Array(compiled.places.length);
  let disconnected: number[] = [];
  const previousArrival = new Int32Array(trips.length).fill(-1);
  // TASK-077: the queue a trip was released from, whether its release freed a slot at its
  // origin place, and when a respawned trip rejoined its queue.
  let releasedFrom = new Int32Array(trips.length).fill(-1);
  const freedSlot = new Uint8Array(trips.length);
  const requeuedS = new Float64Array(trips.length).fill(-Infinity);
  let tracked = compiled.places.map((place) => place.kind === 'parking' || place.events.length > 0);
  const arrivals = new Map<string, Map<string, number>>();
  // Pair visits once at load. A scheduled return must not free a slot before the car arrives.
  const chronological = trips
    .map((_, id) => id)
    .sort((a, b) => trips[a]!.departS - trips[b]!.departS || a - b);
  for (const id of chronological) {
    const trip = trips[id]!;
    if (trip.personId === null) continue;
    let visits = arrivals.get(trip.personId);
    if (!visits) arrivals.set(trip.personId, (visits = new Map()));
    const origin = compiled.index.place.get(trip.originPlaceId)!;
    if (tracked[origin]) {
      previousArrival[id] = visits.get(trip.originPlaceId) ?? -1;
      visits.delete(trip.originPlaceId);
    }
    if (tracked[compiled.index.place.get(trip.destinationPlaceId)!])
      visits.set(trip.destinationPlaceId, id);
  }
  // TASK-187: each trip's origin place index, looked up once (a blocked origin asks every step).
  const originPlaces = new Int32Array(trips.length).fill(-1);
  const originPlace = (id: number) =>
    originPlaces[id] === -1
      ? (originPlaces[id] = compiled.index.place.get(trips[id]!.originPlaceId)!)
      : originPlaces[id]!;
  const random = createRandom(scenario.seed);
  const queuedAt = new Int32Array(trips.length).fill(-1);
  const queuedSince = (id: number) => Math.max(scenario.startS, trips[id]!.departS, requeuedS[id]!);
  // TASK-230: whether a queued trip still drives (a tour can choose to walk or ride as it departs),
  // from the persons' flag: the queues ask it of each waiting trip every step.
  const drives = (id: number) => {
    const flag = persons ? persons.drives(id) : trips[id]!.mode === 'car';
    if (checkCaches && flag !== (trips[id]!.mode === 'car'))
      throw new Error(`Trip ${id}: mode flag differs`);
    return flag;
  };

  for (const [id, trip] of trips.entries()) {
    if (trip.mode !== 'car') {
      if (persons?.handlesWalk(id)) continue;
      accounting.fail(id, 'unsupported_mode');
      continue;
    }
    if (trip.departS > scenario.endS) continue;
    const rng = random.derive(trip.id);
    const place = (id: string) => {
      const idx = compiled.index.place.get(id);
      if (idx === undefined) throw new Error(`Trip ${trip.id} names unknown place ${id}`);
      return compiled.places[idx]!;
    };
    const out = pickConnector(
      compiled,
      parking.exits(id, place(trip.originPlaceId).connectorsOut),
      rng,
      (c) => parking.exitShare(id, c),
    );
    const destination = place(trip.destinationPlaceId);
    const entries = destination.connectorsIn.length
      ? destination.connectorsIn
      : compiled.parking.filter((f) => f.place === destination.idx).flatMap((f) => f.connectorsIn);
    // TASK-351: a map exit with connectors in several parts of a split public network (Zurich's
    // p:6241, in Kloten and on the airport landside) is left by one the car can reach.
    const reachable =
      destination.kind === 'gateway' && out !== -1
        ? carService(compiled).reachable(compiled.connectors[out]!.lane, entries)
        : entries;
    const into = pickConnector(compiled, reachable.length ? reachable : entries, rng);
    if (out === -1 || (into === -1 && !parking.required(id))) {
      accounting.fail(id, out === -1 ? 'no_origin_connector' : 'no_destination_connector');
      continue;
    }
    vehicles.destination[id] = into;
    queuedAt[id] = out;
    vehicles.speedFactor[id] = Math.max(0.1, rng.normal(1, params.idm.desiredSpeedSd));
    vehicles.routeSeed[id] = Math.floor(rng.next() * 0x100000000);
    queues[out]!.push(id);
  }
  for (const queue of queues) queue.sort((a, b) => trips[a]!.departS - trips[b]!.departS || a - b);
  let origins = compiled.connectors.filter((c) => queues[c.idx]!.length);
  // Queues to look at in the next step (`wake` 0), and a min-heap of later wake times; entries
  // whose time no longer matches `wake` are stale.
  let awake = origins.map((c) => c.idx);
  let heap: { t: number; idx: number }[] = [];
  // Track 2: the origin a limited step stopped at (-1: none), where the next step starts.
  let resumeAt = -1;
  const before = (a: { t: number; idx: number }, b: { t: number; idx: number }) =>
    a.t < b.t || (a.t === b.t && a.idx < b.idx);
  function pushWake(entry: { t: number; idx: number }) {
    let i = heap.push(entry) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!before(heap[i]!, heap[parent]!)) break;
      [heap[i], heap[parent]] = [heap[parent]!, heap[i]!];
      i = parent;
    }
  }
  function popWake() {
    const top = heap[0]!,
      last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i;
        if (l < heap.length && before(heap[l]!, heap[m]!)) m = l;
        if (r < heap.length && before(heap[r]!, heap[m]!)) m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m]!, heap[i]!];
        i = m;
      }
    }
    return top;
  }
  const canUse = (connector: CConnector, timeS: number) =>
    timeS + 1e-9 >= nextAdmission[connector.idx]!;
  const recordAdmission = (connector: CConnector, timeS: number) => {
    nextAdmission[connector.idx] = timeS + 60 / connector.throughputPerMin;
  };

  function spawn(
    timeS: number,
    hasGap: (connector: CConnector, id: number) => boolean,
    /** `wait` (TASK-442): the trip stays queued and its exit is tried again. */
    release: (id: number, connector: CConnector, timeS: number) => boolean | 'wait',
    /** Track 2: at most this many cars released (tried) this step; the origins left over go first
     * in the next. */
    limit = Infinity,
  ) {
    disconnected = disconnected.filter((id) => {
      if (queuedSince(id) > timeS + 1e-9) return true;
      accounting.fail(id, 'no_origin_connector');
      return false;
    });
    const due = awake;
    awake = [];
    while (heap.length && heap[0]!.t <= timeS + 1e-9) {
      const { t, idx } = popWake();
      if (wake[idx] === t) due.push(idx);
    }
    // Compiled order, as when every queue was visited; a queue left out would do nothing. With a
    // limit, from the origin where the last step stopped (`resumeAt`), then round.
    due.sort((a, b) => a - b);
    if (resumeAt > 0) {
      const from = due.findIndex((idx) => idx >= resumeAt);
      if (from > 0) due.push(...due.splice(0, from));
    }
    resumeAt = -1;
    let budget = limit;
    for (let d = 0; d < due.length; d++) {
      const idx = due[d]!;
      if (d && due[d - 1] === idx) continue;
      if (budget <= 0) {
        // The limit is spent: this origin and the rest are due again next step, from here.
        if (resumeAt < 0) resumeAt = idx;
        awake.push(idx);
        continue;
      }
      const queue = queues[idx]!;
      if (!queue.length) continue;
      let available = ready[idx]!;
      while (available < queue.length && queuedSince(queue[available]!) <= timeS + 1e-9) {
        const id = queue[available]!;
        // TASK-173: a trip whose tour chose to walk as it departed leaves its queue.
        if (!drives(id)) {
          queue.splice(available, 1);
          continue;
        }
        available++;
        if (vehicles.state[id] !== FAILED && vehicles.state[id] !== COMPLETED)
          accounting.transition(id, QUEUED_ORIGIN);
      }
      ready[idx] = available;
      let i = head[idx]!;
      while (i < available) {
        // Cars still approaching a car park do not hold up already parked departures.
        let candidate = i;
        while (candidate < available) {
          if (!drives(queue[candidate]!)) {
            queue.splice(candidate, 1);
            ready[idx] = --available;
            continue;
          }
          if (vehicles.state[queue[candidate]!] === FAILED) break;
          const previous = previousArrival[queue[candidate]!]!;
          if (
            parking.ready(queue[candidate]!) &&
            (persons?.ready(queue[candidate]!) ?? true) &&
            (previous === -1 ||
              vehicles.state[previous] === COMPLETED ||
              vehicles.state[previous] === FAILED)
          )
            break;
          candidate++;
        }
        if (candidate === available) break;
        const candidateId = queue[candidate]!;
        if (vehicles.state[candidateId] === FAILED) {
          [queue[i], queue[candidate]] = [queue[candidate]!, queue[i]!];
          i++;
          continue;
        }
        const previous = previousArrival[candidateId]!;
        if (
          parking.stranded(candidateId) ||
          (previous !== -1 && vehicles.state[previous] === FAILED)
        ) {
          [queue[i], queue[candidate]] = [queue[candidate]!, queue[i]!];
          accounting.fail(queue[i++]!, 'stranded');
          continue;
        }
        if (parking.noOriginCar(candidateId)) {
          [queue[i], queue[candidate]] = [queue[candidate]!, queue[i]!];
          accounting.fail(queue[i++]!, 'no_parking');
          continue;
        }
        if (vehicles.destination[candidateId] === -1 && !parking.required(candidateId)) {
          [queue[i], queue[candidate]] = [queue[candidate]!, queue[i]!];
          accounting.fail(queue[i++]!, 'no_destination_connector');
          continue;
        }
        const place = compiled.places[originPlace(candidateId)]!;
        // A parked car must leave beyond its own arrival queue. Otherwise spawning at an
        // upstream "both" portal fills the only lane needed to free the next parking slot.
        const usable = (exit: CConnector) => {
          if (parking.startsInLot(candidateId, exit.idx))
            return parking.canStartLot(candidateId, exit.idx);
          if (!canUse(exit, timeS) || !hasGap(exit, candidateId)) return false;
          if (place.capacity === null) return true;
          for (let car = vehicles.first(exit.lane); car !== -1; car = vehicles.next[car]!) {
            if (vehicles.position[car]! < exit.positionM) break;
            const destination = compiled.connectors[vehicles.destination[car]!];
            if (destination?.place === exit.place) return false;
          }
          return true;
        };
        let exits = parking.exits(candidateId, place.connectorsOut);
        if (exits.includes(idx)) {
          exits =
            !parking.hasOriginFacility(candidateId) && place.capacity === null
              ? [idx]
              : [idx, ...exits.filter((other) => other !== idx)];
        }
        if (!exits.length) {
          [queue[i], queue[candidate]] = [queue[candidate]!, queue[i]!];
          accounting.fail(queue[i++]!, 'no_origin_connector');
          continue;
        }
        const candidates = exits.map((idx) => compiled.connectors[idx]!).filter(usable);
        if (!candidates.length) break;
        if (budget <= 0) break;
        budget--;
        [queue[i], queue[candidate]] = [queue[candidate]!, queue[i]!];
        const id = queue[i]!;
        let waits = false;
        const exit = candidates.find((exit) => {
          const released = release(id, exit, timeS);
          waits ||= released === 'wait';
          return released === true;
        });
        if (!exit) {
          if (waits || candidates.length !== exits.length) break;
          i++;
          // TASK-155: a trip that needs parking but reaches none of its facilities has no route.
          const parkable =
            parking.required(id) &&
            carService(compiled).reachesParking(
              candidates.map((c) => c.lane),
              compiled.index.place.get(trips[id]!.destinationPlaceId)!,
            );
          accounting.fail(id, parkable || parking.leavingSpace(id) ? 'no_parking' : 'no_route');
          continue;
        }
        i++;
        vehicles.waiting[id] = vehicles.waiting[id]! + Math.max(0, timeS - queuedSince(id));
        const inLot = parking.startsInLot(id, exit.idx);
        parking.depart(id, timeS, exit.idx);
        if (!inLot) recordAdmission(exit, timeS);
        releasedFrom[id] = idx;
        freedSlot[id] = 0;
        if (inside[place.idx]! && (!tracked[place.idx] || previous !== -1)) {
          inside[place.idx]!--;
          freedSlot[id] = 1;
        }
      }
      head[idx] = i;
      wake[idx] =
        i < available ? 0 : available < queue.length ? queuedSince(queue[available]!) : Infinity;
      if (budget <= 0 && i < available && resumeAt < 0) resumeAt = idx;
      if (wake[idx] === 0) awake.push(idx);
      else if (wake[idx]! < Infinity) pushWake({ t: wake[idx]!, idx });
    }
  }

  const destinationPlace = (id: number) => compiled.index.place.get(trips[id]!.destinationPlaceId)!;
  const arrivalPlace = (connector: CConnector, id?: number) =>
    id === undefined ? connector.place : destinationPlace(id);

  /** Whether the place itself lets nobody in now: it is full, or its events have admitted all they
   * allow so far. */
  function placeHolds(place: number, timeS: number) {
    const { capacity = null, events = [] } = compiled.places[place] ?? {};
    if (capacity !== null && inside[place]! >= capacity) return true;
    if (events.length === 0) return false;
    const allowance = events.reduce(
      (sum, event) =>
        sum +
        Math.floor(
          event.arrivals * Math.max(0, Math.min(1, (timeS - event.startS) / event.durationS)) +
            1e-9,
        ),
      0,
    );
    return admitted[place]! >= allowance;
  }

  function canArrive(connector: CConnector, timeS: number, id?: number) {
    if (parking.full(connector.idx, id) || (id !== undefined && !parking.admits(id, connector.idx)))
      return false;
    return !placeHolds(arrivalPlace(connector, id), timeS) && canUse(connector, timeS);
  }

  function arrive(connector: CConnector, timeS: number, id?: number) {
    if (!canArrive(connector, timeS, id)) return false;
    recordAdmission(connector, timeS);
    const place = arrivalPlace(connector, id);
    if (place !== -1) {
      inside[place]!++;
      admitted[place]!++;
    }
    return true;
  }

  /** TASK-442: an admitted car that never parked is no longer inside its place. */
  function cancelArrival(id: number) {
    const place = destinationPlace(id);
    inside[place]!--;
    admitted[place]!--;
  }

  /**
   * TASK-077: a respawned trip rejoins the queue it was released from, ahead of trips with
   * later departure times, and its car is back inside its origin place.
   */
  function requeue(id: number, timeS: number) {
    const place = compiled.places[compiled.index.place.get(trips[id]!.originPlaceId)!]!;
    if (freedSlot[id]) inside[place.idx]!++;
    freedSlot[id] = 0;
    requeuedS[id] = timeS;
    const exits = parking.exits(id, place.connectorsOut);
    const out = exits.includes(releasedFrom[id]!) ? releasedFrom[id]! : exits[id % exits.length];
    if (out === undefined) {
      disconnected.push(id);
      return;
    }
    const queue = queues[out]!;
    const { departS } = trips[id]!;
    let i = head[out]!;
    while (
      i < ready[out]! &&
      (trips[queue[i]!]!.departS < departS ||
        (trips[queue[i]!]!.departS === departS && queue[i]! < id))
    )
      i++;
    queue.splice(i, 0, id);
    ready[out]!++;
    wake[out] = 0;
    awake.push(out);
    if (queue.length === 1) origins = compiled.connectors.filter((c) => queues[c.idx]!.length);
  }

  function patch(next: CompiledCity) {
    originPlaces.fill(-1);
    const nextQueues = next.connectors.map((): number[] => []);
    const assign = (id: number, oldConnector?: CConnector) => {
      const place = next.places[next.index.place.get(trips[id]!.originPlaceId)!]!;
      const exits = parking.exits(id, place.connectorsOut);
      const mapped = oldConnector && next.index.connector.get(oldConnector.id);
      const out =
        mapped !== undefined && exits.includes(mapped) ? mapped : exits[id % exits.length];
      if (out === undefined) disconnected.push(id);
      else nextQueues[out]!.push(id);
    };
    const orphaned = disconnected;
    disconnected = [];
    for (const id of orphaned) assign(id);
    for (const connector of origins)
      for (const id of queues[connector.idx]!.slice(head[connector.idx]))
        if (trips[id]!.mode === 'car') assign(id, connector);
    for (const queue of nextQueues)
      queue.sort((a, b) => trips[a]!.departS - trips[b]!.departS || a - b);
    const budgets = new Float64Array(next.connectors.length).fill(-Infinity);
    for (const connector of next.connectors) {
      const old = compiled.index.connector.get(connector.id);
      if (old !== undefined) budgets[connector.idx] = nextAdmission[old]!;
    }
    const remapPlaces = (values: Uint32Array) =>
      Uint32Array.from(next.places, (place) => values[compiled.index.place.get(place.id)!] ?? 0);
    inside = remapPlaces(inside);
    admitted = remapPlaces(admitted);
    tracked = next.places.map((place) => place.kind === 'parking' || place.events.length > 0);
    queues = nextQueues;
    releasedFrom = releasedFrom.map((old) =>
      old === -1 ? -1 : (next.index.connector.get(compiled.connectors[old]!.id) ?? -1),
    );
    head = new Uint32Array(queues.length);
    ready = new Uint32Array(queues.length);
    wake = new Float64Array(queues.length);
    nextAdmission = budgets;
    origins = next.connectors.filter((c) => queues[c.idx]!.length);
    awake = origins.map((c) => c.idx);
    heap = [];
    compiled = next;
  }

  return {
    /** TASK-170: the connector a car trip was queued at when the run loaded, or -1. */
    origin: (id: number) => queuedAt[id]!,
    spawn,
    canArrive,
    /** TASK-448: whether the place a trip goes to holds it out, whatever its connector does. */
    placeHolds: (id: number, timeS: number) => placeHolds(destinationPlace(id), timeS),
    arrive,
    cancelArrival,
    queuedSince,
    requeue,
    patch,
    releaseLot(connector: CConnector, timeS: number) {
      if (!canUse(connector, timeS)) return false;
      recordAdmission(connector, timeS);
      return true;
    },
  };
}
