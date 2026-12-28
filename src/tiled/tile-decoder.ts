import {
  createTileHandler,
  type DecodedOf,
  type DecodeKind,
  type DecodeMs,
  type FromWorker,
  type ToWorker,
} from './tile-protocol';
import { Skipped } from './tiles';

/**
 * The main thread's side of the tile decode worker (TASK-704; docs/decisions/2026-12-28-shared-
 * basis.md, "The decode worker"): a small pool of workers (tile-worker.ts) that gunzip and decode
 * tiles and hand back plain arrays (tile-protocol.ts), which the view makes its GPU objects from
 * (three-adapter.ts).
 *
 * - The pool: up to `workers` of them (default one fewer than the cores, at most 4), each made
 *   when a request first needs it, each with one request at a time. Waiting requests go lowest
 *   priority first, in the order asked among equals; a priority may be a function, read when a
 *   worker frees (as tiles.ts reads its tasks').
 * - Cancel: a request's `signal` aborting drops it while it waits; in flight, its worker is told
 *   (it decodes no further and answers `dropped`) and its result is never delivered; its worker
 *   frees when it answers. Either way the request ends as `Skipped` (tiles.ts), as the queue's
 *   cancelled tasks do.
 * - Errors: a file that does not decode rejects its request; the worker goes on.
 * - The fallback: without `Worker` (node, tests, an old browser), or when a worker fails before it
 *   runs (its script did not load), the same handler runs on the main thread through the same
 *   queue: the same values, without the transfer.
 * - The bytes: handed over to the worker when they own their buffer (the caller's array is then
 *   detached), copied when they are a view on part of one (a range of an archive read at once) or
 *   when asked (`copy`, for bytes the caller keeps).
 */

/** What the pool needs of a worker (`webWorker` wraps a real one; `inlineWorker` runs here). */
export interface WorkerLike {
  post(message: ToWorker, transfer: Transferable[]): void;
  /** Called once, before the first post. */
  listen(onMessage: (message: FromWorker) => void, onError: (error: Error) => void): void;
  terminate(): void;
  /** Runs on the main thread: needs no `ready`, takes no transfer. */
  readonly inline?: boolean;
}

/** A module worker of tile-worker.ts, or null where there are no workers. */
export function webWorker(): WorkerLike | null {
  if (typeof Worker === 'undefined') return null;
  const worker = new Worker(new URL('./tile-worker.ts', import.meta.url), { type: 'module' });
  return {
    post: (message, transfer) => worker.postMessage(message, transfer),
    listen(onMessage, onError) {
      worker.onmessage = (event: MessageEvent<FromWorker>) => onMessage(event.data);
      worker.onerror = (event: ErrorEvent) => {
        event.preventDefault();
        onError(new Error(event.message || 'The tile worker failed'));
      };
      worker.onmessageerror = () => onError(new Error('A tile worker message did not arrive'));
    },
    terminate: () => worker.terminate(),
  };
}

/** The handler on the main thread: answers come a microtask later, never inside `post`. */
export function inlineWorker(): WorkerLike {
  let deliver: (message: FromWorker) => void = () => {};
  let closed = false;
  const handle = createTileHandler((message) => {
    void Promise.resolve().then(() => !closed && deliver(message));
  });
  return {
    inline: true,
    post: (message) => void (!closed && handle(message)),
    listen: (onMessage) => void (deliver = onMessage),
    terminate: () => void (closed = true),
  };
}

export interface TileDecoderOptions {
  /** Workers at most (default `defaultWorkers()`). */
  workers?: number;
  /** Makes a worker; null for none (then the fallback). Default `webWorker`. */
  makeWorker?: () => WorkerLike | null;
}

export interface DecodeOptions {
  /** Lower goes first (default 0); a function is read when a worker frees. */
  priority?: number | (() => number);
  signal?: AbortSignal;
  /** Hand the gzipped bytes back with the value (`gz`). */
  keepGz?: boolean;
  /** Copy the bytes rather than hand them over (the caller keeps them). */
  copy?: boolean;
}

