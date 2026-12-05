import { useEffect, useState } from 'react';
import { SegmentedControl } from '../controls';
import { stopHeading } from '../inspector/transit-words';
import { useAppStore } from '../store';
import { cancelTransit, clickStop, finishLine, type TransitOptions } from './transit';
import { usableStops } from './transit-plan';

const help: Record<TransitOptions['mode'], string> = {
  line: 'Click the stops in order · Enter or double-click finishes · Backspace takes the last one back · Esc cancels',
  stop: 'Click beside a kerb to add a stop · Drag a stop to move it · Crosses are stops no bus can use',
  depot: 'Click a place, or a road, to put a depot there',
};
const changeHelp =
  'Click a stop to add it to the line, or one of the line to take it out · Enter finishes · Esc cancels';

/** The stops of the line that is drawn, and a list to add them by keyboard. */
function Draft() {
  const compiled = useAppStore((state) => state.session!.compiled);
  const city = useAppStore((state) => state.session!.project.city);
  const draft = useAppStore((state) => state.transitDraft);
  const options = useAppStore((state) => state.transitOptions);
  const busy = useAppStore((state) => state.busy);
  const [chosen, setChosen] = useState('');
  const stops = usableStops(compiled)
    .map((stop) => ({
      id: stop.id,
      label: [stop.name || 'Unnamed stop', stopHeading(stop)?.toLowerCase()].join(', '),
    }))
    .sort((a, b) => a.label.localeCompare(b.label) || (a.id < b.id ? -1 : 1));
  const { change, thereAndBack } = options;
  const line = change && city.transit?.lines[change.lineId];
  const stop = stops.some(({ id }) => id === chosen) ? chosen : (stops[0]?.id ?? '');
  if (!stops.length) return <p>No stop a bus can use. Add one first.</p>;
  return (
    <>
      {line && <p>Stops of line {line.name}</p>}
      {draft.length > 0 && (
        <ol className="transit-draft" aria-label="Stops of the line">
          {draft.map((id, i) => (
            <li key={`${id}${i}`}>{city.transit?.stops[id]?.name || 'Unnamed stop'}</li>
          ))}
        </ol>
      )}
      <label className="edit-field wide-choice">
        Stop
        <select value={stop} onChange={(event) => setChosen(event.currentTarget.value)}>
          {stops.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {!change && (
        <label className="check-row">
          <input
            type="checkbox"
            checked={thereAndBack}
            onChange={(event) =>
              useAppStore.setState({
                transitOptions: { ...options, thereAndBack: event.currentTarget.checked },
              })
            }
          />
          There and back
        </label>
      )}
      <div className="controls">
        <button type="button" onClick={() => clickStop(stop)}>
          {change && draft.includes(stop) ? 'Take out stop' : 'Add stop'}
        </button>
        {draft.length > 0 && (
          <>
            <button
              type="button"
              className="primary"
              disabled={busy || draft.length < 2}
              onClick={() => void finishLine()}
            >
              {change ? 'Apply' : 'Finish line'}
            </button>
            <button type="button" onClick={cancelTransit}>
              Cancel
            </button>
          </>
        )}
      </div>
    </>
  );
}

/** The hint as a screen reader hears it: once it has stayed a moment, not at every road the pointer
 * passes on its way (TASK-480). */
function useSettled(text: string) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 600);
    return () => clearTimeout(timer);
  }, [text]);
  return settled;
}

export function TransitToolOptions() {
  const options = useAppStore((state) => state.transitOptions);
  const hint = useAppStore((state) => state.transitHint);
  const heard = useSettled(hint);
  const loaded = useAppStore((state) => state.session !== null);
  const lines = useAppStore((state) => state.session?.project.city.transit?.lines);
  const buses = Object.values(lines ?? {}).filter(({ mode }) => mode === 'bus');
  const set = (change: Partial<TransitOptions>) =>
    useAppStore.setState({ transitOptions: { ...options, ...change } });
  if (!loaded) return null;
  return (
    <div className="tool-options edit-fields" aria-label="Transit options">
      <SegmentedControl
        label="Add"
        options={[
          { value: 'line', label: 'Line' },
          { value: 'stop', label: 'Stop' },
          { value: 'depot', label: 'Depot' },
        ]}
        value={options.mode}
        onChange={(mode) => {
          cancelTransit();
          set({ mode, change: null, depotFor: null });
        }}
      />
      {options.mode === 'line' && <Draft />}
      {options.mode === 'depot' && buses.length > 0 && (
        <label className="edit-field">
          For line
          <select
            value={options.depotFor ?? ''}
            onChange={(event) => set({ depotFor: event.currentTarget.value || null })}
          >
            <option value="">None</option>
            {buses.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="tool-help" aria-hidden="true">
        {hint}
      </p>
      <p className="visually-hidden" role="status" aria-label="Transit tool">
        {heard}
      </p>
      <p className="muted tool-help">{options.change ? changeHelp : help[options.mode]}</p>
    </div>
  );
}
