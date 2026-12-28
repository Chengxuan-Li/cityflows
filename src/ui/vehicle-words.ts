// TASK-710: a moving vehicle in words: what it is, its line and where it goes, where known. The
// follow panel reads it; TASK-711's vehicle labels may share it.
import type { CompiledCity } from '../network';
import { railTimetable } from '../network/trams';
import type { FollowTarget } from '../render/follow';
import type { City } from '../schema';
import { aircraftTypes } from '../schema/aircraft';
import type { VehicleDetail } from '../sim/types';
import { trainKind } from './inspector/train-words';

export interface VehicleWords {
  /** What it is, with its line or registration: "Bus 52", "Car 12", "S-Bahn", "Aircraft D-AIZB". */
  name: string;
  /** Where it goes, or its type for an aircraft: "to Ostbahnhof", "next stop Marienplatz". */
  detail: string | null;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** `detail`: the road vehicle's inspection (null before it comes); `aircraft`: the aircraft's
 * registration and type from a snapshot (null before it comes). */
export function vehicleWords(
  target: FollowTarget,
  compiled: CompiledCity,
  city: City,
  detail: VehicleDetail | null,
  aircraft: { registration: string; typeId: string } | null,
): VehicleWords {
  if (target.kind === 'aircraft') {
    const type = aircraftTypes.find((t) => t.id === aircraft?.typeId);
    return {
      name: aircraft ? `Aircraft ${aircraft.registration}` : 'Aircraft',
      detail: type?.name ?? null,
    };
  }
  if (target.kind === 'train') {
    const route = compiled.rail ? railTimetable(compiled.rail).routes[target.route] : undefined;
    if (!route) return { name: 'Train', detail: null };
    const to = route.destination ?? route.stops.at(-1)?.name;
    return { name: trainKind(route.kind), detail: to ? `to ${to}` : null };
  }
  if (!detail || detail.id !== target.id) return { name: `Vehicle ${target.id}`, detail: null };
  if (detail.bus)
    return {
      name: `Bus ${detail.bus.lineName}`,
      detail: detail.bus.nextStop ? `next stop ${detail.bus.nextStop}` : 'out of service',
    };
  const to = city.places[detail.destinationPlace]?.name;
  return { name: `${capital(detail.vehicleClass)} ${target.id}`, detail: to ? `to ${to}` : null };
}

/** The speed as the inspectors give it: knots for an aircraft, else km/h. */
export const speedWords = (target: FollowTarget, speedMps: number) =>
  target.kind === 'aircraft'
    ? `${Math.round(speedMps * 1.944)} kt`
    : `${Math.round(speedMps * 3.6)} km/h`;

/** Why a follow ended by itself: the vehicle is no longer in the run. `state`: a road vehicle's
 * last state, where known. */
export function followEndWords(name: string, target: FollowTarget, state?: string | null) {
  if (target.kind === 'aircraft') return `${name} left the area`;
  if (target.kind === 'train') return `${name} left the city`;
  if (state === 'completed') return `${name} arrived`;
  if (state === 'in_lot') return `${name} parked`;
  return `${name} left the map`;
}
