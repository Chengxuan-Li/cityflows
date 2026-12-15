import { useMemo, useState } from 'react';
import type { Command, Depot, Line, Pattern, Service, VehicleType } from '../../schema';
import { busTimes, planOperations } from '../../transit/blocks';
import { CloseButton } from '../controls';
import { featureEnabled } from '../features';
import { GeneratedNotice } from '../panels/transit';
import { useAppStore, type Session } from '../store';
import { changedStops } from '../tools/transit-plan';
import { changeLine } from '../tools/transit';
import { NumberField } from './number-field';
import { TextField } from './place';
import { ServiceChart } from './service-chart';
import { modeNames } from './transit-words';

/** Batches keep one undo step; a single command needs none. */
const together = (label: string, commands: Command[]): Command =>
  commands.length === 1 ? commands[0]! : { kind: 'batch', label, commands };

const stopName = ({ project }: Session, id: string | undefined) =>
  project.city.transit!.stops[id ?? '']?.name || 'Unnamed stop';

function depotName({ project: { city } }: Session, { id, at }: Depot) {
  const name = 'placeId' in at ? city.places[at.placeId]?.name : city.roads[at.roadId]?.name;
  return name || `Depot ${id}`;
}

/** What a vehicle of the type holds and how it drives. All lines with the type have it. */
function VehicleTypeFields({ type, disabled }: { type: VehicleType; disabled: boolean }) {
  const { commit } = useAppStore.getState();
  const set = (change: Partial<VehicleType>) => {
    const next: Partial<VehicleType> = { ...type, ...change };
    delete next.id;
    delete next.provenance;
    void commit({
      kind: 'setVehicleType',
      vehicleTypeId: type.id,
      vehicleType: next as Omit<VehicleType, 'id' | 'provenance'>,
    });
  };
  const field = (
    label: string,
    key: 'lengthM' | 'seats' | 'places' | 'doors',
    min: number,
    max: number,
  ) => (
    <NumberField
      label={label}
      value={type[key]}
      min={min}
      max={max}
      step={1}
      onCommit={(value) => set({ [key]: value! })}
    />
  );
  return (
    <fieldset className="edit-fields parking-fields" disabled={disabled}>
      {field('Length (m)', 'lengthM', 5, 75)}
      {field('Seats', 'seats', 0, 500)}
      {field('Places', 'places', 1, 1000)}
      {field('Doors', 'doors', 1, 12)}
      <NumberField
        label="Top speed (km/h)"
        value={Math.round(type.maxSpeedMps * 3.6)}
        min={10}
        max={160}
        step={5}
        onCommit={(kph) => set({ maxSpeedMps: kph! / 3.6 })}
      />
    </fieldset>
  );
}

function DepotFields({ line, disabled }: { line: Line; disabled: boolean }) {
  const session = useAppStore((state) => state.session!);
  const { commit, setTool } = useAppStore.getState();
  const { depots } = session.project.city.transit!;
  const depot = line.depot === undefined ? undefined : depots[line.depot];
  return (
    <>
      <label className="edit-field wide-choice">
        Depot
        <select
          value={line.depot ?? ''}
          onChange={(event) =>
            void commit({
              kind: 'setLine',
              lineId: line.id,
              depot: event.currentTarget.value || null,
            })
          }
        >
          <option value="">None</option>
          {Object.values(depots).map((d) => (
            <option key={d.id} value={d.id}>
              {depotName(session, d)}
            </option>
          ))}
        </select>
      </label>
      {depot && (
        <NumberField
          label="Depot holds"
          value={depot.capacity}
          min={0}
          step={1}
          nullable
          onCommit={(capacity) =>
            void commit({ kind: 'setDepot', depotId: depot.id, depot: { at: depot.at, capacity } })
          }
        />
      )}
      <div className="controls">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setTool('transit');
            const { transitOptions } = useAppStore.getState();
            useAppStore.setState({
              transitOptions: { ...transitOptions, mode: 'depot', change: null, depotFor: line.id },
            });
          }}
        >
          Place a depot
        </button>
        {depot && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => void commit({ kind: 'deleteDepot', depotId: depot.id })}
          >
            Delete depot
          </button>
        )}
      </div>
    </>
  );
}

