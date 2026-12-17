/// <reference lib="webworker" />
import { generate, generatedXml } from '../../citygen/morphology/generate';
import type { GenerateOptions } from '../../citygen/morphology/types';
import { planLonLat } from '../../citygen/xml';
import { fingerprintXml, type Fingerprint } from '../../importers/reference/fingerprint';

// TASK-564: the Generation lab's fingerprint of a generated town, off the main thread: the town
// generated again from its options, written as OSM and measured over its square, as the
// calibration gate (dev/reference/gate.ts) measures it.

export interface MeasureRequest {
  id: number;
  options: GenerateOptions;
}

export type MeasureReply =
  { id: number; ok: true; fingerprint: Fingerprint } | { id: number; ok: false; message: string };

/** A town's fingerprint over its plan's square. */
export function measureTown(options: GenerateOptions): Fingerprint {
  const plan = generate(options);
  const half = plan.options.sizeM / 2;
  const sw = planLonLat(plan.country, { x: -half, y: -half });
  const ne = planLonLat(plan.country, { x: half, y: half });
  return fingerprintXml(generatedXml(plan), [sw.lon, sw.lat, ne.lon, ne.lat]);
}

self.onmessage = (event: MessageEvent<MeasureRequest>) => {
  const { id, options } = event.data;
  let reply: MeasureReply;
  try {
    reply = { id, ok: true, fingerprint: measureTown(options) };
  } catch (error) {
    reply = { id, ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(reply);
};
