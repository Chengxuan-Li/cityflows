// Prototype (not for main): has a worker's garbage collected as soon as a job has ended. All threads of
// a page share one JavaScript heap of about 4 GB, and V8 collects a worker's garbage when that worker
// allocates more, or some ten seconds after it fell idle: until then the 300 to 600 MB that a job left,
// a near detail up to 1 GB, lie in the way of the worker that needs the room, whose own collector cannot
// reach them.

/** So large a buffer has V8 collect the thread's garbage before the request returns (Chromium 156, in an idle
 * worker of the page: from 289 to 29 MB in 6 to 10 ms). Up to 500 MB had no such effect, 600 MB and more
 * had, so that this is more than is needed there; at Shinjuku only 256 MB was tried beside it. */
const NUDGE_BYTES = 2.2e9;

/** Collects this worker's garbage, in the engines that heed it: a page may not ask for it, but V8 looks
 * for what it can free when a buffer is as large as this. The buffer is really made (Chromium refuses
 * neither this nor 4 GB), but no byte of it is touched, and it is given back at once. Where it has no
 * such effect nothing is lost but the wait. */
export function sweep() {
  try {
    const buffer = new ArrayBuffer(NUDGE_BYTES) as ArrayBuffer & {
      transfer?(bytes: number): unknown;
    };
    // Given back now, not at the next collection.
    buffer.transfer?.(0);
  } catch {
    // It could not be made. Nothing is collected where its size alone is refused.
  }
}