/** The stops of a direction; on rail they follow from the tracks. */
function Stops({ line, pattern, disabled }: { line: Line; pattern: Pattern; disabled: boolean }) {
  const session = useAppStore((state) => state.session!);
  const { commit, select, reportError } = useAppStore.getState();
  const bus = line.mode === 'bus';
  const editing = featureEnabled('editing');
  return (
    <>
      <ol className="line-stops" aria-label="Stops">
        {pattern.stops.map(({ stop }, i) => (
          <li key={`${stop}${i}`}>
            <button
              type="button"
              onClick={() => {
                const index = session.compiled.transit!.index.stop.get(stop);
                if (index !== undefined) select({ kind: 'busStop', stop: index });
              }}
            >
              {stopName(session, stop)}
            </button>
            {editing && bus && pattern.stops.length > 2 && (
              <CloseButton
                type="button"
                disabled={disabled}
                label={`Take out ${stopName(session, stop)}`}
                onClick={() => {
                  const ids = pattern.stops.map((call) => call.stop).toSpliced(i, 1);
                  const { city } = session.project;
                  const edit = changedStops(city, session.compiled, line.id, pattern.id, ids);
                  if (typeof edit === 'string') reportError(new Error(edit));
                  else void commit(edit);
                }}
              />
            )}
          </li>
        ))}
      </ol>
      {editing && bus && (
        <button type="button" disabled={disabled} onClick={() => changeLine(line.id, pattern.id)}>
          Change stops on the map
        </button>
      )}
    </>
  );
}

