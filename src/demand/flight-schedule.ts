import { createRandom, type Random } from '../geo/random';
import {
  aircraftCode,
  aircraftTurnaroundMinutes,
  aircraftTypes,
  codeAdmits,
  type AircraftCode,
} from '../schema/aircraft';
import { weightedChoice } from './selection';

const hourS = 3600;
const dayS = 24 * hourS;
const turnsPerStand = 4;
const movementsPerRunwayHour = 40;

type StandKind = 'contact' | 'remote' | 'cargo' | 'general_aviation' | 'maintenance';

interface TimeWindow {
  startS: number;
  endS: number;
}

interface WeightedWindow extends TimeWindow {
  weight: number;
}

export interface ScheduleProfile {
  /** Fixed-wing arrivals plus departures. Omit for the turns-per-stand rule. */
  dailyMovements?: number;
  turnsPerStand?: number;
  /** 24 nonnegative weights; zero closes an hour to movements. */
  hourlyProfile: readonly number[];
  /** Half-open local-clock interval, optionally wrapping midnight. */
  curfew?: TimeWindow;
  typeMix: readonly { typeId: string; weight: number; standKind?: StandKind }[];
  overnightShare: number;
  maintenanceRate: number;
  irregularTowRate: number;
  helicopterMovements?: number;
  /** TASK-715 (docs/decisions/2026-12-28-fra-ground.md): the curfew's permitted late movements.
   * Each day `arrivals` of the overnight arrivals planned in the hour before the curfew land late,
   * within its first `untilS` seconds, and `departures` of the turns departing in that hour are
   * ready to go only once it has started. Their planned times stay (`arrivalLateS`,
   * `departureLateS`). Drawn apart from the rest of the day, which is the same with or without
   * them. */
  curfewLate?: { untilS: number; arrivals: number; departures: number };
}

export interface FlightScheduleInput extends ScheduleProfile {
  stands: readonly { kind: StandKind; code: AircraftCode; count: number }[];
  runwayCount: number;
  helipadCount?: number;
}

export interface ScheduledFlight {
  id: string;
  typeId: string;
  /** Seconds from midnight. A carry-in arrives before 0, a carry-out departs at or after 86400. */
  arrivalS: number;
  departureS: number;
  standKind: StandKind | 'helipad';
  standCode: AircraftCode | null;
  overnight: boolean;
  maintenance: boolean;
  irregularTow: boolean;
  /** TASK-715 (`curfewLate`): the arrival comes this long after `arrivalS`. */
  arrivalLateS?: number;
  /** TASK-715 (`curfewLate`): the departure is ready this long after `departureS`. */
  departureLateS?: number;
}

export const londonCitySchedule = {
  dailyMovements: 150,
  hourlyProfile: [0, 0, 0, 0, 0, 0, 4, 9, 10, 8, 4, 3, 3, 3, 3, 5, 9, 10, 8, 5, 4, 2, 0, 0],
  curfew: { startS: 22 * hourS, endS: 6 * hourS },
  typeMix: [
    { typeId: 'E190', weight: 45 },
    { typeId: 'E175', weight: 12 },
    { typeId: 'BCS3', weight: 12 },
    { typeId: 'AT76', weight: 8 },
    { typeId: 'DH8D', weight: 8 },
    { typeId: 'C25C', weight: 8 },
    { typeId: 'PC24', weight: 7 },
  ],
  overnightShare: 0.12,
  maintenanceRate: 0.02,
  irregularTowRate: 0.03,
} satisfies ScheduleProfile;

export const largeAirportSchedule = {
  hourlyProfile: [1, 1, 1, 1, 1, 3, 6, 9, 10, 8, 6, 5, 4, 5, 6, 7, 9, 10, 9, 7, 5, 4, 3, 2],
  typeMix: aircraftTypes.map(({ id, class: aircraftClass }) => ({
    typeId: id,
    weight: {
      double_decker: 2,
      widebody: 7,
      narrowbody: 15,
      regional_jet: 7,
      propeller: 3,
      private: 1,
      helicopter: 1,
    }[aircraftClass],
  })),
  overnightShare: 0.15,
  maintenanceRate: 0.02,
  irregularTowRate: 0.04,
  helicopterMovements: 12,
} satisfies ScheduleProfile;

