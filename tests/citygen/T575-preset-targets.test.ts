import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { morphologyOf } from '../../src/citygen/morphology/generate';
import type { MorphologyId } from '../../src/citygen/morphology/types';
import { townTargetKey } from '../../src/importers/reference/targets';
import { parseRuns } from '../../src/ui/genlab/gate';
import { labTargetKey, targetsOf } from '../../src/ui/genlab/reference';
import { builtIds, defaultSettings, presetOf, withMorphology } from '../../src/ui/genlab/settings';

// TASK-575: the lab's Reference panel checks a town against the same target key as the gate
// (dev/reference/gate.ts): a preset's own targets where it has them (the Microdistrict against
// Cheryomushki's), else the morphology's; and the gate's `--only` keeps a preset name's commas.

const targets = JSON.parse(readFileSync('fixtures/reference/targets.json', 'utf8')) as Record<
  string,
  unknown
>;
const presetNames = (id: string) => Object.keys(morphologyOf(id as MorphologyId).presets ?? {});
/** The gate's key for a run, as dev/reference/gate.ts reads it without `--targets`. */
const gateKey = (run: string) => {
  const [parsed] = parseRuns(run, presetNames);
  const colon = parsed!.indexOf(':');
  const id = colon < 0 ? parsed! : parsed!.slice(0, colon);
  return townTargetKey(id, colon < 0 ? undefined : parsed!.slice(colon + 1), (k) => k in targets);
};
/** The lab's settings after choosing a preset in its Preset control. */
const chosen = (id: MorphologyId, name: string) => ({
  ...withMorphology(defaultSettings, id),
  params: { ...morphologyOf(id).presets![name]! },
});

const runs = builtIds.flatMap((id) => presetNames(id).map((name) => [id, name] as const));

describe('TASK-575 lab and gate target keys', () => {
  it('has presets to check', () => {
    expect(runs.length).toBeGreaterThan(5);
  });

  it.each(runs)('%s: %s reads the same targets in the lab and the gate', (id, name) => {
    const settings = chosen(id, name);
    expect(presetOf(settings)).toBe(name);
    const key = labTargetKey(id, presetOf(settings));
    expect(key).toBe(gateKey(`${id}:${name}`));
    expect(targetsOf(id, presetOf(settings))).toBe(targetsOf(id, name));
  });

  it('gives a preset with targets of its own those targets, in both', () => {
    expect(labTargetKey('superblock', 'Microdistrict')).toBe('superblock/microdistrict');
    expect(gateKey('superblock:Microdistrict')).toBe('superblock/microdistrict');
    expect(labTargetKey('japanese', 'Kyoto machiya')).toBe('japanese/kyoto-machiya');
    expect(labTargetKey('superblock', 'Superilla (Barcelona)')).toBe('superblock');
  });

  it('reads a morphology at its defaults as the gate reads the morphology', () => {
    // A morphology's defaults may be one of its presets (superblock's are the Superilla); that
    // preset has no targets of its own, so the lab and a plain gate run agree.
    for (const id of builtIds) {
      const preset = presetOf(withMorphology(defaultSettings, id));
      expect(labTargetKey(id, preset)).toBe(gateKey(id));
      expect(gateKey(id)).toBe(id);
    }
  });
});

describe('TASK-575 gate --only', () => {
  it('keeps a preset name with a comma whole', () => {
    expect(
      parseRuns('grid,superblock:Eixample, not calmed,superblock:Microdistrict', presetNames),
    ).toEqual(['grid', 'superblock:Eixample, not calmed', 'superblock:Microdistrict']);
  });

  it('splits on | where the list has one', () => {
    expect(parseRuns('grid | superblock:Eixample, not calmed', presetNames)).toEqual([
      'grid',
      'superblock:Eixample, not calmed',
    ]);
  });

  it('reads every preset of every morphology back from one list', () => {
    const all = runs.map(([id, name]) => `${id}:${name}`);
    expect(parseRuns(all.join(','), presetNames)).toEqual(all);
  });

  it('refuses a preset the morphology does not have', () => {
    expect(() => parseRuns('superblock:Eixample', presetNames)).toThrow(RangeError);
  });
});
