import type { AirsideGraph, CompiledCity } from '../network';
import type { RailGraph } from '../network/rail';
import type { TrainPose } from '../network/trains';
import { plannedTrains, railTimetable } from '../network/trams';
import type { City } from '../schema';
import { aircraftTypes } from '../schema/aircraft';
import type { AircraftState, VehicleDetail } from '../sim/types';
import { bareRegistration, flightIdentity } from '../demand/flight-identity';
import type { FollowTarget } from './follow';
import { lineBadge, type LineBadge } from './line-badges';

/**
 * TASK-711: what the map knows of a moving vehicle, in a few words, for the vehicle labels
 * (`vehicle-labels.ts`) and anything else that names a vehicle.
 *
 * A train is named by its line's badge (`line-badges.ts`: [S8], [T17], in the line's colour) and
 * the last stop of its route inside the map in the direction it runs (the plan's services are
 * synthetic: they never claim a mapped route's terminus outside the extract).
 *
 * An aircraft is named by its flight's callsign and its registration, and what it does: its phase,
 * the runway or stand where the sim knows it, and the airport it comes from or goes to. The flight
 * day is synthetic, so its airline, flight numbers and other airports are generated
 * (`demand/flight-identity.ts`).
 *
 * The follow panel (TASK-710, `ui/follow-panel.tsx`) says the same words of the vehicle it follows
 * (`describeFollowed`), and names a road vehicle, which has no label, as its inspector does.
 */
export type VehicleLabelKind = 'train' | 'sbahn' | 'metro' | 'tram' | 'aircraft';
export const vehicleLabelKinds: readonly VehicleLabelKind[] = [
  'train',
  'sbahn',
  'metro',
  'tram',
  'aircraft',
];

/** What a label shows. */
export interface VehicleLabelContent {
  /** A transit line's badge, before the text. */
  badge?: LineBadge | null;
  /** The first line: a train's destination, an aircraft's callsign (or registration). */
  text: string;
  /** After the text, quieter: an aircraft's registration under its callsign. */
  aside?: string | null;
  /** A second line: what an aircraft does, and from or to where. */
  detail?: string | null;
}

export interface VehicleDescription extends VehicleLabelContent {
  kind: VehicleLabelKind;
  /** The line's name, or an aircraft's callsign (else its registration); null where none. */
  line: string | null;
  /** Where it goes (a train), or the airport at the other end of a flight; null where unknown. */
  destination: string | null;
  badge: LineBadge | null;
}

/** The most characters a label's line holds (a badge's included). */
export const labelLineChars = 30;

/** A label's words on one line, as the tests and scripts read it: "[S8] Wiesbaden Hbf",
 * "DLH401 D-AIMA / On final RWY 25R · from JFK". */
export const plainLabel = (c: VehicleLabelContent) =>
  [[c.badge ? `[${c.badge.text}]` : null, c.text, c.aside].filter(Boolean).join(' '), c.detail]
    .filter(Boolean)
    .join(' / ');

export const vehicleKindWords: Record<VehicleLabelKind, string> = {
  train: 'Train',
  sbahn: 'S-Bahn',
  metro: 'Metro',
  tram: 'Tram',
  aircraft: 'Aircraft',
};

export const aircraftStateLabels: Record<AircraftState, string> = {
  approach: 'On approach',
  flare: 'Landing',
  'landing-roll': 'Landing roll',
  'go-around': 'Going around',
  taxi: 'Taxiing',
  holding: 'Holding',
  'line-up': 'Lining up',
  'takeoff-roll': 'Take-off roll',
  rotation: 'Rotating',
  climb: 'Climbing out',
  parked: 'Parked',
  'ready-for-pushback': 'Ready for pushback',
  pushback: 'Pushback',
  tow: 'Under tow',
  'hover-taxi': 'Hover-taxiing',
  'vertical-climb': 'Lifting off',
  'helicopter-climb': 'Climbing out',
  'helicopter-approach': 'On approach',
  'vertical-descent': 'Landing',
};

/** A train's label: its line's badge (or none) and where it goes. */
export function describedTrain(
  kind: Exclude<VehicleLabelKind, 'aircraft'>,
  line: string | null,
  to: string | null,
  badge: Parameters<typeof lineBadge>[2] = {},
): VehicleDescription {
  const shownBadge = lineBadge(kind, line, badge);
  return {
    kind,
    line,
    destination: to,
    badge: shownBadge,
    text: to ?? vehicleKindWords[kind],
    aside: null,
    detail: null,
  };
}

/** A route runs as a metro where most of its length is on subway or light rail tracks. */
const metroTracks = new Set(['subway', 'light_rail']);

