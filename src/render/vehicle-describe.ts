import type { CompiledCity } from '../network';
import type { RailGraph } from '../network/rail';
import type { TrainPose } from '../network/trains';
import { railTimetable } from '../network/trams';
import type { AircraftState } from '../sim/types';

/**
 * TASK-594: what the map knows of a moving vehicle, in a few words: its kind, its line and where
 * it goes, for the vehicle labels (`vehicle-labels.ts`) and anything else that names a vehicle.
 * A train's line is the operations plan's line name where the plan drives it, else its kind; its
 * destination is the last stop of its route inside the map in the direction it runs (the plan's
 * services are synthetic: they never claim a mapped route's terminus outside the extract). An
 * aircraft is named by its registration and phase: the bundled airports' flights have no codes.
 */
export type VehicleLabelKind = 'train' | 'sbahn' | 'metro' | 'tram' | 'aircraft';
export const vehicleLabelKinds: readonly VehicleLabelKind[] = [
  'train',
  'sbahn',
  'metro',
  'tram',
  'aircraft',
];

export interface VehicleDescription {
  kind: VehicleLabelKind;
  /** The line's name, or the registration of an aircraft; null where the vehicle has none. */
  line: string | null;
  /** Where it goes (a train) or what it does (an aircraft); null where nothing is known. */
  destination: string | null;
  text: string;
}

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

/** A label's text: the line (or the kind's word) and where it goes. */
export const describedText = (kind: VehicleLabelKind, line: string | null, to: string | null) => {
  const name = line ?? vehicleKindWords[kind];
  return to ? (kind === 'aircraft' ? `${name} · ${to}` : `${name} → ${to}`) : name;
};

/** A route runs as a metro where most of its length is on subway or light rail tracks. */
const metroTracks = new Set(['subway', 'light_rail']);

interface RouteWords {
  kind: VehicleLabelKind;
  line: string | null;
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
    const kind: VehicleLabelKind =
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
    return {
      kind,
      line: line?.name.trim() || null,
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
    text: describedText(words.kind, words.line, destination),
  };
}

/** An aircraft, by its registration and what it does. */
export function describeAircraft(pose: {
  registration: string;
  state: string;
}): VehicleDescription {
  const phase = aircraftStateLabels[pose.state as AircraftState] ?? null;
  const line = pose.registration.trim() || null;
  return {
    kind: 'aircraft',
    line,
    destination: phase,
    text: describedText('aircraft', line, phase),
  };
}

/** The kinds of train label a city's timetable has. */
export function trainLabelKinds(
  rail: RailGraph | undefined,
  transit?: CompiledCity['transit'],
): Set<VehicleLabelKind> {
  return new Set(rail ? routeWords(rail, transit).map((w) => w.kind) : []);
}
