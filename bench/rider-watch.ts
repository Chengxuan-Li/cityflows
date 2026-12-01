import { riderOf } from '../src/demand/stations';
import type { createEngine } from '../src/sim/engine';
import type { PersonLegDetail } from '../src/sim/persons';
import { TRANSIT_RIDER_ID } from '../src/sim/transit';
import type { TransitMetrics } from '../src/sim/types';

// TASK-455 phase 4: the riders of a run, read from the engine and adding nothing to it.

type Engine = ReturnType<typeof createEngine>;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** A wait at a stop of a person of the mode choice, from where they leave the walk network. */
export interface RiderWait {
  stop: string;
  fromS: number;
  /** Null: not over at the end. */
  toS: number | null;
  /** What came of it; `left`: given up, or sent on to another stop or by foot. */
  then: 'ride' | 'left' | 'open';
  /** Of a ride. */
  line: string | null;
}
/** A trip by transit that has come to its first stop. */
export interface RiderTrip {
  state: string;
  failReason: string | null;
  walkInS: number;
  walkInM: number;
  waitS: number;
  rideS: number;
  longestRideS: number;
  walkM: number;
  /** The lines ridden, in order. */
  lines: string[];
  /** Waits that ended without a ride. */
  left: number;
  doorToDoorS: number | null;
}
/** Riders aboard a bus whose run was cancelled on its way. */
export interface StuckRiders {
  run: string;
  fromS: number;
  toS: number;
  riders: number;
}

export interface Riders {
  transit: Omit<TransitMetrics, 'stops'>;
  stops: { id: string; boardings: number; alightings: number }[];
  waits: RiderWait[];
  trips: RiderTrip[];
  /** Per run of a train with riders: the most aboard at a look, and its places. */
  trainLoads: { most: number; capacity: number }[];
  stuck: StuckRiders[];
  /** The longest anyone stood waiting at a look (a minute apart): of the mode choice, of TASK-128. */
  longestOpenS: { choice: number; station: number };
  persons: { started: number; completed: number; failed: number };
  /** Looks at which everyone was sought and the sums made, and what did not close. */
  looks: number;
  wrong: string[];
}

