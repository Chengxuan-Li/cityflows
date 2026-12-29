// Prototype (not for main): the jobs a worker knows, by the `type` of the message that asks for
// one. A new job is a file of its own and a line here.
import { cacheClear, cacheStats } from './cache';
import { build } from './job-build';
import { coarse } from './job-coarse';
import { detail } from './job-detail';
import { rebuild } from './job-rebuild';
import { post } from './worker-data';

export interface CacheJob {
  type: 'cache';
  op: 'clear' | 'stats';
  id: number;
}

/** Empties the store of generated tiles if asked to, and posts what it holds. */
async function cache(job: CacheJob) {
  if (job.op === 'clear') await cacheClear();
  post({ type: 'cache', id: job.id, stats: await cacheStats() });
}

/** Each job posts its own results; one that throws is answered with an `error` (worker.ts). */
export const jobs: { [type: string]: (job: never) => Promise<void> } = {
  build,
  detail,
  coarse,
  rebuild,
  cache,
};
