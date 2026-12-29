// Prototype (not for main): where the page gets the packs of its near details (street-pack.ts). It fetches
// a tile's manifest, looks whether the pack is one that the page would have built, fetches its files and
// checks each. Whatever is wrong with a pack or its host is an answer and no error: the page then builds
// the tile itself. To be used on the main thread: a worker that builds hears of no byte for longer than a
// silent host is waited for. No DOM.
import { tileKey, type TileId } from './overture';
import { retryAfter } from './queue';
import {
  packFiles,
  packPath,
  readManifest,
  sha256,
  type FileRecord,
  type PackFileName,
  type PackManifest,
  type PageBasis,
  type Refusal,
  type RefusalReason,
} from './street-pack';

/** A request that brings no byte for this long is given up, milliseconds; one that goes on may take as long
 * as it needs. */
export const QUIET_MS = 10_000;
/** Files that are fetched at once, of all tiles together. A browser has six connections to a host that
 * speaks HTTP/1.1, and what waits for one of them would count as silent: two are left for manifests. */
export const MAX_FILES = 4;

type Bytes = Uint8Array<ArrayBuffer>;

/** The host has no pack for the tile. It is not asked for this one again. */
export interface None {
  state: 'none';
}
/** The host does not answer: it takes no connection, falls silent, or says 5xx or 429. Until `againMs` have
 * passed no tile is asked for. Or it refuses this one address (403, say): then this tile alone is let be. It
 * is for the caller to open the pack again after that, if it still wants it. */
export interface Away {
  state: 'away';
  why: string;
  againMs: number;
}
export interface Refused extends Refusal {
  state: 'refused';
}
/** All files of a pack that is the page's, checked. A layer that is empty has none. */
export interface Whole {
  state: 'whole';
  manifest: PackManifest;
  files: Partial<Record<PackFileName, Bytes>>;
}
/** A pack whose manifest is the page's; its files are under way. That says nothing of heights: a rule or a
 * patch may give a building that the pack reads (`readsHeights`) another height, floors or roof. The caller
 * asks street-pack.ts `spoiledBy` before it uses the pack, and at each edit. */
export interface Opened {
  state: 'open';
  manifest: PackManifest;
  /** The pack, once its files are here and `outlines` are known and are those it was cut round: the hash
   * (street-pack.ts `outlinesHash`) of what the page has. What speaks against it is told as soon as it is
   * known, also while the other of the two is awaited. It fails with the abort, at once and whatever else is
   * known by then, and if `outlines` do: the files are not fetched further then. */
  whole(outlines: string | Promise<string>): Promise<Whole | Refused | Away>;
}
export type PackAnswer = Opened | Refused | None | Away;

/** Throws if a file cannot be read: the pack is refused as damaged then. It is to leave the bytes alone. */
export type FileCheck = (name: PackFileName, bytes: Bytes) => void | Promise<void>;

export interface PackSourceOptions {
  fetch?: typeof fetch;
  /** What more is asked of a file than its size and its hash: of the `summary`, that it can be read. */
  check?: FileCheck;
}

/** What came of a request: a status and, if it is a good one, bytes; or no answer. */
type Got = { status: number; bytes?: Bytes } | { failed: string };

/** How often in a row something could not be had, why, and until when it is not asked for. */
interface Rest {
  failures: number;
  why: string;
  until: number;
}
const noRest = (): Rest => ({ failures: 0, why: '', until: 0 });

/** A pack on its way: what ends the fetching of its files, and what spoke against it first. */
interface Course {
  stop: AbortController;
  wrong?: Refused | Away;
}

const messageOf = (error: unknown) => String((error as Error | undefined)?.message ?? error);
const refused = (reason: RefusalReason, detail: string): Refused => ({
  ...{ state: 'refused', reason, detail },
});
/** What says that a file is not there. Any other answer than this and the file says nothing of it. */
const isMissing = (status: number) => status === 404 || status === 410;
/** What says that the host is not up to it, whatever it is asked for. */
const isOfHost = (status: number) => status >= 500 || status === 429;

/** What `work` gives, unless the signal is aborted before: then it fails with the abort. */
async function unlessAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  let giveUp!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    giveUp = () => reject(signal!.reason as Error);
  });
  if (signal?.aborted) giveUp();
  signal?.addEventListener('abort', giveUp, { once: true });
  try {
    return await Promise.race([aborted, work]);
  } finally {
    signal?.removeEventListener('abort', giveUp);
    // Both may have come in one turn.
    signal?.throwIfAborted();
  }
}

