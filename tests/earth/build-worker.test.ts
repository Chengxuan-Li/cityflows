import { Worker } from 'node:worker_threads';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import type { BuildReply, BuildRequest } from '../../src/earth/contract';
import { current } from '../../src/earth/rules';
import { street, tile } from './made-up';

// The worker's own file, bundled as the site bundles it and run on a thread of its own, where
// there is no page: what it reaches for in vain fails here.
let code: string, worker: Worker;
const replies: BuildReply[] = [];
const post = (request: BuildRequest) => worker.postMessage(request);

beforeAll(async () => {
  const made = (await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, rollupOptions: { input: 'src/earth/build.worker.ts' } },
  })) as Rolldown.RolldownOutput;
  expect(made.output.length).toBe(1);
  code = made.output[0].code;
  worker = new Worker(
    `const { parentPort } = require('node:worker_threads');
     globalThis.self = globalThis;
     globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
     parentPort.on('message', (data) => self.onmessage({ data }));
     ${code}`,
    { eval: true },
  );
  worker.on('message', (reply: BuildReply) => replies.push(reply));
}, 60_000);
afterAll(() => worker.terminate());

describe('build.worker.ts, bundled and started', () => {
  it('builds the same bytes as a call, and drops what is cancelled', async () => {
    post({ type: 'build', job: 1, features: tile(street), rules: current });
    post({ type: 'build', job: 2, features: tile(street), rules: current });
    post({ type: 'cancel', job: 2 });
    post({
      ...{ type: 'build', job: 3, features: tile(street), rules: current },
      options: { detail: 'light' },
    });
    await expect.poll(() => replies.at(-1)?.job, { timeout: 20_000 }).toBe(3);
    const [first] = replies,
      last = replies.at(-1)!;
    if (first?.type !== 'built') throw new Error(JSON.stringify(first));
    expect(first.built).toEqual(buildTile(tile(street), current));
    if (last.type !== 'built') throw new Error(JSON.stringify(last));
    expect(last.built).toEqual(buildTile(tile(street), current, { detail: 'light' }));
    expect(first.ms).toBeGreaterThan(0);
    // Job 2 may be done before the cancel is read; job 3 is not.
    expect(replies.map(({ job }) => job).filter((job) => job !== 2)).toEqual([1, 3]);
  });

  it('carries nothing of the 2D map', () => {
    expect(code).not.toMatch(/pixi/i);
  });
});