/** TASK-302: Zurich (LSZH), stated approximations of its published figures: the night flight ban
 * from 23:30 to 06:00, the hub's banks (morning, midday, late afternoon, evening), the home
 * carrier's A220s, A320 family, Embraer and long-haul widebodies, an A380 and a 747 now and
 * then, business jets, and the helicopters of the air rescue and charter operators based there.
 * The airport handles some 700 to 750 movements a day; 150 is what the airside model completes
 * within its floor today (whole-route direction locks and whole-sweep admission serialise
 * Zurich's long taxi routes: at 730 plus the helicopters a day completes 181 of 750). */
export const zurichSchedule = {
  dailyMovements: 150,
  hourlyProfile: [0, 0, 0, 0, 0, 0, 6, 10, 8, 7, 9, 8, 6, 8, 7, 6, 8, 9, 8, 6, 6, 8, 5, 2],
  curfew: { startS: 23.5 * hourS, endS: 6 * hourS },
  typeMix: [
    { typeId: 'BCS3', weight: 20 },
    { typeId: 'A20N', weight: 18 },
    { typeId: 'A21N', weight: 8 },
    { typeId: 'B738', weight: 6 },
    { typeId: 'E190', weight: 12 },
    { typeId: 'E175', weight: 4 },
    { typeId: 'CRJ9', weight: 3 },
    { typeId: 'DH8D', weight: 3 },
    { typeId: 'AT76', weight: 2 },
    { typeId: 'A333', weight: 1.2 },
    { typeId: 'B77W', weight: 0.8 },
    { typeId: 'A359', weight: 0.5 },
    { typeId: 'B789', weight: 0.5 },
    { typeId: 'A388', weight: 0.25 },
    { typeId: 'B748', weight: 0.25 },
    { typeId: 'C25C', weight: 2 },
    { typeId: 'PC24', weight: 2 },
    { typeId: 'GLF6', weight: 2 },
  ],
  overnightShare: 0.15,
  maintenanceRate: 0.02,
  irregularTowRate: 0.04,
  helicopterMovements: 20,
} satisfies ScheduleProfile;

/** TASK-303 / TASK-312: Boston Logan (KBOS), rounded from Massport's 2023/2024 Environmental
 * Data Report (table 3-3): some 1,000 movements a day, mostly narrowbodies and regional aircraft,
 * a few widebodies, business jets and cargo. */
export const bostonLoganSchedule = {
  ...largeAirportSchedule,
  dailyMovements: 1000,
  hourlyProfile: [2, 2, 2, 2, 3, 4, 5, 6, 6, 5, 4, 4, 4, 4, 4, 5, 6, 6, 6, 5, 4, 4, 3, 2],
  overnightShare: 0.05,
  typeMix: [
    { typeId: 'A20N', weight: 20 },
    { typeId: 'A21N', weight: 17 },
    { typeId: 'B738', weight: 18 },
    { typeId: 'BCS3', weight: 6 },
    { typeId: 'A333', weight: 3 },
    { typeId: 'A359', weight: 3 },
    { typeId: 'E175', weight: 8 },
    { typeId: 'E190', weight: 4 },
    { typeId: 'CRJ9', weight: 3 },
    { typeId: 'SF34', weight: 10 },
    { typeId: 'C25C', weight: 3 },
    { typeId: 'PC24', weight: 2 },
    { typeId: 'GLF6', weight: 1 },
    { typeId: 'B738', weight: 1, standKind: 'cargo' },
    { typeId: 'B77W', weight: 1, standKind: 'cargo' },
  ],
} satisfies ScheduleProfile;

/** TASK-304 / TASK-312: London Heathrow (EGLL), stated approximations: some 1,300 movements a
 * day under the night restrictions, a long-haul widebody and double-decker share. */
