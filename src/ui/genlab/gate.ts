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

export function gatePasses(check: Comparison): boolean {
  return (
    check.passed >= PASS_SHARE * check.checked &&
    check.metrics.every((m) => m.pass || m.unreliable || !CORE_METRICS.includes(m.key))
  );
}
