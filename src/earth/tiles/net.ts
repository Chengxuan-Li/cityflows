/** Reading over the network: a few requests at once, retries, and one request for all who ask for
 * the same thing. */

export interface NetOptions {
  /** Pauses before a failed request is sent again, milliseconds: one retry for each. */
  pausesMs: readonly number[];
  /** Longest wait for a server to begin its answer, milliseconds. */
  answerMs: number;
  /** Longest wait for the next piece of an answer that has begun, milliseconds. */
  bodyMs: number;
  /** Requests at once. */
  atOnce: number;
}
export const netDefaults: NetOptions = {
  pausesMs: [300, 1000, 2500],
  answerMs: 8000,
  bodyMs: 30_000,
  atOnce: 6,
};

/** The server answered, and not with the data. */
export class BadStatus extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`${status} for ${url}`);
  }
}
class NoAnswer extends Error {}
/** The answer ended before all of it was there, without an error: seen in Chromium for ranges of one
 * archive read by a page and its worker at once, a few kilobytes in place of hundreds. */
class CutShort extends Error {}

/** The bytes a partial answer says it holds, where it says so. */
function promised(response: Response) {
  const [, first, last] =
    /^bytes (\d+)-(\d+)/.exec(response.headers.get('content-range') ?? '') ?? [];
  return last === undefined ? undefined : Number(last) - Number(first) + 1;
}

/** Whether what was asked for is not there, as far as one answer tells. */
const missing = (error: unknown) =>
  error instanceof BadStatus && [403, 404, 410].includes(error.status);

const reasonOf = (signal: AbortSignal) =>
  (signal.reason as Error | undefined) ?? new DOMException('Aborted', 'AbortError');

/** Resolves after `ms`; rejects at once when the signal is aborted. */
function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(reasonOf(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Requests to one host. */
export class Host {
  /** Requests sent, retries among them, and bytes received as they came. */
  requests = 0;
  bytes = 0;
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly options: NetOptions) {}

  /** The bytes at an address, or a range of them. */
  async read(url: string, signal?: AbortSignal, range?: { offset: number; length: number }) {
    const { pausesMs } = this.options;
    let past = false;
    for (let tried = 0, unanswered = 0; ; tried++) {
      try {
        return await this.inTurn(() => this.once(url, signal, range, past), signal);
      } catch (error) {
        if (signal?.aborted) throw reasonOf(signal);
        if (error instanceof NoAnswer) unanswered++;
        // The cache may hold the short answer: it is passed by.
        past ||= error instanceof CutShort;
        // What is not there, and a server that does not answer, are asked once more, not for long.
        const most = missing(error) || unanswered > 0 ? 1 : pausesMs.length;
        if (tried >= Math.min(most, pausesMs.length)) throw error;
        await pause(pausesMs[tried]!, signal);
      }
    }
  }

  private async inTurn<T>(work: () => Promise<T>, signal?: AbortSignal) {
    if (this.running >= this.options.atOnce)
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal?.removeEventListener('abort', stop);
          resolve();
        };
        const stop = () => {
          this.waiting.splice(this.waiting.indexOf(go), 1);
          reject(reasonOf(signal!));
        };
        this.waiting.push(go);
        signal?.addEventListener('abort', stop, { once: true });
      });
    // The turn of whoever waited is handed over, so `running` stays as it was.
    else this.running++;
    try {
      signal?.throwIfAborted();
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  private async once(
    url: string,
    signal?: AbortSignal,
    range?: { offset: number; length: number },
    pastCache = false,
  ): Promise<ArrayBuffer> {
    const abort = new AbortController();
    const stop = () => abort.abort(signal!.reason);
    signal?.addEventListener('abort', stop, { once: true });
    const wait = (ms: number) =>
      setTimeout(() => abort.abort(new NoAnswer(`no answer from ${url}`)), ms);
    let late = wait(this.options.answerMs);
    this.requests++;
    try {
      const response = await fetch(url, {
        signal: abort.signal,
        ...(pastCache && { cache: 'no-store' }),
        ...(range && {
          headers: { range: `bytes=${range.offset}-${range.offset + range.length - 1}` },
        }),
      });
      clearTimeout(late);
      // A whole archive in place of a range of it must not be read.
      if (!response.ok || (range && response.status !== 206)) {
        abort.abort();
        throw new BadStatus(response.status, url);
      }
      const pieces: Uint8Array[] = [];
      const body = response.body?.getReader();
      // A stalled body must not hold on to the turn, whatever becomes of the body itself.
      const ended = new Promise<never>((_, reject) => {
        const end = () => reject(reasonOf(abort.signal));
        if (abort.signal.aborted) end();
        abort.signal.addEventListener('abort', end, { once: true });
      });
      ended.catch(() => {});
      while (body) {
        late = wait(this.options.bodyMs);
        const { done, value } = await Promise.race([body.read(), ended]);
        clearTimeout(late);
        if (done) break;
        pieces.push(value);
        this.bytes += value.byteLength;
      }
      const whole = promised(response);
      const got = pieces.reduce((sum, { byteLength }) => sum + byteLength, 0);
      if (range && whole !== undefined && got < whole)
        throw new CutShort(`${got} of ${whole} bytes from ${url}`);
      const data = new Uint8Array(got);
      let at = 0;
      for (const piece of pieces) {
        data.set(piece, at);
        at += piece.byteLength;
      }
      return data.buffer;
    } finally {
      clearTimeout(late);
      signal?.removeEventListener('abort', stop);
    }
  }
}

interface Held<T> {
  value: Promise<T>;
  abort: AbortController;
  /** Who still waits for it. */
  askers: number;
  done: boolean;
  /** The value, once it is there. */
  here?: T;
}

/** What was loaded, by key: loaded once for all who ask, given up when all of them have, and kept
 * while it is among the `limit` last used. A failure is not kept. */
export class Kept<T> {
  private readonly held = new Map<string, Held<T>>();

  constructor(private readonly limit: number) {}

  get(key: string, load: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(reasonOf(signal));
    let held = this.held.get(key);
    if (held) this.held.delete(key);
    else held = this.start(key, load);
    this.held.set(key, held);
    this.trim();
    const { value, abort } = held;
    const mine = held;
    mine.askers++;
    return new Promise<T>((resolve, reject) => {
      const stop = () => {
        reject(reasonOf(signal!));
        if (--mine.askers > 0 || mine.done) return;
        if (this.held.get(key) === mine) this.held.delete(key);
        abort.abort();
      };
      signal?.addEventListener('abort', stop, { once: true });
      void value.then(resolve, reject).finally(() => signal?.removeEventListener('abort', stop));
    });
  }

  /** What is here already; undefined while it is on its way too. */
  peek(key: string): T | undefined {
    return this.held.get(key)?.here;
  }

  private start(key: string, load: (signal: AbortSignal) => Promise<T>) {
    const abort = new AbortController();
    const held: Held<T> = { value: load(abort.signal), abort, askers: 0, done: false };
    held.value.then(
      (got) => {
        held.done = true;
        held.here = got;
        this.trim();
      },
      () => {
        if (this.held.get(key) === held) this.held.delete(key);
      },
    );
    return held;
  }

  private trim() {
    for (const [key, { done }] of this.held) {
      if (this.held.size <= this.limit) return;
      if (done) this.held.delete(key);
    }
  }
}