export const heathrowSchedule = {
  ...largeAirportSchedule,
  dailyMovements: 1300,
  hourlyProfile: [0, 0, 0, 0, 1, 5, 8, 9, 9, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 7, 6, 3, 0],
  typeMix: [
    { typeId: 'A388', weight: 6 },
    { typeId: 'B748', weight: 2 },
    { typeId: 'B77W', weight: 13 },
    { typeId: 'A359', weight: 9 },
    { typeId: 'A333', weight: 3 },
    { typeId: 'B789', weight: 11 },
    { typeId: 'A20N', weight: 27 },
    { typeId: 'A21N', weight: 13 },
    { typeId: 'B738', weight: 12 },
    { typeId: 'BCS3', weight: 2 },
    { typeId: 'E190', weight: 2 },
  ],
  overnightShare: 0.06,
} satisfies ScheduleProfile;

/** TASK-523: Lübeck-Blankensee (EDHL), a regional airport (some 127,000 passengers a year in
 * OSM's `passengers` tag): a few scheduled narrowbody and regional flights, turboprops, business
 * jets; 30 movements a day, a morning and an evening wave, closed from 22:00 to 06:00 (stated
 * approximations, not the airport's timetable). */
export const regionalAirportSchedule = {
  dailyMovements: 30,
  hourlyProfile: [0, 0, 0, 0, 0, 0, 6, 9, 8, 5, 4, 4, 4, 4, 4, 5, 7, 8, 7, 5, 4, 3, 0, 0],
  curfew: { startS: 22 * hourS, endS: 6 * hourS },
  typeMix: [
    { typeId: 'A20N', weight: 6 },
    { typeId: 'B738', weight: 4 },
    { typeId: 'E190', weight: 4 },
    { typeId: 'E175', weight: 2 },
    { typeId: 'CRJ9', weight: 2 },
    { typeId: 'AT76', weight: 4 },
    { typeId: 'DH8D', weight: 4 },
    { typeId: 'SF34', weight: 3 },
    { typeId: 'C25C', weight: 4 },
    { typeId: 'PC24', weight: 3 },
  ],
  overnightShare: 0.2,
  maintenanceRate: 0.02,
  irregularTowRate: 0.02,
} satisfies ScheduleProfile;

/** TASK-579: Frankfurt (EDDF), stated approximations of Fraport's published figures, not its
 * timetable: some 1,200 to 1,400 movements a day under the night curfew (23:00 to 05:00), the hub's
 * banks from the first arrivals at five to the evening wave, a Lufthansa-hub mix (the A320 family,
 * 737s, CityLine's Embraers and CRJs, the long-haul A350s, 787s, 747-8s, A330s, 777s, A380s, the
 * freighters' 777s and 747s on remote stands: the mapped airport has no cargo stands) and a few
 * business jets. TASK-585: the A380 at weight 1 (some five A380 rotations a day: Lufthansa flies
 * its A380s from Munich), and the day 850 movements, not Frankfurt's 1,300: the most the airside
 * model completed on the mapped airport on whole days of seeds 1 to 3 with no stall, no diversion
 * and a mean delay under 12 minutes, once TASK-585 removed the parked-in-the-way deadlock. Two-way
 * traffic over 25L's crossings and the south apron's taxilanes still locks up on some days
 * (aircraft each ordered to wait for another that cannot pass it): from 900 on one seed of three
 * or two, and at 800 on seed 2; 1,000 completes on seed 1 only.
 * docs/decisions/2026-12-26-fra-capacity.md. */
