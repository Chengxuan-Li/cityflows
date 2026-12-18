import { expect, test } from 'vitest';
import { generate, generatedXml } from '../../src/citygen/morphology/generate';
import { importOsm } from '../../src/importers/osm';
import { limit } from '../timeouts';

// TASK-566: US sprawl seeds 5 and 8 (1000 m) each have a driveway's place exactly square to an
// exactly horizontal lane; the importer's search box round it was exactly the nearest distance
// wide, rounding left the lane out and the import threw. They open.

test.each([5, 8])(
  'sprawl seed %i, a place square to an axis-aligned lane, imports',
  (seed) => {
    const g = generate({ morphology: 'sprawl', seed, styleSeed: 1, sizeM: 1000 });
    const result = importOsm(generatedXml(g), {
      importerVersion: '1',
      context: true,
      terrain: false,
    });
    expect(result.ok).toBe(true);
  },
  limit(60_000),
);
