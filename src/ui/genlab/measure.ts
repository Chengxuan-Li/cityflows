import { generate, generatedXml } from '../../citygen/morphology/generate';
import type { GenerateOptions } from '../../citygen/morphology/types';
import { planLonLat } from '../../citygen/xml';
import { fingerprintXml, type Fingerprint } from '../../importers/reference/fingerprint';

/** TASK-564: a generated town's fingerprint over its plan's square, as the calibration gate
 *  (dev/reference/gate.ts) and the Generation lab's worker measure it. */
export function measureTown(options: GenerateOptions): Fingerprint {
  const plan = generate(options);
  const half = plan.options.sizeM / 2;
  const sw = planLonLat(plan.country, { x: -half, y: -half });
  const ne = planLonLat(plan.country, { x: half, y: half });
  return fingerprintXml(generatedXml(plan), [sw.lon, sw.lat, ne.lon, ne.lat]);
}
