import { expect, test } from 'vitest';
import { generate, generatedXml } from '../../src/citygen/morphology/generate';
import { importOsm } from '../../src/importers/osm';
import { limit } from '../timeouts';

// TASK-566: US sprawl seed 3 has a driveway's place exactly square to an exactly horizontal lane;
// the importer's search box round it was exactly the nearest distance wide, rounding left the lane
// out and the import threw. It opens.

test(
  'a sprawl town with a place square to an axis-aligned lane imports',
  () => {
    const g = generate({ morphology: 'sprawl', seed: 3, styleSeed: 1, sizeM: 1000 });
    const result = importOsm(generatedXml(g), {
      importerVersion: '1',
      context: true,
      terrain: false,
    });
    expect(result.ok).toBe(true);
  },
  limit(60_000),
);
