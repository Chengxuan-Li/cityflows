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
  // TASK-568: the Kyoto preset against Nishijin alone.
  ['japanese', 1, 'Kyoto machiya'],
  ['japanese', 2, 'Kyoto machiya'],
] as const)(
  '%s at seed %i (%s) measures like its references',
  (id, seed, preset?: string) => {
    const m = morphologyOf(id);
    const g = generate({
      morphology: id,
      seed,
      styleSeed: seed,
      sizeM: m.sizeM,
      params: preset ? { ...m.defaults, ...m.presets![preset] } : undefined,
    });
    const half = g.options.sizeM / 2;
    const sw = planLonLat(g.country, { x: -half, y: -half }),
      ne = planLonLat(g.country, { x: half, y: half });
    const fp = fingerprintXml(generatedXml(g), [sw.lon, sw.lat, ne.lon, ne.lat]);
    const key = preset ? `${id}/${preset.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : id;
    const c = compareFingerprint(fp, targets[key]!);
    const failed = c.metrics.filter((m) => !m.pass).map((m) => `${m.key} ${m.value}`);
    expect(c.passed / c.checked, failed.join(', ')).toBeGreaterThanOrEqual(0.85);
    for (const key of CORE) expect(c.metrics.find((m) => m.key === key)?.pass, key).toBe(true);
  },
  limit(120_000),
);