/** `keys`: the persons (or lone trips) loaded. */
export function watchRiders(engine: Engine, keys: () => Iterable<string>) {
  const trainLoads = new Map<string, { most: number; capacity: number }>();
  const stuck = new Map<string, StuckRiders>();
  const longestOpenS = { choice: 0, station: 0 };
  const wrong = new Map<string, number>();
  let looks = 0;
  let buses = new Set<string>();
  const station = (personId: string) => riderOf(personId) !== null;

  /** Every 10 s. */
  function sample() {
    const runs = engine.busRuns();
    if (buses.size !== runs.length) buses = new Set(runs.map(({ run }) => run));
    const { transit, timeS } = engine.snapshot();
    const aboard = new Map(transit?.vehicles.map(({ id, riders }) => [id, riders.length]));
    for (const { id, capacity, riders } of transit?.vehicles ?? []) {
      if (buses.has(id) || !riders.length) continue;
      const most = Math.max(riders.length, trainLoads.get(id)?.most ?? 0);
      trainLoads.set(id, { most, capacity });
    }
    for (const { run, state } of runs) {
      const riders = state === 'cancelled' ? (aboard.get(run) ?? 0) : 0;
      if (!riders) continue;
      const one = stuck.get(run) ?? { run, fromS: timeS, toS: timeS, riders };
      stuck.set(run, { ...one, toS: timeS, riders: Math.max(riders, one.riders) });
    }
  }

  const onPlatforms = () =>
    [...(engine.snapshot().walkers?.id ?? [])]
      .filter((id) => id >= TRANSIT_RIDER_ID)
      .map((id) => engine.inspectWalker(id)!);
  /** Every minute. */
  function waits() {
    for (const { personId, currentWaitS } of onPlatforms()) {
      const kind = station(personId!) ? 'station' : 'choice';
      longestOpenS[kind] = Math.max(longestOpenS[kind], currentWaitS);
    }
  }

  /** Every quarter of an hour: each person on their way is somewhere, once. */
  function check() {
    const { transit } = engine.snapshot();
    const { persons, transit: metrics } = engine.metrics();
    if (!persons) return;
    looks++;
    const note = (text: string) => wrong.set(text, (wrong.get(text) ?? 0) + 1);
    const platform = new Map<string, number>();
    for (const { tripId } of onPlatforms()) platform.set(tripId!, (platform.get(tripId!) ?? 0) + 1);
    const aboard = new Map<string, number>();
    for (const { riders } of transit?.vehicles ?? [])
      for (const person of riders) aboard.set(person, (aboard.get(person) ?? 0) + 1);
    let active = 0;
    for (const key of keys())
      for (const trip of engine.inspectPerson(key)?.trips ?? []) {
        if (trip.state !== 'active') continue;
        active++;
        const leg = trip.legs.at(-1);
        const here = platform.get(trip.tripId) ?? 0;
        const inside = station(key) ? 0 : (aboard.get(key) ?? 0);
        if (leg?.kind === 'wait' && leg.state === 'active') {
          // Getting on, they are on the platform and have their place in the vehicle.
          if (here !== 1 || inside > 1) note(`a waiting person is on ${here} platforms`);
        } else if (leg?.kind === 'ride' && leg.state === 'active') {
          if (here + inside !== 1) note(`a riding person is in ${here + inside} places`);
        } else {
          if (here + inside) note(`a person on a ${leg?.kind} leg is a rider too`);
          if (leg?.kind === 'walk' && leg.state === 'active' && leg.walkerId !== null) {
            const walker = engine.inspectWalker(leg.walkerId);
            if (!walker || walker.state === 'done') note('a walking person has no walker');
          }
        }
      }
    const { started, completed, failed } = persons;
    if (started !== completed + failed + active)
      note(`persons: ${started} is not ${completed} + ${failed} + ${active}`);
    if (!metrics) return;
    for (const bus of [true, false]) {
      const own = metrics.lines.filter(({ kind }) => (kind === 'bus') === bus);
      const inside = (transit?.vehicles ?? [])
        .filter(({ id }) => buses.has(id) === bus)
        .flatMap(({ riders }) => riders)
        .filter((person) => !station(person)).length;
      const on = sum(own.map(({ boardings }) => boardings));
      const off = sum(own.map(({ alightings }) => alightings));
      if (on !== off + inside) note(`${bus ? 'bus' : 'rail'}: ${on} is not ${off} + ${inside}`);
    }
    const boarded = sum(metrics.lines.map((l) => l.boardings + l.riderBoardings));
    if (boarded !== metrics.waits.count) note(`waits: ${metrics.waits.count} is not ${boarded}`);
  }

  function riders(endS: number): Riders | null {
    const { persons, transit } = engine.metrics();
    if (!persons || !transit) return null;
    const waits: RiderWait[] = [];
    const trips: RiderTrip[] = [];
    for (const key of keys())
      for (const { legs, state, failReason } of engine.inspectPerson(key)?.trips ?? []) {
        if (station(key) || !legs.some(({ kind }) => kind === 'wait')) continue;
        const of = (kind: PersonLegDetail['kind']) => legs.filter((leg) => leg.kind === kind);
        const lengthS = (leg: PersonLegDetail) => (leg.arrivedS ?? endS) - leg.startedS!;
        const rides = of('ride');
        const own = legs.flatMap((leg, i): RiderWait[] => {
          if (leg.kind !== 'wait') return [];
          const next = legs[i + 1];
          const ride = next?.kind === 'ride' ? next.line! : null;
          return [
            {
              stop: leg.stop!,
              fromS: leg.startedS!,
              toS: leg.arrivedS,
              then: leg.state === 'active' ? 'open' : ride === null ? 'left' : 'ride',
              line: ride,
            },
          ];
        });
        waits.push(...own);
        trips.push({
          state,
          failReason,
          walkInS: lengthS(legs[0]!),
          walkInM: legs[0]!.distanceM,
          waitS: sum(of('wait').map(lengthS)),
          rideS: sum(rides.map(lengthS)),
          longestRideS: Math.max(0, ...rides.map(lengthS)),
          walkM: sum(of('walk').map((leg) => leg.distanceM)),
          lines: rides.map((leg) => leg.line!),
          left: own.filter((wait) => wait.then === 'left').length,
          doorToDoorS: state === 'completed' ? legs.at(-1)!.arrivedS! - legs[0]!.startedS! : null,
        });
      }
    const { stops, ...rest } = transit;
    const { started, completed, failed } = persons;
    return {
      transit: rest,
      stops: stops
        .filter((stop) => stop.boardings + stop.alightings)
        .map(({ id, boardings, alightings }) => ({ id, boardings, alightings })),
      waits,
      trips,
      trainLoads: [...trainLoads.values()],
      stuck: [...stuck.values()],
      longestOpenS,
      persons: { started, completed, failed },
      looks,
      wrong: [...wrong].map(([text, n]) => `${text} (${n} times)`),
    };
  }
  return { sample, waits, check, riders };
}
