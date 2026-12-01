import { Fragment, useState } from 'react';
import type { CompiledCity } from '../../network';
import type { Line, OperationsPlan } from '../../schema';
import type { DropReason, HubReason } from '../../transit/lines';
import { Stepper } from '../controls';
import { useAppStore } from '../store';

const reasons: Record<DropReason | HubReason, string> = {
  no_route: 'no way for a bus',
  too_short: 'too short',
  too_long: 'too long',
  few_stops: 'too few stops on the way',
  no_turn: 'no way to turn round at an end',
  loops: 'the same street twice',
  indirect: 'a long way round',
  uneven: 'one direction much longer',
  minor_loop: 'a loop over side streets',
  overlaps: 'mostly streets of other lines',
  adds_little: 'few people or stops of its own',
  private_roads: 'only over private roads',
  no_way_out: 'no way out for a bus',
  no_way_in: 'no way in for a bus',
};
const noLine = {
  no_usable_stops: 'No line: the city has no bus stop a bus can use.',
  no_line_possible: 'No line: no way between the bus stops makes one.',
};

function LineItem({
  line,
  plan,
  compiled,
}: {
  line: Line;
  plan: OperationsPlan;
  compiled: CompiledCity;
}) {
  const transit = compiled.transit!;
  const driven = transit.lines[transit.index.line.get(line.id)!]!.patterns.map(
    (pattern) => transit.patterns[pattern]!,
  );
  const last = line.patterns.map(({ stops }) => stops.at(-1)!.stop);
  const ends = [...new Set(last.map((id) => plan.stops[id]?.name ?? id))];
  const km = driven.map(({ legs }) => legs.reduce((sum, leg) => sum + leg.lengthM, 0) / 1000);
  const headways = line.patterns.flatMap(({ service }) =>
    service.kind === 'headway' ? service.windows.map((window) => window.headwayS / 60) : [],
  );
  const [least, most] = [Math.min(...headways), Math.max(...headways)];
  const facts = [
    ...(driven.length
      ? [
          `${km.map((value) => value.toFixed(1)).join(' / ')} km`,
          `${driven.map(({ stops }) => stops.length).join(' / ')} stops`,
        ]
      : ['off']),
    ...(headways.length ? [`every ${least === most ? least : `${least} to ${most}`} min`] : []),
    ...(line.provenance?.source === 'generated'
      ? []
      : [line.provenance?.source === 'osm' ? 'mapped' : 'edited']),
  ];
  return (
    <li>
      <span>
        <i className="swatch" style={{ background: line.color }} aria-hidden="true" />{' '}
        <strong>{line.name}</strong> {ends.join(' – ')}
      </span>
      <span className="muted">{facts.join(', ')}</span>
    </li>
  );
}

/** TASK-453: bus lines made of the city's stops, the lines there are and why there are no others. */
export function TransitPanel() {
  const session = useAppStore((state) => state.session);
  const busy = useAppStore((state) => state.busy);
  const generating = useAppStore((state) => state.generatingLines);
  const view3d = useAppStore((state) => state.viewMode === '3d');
  const shown = useAppStore((state) => state.layers.busLines);
  const last = useAppStore((state) => state.lineReport);
  const { generateLines, toggleLayer } = useAppStore.getState();
  const [seed, setSeed] = useState(1);
  if (!session) return null;
  const { compiled, project } = session;
  const plan = project.city.transit;
  const lines = Object.values(plan?.lines ?? {})
    .filter((line) => line.mode === 'bus')
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const types = [...new Set(lines.map((line) => line.vehicleType))].flatMap(
    (id) => plan!.vehicleTypes[id] ?? [],
  );
  const report = last?.lines === plan?.lines ? last : null;
  const dropped = new Map<DropReason, number>();
  for (const { reason } of report?.dropped ?? [])
    dropped.set(reason, (dropped.get(reason) ?? 0) + 1);
  const without = report?.hubs.filter((hub) => hub.reason) ?? [];
  return (
    <section id="bus-lines" className="panel transit-panel" aria-label="Bus lines">
      <form
        className="edit-fields"
        onSubmit={(event) => {
          event.preventDefault();
          void generateLines(seed);
        }}
      >
        <Stepper
          label="Line seed"
          value={seed}
          min={0}
          max={Number.MAX_SAFE_INTEGER}
          onChange={setSeed}
        />
        <button
          disabled={busy || view3d}
          title={view3d ? 'Lines are generated in the 2D view' : undefined}
        >
          Generate bus lines
        </button>
      </form>
      {generating && <p role="status">Generating bus lines</p>}
      {report && (
        <p role="status">
          {report.reason
            ? noLine[report.reason]
            : `${lines.length} ${lines.length === 1 ? 'line' : 'lines'}, seed ${report.seed}`}
        </p>
      )}
      {lines.length > 0 && plan && (
        <>
          <label className="check-row">
            <input
              type="checkbox"
              checked={shown}
              disabled={view3d}
              onChange={() => toggleLayer('busLines')}
            />
            Show on the map
          </label>
          <ul className="item-list" aria-label="Lines">
            {lines.map((line) => (
              <LineItem key={line.id} line={line} plan={plan} compiled={compiled} />
            ))}
          </ul>
          {types.map((type) => (
            <p className="muted" key={type.id}>
              {type.lengthM} m bus, {type.seats} seats, {type.places} places
              {type.provenance?.inferred?.includes('places') ? ' (assumed)' : ''}
            </p>
          ))}
        </>
      )}
      {without.length > 0 && (
        <>
          <h3>Hubs without a line</h3>
          <ul className="item-list" aria-label="Hubs without a line">
            {without.map((hub) => (
              <li key={hub.place}>
                {hub.name}: {reasons[hub.reason!]}
              </li>
            ))}
          </ul>
        </>
      )}
      {dropped.size > 0 && (
        <>
          <h3>Ways dropped</h3>
          <dl className="details" aria-label="Ways dropped">
            {[...dropped]
              .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
              .map(([reason, count]) => (
                <Fragment key={reason}>
                  <dt>{reasons[reason]}</dt>
                  <dd>{count.toLocaleString()}</dd>
                </Fragment>
              ))}
          </dl>
        </>
      )}
      <p className="muted">Made of the mapped stops, not a real timetable. No bus drives them.</p>
    </section>
  );
}
