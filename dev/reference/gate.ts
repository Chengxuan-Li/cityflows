import { readFileSync, writeFileSync } from 'node:fs';
import { morphologyOf } from '../../src/citygen/morphology/generate';
import type { MorphologyId } from '../../src/citygen/morphology/types';
import {
  compareFingerprint,
  townTargetKey,
  type Targets,
} from '../../src/importers/reference/targets';
import { CORE_METRICS, gatePasses, parseRuns } from '../../src/ui/genlab/gate';
import { measureTown } from '../../src/ui/genlab/measure';

// TASK-564: the calibration gate. Each morphology (and preset) at its references' side, seeds
// 1 and 2 by default, fingerprinted over the study square and checked against
// fixtures/reference/targets.json: a run passes on 85 % of the checked measures and on every core
// one (CORE_METRICS); a measure marked unreliable (`UNRELIABLE_METRICS`) is printed with '-' and
// its reason, and not checked. Prints a table and writes the comparisons as JSON.
//
//   node --experimental-strip-types --import ./bench/register.ts dev/reference/gate.ts
//        [--only grid,medieval:Eixample] [--seeds 1,2] [--out <file.json>]
//
// `--only` splits on ',' and keeps a preset name's own commas (`superblock:Eixample, not calmed`);
// '|' splits instead where the list has one (`grid|superblock:Eixample, not calmed`).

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
  areas: { id: string; morphology: string; targets?: string; sizeM: number }[];
};
const seeds = (opt('seeds') ?? '1,2').split(',').map(Number);
const runs = parseRuns(opt('only') ?? 'medieval,grid,grid:Eixample,sprawl', (id) =>
  Object.keys(morphologyOf(id as MorphologyId).presets ?? {}),
);

const out: unknown[] = [];
const rows: string[] = [];
for (const run of runs) {
  const colon = run.indexOf(':');
  const id = (colon < 0 ? run : run.slice(0, colon)) as MorphologyId;
  const preset = colon < 0 ? undefined : run.slice(colon + 1);
  const m = morphologyOf(id);
  // TASK-567: a preset with its own targets (`superblock/microdistrict`) is checked against them
  // (TASK-575: the lab's rule, `townTargetKey`); `--targets <key>` checks every run against that
  // key (the Eixample preset against Barcelona's).
  const key = opt('targets') ?? townTargetKey(id, preset, (k) => k in targets);
  const ref =
    manifest.areas.find((a) => (a.targets ?? a.morphology) === key) ??
    manifest.areas.find((a) => a.morphology === id)!;
  // The study square of the first reference.
  const sizeM = Number(opt('size') ?? 0) || ref.sizeM;
  for (const seed of seeds) {
    const started = performance.now();
    const fp = measureTown({
      morphology: id,
      seed,
      styleSeed: seed,
      sizeM,
      params: preset ? m.presets?.[preset] : undefined,
    });
    const check = compareFingerprint(fp, targets[key]!);
    const core = check.metrics.filter((x) => CORE_METRICS.includes(x.key));
    const ok = gatePasses(check);
    const ms = Math.round(performance.now() - started);
    rows.push(
      `\n${run} [${key}] seed ${seed} (${sizeM} m, ${ms} ms): ${check.passed}/${check.checked}` +
        `, core ${core.filter((x) => x.pass).length}/${core.length} ${ok ? 'PASS' : 'FAIL'}`,
    );
    for (const x of check.metrics) {
      const label = x.key;
      const v = x.value === null ? 'none' : String(Math.round(x.value * 1000) / 1000);
      rows.push(
        `  ${x.unreliable ? '-' : x.pass ? ' ' : 'x'} ${CORE_METRICS.includes(x.key) ? '*' : ' '} ${label.padEnd(32)} ${v.padStart(9)}  [${x.lo} – ${x.hi}]` +
          (x.unreliable ? `  not checked: ${x.unreliable}` : ''),
      );
    }
    out.push({ run, seed, sizeM, ok, ...check });
  }
}
console.log(rows.join('\n'));
const file = opt('out');
if (file) writeFileSync(file, JSON.stringify(out, null, 1));
