import type { Command, TransitStopSpec } from '../../schema';
import { useAppStore } from '../store';
import { featureEnabled } from '../features';
import { selectLine } from '../tools/transit';
import { NumberField } from './number-field';
import { TextField } from './place';
import { stopHeading, unusedReasons } from './transit-words';

const buses = (n: number) => `${n} ${n === 1 ? 'bus' : 'buses'}`;
/** A lay-by for one bus. */
const LAYBY_M = 15;

/** TASK-456: name, bay, room and shelter of a stop. */
function StopFields({ stop }: { stop: TransitStopSpec }) {
  const { commit } = useAppStore.getState();
  const { bay, shelter } = stop;
  const set = (change: Omit<Extract<Command, { kind: 'setStop' }>, 'kind' | 'stopId'>) =>
    void commit({ kind: 'setStop', stopId: stop.id, ...change });
  return (
    <>
      <TextField label="Name" value={stop.name} onCommit={(name) => set({ name })} />
      {stop.at.kind === 'road' && (
        <>
          <label className="edit-field">
            Bay
            <select
              value={bay.kind}
              onChange={(event) => {
                const kind = event.currentTarget.value as typeof bay.kind;
                set({ bay: kind === 'layby' ? { kind, lengthM: LAYBY_M } : { kind } });
              }}
            >
              <option value="lane">In the lane</option>
              <option value="layby">Lay-by</option>
              <option value="bulge">Kerb built out</option>
            </select>
          </label>
          {bay.kind === 'layby' ? (
            <>
              <NumberField
                label="Bay length (m)"
                value={Math.round(bay.lengthM * 10) / 10}
                min={10}
                max={120}
                step={1}
                onCommit={(lengthM) => set({ bay: { ...bay, lengthM: lengthM! } })}
              />
              <NumberField
                label="Buses in the bay"
                value={bay.capacity ?? null}
                min={1}
                max={10}
                step={1}
                nullable
                placeholder="By length"
                onCommit={(capacity) =>
                  set({
                    bay: {
                      kind: 'layby',
                      lengthM: bay.lengthM,
                      ...(capacity === null ? {} : { capacity }),
                    },
                  })
                }
              />
            </>
          ) : (
            <NumberField
              label="Buses at once"
              value={stop.capacity ?? 1}
              min={1}
              max={10}
              step={1}
              onCommit={(capacity) => set({ capacity })}
            />
          )}
          <label className="edit-field">
            Shelter
            <select
              value={shelter === undefined ? '' : String(shelter)}
              onChange={({ currentTarget: { value } }) =>
                set({ shelter: value === '' ? null : value === 'true' })
              }
            >
              <option value="">Not mapped</option>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </select>
          </label>
        </>
      )}
    </>
  );
}

/** TASK-451: a bus stop of the operations plan. */
export function BusStopInspector({ index }: { index: number }) {
  const session = useAppStore((s) => s.session);
  const viewMode = useAppStore((s) => s.viewMode);
  const busy = useAppStore((s) => s.busy);
  const stop = session?.compiled.transit?.stops[index];
  const spec = stop && session?.project.city.transit?.stops[stop.id];
  if (!session || !stop || !spec) return null;
  const { compiled, project } = session;
  const { at, bay, shelter, provenance } = spec;
  const disabled = viewMode === '3d' || busy;
  const lane = compiled.lanes[stop.lane];
  const road = lane && project.city.roads[compiled.roads[lane.road]!.id];
  const lines = Object.values(project.city.transit!.lines).filter((line) =>
    line.patterns.some(({ stops }) => stops.some((call) => call.stop === stop.id)),
  );
  const { commit } = useAppStore.getState();
  return (
    <section aria-label="Bus stop inspector">
      <h2>{spec.name || 'Unnamed stop'}</h2>
      <p>Bus stop</p>
      {at.kind === 'unused' ? (
        <dl className="details">
          <dt>Not used</dt>
          <dd>{unusedReasons[at.reason]}</dd>
        </dl>
      ) : (
        <dl className="details">
          {stop.heading !== undefined && (
            <>
              <dt>Direction</dt>
              <dd>{stopHeading(stop)}</dd>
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
          <dd className="controls">
            {lines.length
              ? lines.map(({ id, name }) => (
                  <button
                    key={id}
                    type="button"
                    aria-label={`Line ${name}`}
                    onClick={() => selectLine(id)}
                  >
                    {name}
                  </button>
                ))
              : 'None'}
          </dd>
        </dl>
      )}
      {featureEnabled('editing') && (
        <>
          <details className="disclosure" key={stop.id}>
            <summary>Edit stop</summary>
            <fieldset className="edit-fields line-fields" disabled={disabled}>
              <StopFields stop={spec} />
            </fieldset>
            <p className="muted">
              {viewMode === '3d'
                ? 'Edit stops in 2D.'
                : 'The Stop mode of the Transit tool moves it: drag it along a kerb.'}
            </p>
          </details>
          <div className="controls line-actions">
            <button
              type="button"
              disabled={disabled}
              onClick={() => void commit({ kind: 'deleteStop', stopId: stop.id })}
            >
              Delete stop
            </button>
          </div>
        </>
      )}
    </section>
  );
}
