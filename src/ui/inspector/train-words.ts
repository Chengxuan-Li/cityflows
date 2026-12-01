import type { CompiledCity } from '../../network';
import type { TrainHeld, TrainRoute, TrainStatus } from '../../network/trains';
import { railTimetable } from '../../network/trams';
import { useAppStore } from '../store';

export const clock = (timeS: number) => {
  const s = Math.round(timeS);
  return [s / 3600, (s / 60) % 60, s % 60]
    .map((v) => String(Math.floor(v)).padStart(2, '0'))
    .join(':');
};
export const duration = (s: number) =>
  s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s) % 60} s`;

export const trainKind = (kind: TrainRoute['kind']) =>
  kind === 'tram' ? 'Tram' : kind === 'sbahn' ? 'S-Bahn' : 'Main-line train';

/** A train by its kind and the stop or map edge it goes to, and its run. */
export function trainName(compiled: CompiledCity, { id, route }: TrainStatus) {
  const rail = compiled.rail!,
    service = railTimetable(rail).routes[route]!;
  const to = service.destination ?? service.stops.at(-1)?.name ?? rail.nodes[service.to]!.id;
  return `${trainKind(service.kind)} to ${to} (${id})`;
}

/** What a train waits for, in words: the road or track by name where it has one. */
export function trainHeldText(compiled: CompiledCity, held: TrainHeld) {
  const rail = compiled.rail!;
  const tracks = [
    ...new Set(held.at.map((id) => rail.tracks.find((t) => t.id === id)?.name ?? id)),
  ].join(', ');
  if (held.cause === 'stop') return 'At its stop';
  if (held.cause === 'crossing') {
    const facility = rail.facilities?.find((f) => f.nodes.join() === held.at.join());
    const roads = facility?.stops?.map((s) => compiled.roads[compiled.lanes[s.lane]!.road]!.id);
    const { project } = useAppStore.getState().session!;
    const name = roads?.map((id) => project.city.roads[id]?.name).find(Boolean);
    return `Road vehicles on the level crossing (${name ?? held.at.join(', ')})`;
  }
  if (held.cause === 'closed') return `Closed track (${tracks})`;
  if (held.cause === 'queue' || held.cause === 'yield') return `Another train entering (${tracks})`;
  return `Another train (${tracks})`;
}
