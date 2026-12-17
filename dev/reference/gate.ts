import { readFileSync, writeFileSync } from 'node:fs';
import { generate, generatedXml, morphologyOf } from '../../src/citygen/morphology/generate';
import type { MorphologyId } from '../../src/citygen/morphology/types';
import { planLonLat } from '../../src/citygen/xml';
import { fingerprintXml, type Bbox } from '../../src/importers/reference/fingerprint';
import { compareFingerprint, type Targets } from '../../src/importers/reference/targets';
import { CORE_METRICS, gatePasses } from '../../src/ui/genlab/gate';

// TASK-564: the calibration gate. Each morphology (and preset) at its references' side, seeds
// 1 and 2 by default, fingerprinted over the study square and checked against
// fixtures/reference/targets.json: a run passes on 85 % of the checked measures and on every core
// one (CORE_METRICS). Prints a table and writes the comparisons as JSON.
//
//   node --experimental-strip-types --import ./bench/register.ts dev/reference/gate.ts
//        [--only grid,medieval:Eixample] [--seeds 1,2] [--out <file.json>]

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const targets = JSON.parse(readFileSync('fixtures/reference/targets.json', 'utf8')) as Record<
  string,
  Targets
>;
const manifest = JSON.parse(readFileSync('fixtures/reference/manifest.json', 'utf8')) as {
  areas: { id: string; morphology: string; sizeM: number }[];
};
const seeds = (opt('seeds') ?? '1,2').split(',').map(Number);
const runs = (opt('only') ?? 'medieval,grid,grid:Eixample,sprawl').split(',');

const out: unknown[] = [];
const rows: string[] = [];
for (const run of runs) {
  const [id, preset] = run.split(':') as [MorphologyId, string | undefined];
  const m = morphologyOf(id);
  const ref = manifest.areas.find((a) => a.morphology === id)!;
  // The study square of the first reference.
  const sizeM = Number(opt('size') ?? 0) || ref.sizeM;
  for (const seed of seeds) {
    const started = performance.now();
    const plan = generate({
      morphology: id,
      seed,
      styleSeed: seed,
      sizeM,
      params: preset ? m.presets?.[preset] : undefined,
    });
    const half = plan.options.sizeM / 2;
    const sw = planLonLat(plan.country, { x: -half, y: -half });
    const ne = planLonLat(plan.country, { x: half, y: half });
    const fp = fingerprintXml(generatedXml(plan), [sw.lon, sw.lat, ne.lon, ne.lat]);
    const check = compareFingerprint(fp, targets[id]!);
    const core = check.metrics.filter((x) => CORE_METRICS.includes(x.key));
    const ok = gatePasses(check);
    const ms = Math.round(performance.now() - started);
    rows.push(
      `\n${run} seed ${seed} (${sizeM} m, ${ms} ms): ${check.passed}/${check.checked}` +
        `, core ${core.filter((x) => x.pass).length}/${core.length} ${ok ? 'PASS' : 'FAIL'}`,
    );
    for (const x of check.metrics) {
      const label = x.key;
      const v = x.value === null ? 'none' : String(Math.round(x.value * 1000) / 1000);
      rows.push(
        `  ${x.pass ? ' ' : 'x'} ${CORE_METRICS.includes(x.key) ? '*' : ' '} ${label.padEnd(32)} ${v.padStart(9)}  [${x.lo} – ${x.hi}]`,
      );
    }
    out.push({ run, seed, sizeM, ok, ...check });
  }
}
console.log(rows.join('\n'));
const file = opt('out');
if (file) writeFileSync(file, JSON.stringify(out, null, 1));

