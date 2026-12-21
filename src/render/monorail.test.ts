import { expect, test } from 'vitest';
import type { ContextFeature } from '../schema';
import { drawMonorail, monorailBands, monorailDeckM } from './monorail';

const line = (extra: Partial<Extract<ContextFeature, { kind: 'line' }>>): ContextFeature => ({
  kind: 'line',
  class: 'monorail',
  line: [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ],
  ...extra,
});

test('a guideway band is its deck width at its bridge layer, at least 1, else at grade', () => {
  const features: ContextFeature[] = [
    line({ bridge: true, layer: 2 }),
    line({ bridge: true }),
    line({ layer: 1, widthM: 5 }),
    { kind: 'line', class: 'rail', line: [] },
  ];
  expect(monorailBands(features).map(({ grade, widthM }) => ({ grade, widthM }))).toEqual([
    { grade: 2, widthM: monorailDeckM },
    { grade: 1, widthM: monorailDeckM },
    { grade: 0, widthM: 5 },
  ]);
  expect([...drawMonorail(features).keys()].sort()).toEqual([0, 1, 2]);
  expect(drawMonorail([]).size).toBe(0);
});
