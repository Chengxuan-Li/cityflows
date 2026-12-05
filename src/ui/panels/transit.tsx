import { Fragment, useState } from 'react';
import type { CompiledCity } from '../../network';
import type { Line, OperationsPlan } from '../../schema';
import type { DropReason, HubReason } from '../../transit/lines';
import { Stepper } from '../controls';
import { modeNames, unusedReasons } from '../inspector/transit-words';
import { useAppStore } from '../store';
import { selectLine } from '../tools/transit';

const dropReasons: Record<DropReason | HubReason, string> = {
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

/** Said of a line until a person edits it. */
export function GeneratedNotice({ line }: { line: Line }) {
  return line.provenance?.source === 'generated' ? (
    <p className="muted" role="note">
      Generated line, not a real timetable.
    </p>
  ) : null;
}

/** A line, which opens its inspector. */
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
  const index = transit.index.line.get(line.id)!;
  const selected = useAppStore(
    ({ selection }) => selection?.kind === 'busLine' && selection.line === index,
  );
  const driven = transit.lines[index]!.patterns.map((pattern) => transit.patterns[pattern]!);
  const last = line.patterns.flatMap(({ stops }) => stops.at(-1)?.stop ?? []);
  const ends = [...new Set(last.map((id) => plan.stops[id]?.name ?? id))];
  const bus = line.mode === 'bus';
  const km = driven.map(({ legs }) => legs.reduce((sum, leg) => sum + leg.lengthM, 0) / 1000);
  const headways = line.patterns.flatMap(({ service }) =>
    service.kind === 'headway' ? service.windows.map((window) => window.headwayS / 60) : [],
  );
  const [least, most] = [Math.min(...headways), Math.max(...headways)];
  const facts = [
    ...(bus ? [] : [modeNames[line.mode]]),
    ...(driven.length
      ? [
          ...(bus ? [`${km.map((value) => value.toFixed(1)).join(' / ')} km`] : []),
          `${driven.map(({ stops }) => stops.length).join(' / ')} stops`,
        ]
      : ['off']),
    ...(headways.length ? [`every ${least === most ? least : `${least} to ${most}`} min`] : []),
    { generated: 'generated', osm: 'mapped', authored: 'edited' }[
      line.provenance?.source ?? 'authored'
    ],
  ];
  return (
    <li>
      <button
        type="button"
        className={`source-row${selected ? ' selected' : ''}`}
        aria-current={selected}
        onClick={() => selectLine(line.id)}
      >
        <span>
          <i className="swatch" style={{ background: line.color }} aria-hidden="true" />{' '}
          <strong>{line.name}</strong> {ends.join(' – ')}
        </span>
        <span className="muted">{facts.join(', ')}</span>
      </button>
    </li>
  );
}

/** The mapped stops no bus can use, and why. */
function UnusedStops() {
  const transit = useAppStore((state) => state.session?.compiled.transit);
  const plan = useAppStore((state) => state.session?.project.city.transit);
  if (!transit || !plan) return null;
  const unused = Object.values(plan.stops).flatMap(({ id, name, at }) =>
    at.kind === 'unused' ? [{ id, name: name || 'Unnamed stop', reason: at.reason }] : [],
  );
  if (!unused.length) return null;
  return (
    <details className="disclosure">
      <summary>Unused stops ({unused.length})</summary>
      <ul className="item-list" aria-label="Unused stops">
        {unused.map(({ id, name, reason }) => (
          <li key={id}>
            <button
              type="button"
              className="source-row"
              onClick={() =>
                useAppStore
                  .getState()
                  .select({ kind: 'busStop', stop: transit.index.stop.get(id)! })
              }
            >
              <span>{name}</span>
              <span className="muted">{unusedReasons[reason]}</span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** TASK-453: bus lines made of the city's stops, the lines there are and why there are no others.
 * TASK-456: with the lines drawn and the stops no bus can use. */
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
  const all = Object.values(plan?.lines ?? {}).sort((a, b) =>
    a.name.localeCompare(b.name, 'en', { numeric: true }),
  );
  const lines = all.filter((line) => line.mode === 'bus');
  const drawn = all.length > 0 && all.every(({ provenance }) => provenance?.source !== 'generated');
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
            ? noLine[report.reason].replace('No line', lines.length ? 'No other line' : 'No line')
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
        </>
      )}
      {all.length > 0 && plan && (
        <ul className="item-list" aria-label="Lines">
          {all.map((line) => (
            <LineItem key={line.id} line={line} plan={plan} compiled={compiled} />
          ))}
        </ul>
      )}
      {lines.length > 0 && plan && (
        <>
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
                {hub.name}: {dropReasons[hub.reason!]}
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
                  <dt>{dropReasons[reason]}</dt>
                  <dd>{count.toLocaleString()}</dd>
                </Fragment>
              ))}
          </dl>
        </>
      )}
      <UnusedStops />
      <p className="muted">
        {!drawn && 'Made of the mapped stops, not a real timetable. '}No bus drives them.
      </p>
    </section>
  );
}
