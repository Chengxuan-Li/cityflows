import { useEffect, useState } from 'react';
import type { MetricsSample } from '../../host/protocol';
import type { Metrics } from '../../sim/types';
import { PanelDisclosure } from '../controls';
import { useFlightBoard } from '../flight-board-data';
import { DataLayers } from '../layers';
import { useAppStore } from '../store';
import { ModeShares } from './mode-shares';

function clock(timeS: number) {
  return `${String(Math.floor(timeS / 3600)).padStart(2, '0')}:${String(Math.floor(timeS / 60) % 60).padStart(2, '0')}`;
}

const plots = [
  ['driving', 'Driving'],
  ['queued', 'Waiting at entrances and exits'],
  ['completed', 'Completed trips'],
  ['meanDelayS', 'Average delay · s'],
] as const;

/** While Data is open its history refreshes on its own every few seconds (TASK-531: no Refresh). */
const refreshMs = 3000;

type Result = {
  engine: NonNullable<ReturnType<typeof useAppStore.getState>['session']>['engine'];
  samples: MetricsSample[];
  parking: Metrics['parking'];
  walkers: Metrics['walkers'];
  persons: Metrics['persons'];
  transit: Metrics['transit'];
};

function useMetrics() {
  const session = useAppStore((state) => state.session);
  const { reportError } = useAppStore.getState();
  const [result, setResult] = useState<Result | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setRevision((value) => value + 1), refreshMs);
    return () => clearInterval(timer);
  }, []);
  // A new loaded city also identifies restart. History lives in the worker, not this page.
  useEffect(() => {
    if (!session) return;
    let active = true;
    void Promise.all([session.engine.metricsSeries(), session.engine.metrics()])
      .then(([samples, metrics]) => {
        if (active)
          setResult({
            engine: session.engine,
            samples,
            parking: metrics.parking,
            walkers: metrics.walkers,
            persons: metrics.persons,
            transit: metrics.transit,
          });
      })
      .catch((error: unknown) => {
        if (active) reportError(error);
      });
    return () => {
      active = false;
    };
  }, [session, revision, reportError]);
  return result?.engine === session?.engine ? result : null;
}