interface RouteWords {
  kind: Exclude<VehicleLabelKind, 'aircraft'>;
  line: string | null;
  /** The line's colour in the plan, where it has one. */
  colour: string | null;
  badge: LineBadge;
  /** The destination out and, for a route that turns at buffers, back. */
  out: string | null;
  back: string | null;
}

const described = new WeakMap<RailGraph, RouteWords[]>();

/** The words of each route of the city's timetable (`railTimetable` order). */
export function routeWords(
  rail: RailGraph,
  transit?: Pick<NonNullable<CompiledCity['transit']>, 'lines' | 'patterns' | 'index'>,
): RouteWords[] {
  let words = described.get(rail);
  if (words) return words;
  const { routes } = railTimetable(rail);
  // TASK-454: with the plan's rail lines the timetable has one route per line, the trains' lines
  // first and the trams' after them, each in the plan's order.
  const lines = rail.lines
    ? [
        ...rail.lines.filter((l) => l.kind !== 'tram'),
        ...rail.lines.filter((l) => l.kind === 'tram'),
      ]
    : [];
  const named = lines.length === routes.length && transit;
  words = routes.map((route, i) => {
    let metro = 0;
    for (const s of route.sections)
      if (metroTracks.has(rail.tracks[s.track]!.kind)) metro += s.endM - s.startM;
    const kind: RouteWords['kind'] =
      route.kind === 'tram'
        ? 'tram'
        : metro > route.lengthM / 2
          ? 'metro'
          : route.kind === 'sbahn'
            ? 'sbahn'
            : 'train';
    const pattern = named ? transit.index.pattern.get(lines[i]!.pattern) : undefined;
    const line = pattern === undefined ? null : transit!.lines[transit!.patterns[pattern]!.line]!;
    // Stops are in the order of arrival; a route to buffers calls on its way out up to the
    // turn and on its way back after it.
    const turn = route.turnaroundS;
    const outward =
      turn === undefined ? route.stops : route.stops.filter((s) => s.arrivalS <= turn);
    const name = line?.name.trim() || null;
    return {
      kind,
      line: name,
      colour: line?.color ?? null,
      badge: lineBadge(kind, name, { colour: line?.color }),
      out: outward.at(-1)?.name ?? null,
      back: turn === undefined ? null : (route.stops.at(-1)?.name ?? null),
    };
  });
  described.set(rail, words);
  return words;
}

/** Whether a train runs back from its route's turn: its cars face against the route then. */
export function trainReturning(pose: Pick<TrainPose, 'cars'>) {
  const lead = pose.cars[0];
  if (!lead) return false;
  return (
    (lead.front.x - lead.rear.x) * Math.cos(lead.heading) +
      (lead.front.y - lead.rear.y) * Math.sin(lead.heading) <
    0
  );
}

/** A train of the timetable, in words. */
export function describeTrain(
  rail: RailGraph,
  transit: CompiledCity['transit'],
  pose: Pick<TrainPose, 'route' | 'cars'>,
): VehicleDescription {
  const words = routeWords(rail, transit)[pose.route]!;
  const destination = words.back !== null && trainReturning(pose) ? words.back : words.out;
  return {
    kind: words.kind,
    line: words.line,
    destination,
    badge: words.badge,
    text: destination ?? vehicleKindWords[words.kind],
    aside: null,
    detail: null,
  };
}

/** What an aircraft is doing, in a few words, with the runway or stand where they are known
 * ("On final RWY 25R", "Taxiing to RWY 18", "Taxiing to stand B23"); `room` characters at most:
 * where it would not fit, a shorter word keeps the runway ("Rollout RWY 25C"), and the stand, then
 * the runway, is left out. */
