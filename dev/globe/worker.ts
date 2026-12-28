// Prototype (not for main): the worker that makes tiles. It hands each message to the job it names
// (jobs.ts) and the main thread's answers to the loaders that wait for them (worker-data.ts).
/// <reference lib="webworker" />
import { GROUND_CELLS } from './ground';
import { jobs } from './jobs';
import { answered, post } from './worker-data';

export type { BuildJob, Packed, TileStats } from './job-build';
export type { DetailJob, DetailTimes } from './job-detail';

// Sign and surface textures draw on a canvas element; a worker has none.
const scope = globalThis as unknown as { document?: unknown };
scope.document ??= { createElement: () => new OffscreenCanvas(1, 1) };

self.onmessage = async (event: MessageEvent) => {
  const message = event.data as { type: string; id: number; data?: ArrayBuffer };
  if (message.type === 'have') return answered(message.id, message.data);
  try {
    const job = jobs[message.type];
    if (!job) throw new Error(`unknown job: ${message.type}`);
    await job(message as never);
  } catch (error) {
    post({ type: 'error', id: message.id, message: String((error as Error)?.stack ?? error) });
  }
};

export { GROUND_CELLS };
