import { createRandom } from '../geo/random';
import type { City, Scenario, TripRequest } from '../schema';
import type { Served } from './served';
import { weightedChoice } from './selection';
import { tripVehicle } from './vehicle';

export function eventTrips(city: City, scenario: Scenario, served: Served): TripRequest[] {
  const places = Object.values(city.places).sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const root = createRandom(scenario.seed).derive('events');
  const trips: TripRequest[] = [];
  // TASK-523: the lists are made for a place with events only (a region's 89,525 places listed
  // all the others each).
  const allGateways = places.filter((p) => p.kind === 'gateway');
  const allResidential = places.filter((p) => p.kind === 'residential');
  for (const place of places) {
    if (!place.events.length) continue;
    const gateways = allGateways.filter((p) => p.id !== place.id);
    const residential = allResidential.filter((p) => p.id !== place.id);
    for (const event of place.events) {
      for (let i = 0; i < Math.max(event.arrivals, event.departures); i++) {
        const personId = `visitor:${place.id}:${event.id}:${i}`;
        const random = root.derive(personId);
        // TASK-155: only gateways that can serve this visitor's trips; none falls back to homes.
        const serving = gateways.filter(
          (p) =>
            (i >= event.arrivals || served(p.id, place.id)) &&
            (i >= event.departures || served(place.id, p.id)),
        );
        const endpoint = weightedChoice(
          serving.length ? serving : residential,
          (p) => p.population + p.jobs,
          random,
        );
        if (!endpoint)
          throw new Error(
            `Event ${event.id} at ${place.id} needs a populated residential place or gateway`,
          );
        let arrival = random.uniform(event.startS, event.startS + event.durationS);
        let departure = random.uniform(event.startS, event.startS + event.durationS);
        if (i < event.arrivals && i < event.departures && arrival > departure)
          [arrival, departure] = [departure, arrival];
        function emit(direction: 'in' | 'out', departS: number) {
          const from = direction === 'in' ? endpoint!.id : place.id;
          const to = direction === 'in' ? place.id : endpoint!.id;
          trips.push({
            id: `${personId}:${direction}`,
            personId,
            originPlaceId: from,
            destinationPlaceId: to,
            departS,
            mode: 'car',
            legs: [{ mode: 'car', fromPlaceId: from, toPlaceId: to }],
            ...tripVehicle(`${personId}:${direction}`, scenario.demand, 'local'),
          });
        }
        if (i < event.arrivals) emit('in', arrival);
        if (i < event.departures) emit('out', departure);
      }
    }
  }
  return trips;
}
