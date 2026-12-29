// Prototype (not for main): one reader for Overture's archives, on the main thread. Every worker
// asks here, so an archive's directories and a tile several neighbours need are fetched once, and
// the tiles of a new place are asked for at once, before any worker is free to build them.
import { FetchSource, PMTiles, type RangeResponse } from 'pmtiles';
import { tileKey, type TileId } from './overture';
import { OutOfTime, type Fetched, type Source } from './queue';

/** A tile that was kept: without data the archive has none. */
export interface Kept {
  data?: ArrayBuffer;
}
/** Keeps tiles from one visit to the next (facts.ts). */
export interface Keeper {
  /** What is kept of a tile; undefined at once, or in the end, if nothing is. */
  read(theme: string, tile: TileId): Promise<Kept | undefined> | undefined;
  /** A tile came over the link: its bytes as they came, none if the archive has no such tile. */
  write(theme: string, tile: TileId, packed?: ArrayBuffer): void;
  /** A tile that is here still is used again: its bytes unpacked, none if the archive has none. */
  again(theme: string, tile: TileId, data?: ArrayBuffer): void;
}

/** An archive's file, which notes what came over the link for each signal, until it is asked for. A
 * tile is read with the signal of its request, a directory with one of the library's own. */
class Metered extends FetchSource {
  private readonly packed = new WeakMap<AbortSignal, ArrayBuffer>();

  override async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string) {
    const got: RangeResponse = await super.getBytes(offset, length, signal, etag);
    if (signal) this.packed.set(signal, got.data);
    return got;
  }

  take(signal: AbortSignal) {
    const packed = this.packed.get(signal);
    this.packed.delete(signal);
    return packed;
  }
}

interface Held {
  data: Promise<ArrayBuffer | undefined>;
  abort: AbortController;
  /** Callers that may still give up; without end once one asked without a signal. */
  askers: number;
  done: boolean;
  /** Has the archive opened again for what is asked of it next. */
  reopen: () => void;
  /** Bytes over the link. */
  packed: number;
}

/** The status that says that an archive is not there any more, if a failure of the library's is one. */
export const goneStatus = (error: unknown) =>
  /^Bad response code: (404|410)/.exec(String((error as Error | undefined)?.message))?.[1];
/** What the page says of it. */
export const goneText = (release: string, status: string, theme?: string) =>
  `${theme ? `the archive "${theme}"` : 'an archive'} of Overture's release ${release} is gone (${status})`;

export class Fetcher {
  private readonly archives = new Map<string, { file: Metered; tiles: PMTiles }>();
  private readonly tiles = new Map<string, Held>();
  /** Requests sent, and bytes received unpacked. */
  requests = 0;
  /** Requests that are not answered yet. */
  inFlight = 0;
  bytes = 0;
  /** What to say of the first archive that turned out to be gone: a release is taken off the server some
   * time after the next one is out. */
  gone?: string;
  private readonly goneThemes = new Map<string, Error>();

  constructor(
    readonly release: string,
    private readonly limit = 160,
    private readonly keeper?: Keeper,
  ) {}

  /** A tile of an archive; nothing where the archive has none. With a signal, the caller can give
   * up: the request itself is aborted once every caller has. A failure that asking again cannot
   * mend (the archive is gone) carries `permanent: true`. */
  get(theme: string, tile: TileId, signal?: AbortSignal): Promise<ArrayBuffer | undefined> {
    if (signal?.aborted) return Promise.reject(signal.reason as Error);
    const key = `${theme}/${tileKey(tile)}`;
    let held = this.tiles.get(key);
    if (held) {
      this.tiles.delete(key);
      if (held.done) void held.data.then((data) => this.keeper?.again(theme, tile, data));
    } else {
      held = this.request(key, theme, tile);
      if (this.tiles.size >= this.limit) this.tiles.delete(this.tiles.keys().next().value!);
    }
    this.tiles.set(key, held);
    if (!signal) {
      held.askers = Infinity;
      return held.data;
    }
    return this.withSignal(key, held, signal);
  }

  /** The same for the queue (queue.ts), with the bytes that came over the link. */
  async fetch({ theme, tile }: Source, signal: AbortSignal): Promise<Fetched> {
    const asked = this.get(theme, tile, signal);
    const held = this.tiles.get(`${theme}/${tileKey(tile)}`);
    return { data: await asked, bytes: held?.packed ?? 0 };
  }

  /** Whether a tile is here, so that `get` needs no request. */
  has(theme: string, tile: TileId) {
    return this.tiles.get(`${theme}/${tileKey(tile)}`)?.done ?? false;
  }

  private request(key: string, theme: string, tile: TileId): Held {
    let archive = this.archives.get(theme);
    if (!archive) {
      const file = new Metered(`https://tiles.overturemaps.org/${this.release}/${theme}.pmtiles`);
      archive = { file, tiles: new PMTiles(file) };
      this.archives.set(theme, archive);
    }
    const { file, tiles } = archive;
    const reopen = () => {
      if (this.archives.get(theme) === archive) this.archives.delete(theme);
    };
    const abort = new AbortController();
    const answered = () => void this.inFlight--;
    const ask = async () => {
      abort.signal.throwIfAborted();
      const gone = this.goneThemes.get(theme);
      if (gone) throw gone;
      this.requests++;
      this.inFlight++;
      const asked = tiles.getZxy(tile.z, tile.x, tile.y, abort.signal);
      asked.then(answered, answered);
      const got = await asked;
      const packed = file.take(abort.signal);
      held.packed = packed?.byteLength ?? 0;
      if (got?.data) this.bytes += got.data.byteLength;
      if (packed || !got) this.keeper?.write(theme, tile, packed);
      return got?.data;
    };
    const kept = this.keeper?.read(theme, tile);
    const came = kept ? kept.then((found) => (found ? found.data : ask())) : ask();
    const data = came.then(
      (got) => {
        held.done = true;
        return got;
      },
      (error: Error) => {
        if (this.tiles.get(key) === held) this.tiles.delete(key);
        // By the error, not the signal: the opening of an archive has no signal, and can fail
        // after the tile's caller gave up.
        if (error.name !== 'AbortError') {
          // The library keeps a header or a directory that failed to load, and gives the same
          // failure for ever: the archive is opened again.
          reopen();
          // It is the archive's file that is asked for: a tile that is not in it is no failure.
          const status = goneStatus(error);
          if (status) throw this.lose(theme, status, error);
        }
        throw error;
      },
    );
    const held: Held = { data, abort, askers: 0, done: false, reopen, packed: 0 };
    return held;
  }

  private lose(theme: string, status: string, cause: Error) {
    const said = goneText(this.release, status, theme);
    const error = Object.assign(new Error(said, { cause }), { permanent: true });
    this.goneThemes.set(theme, error);
    this.gone ??= said;
    return error;
  }

  private withSignal(key: string, held: Held, signal: AbortSignal) {
    held.askers++;
    return new Promise<ArrayBuffer | undefined>((resolve, reject) => {
      const giveUp = () => {
        reject(signal.reason as Error);
        // Its header may be what hangs. The library keeps that request, which has no signal, for ever.
        if (signal.reason instanceof OutOfTime) held.reopen();
        if (--held.askers > 0 || held.done) return;
        if (this.tiles.get(key) === held) this.tiles.delete(key);
        held.abort.abort();
      };
      signal.addEventListener('abort', giveUp, { once: true });
      void held.data
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', giveUp));
    });
  }
}
