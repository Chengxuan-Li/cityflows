import { expect, test } from 'vitest';
import { generate } from '../../src/citygen/morphology/generate';
import { japanese } from '../../src/citygen/morphology/japanese';
import { limit } from '../timeouts';

// TASK-574: which design themes the Americas and Japan morphologies write. Sprawl's houses are
// `sprawl` and its garages and retail boxes themeless; Tokyo's houses, apartments and shops are
// `tokyo`; Kyoto's machiya (and, in the Kyoto preset, its houses and shops) are `machiya`;
// shrines, temples and schools keep the Model city's look.

const tag = (tags: readonly (readonly [string, string])[], key: string) =>
  tags.find(([k]) => k === key)?.[1];
const themesOf = (g: ReturnType<typeof generate>) =>
  new Set(g.buildings.map((b) => tag(b.tags, 'building:architecture')));

test(
  'T574 sprawl: houses are sprawl, other roles have no theme',
  () => {
    const g = generate({ morphology: 'sprawl', seed: 1, styleSeed: 1, sizeM: 600 });
    const houses = g.buildings.filter((b) => b.role === 'house');
    expect(houses.length).toBeGreaterThan(10);
    for (const b of g.buildings)
      expect(tag(b.tags, 'building:architecture')).toBe(b.role === 'house' ? 'sprawl' : undefined);
  },
  limit(60_000),
);

test(
  'T574 Tokyo residential writes tokyo and no machiya; the Kyoto preset writes machiya',
  () => {
    const tokyo = generate({ morphology: 'japanese', seed: 1, styleSeed: 1, sizeM: 500 });
    expect(themesOf(tokyo).has('tokyo')).toBe(true);
    expect(themesOf(tokyo).has('machiya')).toBe(false);
    const kyoto = generate({
      morphology: 'japanese',
      seed: 1,
      styleSeed: 1,
      sizeM: 500,
      params: japanese.presets!['Kyoto machiya'],
    });
    expect(themesOf(kyoto).has('machiya')).toBe(true);
    for (const b of kyoto.buildings) {
      const theme = tag(b.tags, 'building:architecture');
      if (['school', 'church', 'shrine'].includes(b.role)) expect(theme).toBeUndefined();
      if (b.role === 'townhouse' || b.role === 'house') expect(theme).toBe('machiya');
    }
  },
  limit(90_000),
);

test('T574 the themed roles leave the walls to the theme', () => {
  const g = generate({ morphology: 'japanese', seed: 1, styleSeed: 1, sizeM: 500 });
  for (const b of g.buildings.filter((b) => b.role === 'house')) {
    expect(tag(b.tags, 'building:material')).toBeUndefined();
    expect(tag(b.tags, 'building:colour')).toBeUndefined();
  }
});

test('T574 Kyoto machiya roofs run parallel to the street (hirairi)', () => {
  const g = generate({
    morphology: 'japanese',
    seed: 1,
    styleSeed: 1,
    sizeM: 500,
    params: japanese.presets!['Kyoto machiya'],
  });
  const rows = g.buildings.filter((b) => b.role === 'townhouse');
  expect(rows.length).toBeGreaterThan(5);
  for (const b of rows) expect(tag(b.tags, 'roof:orientation')).toBe('across');
});

test('T574 the US grid: every building is us-grid, its apartments and shops leave walls and roofs to the theme', () => {
  const g = generate({ morphology: 'grid', seed: 1, styleSeed: 1, sizeM: 500 });
  const flats = g.buildings.filter((b) => b.role === 'apartments' || b.role === 'shop');
  expect(flats.length).toBeGreaterThan(5);
  for (const b of g.buildings) expect(tag(b.tags, 'building:architecture')).toBe('us-grid');
  for (const b of flats)
    for (const k of ['building:material', 'building:colour', 'roof:material', 'roof:colour'])
      expect(tag(b.tags, k), `${b.role} ${k}`).toBeUndefined();
});
