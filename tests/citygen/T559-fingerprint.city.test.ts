import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import { planLonLat } from '../../src/citygen/xml';
import { fingerprintXml } from '../../src/importers/reference/fingerprint';
import { compareFingerprint, type Targets } from '../../src/importers/reference/targets';
import { limit } from '../timeouts';

// TASK-559's gate: at seeds 1 and 2, each town measures inside its references' target ranges
// (fixtures/reference/targets.json, TASK-562) on at least 85 % of the metrics that have one, and
// on every core metric.

const CORE = [
  'block.areaM2.p50',
  'junction.perKm2',
  'plot.areaM2.p50',
  'building.footprintM2.p50',
  'building.groundCoverage',
  'building.attachedShare',
];
const targets = JSON.parse(readFileSync('fixtures/reference/targets.json', 'utf8')) as Record<
  string,
  Targets
>;

test.each([
  ['uk-postwar', 1],
  ['uk-postwar', 2],
  ['japanese', 1],
  ['japanese', 2],
] as const)(
  '%s at seed %i measures like its references',
  (id, seed) => {
    const g = generate({ morphology: id, seed, styleSeed: seed, sizeM: morphologyOf(id).sizeM });
    const half = g.options.sizeM / 2;
    const sw = planLonLat(g.country, { x: -half, y: -half }),
      ne = planLonLat(g.country, { x: half, y: half });
    const fp = fingerprintXml(generatedXml(g), [sw.lon, sw.lat, ne.lon, ne.lat]);
    const c = compareFingerprint(fp, targets[id]!);
    const failed = c.metrics.filter((m) => !m.pass).map((m) => `${m.key} ${m.value}`);
    expect(c.passed / c.checked, failed.join(', ')).toBeGreaterThanOrEqual(0.85);
    for (const key of CORE) expect(c.metrics.find((m) => m.key === key)?.pass, key).toBe(true);
  },
  limit(120_000),
);
