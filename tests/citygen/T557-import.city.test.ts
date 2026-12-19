import { expect, test } from 'vitest';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import type { MorphologyId } from '../../src/citygen/morphology/types';
import { importOsm } from '../../src/importers/osm';
import { limit } from '../timeouts';

// TASK-557: every preset of the superblock and the gated estate imports as the Generation lab
// imports it (context, no terrain), every footprint a building; the superblocks on the right, the
// estates on the left (TASK-565: they lie in Singapore, the Chinese xiaoqu too).

const CASES: [MorphologyId, string][] = [
  ['superblock', 'Superilla (Barcelona)'],
  ['superblock', 'Microdistrict'],
  ['superblock', 'Work-unit superblock (China)'],
  ['gated', 'Chinese xiaoqu'],
  ['gated', 'Singapore condominium'],
  ['gated', 'HDB precinct (Singapore)'],
];

test.each(CASES)(
  '%s, %s, imports with every building',
  (id, preset) => {
    const m = morphologyOf(id);
    const g = generate({
      morphology: id,
      seed: 3,
      styleSeed: 1,
      sizeM: m.sizeM,
      params: m.presets![preset]!,
    });
    const result = importOsm(generatedXml(g), {
      importerVersion: '1',
      context: true,
      terrain: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const buildings = (result.city.context?.features ?? []).filter(
      (f) => f.kind === 'area' && f.class === 'building',
    );
    // TASK-560: and the car parks' own buildings (garage rows, multistorey car parks).
    const structures = g.parking.reduce((n, p) => n + (p.structures?.length ?? 0), 0);
    expect(buildings.length).toBe(g.buildings.length + structures);
    expect(result.city.drivingSide).toBe(id === 'gated' ? 'left' : 'right');
  },
  limit(60_000),
);
