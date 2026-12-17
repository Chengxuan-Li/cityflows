import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MorphologyId } from '../../src/citygen/morphology/types';
import {
  compareFingerprint,
  UNRELIABLE_METRICS,
  type Targets,
} from '../../src/importers/reference/targets';
import { CORE_METRICS, gatePasses } from '../../src/ui/genlab/gate';
import { measureTown } from '../../src/ui/genlab/measure';
import { ENTRANCE_CLEAR_M } from '../../src/citygen/morphology/greenery-ground';
import { ENTRANCE_CLEAR_M as RENDER_ENTRANCE_CLEAR_M } from '../../src/render/vegetation';
import { referencesOf } from '../../src/ui/genlab/reference';
import { parseSettings } from '../../src/ui/genlab/settings';

// TASK-564: the calibrated morphologies pass the lead's gate against their references
// (TASK-562's fixtures/reference/targets.json) at their references' side: 85 % of the checked
// measures and every core one in range. Seed 1 here; dev/reference/gate.ts runs seeds 1 and 2.

const targets = JSON.parse(readFileSync('fixtures/reference/targets.json', 'utf8')) as Record<
  string,
  Targets
>;

describe('T564 calibration', () => {
  it('keeps street trees off entrances as far as the renderer does', () => {
    // src/citygen may not import the renderer: the generator's copy must stay the renderer's.
    expect(ENTRANCE_CLEAR_M).toBe(RENDER_ENTRANCE_CLEAR_M);
  });
  it('leaves the unreliable measures out of the count, with their reason', () => {
    // Lead's decision: Plano's references map no garden trees, so sprawl's trees are shown only.
    expect(targets.sprawl!['tree.perKm2']!.unreliable).toBe(
      UNRELIABLE_METRICS.sprawl!['tree.perKm2'],
    );
    const fp = measureTown({ morphology: 'sprawl', seed: 1, styleSeed: 1, sizeM: 1000 });
    const check = compareFingerprint(fp, targets.sprawl!);
    const trees = check.metrics.find((m) => m.key === 'tree.perKm2')!;
    expect(trees.unreliable).toBe('references do not map garden trees');
    expect(check.checked).toBe(check.metrics.length - 1);
  });
  for (const morphology of ['medieval', 'grid', 'sprawl'] as MorphologyId[]) {
    it(`${morphology}, seed 1, passes the gate`, () => {
      const sizeM = referencesOf(morphology)[0]!.sizeM;
      const fp = measureTown({ morphology, seed: 1, styleSeed: 1, sizeM });
      const check = compareFingerprint(fp, targets[morphology]!);
      const failed = check.metrics.filter((m) => !m.pass).map((m) => m.key);
      expect(
        failed.filter((k) => CORE_METRICS.includes(k)),
        'core measures',
      ).toEqual([]);
      expect(gatePasses(check), `out of range: ${failed.join(', ')}`).toBe(true);
    });
  }

  it("keeps the lab's reference to the morphology's own areas", () => {
    expect(referencesOf('medieval').map((a) => a.id)).toEqual([
      'regensburg-altstadt',
      'siena-centro',
    ]);
    expect(parseSettings({ morphology: 'medieval', reference: 'siena-centro' }).reference).toBe(
      'siena-centro',
    );
    expect(parseSettings({ morphology: 'grid', reference: 'siena-centro' }).reference).toBeNull();
  });
});
