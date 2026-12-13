import { useEffect, useLayoutEffect, useState } from 'react';
import { headline, stageRows, type Opening, type StageRow } from './loading';
import { useAppStore } from './store';
import './loading-screen.css';

/** TASK-529: the screen between choosing a city and the moving city: its stages, what each has
 * done and taken, and, for a large airport, the 2D view while its 3D view finishes. A small city
 * shows a bar and a caption over its map; a large airport, or a failed open, a panel. */
export function LoadingScreen() {
  const opening = useAppStore((state) => state.opening);
  const ready3D = useAppStore((state) => state.ready3D);
  const [now, setNow] = useState(() => performance.now());
  const startMs = opening?.startMs;
  const running = Boolean(opening && !opening.failed);
  useLayoutEffect(() => {
    if (startMs !== undefined) performance.mark('cityflows:loading-shown');
  }, [startMs]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(timer);
  }, [running]);
  if (!opening) return ready3D ? <Ready3D /> : null;
  const at = Math.max(now, opening.startMs);
  const rows = stageRows(opening, at);
  if (!opening.failed && opening.largeS === undefined)
    return <Slim opening={opening} rows={rows} now={at} />;
  return <Panel opening={opening} rows={rows} now={at} />;
}

const tick = (
  <svg viewBox="0 0 10 10" aria-hidden="true">
    <path d="M2 5.2 4.2 7.4 8.2 2.8" />
  </svg>
);

function Slim({ opening, rows, now }: { opening: Opening; rows: StageRow[]; now: number }) {
  // The open stages (two while the map draws and the trips are planned), else the last one.
  const open = rows.filter(({ state }) => state === 'now');
  const current = open.length ? open.map(({ label }) => label).join(' · ') : rows.at(-1)!.label;
  return (
    <section className="loading-slim" aria-label={`Opening ${opening.name}`}>
      <div className="loading-segments" aria-hidden="true">
        {rows.map((row) => (
          <span key={row.id}>
            <i
              style={{
                width: `${row.state === 'done' ? 100 : row.state === 'now' ? Math.max(8, (row.fraction ?? 0.5) * 100) : 0}%`,
              }}
            />
          </span>
        ))}
      </div>
      <div className="loading-caption">
        <strong>{opening.name}</strong>
        <span aria-live="polite">{current}</span>
        <em className="loading-mono">{headline(opening, now).stage}</em>
      </div>
    </section>
  );
}

function Panel({ opening, rows, now }: { opening: Opening; rows: StageRow[]; now: number }) {
  const { failed } = opening;
  const ready = useAppStore((state) => state.session !== null && !state.busy);
  const session = useAppStore((state) => state.session?.project.city.name);
  const { stage, aside } = headline(opening, now);
  const phone = matchMedia('(pointer: coarse), (max-width: 600px)').matches;
  const in3D = failed?.stage === 'view3d';
  return (
    <section className="loading-panel" aria-label={`Opening ${opening.name}`}>
      <div className="loading-head">
        <span className={`loading-mono${failed ? '' : ' loading-now'}`}>{stage}</span>
        <span className="loading-mono">{aside}</span>
      </div>
      <h1>{failed ? `${opening.name} could not open${in3D ? ' in 3D' : ''}` : opening.name}</h1>
      {!failed && opening.note && <p className="loading-note">{opening.note}</p>}
      {failed ? (
        <div className="loading-admonition loading-error">
          <div className="loading-title">Error</div>
          <div className="loading-body">
            {in3D
              ? 'The 3D view could not be built. The city itself is ready: its roads, footpaths and trips are built.'
              : 'Opening the city stopped.'}
            <code>{failed.message}</code>
          </div>
        </div>
      ) : (
        opening.largeS !== undefined && (
          <div className="loading-admonition">
            <div className="loading-title">
              {phone
                ? 'Large airport: a minute or more on a phone'
                : `Large airport: about ${opening.largeS} s on a fast computer`}
            </div>
            <div className="loading-body">
              Your browser works out every lane, footpath and flight before the day starts.
            </div>
          </div>
        )
      )}
      <ol className="loading-line">
        {rows.map((row) => (
          <li key={row.id} className={row.state}>
            <span className="loading-stop">{row.state === 'done' && tick}</span>
            <span className="loading-label" aria-live={row.state === 'now' ? 'polite' : undefined}>
              {row.label}
            </span>
            <span className="loading-time">{row.time}</span>
            {row.state === 'now' && (row.detail || row.fraction !== undefined) && (
              <div className="loading-progress">
                <div className={`loading-bar${row.fraction === undefined ? ' loading-busy' : ''}`}>
                  <i style={{ width: `${(row.fraction ?? 0.3) * 100}%` }} />
                </div>
                {row.detail && <div className="loading-mono loading-detail">{row.detail}</div>}
              </div>
            )}
            {row.state === 'now' && row.id === 'view3d' && ready && (
              <div className="loading-offer">
                <button
                  type="button"
                  className="primary"
                  onClick={() => useAppStore.getState().watchIn2D()}
                >
                  Watch in 2D now
                </button>
                <p>The traffic is ready; the 3D view follows when it is built. Switch with V.</p>
              </div>
            )}
          </li>
        ))}
      </ol>
      {failed ? (
        <ul className="loading-tries">
          <li>
            {in3D ? (
              <span>
                <b>Open in 2D</b>The map needs far less memory; everything else works the same.
              </span>
            ) : (
              <span>
                <b>Try again</b>A download or the browser may have failed for a moment.
              </span>
            )}
            <button
              type="button"
              className="primary"
              onClick={() =>
                in3D ? useAppStore.getState().watchIn2D(false) : useAppStore.getState().retryOpen()
              }
            >
              {in3D ? 'Open in 2D' : 'Try again'}
            </button>
          </li>
          {session && !in3D && (
            <li>
              <span>
                <b>Keep {session}</b>The city open before stays as it was.
              </span>
              <button type="button" onClick={() => useAppStore.getState().dismissOpening()}>
                Back
              </button>
            </li>
          )}
          <li>
            <span>
              <b>Choose another city</b>Freiburg, York or London City Airport open in seconds.
            </span>
            <BackToCities />
          </li>
        </ul>
      ) : (
        <>
          {opening.fact && (
            <p className="loading-aside">
              {opening.fact}
              <small>
                When it opens, click {opening.airport ? 'an aircraft or a car' : 'a car'} to see
                where it is going and why it waits.
              </small>
            </p>
          )}
          <div className="loading-foot">
            <BackToCities />
          </div>
        </>
      )}
    </section>
  );
}

function BackToCities() {
  return (
    <button type="button" onClick={() => location.assign(import.meta.env.BASE_URL)}>
      Back to cities
    </button>
  );
}

/** The 3D view built while the city played in 2D: an offer to switch to it. */
function Ready3D() {
  return (
    <div className="loading-ready" role="status">
      <span>The 3D view is ready.</span>
      <button
        type="button"
        className="primary"
        onClick={() => {
          useAppStore.setState({ ready3D: false });
          useAppStore.getState().toggleView();
        }}
      >
        Switch to 3D
      </button>
      <button type="button" onClick={() => useAppStore.setState({ ready3D: false })}>
        Not now
      </button>
    </div>
  );
}
