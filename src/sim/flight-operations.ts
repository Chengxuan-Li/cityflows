import {
  airportSchedules,
  generateFlightSchedule,
  largeAirportSchedule,
  londonCitySchedule,
  type FlightScheduleInput,
  type ScheduledFlight,
  type ScheduleProfile,
} from '../demand/flight-schedule';
import { aircraftCodes, aircraftTurnaroundMinutes, aircraftTypes } from '../schema/aircraft';
import type { StandKind } from '../schema/airport';
import type { AircraftFleet, AircraftState, RunwaySnapshot, RunwayTransition } from './aircraft';
import {
  airportRunwayConcepts,
  createRunwayChooser,
  demonstratedCrosswindKt,
  windComponents,
  type AirportWind,
  type RunwayConfiguration,
  type RunwayConfigurationInput,
} from './runway-configuration';

const dayS = 86_400;
const standHoldS = 1800;
const returnLeadS = 1200;
const maintenanceS = 300;
/** TASK-316: a tow, and a departure after a tow, are planned this far ahead, so a tug can come. */
const towNoticeS = 300;
const longTurnS = 75 * 60;
// A queued departure costs roughly one runway slot (75 s), expressed as taxi metres at 10 m/s.
const runwayQueueCostM = 750;
/** TASK-585: an arrival cleared to an end and not yet down costs its slot on final there: about
 * 2.5 NM at approach speed, longer behind a heavy (90 s on average for Frankfurt's mix), as taxi
 * metres at 10 m/s. With 750 m (a departure's slot) Frankfurt's 25C took the queue and 25R idled. */
const arrivalQueueCostM = 900;
const prevailingWind: AirportWind = { fromDeg: 240, speedKt: 8 };
const isHelicopter = (typeId: string) =>
  aircraftTypes.find(({ id }) => id === typeId)!.class === 'helicopter';

/** Limit bursts at the single runway while retaining the seeded ordering and the two banks.
 * Published fixed-wing times are touchdown and off-block, so allow taxi-in before turnaround. */
function paceLondonDay(schedule: ScheduledFlight[]) {
  const { startS: closeS, endS: openS } = londonCitySchedule.curfew;
  const rows = schedule.flatMap((flight) =>
    flight.standKind === 'helipad'
      ? []
      : (['arrivalS', 'departureS'] as const).flatMap((kind) =>
          flight[kind] >= openS && flight[kind] < closeS
            ? [{ flight, kind, timeS: flight[kind] }]
            : [],
        ),
  );
  rows.sort((a, b) => a.timeS - b.timeS);
  for (const [i, { flight, kind, timeS }] of rows.entries()) {
    const slotS = openS + ((i + 0.5) * (closeS - openS)) / rows.length;
    flight[kind] = 0.85 * slotS + 0.15 * timeS;
  }
  for (const flight of schedule) {
    if (flight.overnight || flight.standKind === 'helipad') continue;
    const betweenS = aircraftTurnaroundMinutes[flight.typeId]! * 60 + 180;
    flight.departureS = Math.min(
      closeS - 1,
      Math.max(flight.departureS, flight.arrivalS + betweenS),
    );
    flight.arrivalS = Math.max(openS, Math.min(flight.arrivalS, flight.departureS - betweenS));
  }
  return schedule;
}

type FlightState =
  | AircraftState
  | 'scheduled'
  | 'before start'
  | 'holding for stand'
  | 'awaiting clearance'
  | 'awaiting approach'
  | 'arrived'
  | 'departed'
  | 'diverted'
  | 'cancelled';

interface Movement {
  id: string;
  timeS: number;
  typeId: string;
  registration?: string;
  stand: string | null;
  state: FlightState;
  delayS: number | null;
  /** TASK-715: the lateness the schedule gave it (`curfewLate`), when it has one. */
  lateS?: number;
}

export interface FlightBoard {
  scheduled: number;
  completed: number;
  arrivals: Movement[];
  departures: Movement[];
  stands: { occupiedBy?: string; reservedFor?: string }[];
  /** The wind, the runway configuration in use and the last change, where there are runways. */
  runways: {
    wind: AirportWind;
    state: RunwaySnapshot | null;
    lastChange: RunwayTransition | null;
  } | null;
}

/** TASK-316: what the airside ground vehicles read of a turnaround. `on-block`: the aircraft
 * stands at the stand it departs from (no tow follows) and is ready to push at `readyS`; it comes
 * on landing (`arrived`), after its last tow, or for one parked before the start. `off-block`: it
 * leaves for its departure. `tow-planned`: the aircraft is towed from its stand at `timeS` (or
 * as soon after as the way is free), or (`arriving`) as soon as it parks there. TASK-319's
 * ready-for-pushback can stand in for `readyS`. `stand-reassigned` cancels an approaching tug's
 * visit to the original stand, whether or not a tow is still planned. */
export type TurnaroundEvent =
  | {
      kind: 'on-block';
      id: number;
      stand: number;
      typeId: string;
      timeS: number;
      readyS: number;
      arrived: boolean;
    }
  | { kind: 'off-block'; id: number; timeS: number }
  | { kind: 'stand-reassigned'; id: number }
  | {
      kind: 'tow-planned';
      id: number;
      stand: number;
      typeId: string;
      timeS: number;
      /** TASK-356: announced as the arrival is released; it is towed away as it parks there,
       * about `timeS` (its touchdown). */
      arriving?: boolean;
    };