export const frankfurtSchedule = {
  dailyMovements: 850,
  hourlyProfile: [0, 0, 0, 0, 0, 5, 9, 10, 9, 8, 8, 8, 9, 9, 8, 8, 9, 10, 9, 8, 8, 7, 5, 0],
  curfew: { startS: 23 * hourS, endS: 5 * hourS },
  typeMix: [
    { typeId: 'A20N', weight: 22 },
    { typeId: 'A21N', weight: 13 },
    { typeId: 'B738', weight: 9 },
    { typeId: 'BCS3', weight: 3 },
    { typeId: 'E190', weight: 8 },
    { typeId: 'E175', weight: 2 },
    { typeId: 'CRJ9', weight: 6 },
    { typeId: 'DH8D', weight: 2 },
    { typeId: 'AT76', weight: 1 },
    { typeId: 'A359', weight: 6 },
    { typeId: 'B789', weight: 4 },
    { typeId: 'A333', weight: 3 },
    { typeId: 'B748', weight: 3 },
    { typeId: 'B77W', weight: 4 },
    { typeId: 'A388', weight: 1 },
    { typeId: 'B77W', weight: 1.5, standKind: 'remote' },
    { typeId: 'B748', weight: 1, standKind: 'remote' },
    { typeId: 'C25C', weight: 0.6 },
    { typeId: 'GLF6', weight: 0.6 },
    { typeId: 'PC24', weight: 0.3 },
  ],
  overnightShare: 0.12,
  maintenanceRate: 0.02,
  irregularTowRate: 0.04,
  curfewLate: { untilS: hourS, arrivals: 4, departures: 1 },
} satisfies ScheduleProfile;

/** The schedule profiles of airports with their own, by ICAO code; others take the large
 * airport default. */
export const airportSchedules: Readonly<Record<string, ScheduleProfile>> = {
  EGLC: londonCitySchedule,
  LSZH: zurichSchedule,
  KBOS: bostonLoganSchedule,
  EGLL: heathrowSchedule,
  EDHL: regionalAirportSchedule,
  EDDF: frankfurtSchedule,
};

function openHours({ hourlyProfile, curfew }: FlightScheduleInput) {
  let open: TimeWindow[] = [{ startS: 0, endS: dayS }];
  if (curfew && curfew.startS !== curfew.endS) {
    const { startS, endS } = curfew;
    open =
      startS < endS
        ? [
            { startS: 0, endS: startS },
            { startS: endS, endS: dayS },
          ]
        : [{ startS: endS, endS: startS }];
  }
  return hourlyProfile.flatMap((weight, hour) =>
    open.flatMap(({ startS, endS }) => {
      const start = Math.max(startS, hour * hourS);
      const end = Math.min(endS, (hour + 1) * hourS);
      return weight > 0 && start < end ? [{ startS: start, endS: end, weight }] : [];
    }),
  );
}

function regularArrivals(hours: WeightedWindow[], turnaroundS: number) {
  return hours.flatMap((arrival) =>
    hours.flatMap((departure) => {
      const startS = Math.max(arrival.startS, departure.startS - turnaroundS);
      const endS = Math.min(arrival.endS, departure.endS - turnaroundS);
      const weight = Math.sqrt(arrival.weight * departure.weight);
      return startS < endS ? [{ startS, endS, weight }] : [];
    }),
  );
}

function drawTime(hours: WeightedWindow[], random: Random) {
  const hour = weightedChoice(hours, (item) => (item.endS - item.startS) * item.weight, random);
  if (!hour) throw new Error('No operating hours for the requested flight movements');
  return random.uniform(hour.startS, hour.endS);
}

function overnightTimes(hours: WeightedWindow[], turnaroundS: number, random: Random) {
  const lastS = hours.at(-1)!.endS;
  const firstS = hours[0]!.startS;
  const departures = hours
    .map((hour) => ({ ...hour, endS: Math.min(hour.endS, firstS + 4 * hourS) }))
    .filter(({ startS, endS }) => startS < endS);
  const latestArrivalS = dayS + departures.at(-1)!.endS - turnaroundS;
  const arrivals = hours
    .map((hour) => ({
      ...hour,
      startS: Math.max(hour.startS, Math.min(lastS, latestArrivalS) - 4 * hourS),
      endS: Math.min(hour.endS, latestArrivalS),
    }))
    .filter(({ startS, endS }) => startS < endS);
  const arrivalS = drawTime(arrivals, random);
  const departureS = drawTime(
    departures
      .map((hour) => ({ ...hour, startS: Math.max(hour.startS, arrivalS + turnaroundS - dayS) }))
      .filter(({ startS, endS }) => startS < endS),
    random,
  );
  return { arrivalS, departureS: departureS + dayS };
}