export class PackSource {
  private readonly base: string;
  private readonly fetch: typeof fetch;
  private readonly check?: FileCheck;
  /** Answers that stay the same for the visit, by tile. */
  private readonly settled = new Map<string, None | Refused>();
  /** Of the host, and of tiles whose addresses alone it refused. */
  private readonly host = noRest();
  private readonly tiles = new Map<string, Rest>();
  /** Files that may be fetched now, and those that wait for their turn. */
  private free = MAX_FILES;
  private readonly waiting = new Set<() => void>();

  /** `base`: the address under which the packs lie (street-pack.ts `packPath`). */
  constructor(base: string, { fetch: get, check }: PackSourceOptions = {}) {
    this.base = base.replace(/\/+$/, '');
    // Not kept as it is: a browser's fetch must not be called as a method of another object.
    this.fetch = get ?? ((...asked) => fetch(...asked));
    this.check = check;
  }

  /** Asks for the pack of a tile. The signal ends all that comes of it, the files too; without one they are
   * fetched to the end, whether anybody waits for them or not. It fails with the abort and with nothing
   * else. A page in quarters has no packs, and nothing is asked for. That a tile has no pack, or a damaged one, or one cut round other buildings, is kept for the
   * visit: a page has one release, whose outlines no edit changes. */
  async open(tile: TileId, page: PageBasis, signal?: AbortSignal): Promise<PackAnswer> {
    signal?.throwIfAborted();
    if (page.options.unit !== 'tile')
      return refused(
        'option',
        `unit: a pack is of a whole tile, the page builds a ${page.options.unit}`,
      );
    const settled = this.settled.get(tileKey(tile));
    if (settled) return settled;
    // The longer of the two.
    const own = this.tiles.get(tileKey(tile)) ?? this.host;
    const { why, until } = own.until > this.host.until ? own : this.host;
    const againMs = until - performance.now();
    if (againMs > 0) return { state: 'away', why, againMs };
    if (!(crypto.subtle as SubtleCrypto | undefined))
      return refused('damaged', 'no file can be checked: a page on plain http may not hash');

    const asked = performance.now();
    const got = await this.request(packPath(tile), signal);
    if ('failed' in got) return this.away(asked, this.host, got.failed);
    if (isMissing(got.status)) {
      this.answered(tile);
      return this.settle(tile, { state: 'none' });
    }
    if (!got.bytes) return this.away(asked, this.restBy(got.status, tile), `status ${got.status}`);
    const { manifest, refusal } = readManifest(new TextDecoder().decode(got.bytes), tile, page);
    if (!refusal) return this.opened(tile, manifest, signal);
    this.answered(tile);
    const answer = refused(refusal.reason, refusal.detail);
    return answer.reason === 'damaged' ? this.settle(tile, answer) : answer;
  }

  private opened(tile: TileId, manifest: PackManifest, signal?: AbortSignal): Opened {
    const course: Course = { stop: new AbortController() };
    const files = this.filesOf(tile, manifest, course, signal);
    // Nobody may ever ask what became of them.
    files.catch(() => undefined);
    const fits = async (outlines: string | Promise<string>) => {
      let page: string;
      try {
        page = await outlines;
      } catch (error) {
        // The files fail with it too, so that it is this that is told.
        course.stop.abort(error);
        throw error;
      }
      if (page === manifest.outlines) return undefined;
      const detail = `the pack has ${manifest.outlines}, the page ${page}`;
      course.wrong ??= this.settle(tile, refused('outlines', detail));
      course.stop.abort();
      return course.wrong;
    };
    return {
      state: 'open',
      manifest,
      whole: (outlines) => {
        const other = fits(outlines);
        // The first that speaks against the pack decides; for it, both must.
        const first = Promise.race([
          other.then((refusal) => refusal ?? files),
          files.then(async (got) => (got.state === 'whole' ? ((await other) ?? got) : got)),
        ]);
        return unlessAborted(first, signal);
      },
    };
  }

  /** The files of a pack, or what is wrong with it (`Course.wrong`): of the files, the first that is not as
   * it should be says so, and the others are not waited for. */
  private async filesOf(
    tile: TileId,
    manifest: PackManifest,
    course: Course,
    signal?: AbortSignal,
  ): Promise<Whole | Refused | Away> {
    const { stop } = course;
    const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    const files: Whole['files'] = {};
    const fetched = packFiles.map(async (name) => {
      const record = manifest.layers[name];
      if (!record) return;
      const got = await this.inTurn(both, () => this.file(tile, name, record, both));
      if (got instanceof Uint8Array) files[name] = got;
      else {
        course.wrong ??= got.state === 'refused' ? this.settle(tile, got) : got;
        stop.abort();
      }
    });
    try {
      await Promise.all(fetched);
    } catch (error) {
      if (!course.wrong) throw error;
    }
    if (course.wrong) return course.wrong;
    this.answered(tile);
    return { state: 'whole', manifest, files };
  }