/** TASK-456: a line of the operations plan: what it is, its stops, its day and its vehicles. */
export function LineInspector({ index }: { index: number }) {
  const session = useAppStore((state) => state.session);
  const viewMode = useAppStore((state) => state.viewMode);
  const busy = useAppStore((state) => state.busy);
  const [shown, setShown] = useState(0);
  const [apart, setApart] = useState(false);
  const transit = session?.compiled.transit;
  const operations = useMemo(
    () => (transit ? planOperations(transit, busTimes(transit)) : null),
    [transit],
  );
  const compiled = transit?.lines[index];
  const plan = session?.project.city.transit;
  const line = compiled && plan?.lines[compiled.id];
  if (!session || !transit || !operations || !line) return null;
  const { commit } = useAppStore.getState();
  const disabled = viewMode === '3d' || busy;
  // TASK-527: a build without editing shows the line, its service and stops, without the edits.
  const editing = featureEnabled('editing');
  const bus = line.mode === 'bus';
  const direction = Math.min(shown, line.patterns.length - 1);
  const pattern = line.patterns[direction];
  const same = line.patterns.every(
    ({ service }) => JSON.stringify(service) === JSON.stringify(pattern?.service),
  );
  const all = same && !apart;
  const lengths = compiled.patterns.map((idx) =>
    transit.patterns[idx]!.legs.reduce((sum, leg) => sum + leg.lengthM, 0),
  );
  const vehicles = operations.blocks.filter((block) => block.line === index).length;
  const problems = session.diagnostics.filter(
    ({ severity, refs }) => severity === 'warning' && refs.includes(line.id),
  );
  const types = Object.values(plan.vehicleTypes).filter(({ mode }) => mode === line.mode);
  const type = plan.vehicleTypes[line.vehicleType];
  const setService = (patterns: Pattern[], service: Service) =>
    void commit(
      together(
        'Set service',
        patterns.map(({ id }) => ({
          kind: 'setService',
          lineId: line.id,
          patternId: id,
          service,
        })),
      ),
    );
  return (
    <section aria-label="Line inspector">
      <h2>Line {line.name}</h2>
      <p>{bus ? 'Bus line' : `${modeNames[line.mode]} line`}</p>
      <GeneratedNotice line={line} />
      {compiled.off.length > 0 && <p role="status">Off: no vehicle can serve it.</p>}
      {problems.length > 0 && (
        <ul aria-label="Problems">
          {[...new Set(problems.map(({ message }) => message))].map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
      <dl className="details">
        {bus && lengths.length > 0 && (
          <>
            <dt>Length</dt>
            <dd>{lengths.map((m) => (m / 1000).toFixed(2)).join(' / ')} km</dd>
          </>
        )}
        {bus && (
          <>
            <dt>Buses needed</dt>
            <dd>{vehicles}</dd>
          </>
        )}
      </dl>
      {editing && (
        <fieldset className="edit-fields line-fields" disabled={disabled}>
          <TextField
            label="Name"
            value={line.name}
            onCommit={(name) => void commit({ kind: 'setLine', lineId: line.id, name })}
          />
          <label className="edit-field">
            Colour
            <input
              key={line.color ?? ''}
              type="color"
              defaultValue={line.color ?? '#1f5fa8'}
              onBlur={(event) => {
                const color = event.currentTarget.value;
                if (color !== (line.color ?? '#1f5fa8'))
                  void commit({ kind: 'setLine', lineId: line.id, color });
              }}
            />
          </label>
          <label className="edit-field wide-choice">
            Vehicle type
            <select
              value={line.vehicleType}
              onChange={(event) =>
                void commit({
                  kind: 'setLine',
                  lineId: line.id,
                  vehicleType: event.currentTarget.value,
                })
              }
            >
              {types.map(({ id, lengthM, places }) => (
                <option key={id} value={id}>
                  {Math.round(lengthM)} m, {places} places
                </option>
              ))}
            </select>
          </label>
          {bus && <DepotFields line={line} disabled={disabled} />}
        </fieldset>
      )}
      {editing && type && (
        <details className="disclosure">
          <summary>Vehicle type</summary>
          <VehicleTypeFields type={type} disabled={disabled} />
          <p className="muted">Every line with this vehicle type changes with it.</p>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              const copy: Partial<VehicleType> = { ...type };
              delete copy.id;
              delete copy.provenance;
              const id = `vt:${session.project.city.nextId}`;
              void commit({
                kind: 'batch',
                label: 'New vehicle type',
                commands: [
                  {
                    kind: 'setVehicleType',
                    vehicleType: copy as Omit<VehicleType, 'id' | 'provenance'>,
                  },
                  { kind: 'setLine', lineId: line.id, vehicleType: id },
                ],
              });
            }}
          >
            Own type for this line
          </button>
        </details>
      )}
      {pattern && (
        <>
          <h3>Service</h3>
          {line.patterns.length > 1 && (
            <div className="edit-fields">
              <label className="edit-field wide-choice">
                Direction
                <select
                  value={direction}
                  onChange={(event) => setShown(Number(event.currentTarget.value))}
                >
                  {line.patterns.map(({ id, stops }, i) => (
                    <option key={id} value={i}>
                      To {stopName(session, stops.at(-1)?.stop)}
                    </option>
                  ))}
                </select>
              </label>
              {editing && (
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={all}
                    disabled={disabled}
                    onChange={(event) => {
                      setApart(!event.currentTarget.checked);
                      if (event.currentTarget.checked && !same)
                        setService(
                          line.patterns.filter((other) => other !== pattern),
                          pattern.service,
                        );
                    }}
                  />
                  Same service in every direction
                </label>
              )}
            </div>
          )}
          <ServiceChart
            service={pattern.service}
            disabled={disabled || !editing}
            onCommit={(service) => setService(all ? line.patterns : [pattern], service)}
          />
          <h3>Stops</h3>
          <Stops line={line} pattern={pattern} disabled={disabled} />
        </>
      )}
      {editing && (
        <>
          <div className="controls line-actions">
            <button
              type="button"
              disabled={disabled}
              onClick={() => void commit({ kind: 'deleteLine', lineId: line.id })}
            >
              Delete line
            </button>
          </div>
          {viewMode === '3d' && <p className="muted">Edit lines in 2D.</p>}
        </>
      )}
    </section>
  );
}
