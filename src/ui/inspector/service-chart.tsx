import { useState, type PointerEvent as ReactPointerEvent } from 'react';
import { SERVICE_DAY_S, type Service, type ServiceWindow } from '../../schema';
import { CloseButton } from '../controls';
import { featureEnabled } from '../features';
import {
  clockOf,
  secondsOf,
  WINDOW_STEP_S,
  withNewWindow,
  withWindow,
} from '../tools/transit-plan';
import { NumberField } from './number-field';

const width = 300;
const height = 62;
const floor = 50;
const top = 4;
const xOf = (s: number) => (s / SERVICE_DAY_S) * width;
const minutes = ({ headwayS }: ServiceWindow) => Math.round(headwayS / 6) / 10;

/** A time of the service day, which a time field would end at midnight. */
function ClockField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: number;
  onCommit: (s: number) => void;
}) {
  const text = clockOf(value);
  return (
    <input
      key={text}
      aria-label={label}
      defaultValue={text}
      pattern="[0-9]{1,2}:[0-5][0-9]"
      size={5}
      onBlur={({ currentTarget: input }) => {
        const next = secondsOf(input.value);
        input.value = text;
        if (next !== null && next !== value) onCommit(next);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.currentTarget.value = text;
          event.currentTarget.blur();
        }
      }}
    />
  );
}

type Edge = 'fromS' | 'toS';

/** TASK-456: the service day, 00:00 to 30:00. Windows are bars, taller with more buses an hour; their
 * edges are dragged, or moved with the arrow keys. Trips are ticks, which are only shown. */
export function ServiceChart({
  service,
  disabled,
  onCommit,
}: {
  service: Service;
  disabled: boolean;
  onCommit: (service: Service) => void;
}) {
  const [drag, setDrag] = useState<{
    index: number;
    edge: Edge;
    windows: ServiceWindow[];
  } | null>(null);
  const saved = service.kind === 'headway' ? service.windows : [];
  const windows = drag?.windows ?? saved;
  const most = Math.max(6, ...windows.map(({ headwayS }) => 3600 / headwayS));
  const commit = (next: ServiceWindow[]) => onCommit({ kind: 'headway', windows: next });
  const change = (index: number, value: Partial<ServiceWindow>) =>
    commit(withWindow(saved, index, value));
  function drop() {
    if (drag && JSON.stringify(drag.windows) !== JSON.stringify(saved)) commit(drag.windows);
    setDrag(null);
  }
  function pull(event: ReactPointerEvent<SVGSVGElement>) {
    if (!drag) return;
    const box = event.currentTarget.getBoundingClientRect();
    const s = ((event.clientX - box.left) / box.width) * SERVICE_DAY_S;
    const at = Math.round(s / WINDOW_STEP_S) * WINDOW_STEP_S;
    setDrag({ ...drag, windows: withWindow(saved, drag.index, { [drag.edge]: at }) });
  }
  const more = service.kind === 'headway' ? withNewWindow(saved) : null;
  return (
    <div className="service-editor">
      <svg
        className="service-chart"
        viewBox={`0 0 ${width} ${height}`}
        role="group"
        aria-label="Service over the day"
        onPointerMove={pull}
        onPointerUp={drop}
        onPointerCancel={() => setDrag(null)}
      >
        {windows.map((window, index) => {
          const tall = ((floor - top) * 3600) / window.headwayS / most;
          const [from, to] = [xOf(window.fromS), xOf(window.toS)];
          return (
            <g key={index}>
              <rect
                className="service-window"
                x={from}
                width={to - from}
                y={floor - tall}
                height={tall}
              >
                <title>
                  {`${clockOf(window.fromS)} to ${clockOf(window.toS)}, every ${minutes(window)} min`}
                </title>
              </rect>
              {(['fromS', 'toS'] as const).map((edge) => (
                <rect
                  key={edge}
                  className="service-edge"
                  role="slider"
                  tabIndex={disabled ? -1 : 0}
                  aria-disabled={disabled}
                  aria-label={`Window ${index + 1} ${edge === 'fromS' ? 'start' : 'end'}`}
                  aria-valuemin={0}
                  aria-valuemax={SERVICE_DAY_S / 60}
                  aria-valuenow={window[edge] / 60}
                  aria-valuetext={clockOf(window[edge])}
                  x={xOf(window[edge]) - (edge === 'fromS' ? 1 : 5)}
                  y={0}
                  width={6}
                  height={floor}
                  onPointerDown={(event) => {
                    if (disabled || event.button !== 0) return;
                    event.currentTarget.ownerSVGElement!.setPointerCapture(event.pointerId);
                    setDrag({ index, edge, windows: saved });
                  }}
                  onKeyDown={(event) => {
                    const steps = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[
                      event.key
                    ];
                    if (steps === undefined || disabled) return;
                    event.preventDefault();
                    change(index, { [edge]: window[edge] + steps * WINDOW_STEP_S });
                  }}
                />
              ))}
            </g>
          );
        })}
        {service.kind === 'trips' &&
          service.departS.map((s) => (
            <path key={s} className="service-trip" d={`M${xOf(s)} ${top + 20}V${floor}`} />
          ))}
        <path d={`M0 ${floor}H${width}`} className="profile-axis" />
        {[0, 6, 12, 18, 24].map((hour) => (
          <text key={hour} x={xOf(hour * 3600)} y={height - 2}>
            {clockOf(hour * 3600)}
          </text>
        ))}
      </svg>
      {service.kind === 'trips' ? (
        <p className="muted">
          {`${service.departS.length} departures: ${service.departS.map(clockOf).join(', ')}`}
        </p>
      ) : (
        <>
          <fieldset className="service-windows" disabled={disabled} aria-label="Windows">
            {saved.length > 0 && (
              <div className="service-windows-head" aria-hidden="true">
                <span>From</span>
                <span>To</span>
                <span>Every (min)</span>
              </div>
            )}
            {saved.map((window, index) => {
              const name = `Window ${index + 1}`;
              return (
                <div key={index} role="group" aria-label={name}>
                  <ClockField
                    label={`${name} from`}
                    value={window.fromS}
                    onCommit={(fromS) => change(index, { fromS })}
                  />
                  <ClockField
                    label={`${name} to`}
                    value={window.toS}
                    onCommit={(toS) => change(index, { toS })}
                  />
                  <NumberField
                    label={`${name} every (min)`}
                    hideLabel
                    value={minutes(window)}
                    min={1}
                    max={240}
                    step={1}
                    onCommit={(every) => change(index, { headwayS: every! * 60 })}
                  />
                  {featureEnabled('editing') && (
                    <CloseButton
                      type="button"
                      label={`Remove ${name.toLowerCase()}`}
                      onClick={() => commit(saved.toSpliced(index, 1))}
                    />
                  )}
                </div>
              );
            })}
          </fieldset>
          {featureEnabled('editing') && (
            <button type="button" disabled={disabled || !more} onClick={() => more && commit(more)}>
              Add window
            </button>
          )}
        </>
      )}
    </div>
  );
}
