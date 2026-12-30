import type { BuildReply, BuildRequest } from '../contract';
import { unpack } from '../tiles/packed';
import { buildTile } from '.';

/** The build worker's side of the contract: jobs in the order they came, one at a time, with a turn
 * of the event loop before each, so that a `cancel` that is waiting is read before the work. */
export function answer(reply: (message: BuildReply, transfer: ArrayBuffer[]) => void) {
  const waiting = new Map<number, Extract<BuildRequest, { type: 'build' }>>();
  let turn = false;
  const next = () => {
    if (turn || !waiting.size) return;
    turn = true;
    setTimeout(() => {
      turn = false;
      const first = waiting.values().next().value;
      if (first) {
        waiting.delete(first.job);
        run(first);
      }
      next();
    }, 0);
  };
  const run = ({ job, features, rules, options }: Extract<BuildRequest, { type: 'build' }>) => {
    const start = performance.now();
    try {
      const built = buildTile(unpack(features), rules, options);
      reply({ type: 'built', job, built, ms: performance.now() - start }, built.transfer);
    } catch (error) {
      reply({ type: 'failed', job, error: String(error) }, []);
    }
  };
  return ({ data }: { data: BuildRequest }) => {
    if (data.type === 'cancel') waiting.delete(data.job);
    else waiting.set(data.job, data);
    next();
  };
}
