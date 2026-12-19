import { walkOfInput, walkReply, type WalkInput, type WalkReply } from '../network/walk-wire';

/** Traffic cells, Track 4: a worker that compiles a city's pedestrian graph while the page does
 * other work (`compileWalkInWorker`); it posts the graph once and is ended. */
export type WalkWorkerReply =
  | {
      type: 'walk';
      reply: WalkReply;
      /** When the post was in, the graph compiled and packed (ms since the epoch). */
      times: [received: number, compiled: number, packed: number];
    }
  | { type: 'error'; message: string };

const now = () => performance.timeOrigin + performance.now();

self.onmessage = ({ data }: MessageEvent<WalkInput>) => {
  let message: WalkWorkerReply,
    transfer: Transferable[] = [];
  const received = now();
  try {
    const walk = walkOfInput(data);
    const compiled = now();
    const packed = walkReply(walk);
    message = { type: 'walk', reply: packed.reply, times: [received, compiled, now()] };
    transfer = packed.transfer;
  } catch (error) {
    message = { type: 'error', message: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(message, { transfer });
};