export interface FlightOperationsOptions {
  /** Configurations and time-of-day concepts in place of the airport's own table. */
  runways?: Pick<RunwayConfigurationInput, 'configurations' | 'concepts'>;
  /** The wind at the start; the prevailing 240 degrees at 8 kt by default. */
  wind?: AirportWind;
  /** TASK-591 (docs/decisions/2026-12-27-fra-night-seam.md): a day that repeats, for a run
   * replayed day after day (bench/fra-flight-day.ts --cyclic). Each overnight carry-out is its
   * pair's carry-in a day later: it lands with the carry-in's registration and spends the night
   * on the stand the carry-in stood on at the start. The day's delayed movements still go after a
   * closing concept (the curfew) starts, up to `lateUntilS` past it; the runways close once the
   * last has gone. Off by default: every other run is as before. */
  cyclic?: { lateUntilS?: number };
}

interface Turn {
  flight: ScheduledFlight;
  id?: number;
  /** TASK-316: the planned time of its next tow, announced to the ground vehicles. */
  towAtS?: number;
  phase:
    'scheduled' | 'holding' | 'arriving' | 'parked' | 'towing' | 'departing' | 'done' | 'diverted';
  stand: number;
  pad: number;
  arrivalStand: string | null;
  /** TASK-579: the runway end it was cleared to land on, until it lands. */
  arrivalEnd?: string;
  arrivedS?: number;
  offBlockS?: number;
  returned?: boolean;
  departedS?: number;
  divertedS?: number;
  readyS: number;
  service: 'out' | 'away' | 'back' | 'done';
  returnS: number;
  holdSinceS?: number;
  wasHeld?: boolean;
  leftStand?: number;
  dispatchS: number;
  /** TASK-591 (`cyclic`): a carry-in's stand at the start; a carry-out's pair (its carry-in). */
  startStand?: number;
  carryIn?: Turn;
  /** TASK-591: a carry-out's tow to its night stand (or out of a cycle's way: `nightTowTo`),
   * planned for this time. */
  nightTowS?: number;
  nightTowTo?: number[];
}

interface EndPair {
  cost: number;
  arrival: string;
  departure: string;
}

function flightStandKinds(kind: ScheduledFlight['standKind']): StandKind[] {
  switch (kind) {
    case 'contact':
      return ['contact', 'remote'];
    case 'general_aviation':
      return ['general_aviation', 'remote', 'contact'];
    case 'helipad':
      return [];
    default:
      return [kind];
  }
}

