// Prototype (not for main): has a worker's garbage collected as soon as a job has ended. All threads of
// a page share one JavaScript heap of about 4 GB, and V8 collects a worker's garbage when that worker
// allocates more, or some ten seconds after it fell idle: until then the 300 to 600 MB that a job left,
// a near detail up to 1 GB, lie in the way of the worker that needs the room, whose own collector cannot
// reach them.

/** Over half of V8's largest heap, bytes: a buffer that takes a thread's buffers past that has V8 collect
 * at once. With 256 MB it did not (Chromium 149, at Shinjuku). */
const NUDGE_BYTES = 2.2e9;

/** Collects this worker's garbage, in the engines that heed it: a page may not ask for it, but V8 looks
 * for what it can free when a buffer is as large as this. No byte of it is touched, and it is given back
 * at once. Where it has no such effect nothing is lost but the wait. */
export function sweep() {
  try {
    const buffer = new ArrayBuffer(NUDGE_BYTES) as ArrayBuffer & {
      transfer?(bytes: number): unknown;
    };
    // Given back now, not at the next collection.
    buffer.transfer?.(0);
  } catch {
    // No room for the buffer: V8 has collected before it said so.
  }
}
