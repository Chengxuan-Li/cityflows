import type { Line } from '../../schema';
import { modeNames, unusedReasons } from '../inspector/transit-words';
import { useAppStore } from '../store';
import { selectLine } from '../tools/transit';

// TASK-456: the parts of the transit panel that edit the plan. Each stands alone: TASK-453 adds the
// generation of lines to the same panel.

/** Said of a line until a person edits it. */
export function GeneratedNotice({ line }: { line: Line }) {
  return line.provenance?.source === 'generated' ? (
    <p className="muted" role="note">
      Generated line, not a real timetable.
    </p>
  ) : null;
}

/** The lines, each opening its inspector. */
export function LineList() {
  const transit = useAppStore((state) => state.session?.compiled.transit);
  const plan = useAppStore((state) => state.session?.project.city.transit);
  const selection = useAppStore((state) => state.selection);
  if (!transit || !plan) return null;
  const lines = Object.values(plan.lines).sort((a, b) =>
    a.name.localeCompare(b.name, 'en', { numeric: true }),
  );
  if (!lines.length) return <p>No line. The Transit tool draws one.</p>;
  return (
    <ul className="item-list" aria-label="Lines">
      {lines.map((line) => {
        const index = transit.index.line.get(line.id);
        const ends = [
          ...new Set(line.patterns.map(({ stops }) => plan.stops[stops.at(-1)?.stop ?? '']?.name)),
        ].filter(Boolean);
        const selected = selection?.kind === 'busLine' && selection.line === index;
        const facts = [
          modeNames[line.mode],
          ...(index !== undefined && transit.lines[index]!.off.length ? ['off'] : []),
          ...(line.provenance?.source === 'generated' ? ['generated'] : []),
        ];
        return (
          <li key={line.id}>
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
      })}
    </ul>
  );
}

/** The mapped stops no bus can use, and why. */
export function UnusedStops() {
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

export function TransitPanel() {
  const generated = useAppStore((state) =>
    Object.values(state.session?.project.city.transit?.lines ?? {}).some(
      ({ provenance }) => provenance?.source === 'generated',
    ),
  );
  return (
    <section id="bus-lines" className="panel transit-panel" aria-label="Bus lines">
      <LineList />
      <UnusedStops />
      <p className="muted">
        {generated && 'Generated lines are made of the mapped stops, not a real timetable. '}
        No bus drives the lines yet.
      </p>
    </section>
  );
}
