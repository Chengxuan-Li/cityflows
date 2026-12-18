import { expect, test } from 'vitest';
import { generate } from '../../src/citygen/morphology/generate';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import { buildingThemes } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-570: the generator writes a building's design theme as `building:architecture`. citygen
// imports no schema, so this checks that every id a morphology writes is one of the Model city's
// themes (src/schema `buildingThemes`), and that the Haussmann town is themed throughout, its
// mansards with their storeys (`roof:levels`).

const tag = (tags: readonly (readonly [string, string])[], key: string) =>
  tags.find(([k]) => k === key)?.[1];

test(
  'T570 every morphology writes only known theme ids',
  () => {
    for (const m of builtMorphologies()) {
      const g = generate({ morphology: m.id, seed: 1, styleSeed: 1, sizeM: 400 });
      for (const b of g.buildings) {
        const theme = tag(b.tags, 'building:architecture');
        if (theme !== undefined) expect(buildingThemes, `${m.id} ${b.id}`).toContain(theme);
      }
    }
  },
  limit(120_000),
);

test(
  'T570 the Haussmann town is themed, its mansards with roof levels',
  () => {
    const g = generate({ morphology: 'haussmann', seed: 1, styleSeed: 1, sizeM: 400 });
    expect(g.buildings.length).toBeGreaterThan(20);
    for (const b of g.buildings) {
      expect(tag(b.tags, 'building:architecture')).toBe('haussmann');
      if (tag(b.tags, 'roof:shape') === 'mansard') {
        const levels = Number(tag(b.tags, 'building:levels'));
        expect(tag(b.tags, 'roof:levels')).toBe(levels >= 6 ? '2' : '1');
      }
    }
  },
  limit(60_000),
);

test(
  'T570 the theme tags come after every drawn tag',
  () => {
    const g = generate({ morphology: 'haussmann', seed: 2, styleSeed: 3, sizeM: 400 });
    for (const b of g.buildings) {
      const keys = b.tags.map(([k]) => k);
      // The theme's tags come last, after every drawn tag.
      const at = keys.indexOf('building:architecture');
      expect(keys.slice(at + 1).every((k) => k === 'roof:levels')).toBe(true);
    }
  },
  limit(60_000),
);
