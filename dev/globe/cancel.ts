// Prototype (not for main): how a worker learns that a job it is on is no longer wanted. The main
// thread posts a `cancel` message (queue.ts says when); the job asks between its stages.
//
// A worker reads its messages only when it is back in its event loop, so a job that runs from one
// stage to the next without a pause never sees the message. `checkpoint` makes that pause.

/** To a worker: the job is no longer wanted. */
export interface CancelMessage {
  type: 'cancel';
  id: number;
}
export const cancelMessage = (id: number): CancelMessage => ({ type: 'cancel', id });

/** From a worker: the job stopped early. Every job is answered, since the worker gets no other
 * until then. */
export interface CancelledMessage {
  type: 'cancelled';
  id: number;
}
export const cancelledMessage = (id: number): CancelledMessage => ({ type: 'cancelled', id });

/** Thrown out of a job by `checkpoint`. */
export class JobCancelled extends Error {
  constructor(readonly id: number) {
    super(`job ${id} cancelled`);
    this.name = 'JobCancelled';
  }
}

/** The jobs this worker is on, and those of them that are cancelled. */
const running = new Set<number>();
const cancelled = new Set<number>();
/** A job starts. */
export const jobStarted = (id: number) => void running.add(id);
/** A job ended, however it did. */
export function jobEnded(id: number) {
  running.delete(id);
  cancelled.delete(id);
}
/** A `cancel` message came in. One that crossed the job's last result is ignored. */
export function cancelJob(id: number) {
  if (running.has(id)) cancelled.add(id);
}
/** Whether a job is cancelled, as far as the messages read so far tell. */
export const isCancelled = (id: number) => cancelled.has(id);

/** Back to the event loop once. (A timer would do, but nested ones wait 4 ms or more.) */
const pause = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(undefined);
  });

/** Between two stages of a job: reads the messages that wait, and throws `JobCancelled` if the job
 * is no longer wanted. */
export async function checkpoint(id: number) {
  await pause();
  if (cancelled.has(id)) throw new JobCancelled(id);
}
