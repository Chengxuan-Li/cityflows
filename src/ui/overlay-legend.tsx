import { parkingColor } from '../render/parking';
import { buildingUses, hex, speedStops } from '../render/overlays';
import { useAppStore } from './store';

/** At most this many bus lines in the legend; the rest are counted. */
const maxLines = 10;

/** Plan v2, step 7: the key to each overlay that is on, at the map's lower left, 3D only. */
export function OverlayLegend() {
  const view3d = useAppStore((state) => state.viewMode === '3d');
  const layers = useAppStore((state) => state.layers);
  const city = useAppStore((state) => state.session?.project.city);
  if (!view3d || !city) return null;
  const sections: { key: string; title: string; rows: { colour: string; label: string }[] }[] = [];
  if (layers.lineOverlay) {
    const lines = Object.entries(city.transit?.lines ?? {})
      .filter(([, line]) => line.mode === 'bus')
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
    sections.push({
      key: 'lines',
      title: 'Bus lines',
      rows: [
        ...lines.slice(0, maxLines).map(([id, line]) => ({
          colour: line.color ?? '#1f5fa8',
          label: line.name || id,
        })),
        ...(lines.length > maxLines
          ? [{ colour: 'transparent', label: `${lines.length - maxLines} more` }]
          : []),
      ],
    });
  }
  if (layers.speedOverlay)
    sections.push({
      key: 'speeds',
      title: 'Road speed',
      rows: [...speedStops].reverse().map((s) => ({ colour: hex(s.colour), label: s.label })),
    });
  if (layers.parkingOverlay)
    sections.push({
      key: 'parking',
      title: 'Parking taken',
      rows: [
        { colour: hex(parkingColor(0, 1)), label: 'Empty' },
        { colour: hex(parkingColor(0.7, 1)), label: '70%' },
        { colour: hex(parkingColor(1, 1)), label: 'Full' },
      ],
    });
  if (layers.useOverlay)
    sections.push({
      key: 'uses',
      title: 'Building use',
      rows: buildingUses.map((u) => ({ colour: hex(u.colour), label: u.label })),
    });
  if (layers.airportOverlay && city.airport)
    sections.push({ key: 'airport', title: 'Runway, gate and stand refs', rows: [] });
  if (!sections.length) return null;
  return (
    <div className="overlay-legend" aria-label="Overlay legend">
      {sections.map((section) => (
        <section key={section.key} data-overlay={section.key}>
          <h3>{section.title}</h3>
          {section.rows.length > 0 && (
            <ul>
              {section.rows.map((row) => (
                <li key={row.label}>
                  <span className="overlay-swatch" style={{ background: row.colour }} />
                  {row.label}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