/** A small plot of one series over the simulated time, its latest value in the heading. */
function Plot({
  label,
  values,
  times,
  maximum = 1,
}: {
  label: string;
  values: number[];
  times: number[];
  maximum?: number;
}) {
  const max = Math.max(1, maximum, ...values) * 1.08;
  const start = times[0] ?? 0;
  const duration = Math.max(60, (times.at(-1) ?? start) - start);
  const points = values
    .map(
      (value, index) =>
        `${(300 * (times[index]! - start)) / duration},${37 - (33 * Math.max(0, value)) / max}`,
    )
    .join(' ');
  return (
    <figure className="plot">
      <figcaption>
        <span>{label}</span>
        <strong>{values.length ? Math.round(values.at(-1)!).toLocaleString() : '—'}</strong>
      </figcaption>
      <svg
        viewBox="0 0 300 38"
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label} over simulated time`}
      >
        <line x1="0" y1="37.5" x2="300" y2="37.5" vectorEffect="non-scaling-stroke" />
        <polyline points={points} fill="none" vectorEffect="non-scaling-stroke" />
      </svg>
    </figure>
  );
}

/** The Data page: headline numbers and the traffic over time, the data views on the map, then
 *  trips, trip counts, parking, pedestrians and flights one level down, and the export. */
export function DataPage() {
  const run = useAppStore((state) => state.run);
  const session = useAppStore((state) => state.session);
  const selection = useAppStore((state) => state.selection);
  const expanded = useAppStore((state) => state.expanded);
  const { toggleExpanded, showSheet, select } = useAppStore.getState();
  const flights = useFlightBoard();
  const metrics = useMetrics();
  const [facilityId, setFacilityId] = useState('');
  const samples = metrics?.samples ?? [];
  const last = samples.at(-1);
  const times = samples.map(({ timeS }) => timeS);
  const counts = run?.counts;
  const facilities = session?.compiled.parking ?? [];
  const selectedId = selection?.kind === 'parking' ? facilities[selection.parking]?.id : undefined;
  const chosen =
    facilities.find(({ id }) => id === facilityId) ??
    facilities.find(({ id }) => id === selectedId) ??
    facilities[0];
  const { parking, walkers, persons, transit } = metrics ?? {};
  const shares =
    persons &&
    persons.modes.started.walk + persons.modes.started.car + persons.modes.started.transit;
  const percent = (part: number) => (shares ? `${Math.round((100 * part) / shares)}%` : '—');
  const disclosure = (key: string) => ({
    open: Boolean(expanded[`data.${key}`]),
    onToggle: () => toggleExpanded(`data.${key}`),
  });
  return (
    <section className="data-page">
      <div className="stats">
        <div className="stat">
          <strong>{counts ? counts.driving.toLocaleString() : '—'}</strong>
          <span>Driving</span>
        </div>
        <div className="stat">
          <strong>{counts ? counts.completed.toLocaleString() : '—'}</strong>
          <span>Trips completed</span>
        </div>
        <div className="stat">
          <strong>{last ? `${Math.round(last.meanDelayS)} s` : '—'}</strong>
          <span>Average delay</span>
        </div>
      </div>
      <section id="metrics-chart" className="chart-panel" aria-label="Traffic over time">
        <p className="meta">
          {last
            ? `Through ${clock(last.timeS)} · every simulated minute · synthetic traffic`
            : 'Loading history…'}
        </p>
        <div className="plots">
          {plots.map(([key, label]) => (
            <Plot
              key={key}
              label={label}
              values={samples.map((sample) => sample[key])}
              times={times}
            />
          ))}
        </div>
        {samples.length < 2 && (
          <p className="panel-hint">Run for a simulated minute to see the curves.</p>
        )}
        <div className="sep" />
        <DataLayers />
        <div className="sep" />
        {persons && (
          <PanelDisclosure
            title="Trips"
            note={`walk ${percent(persons.modes.started.walk)} · car ${percent(persons.modes.started.car)}${transit ? ` · transit ${percent(persons.modes.started.transit)}` : ''}`}
            {...disclosure('trips')}
          >
            <ModeShares modes={persons.modes} transit={transit} />
          </PanelDisclosure>
        )}
        {counts && (
          <PanelDisclosure
            title="Trip counts"
            note={`${counts.pending.toLocaleString()} waiting · ${counts.failed.toLocaleString()} failed`}
            {...disclosure('counts')}
          >
            <dl className="details trip-counts" aria-label="Trip counts">
              <dt>Pending</dt>
              <dd>{counts.pending}</dd>
              <dt>Driving</dt>
              <dd>{counts.driving}</dd>
              <dt>Queued at origin</dt>
              <dd>{counts.queuedOrigin}</dd>
              <dt>Queued at destination</dt>
              <dd>{counts.queuedDestination}</dd>
              <dt>Completed</dt>
              <dd>{counts.completed}</dd>
              <dt>Failed</dt>
              <dd>{counts.failed}</dd>
            </dl>
            <p className="panel-hint">achieved ×{(run?.achieved ?? 0).toFixed(1)}</p>
          </PanelDisclosure>
        )}
        {parking && (
          <PanelDisclosure
            title="Parking"
            note={`${parking.parked.toLocaleString()} parked`}
            {...disclosure('parking')}
          >
            <dl className="details" aria-label="Parking metrics">
              <dt>Cars parked</dt>
              <dd>{parking.parked.toLocaleString()}</dd>
              <dt>Mean parking search</dt>
              <dd>{parking.meanSearchTimeS.toFixed(1)} s</dd>
              <dt>Trips failed for lack of parking</dt>
              <dd>{parking.failed.toLocaleString()}</dd>
              {parking.motion && (
                <>
                  <dt>Mean lot entry to parked</dt>
                  <dd>{parking.motion.meanEntryToParkS.toFixed(1)} s</dd>
                  <dt>Mean drive inside a lot</dt>
                  <dd>{parking.motion.meanLotDriveS.toFixed(1)} s</dd>
                  <dt>Mean lot departure</dt>
                  <dd>{parking.motion.meanLotLeaveS.toFixed(1)} s</dd>
                  <dt>Strip manoeuvres per hour</dt>
                  <dd>{parking.motion.stripManoeuvresPerHour.toFixed(1)}</dd>
                  <dt>Mean chosen stall rank</dt>
                  <dd>{parking.motion.meanStallChoiceRank.toFixed(1)}</dd>
                </>
              )}
            </dl>
            {chosen && (
              <>
                <label className="edit-field">
                  Occupancy by facility
                  <select
                    value={chosen.id}
                    onChange={(event) => setFacilityId(event.currentTarget.value)}
                  >
                    {facilities.map((facility) => (
                      <option key={facility.id} value={facility.id}>
                        {facility.name ?? facility.id}
                      </option>
                    ))}
                  </select>
                </label>
                <Plot
                  label="Parking occupancy"
                  values={samples.map((sample) => sample.parkingOccupancy?.[chosen.id] ?? 0)}
                  times={times}
                  maximum={chosen.capacity}
                />
              </>
            )}
          </PanelDisclosure>
        )}
        {walkers && walkers.spawned > 0 && (
          <PanelDisclosure
            title="Pedestrians"
            note={`${walkers.spawned.toLocaleString()} out`}
            {...disclosure('walkers')}
          >
            <dl className="details" aria-label="Pedestrian metrics">
              <dt>Pedestrians out, arrived, without a route</dt>
              <dd>
                {walkers.spawned.toLocaleString()}, {walkers.completed.toLocaleString()},{' '}
                {walkers.dropped.toLocaleString()}
              </dd>
              <dt>Mean walk</dt>
              <dd>{Math.round(walkers.meanWalkTimeS)} s</dd>
              <dt>Mean wait at a zebra, unmarked, at a signal</dt>
              <dd>
                {walkers.meanWaitS.zebra.toFixed(1)} s, {walkers.meanWaitS.unmarked.toFixed(1)} s,{' '}
                {walkers.meanWaitS.signal.toFixed(1)} s
              </dd>
              <dt>Vehicles stopped for pedestrians at zebras, unmarked, at signals</dt>
              <dd>
                {walkers.vehicleStops.zebra.toLocaleString()},{' '}
                {walkers.vehicleStops.unmarked.toLocaleString()},{' '}
                {walkers.vehicleStops.signal.toLocaleString()}
              </dd>
              <dt>Vehicle delay they cost</dt>
              <dd>
                {Math.round(
                  walkers.vehicleDelayS.zebra +
                    walkers.vehicleDelayS.unmarked +
                    walkers.vehicleDelayS.signal,
                ).toLocaleString()}{' '}
                s
              </dd>
            </dl>
          </PanelDisclosure>
        )}
        {flights && (
          <div className="panel-row">
            <span>
              Flights{' '}
              <span className="count">
                {flights.completed} of {flights.scheduled} movements
              </span>
            </span>
            <button
              aria-description={`${flights.completed} of ${flights.scheduled} movements complete`}
              onClick={() => select({ kind: 'flight-board' })}
            >
              Open flight board
            </button>
          </div>
        )}
        <p className="panel-hint">
          Average delay is for completed trips. Synthetic traffic, not observed traffic.
        </p>
        <div className="foot">
          <button disabled={!session} onClick={() => showSheet('export')}>
            Export data…
          </button>
        </div>
      </section>
    </section>
  );
}
