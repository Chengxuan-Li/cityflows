// Prototype (not for main): the worker that makes tiles. It hands each message to the job it names
// (jobs.ts) and the main thread's answers to the loaders that wait for them (worker-data.ts).
/// <reference lib="webworker" />
import { cancelJob, cancelledMessage, isCancelled, jobEnded, jobStarted } from './cancel';
import { GROUND_CELLS } from './ground';
import { jobs } from './jobs';
import { IDLE_MS, sweep } from './sweep';
import { storing, takeNews, type StoreMessage } from './stored';
import { NetworkFailure, answered, forgetTiles, post, type HaveMessage } from './worker-data';

export type { BuildJob, Packed, TileStats } from './job-build';
export type { DetailJob, DetailTimes } from './job-detail';

// Sign and surface textures draw on a canvas element; a worker has none.
const scope = globalThis as unknown as { document?: unknown };
scope.document ??= { createElement: () => new OffscreenCanvas(1, 1) };

/** Runs out once there is no next job. */
let idle: ReturnType<typeof setTimeout> | undefined;

self.onmessage = async (event: MessageEvent) => {
  const message = event.data as { type: string; id: number };
  if (message.type === 'have') return answered(message as HaveMessage);
  if (message.type === 'cancel') return cancelJob(message.id);
  clearTimeout(idle);
  jobStarted(message.id);
  try {
    await storing();
    const job = jobs[message.type];
    if (!job) throw new Error(`unknown job: ${message.type}`);
    await job(message as never);
  } catch (error) {
    // A cancelled job may also stop on a request that was refused.
    if (isCancelled(message.id)) post(cancelledMessage(message.id));
    else {
      const { stack } = (error ?? {}) as Partial<Error>;
      // Late: the heights did not come, which says nothing about the tile.
      const late = error instanceof NetworkFailure;
      post({ type: 'error', id: message.id, message: String(stack ?? error), late });
    }
  } finally {
    jobEnded(message.id);
    forgetTiles();
    idle = setTimeout(sweep, IDLE_MS);
    const news = takeNews();
    if (news) post({ type: 'store', id: message.id, news } satisfies StoreMessage);
  }
};

export { GROUND_CELLS };