type Flight = Omit<ScheduledFlight, 'id'>;
type Turn = Pick<Flight, 'typeId' | 'standKind' | 'standCode'> & {
  usableStandKinds: readonly StandKind[];
  weight: number;
  turnaroundS: number;
  canMaintain: boolean;
  canTow: boolean;
};

function eligibleTurns(input: FlightScheduleInput) {
  return input.typeMix.flatMap(({ typeId, weight, standKind }): Turn[] => {
    const type = aircraftTypes.find(({ id }) => id === typeId);
    const minutes = aircraftTurnaroundMinutes[typeId];
    if (!type || minutes === undefined) throw new Error(`Missing catalogue data for ${typeId}`);
    if (weight <= 0) return [];
    const turnaroundS = minutes * 60;
    const standCode = aircraftCode(type);
    if (standCode === null) {
      return [
        {
          typeId,
          weight,
          turnaroundS,
          standKind: 'helipad',
          standCode,
          usableStandKinds: [],
          canMaintain: false,
          canTow: false,
        },
      ];
    }
    const compatible = input.stands.filter(
      ({ count, code }) => count > 0 && codeAdmits(code, standCode),
    );
    const preferred: readonly StandKind[] = standKind
      ? [standKind]
      : type.class === 'private'
        ? ['general_aviation', 'remote', 'contact']
        : ['contact', 'remote'];
    const kind = preferred.find((candidate) => compatible.some(({ kind }) => kind === candidate));
    if (!kind) return [];
    return [
      {
        typeId,
        weight,
        turnaroundS,
        standKind: kind,
        standCode,
        usableStandKinds: preferred,
        canMaintain:
          kind !== 'maintenance' && compatible.some(({ kind }) => kind === 'maintenance'),
        canTow:
          compatible.reduce(
            (sum, stand) => sum + (stand.kind === 'maintenance' ? 0 : stand.count),
            0,
          ) > (kind === 'maintenance' ? 0 : 1),
      },
    ];
  });
}

function scheduleTurns(
  count: number,
  overnightShare: number,
  turns: Turn[],
  hours: WeightedWindow[],
  input: FlightScheduleInput,
  random: Random,
): Flight[] {
  // TASK-523: no aircraft of the mix fits (helipads but no helicopter, say): no such flights.
  if (!count || !turns.length) return [];
  if (!hours.length) throw new Error('No operating hours for the requested flight movements');
  const pairs = Math.floor(count / 2);
  const overnightPairs = Math.round(pairs * overnightShare);
  const regular = turns
    .map((turn) => ({ ...turn, arrivals: regularArrivals(hours, turn.turnaroundS) }))
    .filter(({ arrivals }) => arrivals.length > 0);
  const flights: Flight[] = [];
  const flags = ({ canMaintain, canTow }: Turn) => ({
    maintenance: canMaintain && random.next() < input.maintenanceRate,
    irregularTow: canTow && random.next() < input.irregularTowRate,
  });

  for (let i = 0; i < pairs - overnightPairs; i++) {
    const turn = weightedChoice(regular, ({ weight }) => weight, random);
    if (!turn) throw new Error('The operating hours cannot fit a scheduled turnaround');
    const { typeId, standKind, standCode, turnaroundS, arrivals } = turn;
    const arrivalS = drawTime(arrivals, random);
    flights.push({
      typeId,
      standKind,
      standCode,
      arrivalS,
      departureS: arrivalS + turnaroundS,
      overnight: false,
      ...flags(turn),
    });
  }
  for (let i = 0; i < overnightPairs + (count % 2); i++) {
    const turn = weightedChoice(turns, ({ weight }) => weight, random)!;
    const { typeId, standKind, standCode, turnaroundS } = turn;
    const { arrivalS, departureS } = overnightTimes(hours, turnaroundS, random);
    const flight = {
      typeId,
      standKind,
      standCode,
      arrivalS,
      departureS,
      overnight: true,
      ...flags(turn),
    };
    flights.push({ ...flight, arrivalS: arrivalS - dayS, departureS: departureS - dayS });
    if (i < overnightPairs) flights.push(flight);
  }
  return flights;
}

