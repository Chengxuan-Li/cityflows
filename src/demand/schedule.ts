import { createRandom } from '../geo/random';
import type { CompiledCity } from '../network';
import type { City, Person, Scenario, TripRequest } from '../schema';
import { agendaChoosers, buildAgenda } from './agenda';
import { eventTrips } from './events';
import { servedTrips } from './served';
import { assignCars } from './households';
import { stationRiders } from './stations';
import { throughTrips } from './through';
import { tripVehicle } from './vehicle';

/** Rebuild each person's daily agenda from their persistent assignments. Pass `compiled`, the
 * city already compiled, to spare compiling it again for gateway service (TASK-155). */
export function scheduleTrips(
  city: City,
  persons: Person[],
  scenario: Scenario,
  compiled?: CompiledCity,
): TripRequest[] {
  const random = createRandom(scenario.seed).derive('schedule');
  const served = servedTrips(city, compiled);
  const trips: TripRequest[] = [];
  const choosers = agendaChoosers(city);

  for (const person of persons) {
    const agenda = buildAgenda(city, person, scenario, random.derive(person.id), choosers);
    // TASK-155: a person whose next leg no car can serve stays at the activity before it for the
    // day. TASK-283: a leg from home is judged by the person's own car there.
    const stop = agenda.findIndex(
      (to, i) =>
        i > 0 && !served(agenda[i - 1]!.placeId, to.placeId, agenda[i - 1]!.kind === 'home'),
    );
    if (stop !== -1) {
      agenda.length = stop;
      const last = agenda.at(-1)!;
      last.durationS = Math.max(0, 86400 - last.startS);
    }
    person.agenda = agenda;
  }
  // TASK-129: a person drives a household car only when one is free for their whole day away.
  // TASK-113's mode choice then walks some of the drivers' tours when the engine loads
  // (src/sim/persons.ts); through, event and rider trips stay outside it.
  const drivers = assignCars(persons);

  for (const person of persons) {
    const { id } = person;
    const carId = drivers.get(id);
    const mode = carId ? 'car' : 'walk';
    for (let i = 1; i < person.agenda.length; i++) {
      const from = person.agenda[i - 1]!;
      const to = person.agenda[i]!;
      trips.push({
        id: `${id}:trip:${i}`,
        personId: id,
        originPlaceId: from.placeId,
        destinationPlaceId: to.placeId,
        departS: to.startS,
        mode,
        legs: [{ mode, fromPlaceId: from.placeId, toPlaceId: to.placeId }],
        ...(carId ? { carId } : {}),
        ...tripVehicle(`${id}:trip:${i}`, scenario.demand, 'local', mode),
      });
    }
  }

  trips.push(...throughTrips(city, scenario, served), ...eventTrips(city, scenario, served));
  trips.push(...stationRiders(city, scenario).trips);
  return trips.sort((a, b) => a.departS - b.departS || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
