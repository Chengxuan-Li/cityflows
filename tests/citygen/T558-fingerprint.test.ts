import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import type { MorphologyId } from '../../src/citygen/morphology/types';
import { planLonLat } from '../../src/citygen/xml';
import { fingerprintXml } from '../../src/importers/reference/fingerprint';
import { compareFingerprint, type Targets } from '../../src/importers/reference/targets';
import { limit } from '../timeouts';

// TASK-558: the merge gate of the reference-first method (TASK-562). Generated towns at seeds 1
// and 2, at their references' side, fall inside their morphology's target ranges on at least 85 %
// of the measures that have a target and on every core one.

const TARGETS = JSON.parse(
  readFileSync(new URL('../../fixtures/reference/targets.json', import.meta.url), 'utf8'),
) as Record<string, Targets>;
const CORE = [
  'block.areaM2.p50',
  'junction.perKm2',
  'plot.areaM2.p50',
  'building.footprintM2.p50',
  'building.groundCoverage',
  'building.attachedShare',
];
const SIDES: Partial<Record<MorphologyId, number>> = { haussmann: 600, 'uk-terrace': 500 };

function gate(morphology: MorphologyId, seed: number, preset?: string) {
  const sizeM = SIDES[morphology]!;
  const m = morphologyOf(morphology);
  const params = preset ? { ...m.defaults, ...m.presets![preset] } : undefined;
  const g = generate({ morphology, seed, styleSeed: seed, sizeM, params });
  const half = sizeM / 2;
  const sw = planLonLat(g.country, { x: -half, y: -half });
  const ne = planLonLat(g.country, { x: half, y: half });
  const fp = fingerprintXml(generatedXml(g), [sw.lon, sw.lat, ne.lon, ne.lat]);
  return compareFingerprint(fp, TARGETS[morphology]!);
}

test.each([
  ['haussmann', 1],
  ['haussmann', 2],
  ['uk-terrace', 1],
  ['uk-terrace', 2],
  // TASK-568: the back-to-back preset, on the same (shared) terrace targets.
  ['uk-terrace', 1, 'Leeds back-to-back'],
  ['uk-terrace', 2, 'Leeds back-to-back'],
] as const)(
  '%s seed %i (%s) meets its references’ targets',
  (morphology, seed, preset?: string) => {
    const c = gate(morphology, seed, preset);
    const failed = c.metrics.filter((m) => !m.pass);
    const report = failed.map((m) => `${m.key} ${m.value?.toFixed(3)} not in ${m.lo}-${m.hi}`);
    expect(c.passed / c.checked, report.join('; ')).toBeGreaterThanOrEqual(0.85);
    expect(
      failed.filter((m) => CORE.includes(m.key)),
      report.join('; '),
    ).toEqual([]);
  },
  limit(60_000),
);