export function aircraftStatus(
  pose: {
    state: string;
    movement?: 'arrival' | 'departure';
    runwayEnd?: string | null;
    stand?: string | null;
  },
  room = labelLineChars,
): string {
  const state = pose.state as AircraftState;
  const rwy = pose.runwayEnd ? `RWY ${pose.runwayEnd}` : null;
  const arriving = pose.movement === 'arrival';
  const departing = pose.movement === 'departure';
  const options: (string | null)[] = (() => {
    switch (state) {
      case 'approach':
        return [rwy && `On final ${rwy}`, 'On approach'];
      case 'flare':
        return [rwy && `Landing ${rwy}`, 'Landing'];
      case 'landing-roll':
        return [rwy && `Landing roll ${rwy}`, rwy && `Rollout ${rwy}`, 'Landing roll'];
      case 'go-around':
        return [rwy && `Going around ${rwy}`, rwy && `Go-around ${rwy}`, 'Going around'];
      case 'taxi':
        if (arriving)
          return [pose.stand ? `Taxiing to stand ${pose.stand}` : null, 'Taxiing to stand'];
        if (departing) return [rwy && `Taxiing to ${rwy}`, 'Taxiing out'];
        return ['Taxiing'];
      case 'holding':
        return [
          departing && rwy ? `Holding short ${rwy}` : null,
          departing && rwy ? `Holding ${rwy}` : null,
          'Holding',
        ];
      case 'line-up':
        return [rwy && `Lining up ${rwy}`, 'Lining up'];
      case 'takeoff-roll':
        return [rwy && `Take-off roll ${rwy}`, rwy && `Take-off ${rwy}`, 'Take-off roll'];
      case 'rotation':
        return [rwy && `Taking off ${rwy}`, 'Taking off'];
      case 'parked':
        return [pose.stand ? `At stand ${pose.stand}` : null, 'Parked'];
      default:
        return [aircraftStateLabels[state] ?? pose.state];
    }
  })();
  const fits = options.filter((o): o is string => !!o);
  return fits.find((o) => o.length <= room) ?? fits.at(-1)!;
}

/** An airport's words: its ICAO code and its stands' names (`AirsideGraph`). */
export interface AirportWords {
  icao?: string | null;
  /** A stand's name ("B23") from its id. */
  standRef?: (id: string) => string | undefined;
}

const airportsWords = new WeakMap<AirsideGraph, AirportWords>();

/** The words of a compiled airside: its ICAO code and its stands' names. */
export function airportWords(airside: AirsideGraph | undefined): AirportWords {
  if (!airside) return {};
  let words = airportsWords.get(airside);
  if (!words) {
    const refs = new Map(airside.stands.map((s) => [s.id, s.ref]));
    words = { icao: airside.icao ?? null, standRef: (id) => refs.get(id) };
    airportsWords.set(airside, words);
  }
  return words;
}

const identities = new Map<string, ReturnType<typeof flightIdentity>>();

/** An aircraft, by its flight's callsign and registration, and what it does and from or to
 * where. A registration of bare letters (a replay made before TASK-711) is given its airline's
 * series. TASK-719: a private flight's callsign is its registration without the hyphen; an
 * aircraft on no flight (a tow) shows its registration alone and says so ("· no flight"). */
export function describeAircraft(
  pose: {
    id?: number;
    registration: string;
    typeId?: string;
    state: string;
    movement?: 'arrival' | 'departure';
    runwayEnd?: string | null;
    stand?: string | null;
  },
  airport: AirportWords = {},
): VehicleDescription {
  const raw = pose.registration.trim();
  let identity: ReturnType<typeof flightIdentity> | null = null;
  if (pose.id !== undefined && pose.typeId) {
    const key = `${airport.icao ?? ''}|${pose.id}|${pose.typeId}|${raw}`;
    identity = identities.get(key) ?? null;
    if (!identity) {
      if (identities.size > 4096) identities.clear();
      identity = flightIdentity({
        icao: airport.icao,
        id: pose.id,
        typeId: pose.typeId,
        letters: bareRegistration(raw) ? raw : '',
      });
      identities.set(key, identity);
    }
  }
  const registration = identity && bareRegistration(raw) ? identity.registration : raw;
  const leg =
    identity && pose.movement
      ? pose.movement === 'arrival'
        ? identity.arrival
        : identity.departure
      : null;
  const callsign = leg ? (leg.callsign ?? (registration.replaceAll('-', '') || null)) : null;
  const other = leg?.airport ?? null;
  const towards = !pose.movement
    ? ' · no flight'
    : other
      ? ` · ${pose.movement === 'arrival' ? 'from' : 'to'} ${other}`
      : '';
  const stand = pose.stand ? (airport.standRef?.(pose.stand) ?? null) : null;
  const status = aircraftStatus({ ...pose, stand }, labelLineChars - towards.length);
  return {
    kind: 'aircraft',
    line: callsign ?? (registration || null),
    destination: other,
    badge: null,
    text: callsign ?? registration,
    // A US registration, without a hyphen, is its private flight's callsign as it is.
    aside: callsign && callsign !== registration ? registration : null,
    detail: status + towards,
  };
}

/** The kinds of train label a city's timetable has. */
export function trainLabelKinds(
  rail: RailGraph | undefined,
  transit?: CompiledCity['transit'],
): Set<VehicleLabelKind> {
  return new Set(rail ? routeWords(rail, transit).map((w) => w.kind) : []);
}

/** TASK-711 (TASK-710): a vehicle as the follow panel names it: a train's or an aircraft's label
 * words, or a road vehicle's ("Bus 52" next stop, "Car 12" to its destination). */
