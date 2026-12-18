import type { Comparison } from '../../importers/reference/targets';

/**
 * TASK-564: the lead's calibration gate for a generated town against its morphology's targets
 * (TASK-562): in range on at least `PASS_SHARE` of the checked measures and on every core one.
 */
export const PASS_SHARE = 0.85;
export const CORE_METRICS = [
  'block.areaM2.p50',
  'junction.perKm2',
  'plot.areaM2.p50',
  'building.footprintM2.p50',
  'building.groundCoverage',
  'building.attachedShare',
];

/**
 * TASK-575: the gate's runs from `--only`: `<morphology>` or `<morphology>:<preset>`, split on
 * '|' where the text has one, else on ',' with a preset's own commas kept: from each
 * `<morphology>:` on, the longest run of pieces that is one of the morphology's preset names
 * (`superblock:Eixample, not calmed`). A preset no morphology has is an error.
 */
export function parseRuns(text: string, presetNames: (morphology: string) => string[]): string[] {
  const runs: string[] = [];
  if (text.includes('|')) runs.push(...text.split('|'));
  else {
    const pieces = text.split(',');
    for (let i = 0; i < pieces.length; i++) {
      let run = pieces[i]!;
      const colon = run.indexOf(':');
      if (colon >= 0) {
        const names = presetNames(run.slice(0, colon).trim());
        let joined = run;
        for (let j = i; j < pieces.length; j++) {
          if (j > i) joined += `,${pieces[j]}`;
          if (names.includes(joined.slice(colon + 1).trim())) [run, i] = [joined, j];
        }
      }
      runs.push(run);
    }
  }
  return runs
    .map((r) => r.trim())
    .filter((r) => r.length > 0)
    .map((r) => {
      const colon = r.indexOf(':');
      if (colon < 0) return r;
      const [id, preset] = [r.slice(0, colon).trim(), r.slice(colon + 1).trim()];
      if (!presetNames(id).includes(preset)) throw new RangeError(`No preset "${preset}" of ${id}`);
      return `${id}:${preset}`;
    });
}

export function gatePasses(check: Comparison): boolean {
  return (
    check.passed >= PASS_SHARE * check.checked &&
    check.metrics.every((m) => m.pass || m.unreliable || !CORE_METRICS.includes(m.key))
  );
}