export function createFlightOperations(
  fleet: AircraftFleet,
  seed: number,
  startS: number,
  schedule?: readonly ScheduledFlight[],
  options: FlightOperationsOptions = {},
) {
  const { graph } = fleet;
  const midnight = Math.floor(startS / dayS) * dayS;
  // Fixed-wing runways; a helicopter runway (no fixed-wing code, Zurich's H01/H19) serves the
  // helicopters' approaches and climb-outs.
  const fixedWing = graph.runways.filter(({ maxCode }) => maxCode >= 0);
  const ends = fixedWing.flatMap((runway) =>
    runway.ends.map((end) => ({ designator: end.designator, headingRad: end.heading })),
  );
  const helicopterEnds = graph.runways
    .filter(({ maxCode }) => maxCode < 0)
    .flatMap((runway) => runway.ends.map((end) => end.heading));
  const profile = airportSchedules[graph.icao ?? ''] ?? largeAirportSchedule;
  const typeMix: FlightScheduleInput['typeMix'] = [
    ...profile.typeMix.filter(({ typeId }) => !isHelicopter(typeId)),
    ...(graph.helipads.length
      ? largeAirportSchedule.typeMix.filter(({ typeId }) => isHelicopter(typeId))
      : []),
    ...(graph.stands.some(({ kind }) => kind === 'cargo')
      ? (['B738', 'B77W', 'B748'] as const).map((typeId) => ({
          typeId,
          standKind: 'cargo' as const,
          weight: 3,
        }))
      : []),
  ];

  // TASK-300: the runway configuration follows the airport's concepts and the wind. It changes
  // at a concept's time boundary, or when the wind takes an end it uses past the tailwind (5 kt)
  // or the crosswind limit of the types the airport sees; the fleet runs the change.
  // TASK-305: an airport's own table (edited in the flight board) before the one for its code.
  const own = graph.runwayOperations;
  const table = airportRunwayConcepts[graph.icao ?? ''];
  const chooser = ends.length
    ? createRunwayChooser({
        ends,
        ...(options.runways ??
          (own
            ? {
                configurations: own.configurations ?? table?.configurations,
                concepts: own.concepts ?? table?.concepts,
                tailwindLimitKt: own.tailwindLimitKt,
              }
            : table)),
        crosswindLimitsKt: Object.fromEntries(
          typeMix.flatMap(({ typeId }) =>
            isHelicopter(typeId) ? [] : [[typeId, demonstratedCrosswindKt[typeId]!]],
          ),
        ),
      })
    : null;
  let wind = options.wind ?? prevailingWind;
  let windChanged = false;
  const timeOfDay = (timeS: number) => (((timeS - midnight) % dayS) + dayS) % dayS;
  let concept = chooser?.conceptAt(timeOfDay(startS));
  let configuration = chooser?.choose(timeOfDay(startS), wind) ?? null;
  // Stands are chosen for the configuration in use, or the last one during a closure.
  let lastOpen: RunwayConfiguration | null = configuration ?? chooser?.configurations[0] ?? null;
  if (chooser) fleet.setRunwayConfiguration(configuration);

  function updateRunways(timeS: number) {
    if (!chooser) return;
    const now = chooser.conceptAt(timeOfDay(timeS));
    const windOut = windChanged && (!configuration || !chooser.admits(configuration, wind));
    windChanged = false;
    if (now === concept && !windOut) return;
    const next = chooser.choose(timeOfDay(timeS), wind);
    // TASK-591: a closing waits for the day's delayed movements (the concept is looked at again
    // each second until it closes). TASK-715: on any run, it waits for the schedule's permitted
    // late movements (`curfewLate`) up to the end of their window.
    if (!next && configuration) {
      const waitS =
        cyclic && lateMovements(timeS)
          ? (cyclic.lateUntilS ?? 3 * 3600)
          : permittedLate(timeS)
            ? ((profile as ScheduleProfile).curfewLate?.untilS ?? 3600)
            : 0;
      if (waitS) {
        closingS ??= timeS;
        if (timeS - closingS < waitS) return;
      }
    }
    closingS = undefined;
    concept = now;
    if ((next?.id ?? null) === (configuration?.id ?? null)) return;
    configuration = next;
    lastOpen = next ?? lastOpen;
    fleet.setRunwayConfiguration(next, timeS);
  }

  const cyclic = options.cyclic;
  let closingS: number | undefined;
  /** TASK-591: an arrival of the day still to come or land, or a departure of the day still on
   * the ground. */
  function lateMovements(timeS: number) {
    for (const turn of active) {
      const { phase, flight } = turn;
      if (phase === 'scheduled' || phase === 'holding' || phase === 'arriving') {
        if (inDay(flight.arrivalS) && flight.arrivalS + (flight.arrivalLateS ?? 0) <= timeS + 3600)
          return true;
      } else if (phase !== 'done' && phase !== 'diverted' && inDay(flight.departureS)) return true;
    }
    return false;
  }

  /** TASK-715: a late arrival the schedule permits in the curfew still to come or land, or a
   * permitted late departure still on the ground. */
  function permittedLate(timeS: number) {
    // All turns: a late arrival may not be released (`active`) yet.
    for (const { phase, flight } of turns) {
      if (phase === 'scheduled' || phase === 'holding' || phase === 'arriving') {
        if (
          flight.arrivalLateS !== undefined &&
          flight.arrivalS + flight.arrivalLateS <= timeS + 3600
        )
          return true;
      } else if (phase !== 'done' && phase !== 'diverted' && flight.departureLateS !== undefined)
        return true;
    }
    return false;
  }

  /** The compatible runway ends for this stand and type, ordered by taxi distance. */
  const endPairs = new Map<string, EndPair[]>();
  function pairsFor(stand: number, typeId: string, use: RunwayConfiguration) {
    const key = `${use.id}/${typeId}/${stand}`;
    const cached = endPairs.get(key);
    if (cached) return cached;
    const pairs: EndPair[] = [];
    for (const arrival of use.arrivalEnds)
      for (const departure of use.departureEnds) {
        const cost = fleet.standTurnCost(stand, typeId, arrival, departure);
        if (Number.isFinite(cost)) pairs.push({ cost, arrival, departure });
      }
    pairs.sort((a, b) => a.cost - b.cost);
    endPairs.set(key, pairs);
    return pairs;
  }

  function endsFor(stand: number, typeId: string, use = lastOpen) {
    return use ? pairsFor(stand, typeId, use)[0] : undefined;
  }

  function departureQueue() {
    const queue = new Map<string, number>();
    for (const { id, runwayEnd, airborne } of fleet.snapshot()) {
      if (runwayEnd && !airborne && byId.get(id)?.phase === 'departing')
        queue.set(runwayEnd, (queue.get(runwayEnd) ?? 0) + 1);
    }
    return queue;
  }

  function departureFor(
    stand: number,
    typeId: string,
    use: RunwayConfiguration,
    queue?: Map<string, number>,
  ) {
    const pairs = pairsFor(stand, typeId, use);
    const first = pairs[0];
    if (!first || !queue) return first?.departure;
    // Hold the inbound end fixed so its taxi distance cancels from the comparison.
    let best = first;
    let bestCost = first.cost + runwayQueueCostM * (queue.get(first.departure) ?? 0);
    for (const pair of pairs) {
      if (pair.arrival !== first.arrival) continue;
      const cost = pair.cost + runwayQueueCostM * (queue.get(pair.departure) ?? 0);
      if (cost < bestCost) {
        best = pair;
        bestCost = cost;
      }
    }
    return best.departure;
  }
  /** TASK-579: the arrival end for this stand and type, as `departureFor` the departure end: the
   * cheapest by taxi distance plus a runway slot for each arrival already cleared to that end and
   * not yet down. With one arrival end in use (most airports' configurations) it is that end; with
   * several (Frankfurt's 25R, 25C and 25L) the arrivals no longer all take the end nearest their
   * stands while another stands idle. */
  function arrivalFor(stand: number, typeId: string, use: RunwayConfiguration) {
    const pairs = pairsFor(stand, typeId, use);
    const first = pairs[0];
    if (!first || use.arrivalEnds.length < 2) return first?.arrival;
    const load = new Map<string, number>();
    for (const turn of active)
      if (turn.phase === 'arriving' && turn.arrivalEnd)
        load.set(turn.arrivalEnd, (load.get(turn.arrivalEnd) ?? 0) + 1);
    let best = first;
    let bestCost = Infinity;
    for (const pair of pairs) {
      const cost = pair.cost + arrivalQueueCostM * (load.get(pair.arrival) ?? 0);
      if (cost < bestCost) {
        best = pair;
        bestCost = cost;
      }
    }
    return best.arrival;
  }
  const headingOf = (designator: string | undefined) =>
    ends.find((end) => end.designator === designator)?.headingRad ?? 0;
  /** Helicopters fly in and out along the helicopter runway's end with the most headwind, or
   * along the fixed-wing flow. */
  const helicopterHeading = (designator: string | undefined) =>
    helicopterEnds.length
      ? helicopterEnds.reduce((best, heading) =>
          windComponents(heading, wind).headwindKt > windComponents(best, wind).headwindKt
            ? heading
            : best,
        )
      : headingOf(designator);

  const eligible = new Map<string, number[]>();
  function standsFor(typeId: string) {
    const key = `${lastOpen?.id}/${typeId}`;
    let stands = eligible.get(key);
    if (!stands) {
      stands = graph.stands
        .map(({ idx, maxCode }) => ({ idx, maxCode, cost: endsFor(idx, typeId)?.cost }))
        .filter((stand): stand is typeof stand & { cost: number } => stand.cost !== undefined)
        .sort((a, b) => a.maxCode - b.maxCode || a.cost - b.cost || a.idx - b.idx)
        .map(({ idx }) => idx);
      eligible.set(key, stands);
    }
    return stands;
  }

  const hangarStands = new Set(
    graph.hangars.flatMap(({ pos }) => {
      const stand = graph.stands.reduce<(typeof graph.stands)[number] | undefined>((best, s) => {
        const distance = (p: typeof pos) => (p.x - pos.x) ** 2 + (p.y - pos.y) ** 2;
        return !best || distance(s.pos) < distance(best.pos) ? s : best;
      }, undefined);
      return stand ? [stand.idx] : [];
    }),
  );

  if (!schedule) {
    // Each mix entry needs a usable stand of its own kind. The generator still uses the actual
    // stand inventory to size the day and draw the turn types, times and service flags.
    const mix = typeMix.filter(({ typeId, standKind }) => {
      if (isHelicopter(typeId)) return true;
      return standsFor(typeId).some((stand) => {
        const kind = graph.stands[stand]!.kind;
        return standKind ? kind === standKind : kind !== 'maintenance' && kind !== 'cargo';
      });
    });
    const usable = new Set([...eligible.values()].flat());
    const stands = graph.stands.flatMap(({ idx, kind, maxCode }) => {
      const code = aircraftCodes[maxCode];
      if (!code || !usable.has(idx)) return [];
      const item = { kind, code, count: 1 };
      return hangarStands.has(idx) && kind !== 'maintenance'
        ? [item, { ...item, kind: 'maintenance' as const }]
        : [item];
    });
    const generated = generateFlightSchedule(
      {
        ...profile,
        typeMix: mix,
        stands,
        runwayCount: fixedWing.length,
        helipadCount: graph.helipads.length,
        helicopterMovements: Math.min(profile.helicopterMovements ?? 12, graph.helipads.length * 6),
      },
      seed,
    );
    schedule = graph.icao === 'EGLC' ? paceLondonDay(generated) : generated;
  }

  const turns: Turn[] = schedule
    .map((flight): Turn => ({
      flight: {
        ...flight,
        arrivalS: midnight + flight.arrivalS,
        departureS: midnight + flight.departureS,
      },
      phase: 'scheduled',
      stand: -1,
      pad: -1,
      arrivalStand: null,
      readyS: Infinity,
      service:
        flight.overnight ||
        flight.maintenance ||
        flight.irregularTow ||
        flight.departureS - flight.arrivalS >= longTurnS
          ? 'out'
          : 'done',
      returnS: Infinity,
      // TASK-715: a late arrival is released as late as it comes.
      dispatchS:
        midnight + flight.arrivalS + (flight.arrivalLateS ?? 0) - fleet.arrivalLeadS(flight.typeId),
    }))
    .sort((a, b) => a.dispatchS - b.dispatchS);
  const inDay = (timeS: number) => timeS >= midnight && timeS < midnight + dayS;
  const arrivals = turns
    .filter(({ flight }) => inDay(flight.arrivalS))
    .sort((a, b) => a.flight.arrivalS - b.flight.arrivalS);
  const departures = turns
    .filter(({ flight }) => inDay(flight.departureS))
    .sort((a, b) => a.flight.departureS - b.flight.departureS);
  const scheduled =
    arrivals.filter(({ flight }) => flight.arrivalS >= startS).length +
    departures.filter(({ flight }) => flight.departureS >= startS).length;
  const active = new Set<Turn>();
  const byId = new Map<number, Turn>();
  const pads = new Set<number>();
  let next = 0;
  let nextUpdateS = startS;
  let holding = 0;
  let held = 0;
  let diverted = 0;
  let completed = 0;
  let totalDelayS = 0;
  let worstDelayS = 0;
  let tows = 0;
  let peakOccupied = 0;
  const turnarounds: TurnaroundEvent[] = [];
  function planTow(turn: Turn, atS: number) {
    turn.towAtS = atS;
    const { typeId } = turn.flight;
    turnarounds.push({ kind: 'tow-planned', id: turn.id!, stand: turn.stand, typeId, timeS: atS });
  }
  function onBlock(turn: Turn, timeS: number, arrived: boolean, towed = false) {
    if (turn.service !== 'done' || turn.stand < 0) return;
    // After a tow, the departure is planned with the tow's notice (one parked before the start
    // keeps its time: the first pushes of a run may go without a vehicle tug).
    if (towed) turn.readyS = Math.max(turn.readyS, timeS + towNoticeS);
    const readyS = Math.max(turn.readyS, timeS);
    const { typeId } = turn.flight;
    turnarounds.push({
      kind: 'on-block',
      id: turn.id!,
      stand: turn.stand,
      typeId,
      timeS,
      readyS,
      arrived,
    });
  }

  function standLabel(stand: number, pad: number) {
    const position = stand >= 0 ? graph.stands[stand] : graph.helipads[pad];
    return position ? (position.ref ?? position.id) : null;
  }

  function findStands(turn: Turn, kinds: StandKind[]) {
    const eligible = standsFor(turn.flight.typeId);
    return kinds.flatMap((kind) => eligible.filter((idx) => graph.stands[idx]!.kind === kind));
  }

  function maintenanceStands(turn: Turn) {
    return [
      ...findStands(turn, ['maintenance']),
      ...standsFor(turn.flight.typeId).filter((idx) => hangarStands.has(idx)),
    ];
  }

  function standAvailable(turn: Turn, idx: number) {
    if (!fleet.standFree(idx)) return false;
    return graph.stands.every((stand) => {
      if (stand.idx === turn.stand || fleet.standFree(stand.idx)) return true;
      const id = Math.max(fleet.standOccupant(stand.idx), fleet.standReservation(stand.idx));
      return fleet.standPairSafe(turn.flight.typeId, idx, id, stand.idx);
    });
  }

  function arrivalStands(turn: Turn) {
    return findStands(turn, flightStandKinds(turn.flight.standKind));
  }

  /** TASK-369: Heathrow ASGrOps_OSI_047 v3.0 §3.2.6 allows last-minute stand changes
   * while holding. Keep the allocated stand's kind, even if it was a schedule fallback. */
  function* alternateStands(turn: Turn, from: number) {
    const kind = graph.stands[from]!.kind;
    for (const idx of nearest(from, findStands(turn, [kind])))
      if (idx !== from && standAvailable(turn, idx)) yield idx;
  }

  function requestArrival(turn: Turn, carryIn: boolean) {
    const { flight } = turn;
    if (flight.standKind === 'helipad') {
      for (const [idx, { id: helipad }] of graph.helipads.entries()) {
        if (pads.has(idx) || !fleet.helipadFree(idx)) continue;
        const result = carryIn
          ? fleet.spawnHelicopterParked(flight.typeId, helipad, flight.arrivalS)
          : fleet.requestHelicopterArrival({
              typeId: flight.typeId,
              helipad,
              headingRad: helicopterHeading(lastOpen?.arrivalEnds[0]),
            });
        if (!result.ok) continue;
        pads.add(idx);
        turn.pad = idx;
        turn.id = result.id;
        break;
      }
      if (turn.id === undefined) return false;
    } else {
      const regular = arrivalStands(turn);
      const overnight =
        carryIn &&
        flight.overnight &&
        flight.standKind !== 'remote' &&
        flight.departureS - startS > returnLeadS;
      let candidates = overnight
        ? [...findStands(turn, ['remote']), ...maintenanceStands(turn), ...regular]
        : regular;
      // TASK-591: a carry-out that parks on a stand of its own kind for the night lands for its
      // night stand first.
      const night = carryIn ? undefined : nightStand(turn);
      if (night !== undefined && graph.stands[night]!.kind === flight.standKind)
        candidates = [night, ...candidates.filter((idx) => idx !== night)];
      // TASK-376: an arrival is first given a stand whose way in no aircraft stands parked
      // across, and only with none such one that it would wait for.
      const passes = !carryIn && fleet.clearWayIn ? [true, false] : [false];
      allocate: for (const clearWayIn of passes) {
        for (const idx of candidates) {
          if (!standAvailable(turn, idx)) continue;
          const stand = graph.stands[idx]!.id;
          // No approaches while the runways are closed.
          const runwayEnd = configuration && arrivalFor(idx, flight.typeId, configuration);
          if (!carryIn && !runwayEnd) continue;
          const result = carryIn
            ? fleet.spawnParked({ typeId: flight.typeId, stand }, flight.arrivalS)
            : fleet.requestArrival({
                typeId: flight.typeId,
                runwayEnd: runwayEnd!,
                stand,
                clearWayIn,
                alternateStands: (from) => alternateStands(turn, from),
                ...(turn.carryIn?.id !== undefined && {
                  registration: fleet.registrationOf(turn.carryIn.id),
                }),
              });
          if (!result.ok) continue;
          turn.id = result.id;
          turn.stand = idx;
          if (!carryIn) turn.arrivalEnd = runwayEnd!;
          if (
            overnight &&
            (graph.stands[idx]!.kind === 'remote' || maintenanceStands(turn).includes(idx))
          ) {
            turn.service = 'away';
            turn.returnS = flight.departureS - returnLeadS;
            planTow(turn, turn.returnS);
          }
          break allocate;
        }
      }
      if (turn.id === undefined) return false;
    }
    byId.set(turn.id, turn);
    turn.arrivalStand = standLabel(turn.stand, turn.pad);
    turn.phase = carryIn ? 'parked' : 'arriving';
    if (carryIn) {
      turn.readyS = flight.departureS;
      if (!flight.overnight || turn.service !== 'away') turn.service = 'done';
    }
    return true;
  }

  function countMovement(actualS: number, plannedS: number) {
    if (plannedS < startS || !inDay(plannedS)) return;
    const delayS = Math.max(0, actualS - plannedS);
    completed++;
    totalDelayS += delayS;
    worstDelayS = Math.max(worstDelayS, delayS);
  }

  /** TASK-353: stands by their distance from the current stand, nearest first. */
  function nearest(stand: number, stands: number[]) {
    const from = graph.stands[stand]!.pos;
    const away = (idx: number) => {
      const { pos } = graph.stands[idx]!;
      return Math.hypot(pos.x - from.x, pos.y - from.y);
    };
    return stands
      .map((idx) => ({ idx, m: away(idx) }))
      .sort((a, b) => a.m - b.m)
      .map(({ idx }) => idx);
  }

  function tow(turn: Turn, targets: number[]) {
    // TASK-380: a tow, as an arrival, first goes to a stand the two-way pairing leaves clear.
    for (const clearWayIn of fleet.pairTows ? [true, false] : [false])
      for (const idx of targets) {
        if (idx === turn.stand || !standAvailable(turn, idx)) continue;
        if (!fleet.requestTow(turn.id!, { stand: graph.stands[idx]!.id }, clearWayIn).ok) continue;
        turn.phase = 'towing';
        turn.stand = idx;
        return true;
      }
    return false;
  }

  /** Where a turn on its arrival stand (service `out`) is towed away to at `timeS`, and its
   * service after the tow; null when it stays. */
  function towAway(
    turn: Turn,
    timeS: number,
  ): { targets: number[]; service: 'away' | 'done'; overnight: boolean } | null {
    const { flight } = turn;
    const remote = findStands(turn, ['remote']);
    const night = nightStand(turn);
    if (
      flight.overnight &&
      flight.standKind !== 'remote' &&
      flight.departureS - timeS > returnLeadS * 2
    ) {
      // TASK-591: a carry-out goes to its night stand first, and stays on it if it is there; it
      // leaves the other pairs' night stands to them while another is free.
      if (night !== undefined) {
        if (turn.stand === night) return null;
        const others = nightStands();
        const own = [...remote, ...maintenanceStands(turn)].filter((idx) => idx !== night);
        return {
          targets: [
            night,
            ...own.filter((idx) => !others.has(idx)),
            ...own.filter((idx) => others.has(idx)),
          ],
          service: 'away',
          overnight: true,
        };
      }
      return { targets: [...remote, ...maintenanceStands(turn)], service: 'away', overnight: true };
    }
    if (flight.maintenance && flight.departureS - timeS > returnLeadS)
      return { targets: maintenanceStands(turn), service: 'away', overnight: false };
    if ((!flight.overnight && flight.departureS - timeS > returnLeadS * 2) || flight.irregularTow)
      return {
        targets: flight.irregularTow ? [...remote, ...arrivalStands(turn)] : remote,
        service: 'done',
        overnight: false,
      };
    return null;
  }

  /** TASK-591 (`cyclic`): a carry-out's night stand, where its carry-in stood at the start. */
  function nightStand(turn: Turn) {
    return turn.carryIn?.startStand;
  }
  let nightSet: Set<number> | undefined;
  function nightStands() {
    nightSet ??= new Set(
      turns.flatMap((t) => (t.carryIn?.startStand === undefined ? [] : [t.carryIn.startStand])),
    );
    return nightSet;
  }
  const curfew = (profile as ScheduleProfile).curfew;
  const curfewS = curfew?.startS;
  /** TASK-591: in the curfew, a carry-out parked away from its night stand is towed there (with
   * a tug, on the tow's notice) once the stand is free. Carry-outs that each stand on the next
   * one's night stand, round to the first, wait for each other: the first of them (by id) is
   * towed to a free stand that is no one's night stand, and the others then go in turn. */
  function positionForNight(timeS: number) {
    if (curfewS !== undefined) {
      const clock = timeOfDay(timeS);
      const end = curfew!.endS;
      const inCurfew =
        curfewS < end ? clock >= curfewS && clock < end : clock >= curfewS || clock < end;
      if (!inCurfew) return;
    }
    for (const turn of active) {
      const night = nightStand(turn);
      if (night === undefined || turn.phase !== 'parked' || turn.id === undefined) continue;
      if (turn.stand === night || turn.service === 'back') {
        turn.nightTowS = undefined;
        continue;
      }
      if (turn.nightTowS !== undefined) {
        // Planned: towed at its time, tried again each second while its tug waits (30 min).
        if (timeS < turn.nightTowS) continue;
        if (tow(turn, turn.nightTowTo ?? [night])) {
          turn.nightTowS = undefined;
          // Off its arrival stand it waits for tomorrow's departure, as one towed away for it.
          if (turn.service === 'out') {
            turn.service = 'away';
            turn.returnS = turn.flight.departureS - returnLeadS;
          }
        } else if (timeS - turn.nightTowS > 1800) turn.nightTowS = undefined;
        continue;
      }
      if (standAvailable(turn, night)) turn.nightTowTo = [night];
      else if (firstOfCycle(turn)) {
        const others = nightStands();
        turn.nightTowTo = nearest(turn.stand, standsFor(turn.flight.typeId)).filter(
          (idx) => !others.has(idx) && idx !== turn.stand && standAvailable(turn, idx),
        );
        if (!turn.nightTowTo.length) continue;
      } else continue;
      turn.nightTowS = timeS + towNoticeS;
      planTow(turn, turn.nightTowS);
    }
  }

  /** TASK-591: whether a carry-out heads a cycle of parked carry-outs each on the next one's
   * night stand (it has the lowest id of them). */
  function firstOfCycle(turn: Turn) {
    let at = turn;
    for (let n = 0; n < 64; n++) {
      const night = nightStand(at);
      if (night === undefined) return false;
      const next = byId.get(fleet.standOccupant(night));
      if (!next || next === at || next.phase !== 'parked' || next.nightTowS !== undefined)
        return false;
      if (next === turn) return true;
      if (next.id! < turn.id!) return false;
      at = next;
    }
    return false;
  }

  /** TASK-356: a turn to be towed away as it parks is announced when its arrival is released
   * (`timeS`), for the touchdown the approach takes, so a tug waits at the nose. Nothing else
   * changes: the tow is still decided, and started, on parking. */
  function announceTowAway(turn: Turn, timeS: number) {
    if (turn.service !== 'out' || turn.stand < 0) return;
    const { typeId } = turn.flight;
    const landS = timeS + fleet.arrivalLeadS(typeId);
    if (!towAway(turn, landS)?.targets.length) return;
    turnarounds.push({
      kind: 'tow-planned',
      id: turn.id!,
      stand: turn.stand,
      typeId,
      timeS: landS,
      arriving: true,
    });
  }

  function serviceStand(turn: Turn, timeS: number) {
    const { flight } = turn;
    if (turn.towAtS !== undefined && timeS < turn.towAtS) return;
    if (turn.service === 'away' && timeS >= turn.returnS) {
      // TASK-353: back to the stand it left (none for one parked away at the run's start), else
      // to the nearest free stand of its own kind. With none free, it departs from where it
      // stands if its flight may use that stand (a contact flight from a remote stand), else it
      // goes to the nearest free stand its flight may use.
      const first = turn.leftStand === undefined ? [] : [turn.leftStand];
      const own = nearest(turn.stand, findStands(turn, [flight.standKind as StandKind]));
      if (tow(turn, [...first, ...own])) turn.service = 'back';
      else if (arrivalStands(turn).includes(turn.stand)) {
        turn.service = 'done';
        onBlock(turn, timeS, false);
      } else if (tow(turn, nearest(turn.stand, arrivalStands(turn)))) turn.service = 'back';
      else if (!flight.overnight) turn.service = 'done';
    } else if (turn.service === 'out' && turn.stand >= 0) {
      turn.leftStand = turn.stand;
      const away = towAway(turn, timeS);
      if (away && tow(turn, away.targets)) {
        turn.service = away.service;
        if (away.overnight) turn.returnS = flight.departureS - returnLeadS;
      }
    }
  }

  function step(timeS: number) {
    for (const event of fleet.drainEvents()) {
      const turn = byId.get(event.id);
      if (!turn) continue;
      const { flight } = turn;
      if (event.kind === 'stand-reassigned') {
        turn.stand = event.stand;
        turn.arrivalStand = standLabel(turn.stand, turn.pad);
        turnarounds.push({ kind: 'stand-reassigned', id: event.id });
        announceTowAway(turn, event.timeS);
      } else if (event.kind === 'landed') {
        turn.arrivedS = event.timeS;
        turn.arrivalEnd = undefined;
        countMovement(event.timeS, flight.arrivalS);
      } else if (event.kind === 'off-block') {
        turn.offBlockS = event.timeS;
        turnarounds.push({ kind: 'off-block', id: event.id, timeS: event.timeS });
      } else if (event.kind === 'departed') {
        turn.departedS = event.timeS;
        turn.phase = 'done';
        active.delete(turn);
        byId.delete(event.id);
        countMovement(turn.offBlockS!, flight.departureS);
      } else if (event.kind === 'parked') {
        turn.phase = 'parked';
        turn.readyS = Math.max(
          flight.departureS + (flight.departureLateS ?? 0),
          event.timeS + aircraftTurnaroundMinutes[flight.typeId]! * 60,
        );
        onBlock(turn, event.timeS, true);
      } else if (event.kind === 'returned') {
        turn.phase = 'parked';
        turn.stand = event.stand;
        turn.offBlockS = undefined;
        turn.returned = true;
        turn.service = 'done';
        // TASK-316: no on-block for a departure back at a stand; it pushes again at once.
      } else if (event.kind === 'towed') {
        tows++;
        turn.phase = 'parked';
        if (turn.service === 'back') turn.service = 'done';
        if (turn.service === 'away' && !flight.overnight) turn.returnS = event.timeS + maintenanceS;
        if (turn.service === 'away')
          planTow(turn, Math.max(turn.returnS, event.timeS + towNoticeS));
        onBlock(turn, event.timeS, false, true);
      }
    }
    if (timeS < nextUpdateS) return;
    nextUpdateS = Math.floor(timeS) + 1;
    updateRunways(timeS);
    while (next < turns.length && turns[next]!.dispatchS <= timeS) {
      const turn = turns[next++]!;
      if (turn.flight.arrivalS >= startS || turn.flight.departureS >= startS) active.add(turn);
    }

    // Request departures first. Ready-for-pushback starts after the turn is ready;
    // the fleet keeps the stand occupied until the preparation and departure clearance finish.
    const parked = [...active].filter(({ phase }) => phase === 'parked');
    parked.sort((a, b) => a.flight.departureS - b.flight.departureS);
    let queue: Map<string, number> | undefined;
    for (const turn of parked) {
      if (turn.service === 'away') {
        serviceStand(turn, timeS);
        continue;
      }
      if (timeS < turn.readyS) continue;
      let runwayEnd;
      if (turn.pad < 0) {
        if (!configuration) continue;
        if (configuration.departureEnds.length > 1) queue ??= departureQueue();
        runwayEnd = departureFor(turn.stand, turn.flight.typeId, configuration, queue);
        if (!runwayEnd) {
          // A fallback stand may serve the return taxi but have no route for the next departure.
          if (turn.returned) tow(turn, standsFor(turn.flight.typeId));
          continue;
        }
      }
      const result =
        turn.pad >= 0
          ? fleet.requestHelicopterDeparture(
              turn.id!,
              helicopterHeading(lastOpen?.departureEnds[0]),
            )
          : fleet.requestDeparture(turn.id!, runwayEnd!);
      if (result.ok) {
        turn.phase = 'departing';
        turn.returned = false;
        if (turn.pad >= 0) pads.delete(turn.pad);
        if (queue && runwayEnd) queue.set(runwayEnd, (queue.get(runwayEnd) ?? 0) + 1);
      }
    }
    for (const turn of active) {
      if (turn.phase !== 'scheduled' && turn.phase !== 'holding') continue;
      const carryIn = turn.flight.arrivalS < startS;
      if (requestArrival(turn, carryIn)) {
        if (!carryIn) announceTowAway(turn, timeS);
        continue;
      }
      if (!turn.wasHeld) {
        turn.wasHeld = true;
        held++;
      }
      turn.holdSinceS ??= timeS;
      if (timeS - turn.holdSinceS >= standHoldS) {
        turn.phase = 'diverted';
        turn.divertedS = timeS;
        active.delete(turn);
        diverted++;
      } else turn.phase = 'holding';
    }
    for (const turn of parked) {
      if (turn.phase === 'parked' && turn.service === 'out') serviceStand(turn, timeS);
    }
    if (cyclic) positionForNight(timeS);
    holding = [...active].filter(({ phase }) => phase === 'holding').length;
    const occupied = graph.stands.reduce(
      (n, { idx }) => n + Number(fleet.standOccupant(idx) >= 0),
      0,
    );
    peakOccupied = Math.max(peakOccupied, occupied);
  }

  function movement(turn: Turn, timeS: number, arrival: boolean): Movement {
    const { flight, phase } = turn;
    const plannedS = arrival ? flight.arrivalS : flight.departureS;
    const actualS = arrival ? turn.arrivedS : turn.departedS;
    let state: FlightState = 'scheduled';
    if (arrival && phase === 'arriving') state = fleet.statusOf(turn.id!) ?? 'awaiting approach';
    else if (actualS !== undefined) state = arrival ? 'arrived' : 'departed';
    else if (plannedS < startS) state = 'before start';
    else if (phase === 'diverted') state = arrival ? 'diverted' : 'cancelled';
    else if (arrival && phase === 'holding') state = 'holding for stand';
    else if (arrival && plannedS <= timeS) state = 'awaiting clearance';
    else if (
      !arrival &&
      turn.id !== undefined &&
      (phase === 'parked' || phase === 'towing' || phase === 'departing')
    )
      state = fleet.statusOf(turn.id!) ?? 'scheduled';
    return {
      id: flight.id,
      timeS: plannedS,
      typeId: flight.typeId,
      registration: turn.id === undefined ? undefined : fleet.registrationOf(turn.id),
      stand: arrival ? turn.arrivalStand : standLabel(turn.stand, turn.pad),
      ...((arrival ? flight.arrivalLateS : flight.departureLateS) !== undefined && {
        lateS: arrival ? flight.arrivalLateS : flight.departureLateS,
      }),
      state,
      delayS:
        state === 'before start' || state === 'cancelled'
          ? null
          : Math.max(
              0,
              ((arrival ? actualS : turn.offBlockS) ?? turn.divertedS ?? timeS) - plannedS,
            ),
    };
  }

  // Populate the apron before the initial paused snapshot. New arrivals start on the first step.
  for (const turn of turns) {
    if (turn.flight.arrivalS >= startS || turn.flight.departureS < startS) continue;
    active.add(turn);
    if (requestArrival(turn, true)) {
      turn.startStand = turn.stand;
      onBlock(turn, startS, false);
    }
  }
  // TASK-591: each overnight carry-out with its carry-in: the same turn a day earlier (the
  // schedule lists each overnight turn twice, a day apart), else, where a day's pacing moved the
  // times (London City), the carry-in of its type nearest in time.
  if (cyclic) {
    const carryIns = turns.filter(
      (t) => t.flight.overnight && t.startStand !== undefined && t.startStand >= 0,
    );
    const carryOuts = turns
      .filter(
        ({ flight }) => flight.overnight && inDay(flight.arrivalS) && !inDay(flight.departureS),
      )
      .sort((a, b) => a.flight.arrivalS - b.flight.arrivalS);
    const apart = (c: Turn, t: Turn) =>
      Math.abs(c.flight.arrivalS + dayS - t.flight.arrivalS) +
      Math.abs(c.flight.departureS + dayS - t.flight.departureS);
    for (const turn of carryOuts) {
      let best = -1;
      for (const [i, c] of carryIns.entries())
        if (
          c.flight.typeId === turn.flight.typeId &&
          (best < 0 || apart(c, turn) < apart(carryIns[best]!, turn))
        )
          best = i;
      if (best < 0) continue;
      turn.carryIn = carryIns[best];
      carryIns.splice(best, 1);
    }
  }

  return {
    step,
    /** Sets the wind; a change that takes the configuration past its limits reconfigures. */
    setWind(next: AirportWind) {
      if (!Number.isFinite(next.fromDeg) || !Number.isFinite(next.speedKt) || next.speedKt < 0)
        throw new Error('Wind needs a direction and a speed of zero or more');
      wind = { fromDeg: ((next.fromDeg % 360) + 360) % 360, speedKt: next.speedKt };
      windChanged = true;
    },
    wind: () => wind,
    /** TASK-316: turnaround events since the last call. */
    drainTurnarounds: () => turnarounds.splice(0),
    metrics: () => ({
      scheduled,
      completed,
      holding,
      held,
      diverted,
      tows,
      peakOccupied,
      meanDelayS: completed ? totalDelayS / completed : 0,
      worstDelayS,
    }),
    board: (timeS: number): FlightBoard => ({
      scheduled,
      completed,
      arrivals: arrivals.map((turn) => movement(turn, timeS, true)),
      departures: departures.map((turn) => movement(turn, timeS, false)),
      stands: graph.stands.map(({ idx }) => ({
        occupiedBy: fleet.registrationOf(fleet.standOccupant(idx)),
        reservedFor: fleet.registrationOf(fleet.standReservation(idx)),
      })),
      runways: chooser
        ? {
            wind,
            state: fleet.runwaySnapshot(),
            lastChange: fleet.runwayTransitions().at(-1) ?? null,
          }
        : null,
    }),
  };
}

export type FlightOperationsMetrics = ReturnType<
  ReturnType<typeof createFlightOperations>['metrics']
>;
