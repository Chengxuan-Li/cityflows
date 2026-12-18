import { expect, test } from 'vitest';
import { generate } from '../../src/citygen/morphology/generate';
import { morphologies } from '../../src/citygen/morphology/registry';
import { limit } from '../timeouts';

// TASK-573: the UK morphologies write their design themes: the through terraces 'uk-terrace', the
// back-to-back preset 'back-to-back', the estates 'uk-postwar'; sheds, works and garages none.

const tag = (tags: readonly (readonly [string, string])[], key: string) =>
  tags.find(([k]) => k === key)?.[1];

test(
  'T573 through terraces are uk-terrace, back-to-backs are back-to-back',
  () => {
    const through = generate({ morphology: 'uk-terrace', seed: 1, styleSeed: 1, sizeM: 400 });
    const preset = morphologies.find((m) => m.id === 'uk-terrace')!.presets!['Leeds back-to-back']!;
    const b2b = generate({
      morphology: 'uk-terrace',
      seed: 1,
      styleSeed: 1,
      sizeM: 400,
      params: preset,
    });
    for (const [g, id] of [
      [through, 'uk-terrace'],
      [b2b, 'back-to-back'],
    ] as const) {
      const houses = g.buildings.filter((b) => ['townhouse', 'shop'].includes(b.role));
      expect(houses.length, id).toBeGreaterThan(20);
      for (const b of houses) {
        expect(tag(b.tags, 'building:architecture'), `${id} ${b.id}`).toBe(id);
        // The theme's palette applies: no wall tags.
        expect(tag(b.tags, 'building:colour')).toBeUndefined();
        expect(tag(b.tags, 'building:material')).toBeUndefined();
      }
      for (const b of g.buildings.filter((x) => !['townhouse', 'shop'].includes(x.role)))
        expect(tag(b.tags, 'building:architecture')).toBeUndefined();
    }
  },
  limit(60_000),
);

test(
  'T573 the postwar estates are uk-postwar except garages and sheds',
  () => {
    const g = generate({ morphology: 'uk-postwar', seed: 1, styleSeed: 1, sizeM: 500 });
    expect(g.buildings.length).toBeGreaterThan(20);
    for (const b of g.buildings)
      expect(tag(b.tags, 'building:architecture')).toBe(
        b.role === 'garage' || b.role === 'workshop' ? undefined : 'uk-postwar',
      );
  },
  limit(60_000),
);