  private async file(
    tile: TileId,
    name: PackFileName,
    { file, bytes: size, sha256: hash }: FileRecord,
    signal: AbortSignal,
  ): Promise<Bytes | Refused | Away> {
    const asked = performance.now();
    const got = await this.request(packPath(tile, file), signal, size);
    if ('failed' in got) return this.away(asked, this.host, `${file}: ${got.failed}`);
    const { status, bytes } = got;
    const damaged = (what: string) => refused('damaged', `${file}: ${what}`);
    // The manifest names it: the pack is not whole, whatever else the host has.
    if (isMissing(status)) return damaged(`status ${status}`);
    if (!bytes) return this.away(asked, this.restBy(status, tile), `${file}: status ${status}`);
    if (bytes.length !== size) {
      const has = bytes.length > size ? 'more' : bytes.length;
      return damaged(`${has} bytes, where the manifest says ${size}`);
    }
    if ((await sha256(bytes)) !== hash) return damaged('its SHA-256 is another');
    try {
      await this.check?.(name, bytes);
    } catch (error) {
      // What it reads with may have been stopped by the abort.
      signal.throwIfAborted();
      return damaged(`it cannot be read: ${messageOf(error)}`);
    }
    signal.throwIfAborted();
    return bytes;
  }

  /** Asks the host for a file, and reads no more of it than one byte over `most`. It fails with the abort
   * and with nothing else. */
  private async request(path: string, signal?: AbortSignal, most = Infinity): Promise<Got> {
    const silence = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      clearTimeout(timer);
      timer = setTimeout(() => silence.abort(), QUIET_MS);
    };
    heard();
    try {
      const response = await this.fetch(`${this.base}/${path}`, {
        signal: signal ? AbortSignal.any([signal, silence.signal]) : silence.signal,
        // A pack that is baked anew has the same addresses: the browser asks whether its copy still holds.
        cache: 'no-cache',
        // Vite's server gives its page, and not a 404, to whoever takes anything.
        headers: { accept: 'application/json, application/octet-stream' },
      });
      heard();
      const { status, ok, body } = response;
      const drop = () => void body?.cancel().catch(() => undefined);
      if (!ok) {
        drop();
        return { status };
      }
      const parts: Bytes[] = [];
      let length = 0;
      const reader = body?.getReader();
      for (let got = await reader?.read(); got?.value; got = await reader!.read()) {
        heard();
        parts.push(got.value);
        length += got.value.length;
        if (length > most) {
          void reader!.cancel().catch(() => undefined);
          break;
        }
      }
      return { status, bytes: new Uint8Array(await new Blob(parts).arrayBuffer()) };
    } catch (error) {
      signal?.throwIfAborted();
      const silent = silence.signal.aborted;
      return { failed: silent ? `not a byte for ${QUIET_MS / 1000} s` : messageOf(error) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Does some work when it is its turn. */
  private async inTurn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (this.free > 0) this.free--;
    else
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal.removeEventListener('abort', giveUp);
          resolve();
        };
        const giveUp = () => {
          this.waiting.delete(go);
          reject(signal.reason as Error);
        };
        this.waiting.add(go);
        signal.addEventListener('abort', giveUp, { once: true });
      });
    try {
      return await work();
    } finally {
      const [next] = this.waiting;
      if (next) {
        // The turn is handed on.
        this.waiting.delete(next);
        next();
      } else this.free++;
    }
  }

  private settle<T extends None | Refused>(tile: TileId, answer: T): T {
    this.settled.set(tileKey(tile), answer);
    return answer;
  }

  /** Which of the two is let alone after a status that is neither a good one nor says that nothing is there. */
  private restBy(status: number, tile: TileId): Rest {
    if (isOfHost(status)) return this.host;
    const key = tileKey(tile);
    const rest = this.tiles.get(key) ?? noRest();
    this.tiles.set(key, rest);
    return rest;
  }

  /** A request that was sent at `asked` came to nothing: `rest` begins. One that was sent before the last rest
   * was over is of the same outage, which counts once; if that rest has passed, another as long begins. */
  private away(asked: number, rest: Rest, why: string): Away {
    const now = performance.now();
    if (asked >= rest.until || !rest.failures) rest.failures++;
    if (now >= rest.until) rest.until = now + retryAfter(rest.failures);
    rest.why = why;
    return { state: 'away', why, againMs: rest.until - now };
  }

  /** The host gave what it was asked for: a manifest that is refused, a whole pack, or word that there is
   * none. A good manifest alone does not count, or a file that always fails would be asked for every 4 s. */
  private answered(tile: TileId) {
    this.host.failures = 0;
    this.tiles.delete(tileKey(tile));
  }
}
