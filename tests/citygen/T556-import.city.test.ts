import { expect, test } from 'vitest';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import { importOsm } from '../../src/importers/osm';
import { limit } from '../timeouts';

// TASK-556: the generation lab's plans import as the lab imports them (context, no terrain): every
// footprint arrives as a building, the country's origin gives the driving side, and the strip
// mall's surface lot is a parking facility.

const OPTIONS = { importerVersion: '1', context: true, terrain: false } as const;

test.each(builtMorphologies().map((m) => m.id))(
  '%s imports with every building',
  (id) => {
    const g = generate({ morphology: id, seed: 1, styleSeed: 1, sizeM: morphologyOf(id).sizeM });
    const result = importOsm(generatedXml(g), OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const buildings = (result.city.context?.features ?? []).filter(
      (f) => f.kind === 'area' && f.class === 'building',
    );
    // TASK-560: and the car parks' own buildings (garage rows, multistorey car parks).
    const structures = g.parking.reduce((n, p) => n + (p.structures?.length ?? 0), 0);
    expect(buildings.length).toBe(g.buildings.length + structures);
    // TASK-559, TASK-565: each morphology lies in its own country (Haussmann in France, the
    // Japanese in Japan, the Asian estates in Singapore), Britain, Japan and Singapore on the left.
    const country = morphologyOf(id).country;
    expect(result.city.country).toBe(country);
    expect(result.city.drivingSide).toBe(['gb', 'jp', 'sg'].includes(country) ? 'left' : 'right');
    if (g.parking.some((p) => p.form === 'surface-lot'))
      expect(Object.keys(result.city.parking ?? {}).length).toBeGreaterThan(0);
  },
  limit(60_000),
);