export interface VehicleWords extends VehicleLabelContent {
  /** The vehicle in a few words, for a note ("S8 to Wiesbaden Hbf left the city", "DLH401 left
   * the area", "Car 12 arrived"). */
  name: string;
  /** More, where there is room: an aircraft's type ("Airbus A320"). */
  more?: string | null;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A train's or an aircraft's label words as the follow panel's: its name is the badge's text (or
 * the kind, for a line without a name) and the destination, or the aircraft's first line. */
export function wordsOf(words: VehicleDescription, more: string | null = null): VehicleWords {
  const { badge, text, aside, detail } = words;
  if (words.kind === 'aircraft') return { badge, text, aside, detail, name: text, more };
  const what = words.line && badge ? badge.text : vehicleKindWords[words.kind];
  const name = words.destination ? `${what} to ${words.destination}` : what;
  return { badge, text, aside, detail, name, more };
}

/** A road vehicle: a bus by its line and next stop, else its class and id and where it goes.
 * `detail`: its inspection (null before it comes, or another vehicle's). */
export function describeRoadVehicle(
  id: number,
  detail: VehicleDetail | null,
  places: City['places'],
): VehicleWords {
  const words = (text: string, more: string | null): VehicleWords => ({
    text,
    detail: more,
    name: text,
  });
  if (!detail || detail.id !== id) return words(`Vehicle ${id}`, null);
  if (detail.bus)
    return words(
      `Bus ${detail.bus.lineName}`,
      detail.bus.nextStop ? `next stop ${detail.bus.nextStop}` : 'out of service',
    );
  const to = places[detail.destinationPlace]?.name;
  return words(`${capital(detail.vehicleClass)} ${id}`, to ? `to ${to}` : null);
}

/** What `describeFollowed` reads of a run's snapshot (`VehicleSnapshot`). */
export interface FollowedSnapshot {
  timeS: number;
  rail?: { trains: TrainPose[] };
  aircraft?: readonly (Parameters<typeof describeAircraft>[0] & { id: number; typeId: string })[];
}

/** The vehicle the camera follows in the city view, in the words its label has: a train from the
 * run's snapshot (or the timetable at its time), an aircraft from the snapshot's poses. Without
 * the snapshot (or once it no longer has the vehicle): what the route or the target says. */
export function describeFollowed(
  target: FollowTarget,
  compiled: Pick<CompiledCity, 'rail' | 'transit' | 'airside'>,
  city: Pick<City, 'places'>,
  known: { detail?: VehicleDetail | null; snapshot?: FollowedSnapshot | null } = {},
): VehicleWords {
  const { snapshot } = known;
  if (target.kind === 'aircraft') {
    const pose = snapshot?.aircraft?.find((a) => a.id === target.id);
    if (!pose) return { text: 'Aircraft', name: 'Aircraft' };
    const type = aircraftTypes.find((t) => t.id === pose.typeId)?.name ?? null;
    return wordsOf(describeAircraft(pose, airportWords(compiled.airside)), type);
  }
  if (target.kind === 'train') {
    const rail = compiled.rail;
    const words = rail ? routeWords(rail, compiled.transit)[target.route] : undefined;
    if (!rail || !words) return { text: 'Train', name: 'Train' };
    const trains = snapshot
      ? (snapshot.rail?.trains ?? plannedTrains(rail, snapshot.timeS).poses())
      : [];
    const pose = trains.find((t) => t.id === target.id && t.route === target.route);
    if (pose) return wordsOf(describeTrain(rail, compiled.transit, pose));
    return wordsOf({
      kind: words.kind,
      line: words.line,
      destination: words.out,
      badge: words.badge,
      text: words.out ?? vehicleKindWords[words.kind],
    });
  }
  return describeRoadVehicle(target.id, known.detail ?? null, city.places);
}

/** The speed as the inspectors give it: knots for an aircraft, else km/h. */
export const speedWords = (target: FollowTarget, speedMps: number) =>
  target.kind === 'aircraft'
    ? `${Math.round(speedMps * 1.944)} kt`
    : `${Math.round(speedMps * 3.6)} km/h`;

/** Why a follow ended by itself: the vehicle is no longer in the run. `name`: `VehicleWords.name`;
 * `state`: a road vehicle's last state, where known. */
export function followEndWords(name: string, target: FollowTarget, state?: string | null) {
  if (target.kind === 'aircraft') return `${name} left the area`;
  if (target.kind === 'train') return `${name} left the city`;
  if (state === 'completed') return `${name} arrived`;
  if (state === 'in_lot') return `${name} parked`;
  return `${name} left the map`;
}
