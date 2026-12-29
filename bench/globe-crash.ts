// Prototype (not for main): how a bench sees that a page's process is gone, and why. A page whose V8 runs
// out of memory ends without a word to anybody: the browser tells neither the page nor who drives it, and
// every question to it then goes unanswered. So the list of the browser's processes is watched, and the
// browser's own crash report is read. Used by globe-freeze.mjs and globe-journey.mjs.
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** What a promise gives, or nothing if it fails or takes longer: a stuck browser must not stop a bench. */
export const within = <T>(ms: number, promise: Promise<T> | undefined): Promise<T | undefined> =>
  Promise.race([promise, pause(ms).then(() => undefined)]).catch(() => undefined);
/** What a promise gives; an error if that takes longer: the bench cannot go on without it. */
export const inTime = <T>(ms: number, promise: Promise<T>, what: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

/** Ends a bench, whatever holds it: saves, closes the browser, takes folders away, and ends the process at
 * once, since a browser that did not close would hold node open for ever. Playwright ends its process with
 * node's. `isGood` is asked once all is saved: what cannot be saved is not good. */
export async function endBench({
  save,
  isGood,
  close,
  folders = [],
  exit,
  closeMs = 10_000,
}: {
  save: () => void;
  isGood: () => boolean;
  close: () => Promise<unknown>;
  folders?: readonly string[];
  exit: (code: number) => void;
  closeMs?: number;
}) {
  let code = 1;
  try {
    save();
    if (isGood()) code = 0;
  } catch (error) {
    console.error(error);
  }
  await within(closeMs, Promise.resolve().then(close));
  for (const folder of folders)
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      console.error(`a folder of the browser is left behind: ${(error as { code?: string }).code}`);
    }
  exit(code);
}

/** Gone for so long, with no answer of the page after it: the page has crashed. */
const GONE_MS = 1500;

/** Watches the page's process: the renderer of the largest weight (its memory, or its processor time). */
export class PageProcess {
  private id?: number;
  private goneMs?: number;

  /** The renderers at `now`, and when the page last answered (undefined: never yet). True once the page
   * has crashed. Before the first answer nothing is a crash: the process of the blank page that the
   * browser opens with ends there, and a slow start can take seconds to answer. */
  see(now: number, renderers: readonly { id: number; weight: number }[], answeredMs?: number) {
    if (answeredMs === undefined) return false;
    if (this.id !== undefined && !renderers.some(({ id }) => id === this.id)) {
      this.goneMs ??= now;
      if (answeredMs <= this.goneMs) return now - this.goneMs > GONE_MS;
      // It has answered since: the page went on in another process.
      this.goneMs = undefined;
    }
    const [heaviest] = renderers.toSorted((a, b) => b.weight - a.weight);
    if (heaviest?.weight) this.id = heaviest.id;
    return false;
  }
}

/** The browser's reports of crashes, wherever in `folder` it keeps them. */
const reportsIn = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.dmp'))
        .map((name) => ({ path: join(folder, name), at: statSync(join(folder, name)).mtimeMs }))
    : [];

/** What the browser's own report of a crash says: which thread, with which code (0xe0000008 is Chromium's
 * for "out of memory"), and what V8 said last. Of the newest report written since `since` (as `Date.now`):
 * an older one is of an earlier visit. A minidump: a list of streams, of which 6 is the exception and 24
 * the threads' names. */
export function crashIn(folder: string, since: number) {
  const [last] = reportsIn(folder)
    .filter(({ at }) => at >= since)
    .sort((a, b) => b.at - a.at);
  if (!last) return undefined;
  const dump = readFileSync(last.path);
  const streams = new Map<number, number>();
  for (let i = 0; i < dump.readUInt32LE(8); i++) {
    const at = dump.readUInt32LE(12) + 12 * i;
    streams.set(dump.readUInt32LE(at), dump.readUInt32LE(at + 8));
  }
  const exception = streams.get(6),
    names = streams.get(24);
  const id = exception && dump.readUInt32LE(exception);
  let thread: string | undefined;
  for (let i = 0; names && i < dump.readUInt32LE(names); i++) {
    const at = names + 4 + 12 * i;
    if (dump.readUInt32LE(at) !== id) continue;
    const text = Number(dump.readBigUInt64LE(at + 4));
    thread = dump.toString('utf16le', text + 4, text + 4 + dump.readUInt32LE(text));
  }
  const words = dump.toString('latin1');
  return {
    thread,
    code: exception && `0x${dump.readUInt32LE(exception + 8).toString(16)}`,
    v8: /V8 javascript OOM \([^)]*\)/.exec(words)?.[0],
    collections: [
      ...new Set(
        words.match(/Mark-Compact (\(reduce\) )?[\d.]+ \([\d.]+\) -> [^\n]{0,160}requested/g),
      ),
    ].slice(-3),
  };
}
