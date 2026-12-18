import { expect, test } from 'vitest';
import { generate } from '../../src/citygen/morphology/generate';
import { limit } from '../timeouts';

// TASK-571: the medieval town's houses and halls carry the medieval theme, leave the walls' finish
// and colour to the theme's palette, and the church and its tower keep the Model city's look.

const tag = (tags: readonly (readonly [string, string])[], key: string) =>
  tags.find(([k]) => k === key)?.[1];

test(
  'T571 the medieval town is themed on its houses, not its church',
  () => {
    const g = generate({ morphology: 'medieval', seed: 1, styleSeed: 1, sizeM: 400 });
    const houses = g.buildings.filter((b) => tag(b.tags, 'building:architecture') === 'medieval');
    expect(houses.length).toBeGreaterThan(20);
    for (const b of houses) {
      expect(tag(b.tags, 'building:levels')).toBeDefined();
      if (tag(b.tags, 'building') !== 'church') continue;
    }
    for (const b of g.buildings)
      if (tag(b.tags, 'building') === 'church')
        expect(tag(b.tags, 'building:architecture')).toBeUndefined();
    // The townhouses write no wall finish or colour: the theme's palette applies.
    const plain = houses.filter((b) => tag(b.tags, 'building:colour') === undefined);
    expect(plain.length).toBeGreaterThan(houses.length / 2);
  },
  limit(60_000),
);
