import { GEN_REQUEST_KIND, runGenRequest } from './gen-buildings';
import { decodeTiled } from './format';
import { createTileHandler, transferables, type FromWorker, type ToWorker } from './tile-protocol';

/**
 * TASK-714 (a test): a decode worker that also makes buildings. The core's handler
 * (tile-protocol.ts) answers every request but one kind: a `tiled` request whose file is a
 * block's generation request (gen-buildings.ts `GEN_REQUEST_KIND`, not gzipped) is answered with
 * the block's generated near tile and roofs tile (`GenResult`). The core's worker cannot import
 * the generator (render3d: core-imports.test.ts), so this one stands beside it; gen-view.ts makes
 * a pool of them with the core's pool (tile-decoder.ts `makeWorker`).
 */

const post = (message: FromWorker, transfer: Transferable[]) =>
  self.postMessage(message, { transfer });
const core = createTileHandler(post);
/** The generation requests running, and those cancelled while they ran. */
const running = new Set<number>();
const cancelled = new Set<number>();

/** Whether the bytes are a generation request (a container file of that kind, not gzipped). */
function isRequest(bytes: Uint8Array) {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return false;
  try {
    return decodeTiled(bytes).kind === GEN_REQUEST_KIND;
  } catch {
    return false;
  }
}

async function handle(message: ToWorker) {
  if (message.type === 'cancel') {
    if (running.has(message.id)) cancelled.add(message.id);
    return core(message);
  }
  if (message.kind !== 'tiled' || !isRequest(message.bytes)) return core(message);
  const { id, kind } = message;
  running.add(id);
  try {
    const t0 = performance.now();
    const value = await runGenRequest(message.bytes);
    if (cancelled.delete(id)) return post({ type: 'dropped', id }, []);
    // `value` is the app kind's answer (GenResult), carried as the `tiled` kind's value.
    post(
      {
        type: 'done',
        id,
        kind,
        value: value as never,
        ms: { gunzip: 0, decode: performance.now() - t0 },
      },
      transferables(value),
    );
  } catch (e) {
    const error = e instanceof Error ? e : new Error(String(e));
    post({ type: 'error', id, name: error.name, message: error.message }, []);
  } finally {
    running.delete(id);
    cancelled.delete(id);
  }
}

self.addEventListener('message', ({ data }: MessageEvent<ToWorker>) => void handle(data));
post({ type: 'ready' }, []);