export interface Decoded<K extends DecodeKind> {
  value: DecodedOf[K];
  ms: DecodeMs;
  gz?: Uint8Array;
  /** Decoded on the main thread (the fallback). */
  inline: boolean;
}

/** One fewer than the cores (the main thread's), at least 1, at most 4. */
export function defaultWorkers(cores = globalThis.navigator?.hardwareConcurrency) {
  return Math.max(1, Math.min(4, (cores || 4) - 1));
}

interface Job {
  id: number;
  seq: number;
  kind: DecodeKind;
  bytes: Uint8Array;
  keepGz: boolean;
  copy: boolean;
  priority: () => number;
  /** Ended for its caller (aborted): an answer for it is not delivered. */
  settled: boolean;
  resolve: (value: Decoded<DecodeKind>) => void;
  reject: (error: Error) => void;
  detach: () => void;
}

interface Slot {
  worker: WorkerLike;
  job: Job | null;
  /** It answered once (`ready` or any answer): its script runs. */
  ready: boolean;
}

export type TileDecoder = ReturnType<typeof createTileDecoder>;

export function createTileDecoder(options: TileDecoderOptions = {}) {
  const size = Math.max(1, Math.floor(options.workers ?? defaultWorkers()));
  const makeWorker = options.makeWorker ?? webWorker;
  const waiting: Job[] = [];
  const slots: Slot[] = [];
  /** No workers (none to make, or one failed before it ran): the fallback from now on. */
  let fallback = false;
  let disposed = false;
  let nextId = 1;
  /** The bytes of each request sent to a worker not yet known to run (see `failed`). */
  const retained = new WeakMap<Job, Uint8Array>();
  const stats = { done: 0, dropped: 0, errors: 0, failedWorkers: 0 };

  const finish = (job: Job) => {
    job.settled = true;
    job.detach();
  };

  function newSlot(): Slot {
    let worker: WorkerLike | null = null;
    if (!fallback) {
      try {
        worker = makeWorker();
      } catch {
        worker = null;
      }
      if (!worker) fallback = true;
    }
    worker ??= inlineWorker();
    const slot: Slot = { worker, job: null, ready: !!worker.inline };
    worker.listen(
      (message) => answer(slot, message),
      (error) => failed(slot, error),
    );
    slots.push(slot);
    return slot;
  }

  function dispatch(slot: Slot, job: Job) {
    slot.job = job;
    let bytes = job.bytes;
    const transfer: Transferable[] = [];
    if (!slot.worker.inline) {
      const owned =
        !job.copy &&
        bytes.buffer instanceof ArrayBuffer &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength;
      if (!owned) bytes = bytes.slice();
      transfer.push(bytes.buffer as ArrayBuffer);
    }
    // A worker not yet known to run may fail to start: a copy, to decode it here then.
    if (!slot.ready) retained.set(job, bytes.slice());
    // Handed over or copied: the pool keeps no hold on the caller's bytes.
    job.bytes = new Uint8Array(0);
    slot.worker.post(
      { type: 'decode', id: job.id, kind: job.kind, bytes, keepGz: job.keepGz },
      transfer,
    );
  }

  function pump() {
    while (waiting.length && !disposed) {
      let slot = slots.find((s) => !s.job);
      if (!slot) {
        if (slots.length >= size) return;
        slot = newSlot();
      }
      // The lowest priority, the first asked among equals.
      let best = 0,
        bestP = Infinity;
      waiting.forEach((job, k) => {
        const p = job.priority();
        const value = Number.isNaN(p) ? Infinity : p;
        if (value < bestP || (value === bestP && job.seq < waiting[best]!.seq)) {
          best = k;
          bestP = value;
        }
      });
      dispatch(slot, waiting.splice(best, 1)[0]!);
    }
  }

  function answer(slot: Slot, message: FromWorker) {
    slot.ready = true;
    if (message.type === 'ready') return;
    const job = slot.job;
    if (!job || job.id !== message.id) return;
    slot.job = null;
    retained.delete(job);
    if (message.type === 'dropped') stats.dropped++;
    else if (!job.settled) {
      finish(job);
      if (message.type === 'done') {
        stats.done++;
        job.resolve({
          value: message.value,
          ms: message.ms,
          ...(message.gz && { gz: message.gz }),
          inline: !!slot.worker.inline,
        });
      } else {
        stats.errors++;
        const error = new Error(message.message);
        error.name = message.name;
        job.reject(error);
      }
    } else if (message.type === 'done' || message.type === 'error') stats.dropped++;
    pump();
  }

  function failed(slot: Slot, error: Error) {
    const at = slots.indexOf(slot);
    if (at < 0) return;
    slots.splice(at, 1);
    slot.worker.terminate();
    stats.failedWorkers++;
    const job = slot.job;
    slot.job = null;
    if (!slot.ready) {
      // Its script never ran, so no worker will: the fallback from now on. Its request, and those
      // of the other workers that have not run yet, go again on the main thread.
      fallback = true;
      const others = slots.filter((s) => !s.worker.inline && !s.ready);
      for (const other of others) {
        slots.splice(slots.indexOf(other), 1);
        other.worker.terminate();
        if (other.job) retry(other.job);
        other.job = null;
      }
      if (job) retry(job);
    } else if (job && !job.settled) {
      finish(job);
      stats.errors++;
      job.reject(error);
    }
    pump();
  }

  /** A request whose worker failed before it ran: queued again with the copy kept of its bytes. */
  function retry(job: Job) {
    if (job.settled) return;
    job.bytes = retained.get(job) ?? job.bytes;
    retained.delete(job);
    waiting.push(job);
  }

  return {
    /** The tile of `kind` from its gzipped file. */
    decode<K extends DecodeKind>(
      kind: K,
      bytes: Uint8Array,
      options: DecodeOptions = {},
    ): Promise<Decoded<K>> {
      const { signal } = options;
      if (disposed) return Promise.reject(new Skipped());
      if (signal?.aborted) return Promise.reject(new Skipped());
      return new Promise<Decoded<K>>((resolve, reject) => {
        const given = options.priority ?? 0;
        const job: Job = {
          id: nextId,
          seq: nextId++,
          kind,
          bytes,
          keepGz: !!options.keepGz,
          copy: !!options.copy,
          priority: typeof given === 'function' ? given : () => given,
          settled: false,
          resolve: resolve as Job['resolve'],
          reject,
          detach: () => signal?.removeEventListener('abort', onAbort),
        };
        const onAbort = () => {
          if (job.settled) return;
          finish(job);
          const at = waiting.indexOf(job);
          if (at >= 0) waiting.splice(at, 1);
          else {
            const slot = slots.find((s) => s.job === job);
            slot?.worker.post({ type: 'cancel', id: job.id }, []);
          }
          stats.dropped += at >= 0 ? 1 : 0;
          reject(new Skipped());
        };
        signal?.addEventListener('abort', onAbort);
        waiting.push(job);
        pump();
      });
    },

    stats: () => ({
      size,
      workers: slots.filter((s) => !s.worker.inline).length,
      fallback,
      waiting: waiting.length,
      inFlight: slots.filter((s) => s.job).length,
      ...stats,
    }),

    /** Stops every worker; what waits or runs ends as `Skipped`. */
    dispose() {
      disposed = true;
      for (const job of [...waiting, ...slots.map((s) => s.job)]) {
        if (!job || job.settled) continue;
        finish(job);
        job.reject(new Skipped());
      }
      waiting.length = 0;
      for (const slot of slots) slot.worker.terminate();
      slots.length = 0;
    },
  };
}
