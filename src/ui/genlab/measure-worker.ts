/// <reference lib="webworker" />
import type { GenerateOptions } from '../../citygen/morphology/types';
import type { Fingerprint } from '../../importers/reference/fingerprint';
import { measureTown } from './measure';

// TASK-564: the Generation lab's fingerprint of a generated town, off the main thread: the town
// generated again from its options, written as OSM and measured over its square.

export interface MeasureRequest {
  id: number;
  options: GenerateOptions;
}

export type MeasureReply =
  { id: number; ok: true; fingerprint: Fingerprint } | { id: number; ok: false; message: string };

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
