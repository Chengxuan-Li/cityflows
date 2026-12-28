import { createTileHandler, type FromWorker, type ToWorker } from './tile-protocol';

/**
 * The tile decode worker (TASK-704; docs/decisions/2026-12-28-shared-basis.md, "The decode
 * worker"): tile-protocol.ts's handler on this worker's messages. Made by tile-decoder.ts.
 * (`worker.ts` is Frankfurt's traffic worker.)
 */

const post = (message: FromWorker, transfer: Transferable[]) =>
  self.postMessage(message, { transfer });
const handle = createTileHandler(post);

self.addEventListener('message', ({ data }: MessageEvent<ToWorker>) => void handle(data));
post({ type: 'ready' }, []);
