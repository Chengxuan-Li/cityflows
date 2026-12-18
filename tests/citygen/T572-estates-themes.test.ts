import { expect, test } from 'vitest';
import { generate, morphologyOf } from '../../src/citygen/morphology/generate';
import type { MorphologyId } from '../../src/citygen/morphology/types';
import { limit } from '../timeouts';

// TASK-572: which preset draws which estate theme (docs/tasks/TASK-572.md).

const tag = (tags: readonly (readonly [string, string])[], key: string) =>
  tags.find(([k]) => k === key)?.[1];

const themesOf = (morphology: MorphologyId, preset: string) => {
  const presets = morphologyOf(morphology).presets ?? {};
  const g = generate({ morphology, seed: 1, styleSeed: 1, sizeM: 500, params: presets[preset] });
  const out = new Map<string, number>();
  for (const b of g.buildings) {
    const t = tag(b.tags, 'building:architecture') ?? 'none';
    out.set(t, (out.get(t) ?? 0) + 1);
  }
  return out;
};

test.each<[MorphologyId, string, string]>([
  ['grid', 'Eixample', 'eixample'],
  ['superblock', 'Superilla (Barcelona)', 'eixample'],
  ['superblock', 'Eixample, not calmed', 'eixample'],
  ['superblock', 'Microdistrict', 'microdistrict'],
  ['superblock', 'Work-unit superblock (China)', 'microdistrict'],
  ['gated', 'HDB precinct (Singapore)', 'hdb'],
  ['gated', 'Singapore condominium', 'condo'],
  ['gated', 'Chinese xiaoqu', 'xiaoqu'],
  ['gated', 'Xiaoqu in rows', 'xiaoqu'],
])(
  'T572 %s / %s draws the %s theme on its blocks',
  (morphology, preset, theme) => {
    const found = themesOf(morphology, preset);
    expect(found.get(theme) ?? 0).toBeGreaterThan(3);
    // No other estate theme on it.
    for (const other of ['eixample', 'microdistrict', 'hdb', 'condo', 'xiaoqu'])
      if (other !== theme) expect(found.get(other) ?? 0, other).toBe(0);
  },
  limit(60_000),
);
