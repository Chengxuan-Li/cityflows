import type { UnusedStopReason } from '../../schema';
import { useAppStore } from '../store';

const reasons: Record<UnusedStopReason, string> = {
  unnamed: 'It has no name in the map data.',
  outside: 'It lies outside the city.',
  no_road: 'No road within reach.',
  no_bus_access: 'Buses may not use the roads within reach.',
  wrong_side: 'It stands on the wrong side of the roads within reach.',
  no_room: 'The road leaves a bus no room to stand.',
  cut_off: 'No bus can come from or go on to its road.',
  junction_group: 'A standing bus would block a junction.',
};
const compass = [
  'Eastbound',
  'Southeastbound',
  'Southbound',
  'Southwestbound',
  'Westbound',
  'Northwestbound',
  'Northbound',
  'Northeastbound',
];
const buses = (n: number) => `${n} ${n === 1 ? 'bus' : 'buses'}`;

/** TASK-451: a bus stop of the operations plan. Its lines come with TASK-453. */
export function BusStopInspector({ index }: { index: number }) {
  const session = useAppStore((s) => s.session);
  const stop = session?.compiled.transit?.stops[index];
  if (!session || !stop) return null;
  const { compiled, project } = session;
  const spec = project.city.transit!.stops[stop.id]!;
  const { at, bay, shelter, provenance } = spec;
  const lane = compiled.lanes[stop.lane];
  const road = lane && project.city.roads[compiled.roads[lane.road]!.id];
  const lines = compiled.transit!.lines.filter((line) =>
    line.patterns.some((p) =>
      compiled.transit!.patterns[p]!.stops.some((call) => call.stop === index),
    ),
  );
  return (
    <section aria-label="Bus stop inspector">
      <h2>{spec.name || 'Unnamed stop'}</h2>
      <p>Bus stop</p>
      {at.kind === 'unused' ? (
        <dl className="details">
          <dt>Not used</dt>
          <dd>{reasons[at.reason]}</dd>
        </dl>
      ) : (
        <dl className="details">
          {stop.heading !== undefined && (
            <>
              <dt>Direction</dt>
              <dd>{compass[(Math.round(stop.heading / (Math.PI / 4)) + 8) % 8]}</dd>
            </>
          )}
          {road?.name && (
            <>
              <dt>Street</dt>
              <dd>{road.name}</dd>
            </>
          )}
          <dt>Bay</dt>
          <dd>
            {bay.kind === 'layby'
              ? `Lay-by, ${Math.round(bay.lengthM)} m${provenance?.inferred?.includes('bayLength') ? ' (assumed)' : ''}`
              : bay.kind === 'bulge'
                ? 'Kerb built out, in the lane'
                : 'None, in the lane'}
          </dd>
          <dt>Room for</dt>
          <dd>{buses(stop.bayCapacity || stop.capacity)}</dd>
          <dt>Shelter</dt>
          <dd>{shelter === undefined ? 'Not mapped' : shelter ? 'Yes' : 'No'}</dd>
          <dt>Lines</dt>
          <dd>{lines.map((line) => line.name).join(', ') || 'None'}</dd>
        </dl>
      )}
    </section>
  );
}