/** A single seeded day's flights, including the turns that cross either day boundary. */
export function generateFlightSchedule(
  input: FlightScheduleInput,
  seed: number,
): ScheduledFlight[] {
  const hours = openHours(input);
  const turns = eligibleTurns(input);
  const stands = input.stands
    .filter(({ code, kind }) =>
      turns.some(
        ({ standCode, usableStandKinds }) =>
          standCode !== null && codeAdmits(code, standCode) && usableStandKinds.includes(kind),
      ),
    )
    .reduce((sum, stand) => sum + stand.count, 0);
  const runwayCapacity =
    (input.runwayCount *
      movementsPerRunwayHour *
      hours.reduce((sum, { startS, endS }) => sum + endS - startS, 0)) /
    hourS;
  const runwayMovements =
    input.runwayCount && stands
      ? (input.dailyMovements ??
        2 *
          Math.floor(Math.min(stands * (input.turnsPerStand ?? turnsPerStand), runwayCapacity / 2)))
      : 0;
  const random = createRandom(seed);
  const flights = [
    ...scheduleTurns(
      runwayMovements,
      input.overnightShare,
      turns.filter(({ standCode }) => standCode !== null),
      hours,
      input,
      random,
    ),
    ...scheduleTurns(
      input.helipadCount ? (input.helicopterMovements ?? 0) : 0,
      0,
      turns.filter(({ standCode }) => standCode === null),
      hours,
      input,
      random.derive('helicopter'),
    ),
  ];
  const day = flights
    .sort((a, b) => a.arrivalS - b.arrivalS || a.departureS - b.departureS)
    .map((flight, index): ScheduledFlight => ({ id: `flight:${index + 1}`, ...flight }));
  if (input.curfew && input.curfewLate) lateIntoCurfew(day, input.curfew, input.curfewLate, seed);
  return day;
}

/** TASK-715: Frankfurt's curfew rule, stated approximately: a flight planned before 23:00 that
 * runs late may still land up to 24:00, and a late departure goes then only by exemption. The
 * late arrivals are overnight ones (their aircraft stay for the night), drawn from those planned
 * in the hour before the curfew, each landing at a time drawn in its first `untilS` (from 5
 * minutes in to 10 before the end) and at least 15 minutes after its planned time; the late
 * departures are drawn from the turns departing in that hour, each ready between the curfew's
 * start and half its window in. A random of its own: the other flights do not change. */
function lateIntoCurfew(
  day: ScheduledFlight[],
  curfew: TimeWindow,
  late: NonNullable<ScheduleProfile['curfewLate']>,
  seed: number,
) {
  const random = createRandom(seed).derive('curfew-late');
  const startS = curfew.startS;
  const before = (s: number) => s >= startS - hourS && s < startS;
  const draw = <T>(pool: T[], count: number) => {
    const picked: T[] = [];
    while (picked.length < count && pool.length)
      picked.push(pool.splice(Math.floor(random.next() * pool.length), 1)[0]!);
    return picked;
  };
  const arrivals = day.filter(
    (f) => f.overnight && f.standCode !== null && f.departureS >= dayS && before(f.arrivalS),
  );
  for (const flight of draw(arrivals, late.arrivals)) {
    const atS = random.uniform(startS + 5 * 60, startS + late.untilS - 10 * 60);
    flight.arrivalLateS = Math.round(Math.max(atS, flight.arrivalS + 15 * 60) - flight.arrivalS);
  }
  const departures = day.filter(
    (f) => !f.overnight && f.standCode !== null && !f.maintenance && before(f.departureS),
  );
  for (const flight of draw(departures, late.departures)) {
    const atS = random.uniform(startS, startS + late.untilS / 2);
    flight.departureLateS = Math.round(atS - flight.departureS);
  }
}
