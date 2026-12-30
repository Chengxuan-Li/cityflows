/** Reads tiles of a published PMTiles archive for a batch (earth-coarse-pack.ts), politely: in pieces of a fixed
 * size that are kept on disk, so that nothing is asked for twice, a few requests at a time, and no
 * more once a few have failed. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  FIRST_BYTES,
  decodeDirectory,
  decodeHeader,
  findEntry,
  zxyToTileId,
  type Entry,
} from '../src/tiled/pmtiles';

const PIECE = 2 ** 19;
/** Pieces in a request, requests at once, and failures in all after which the batch gives up. */
const TOGETHER = 4;
const AT_ONCE = 3;
const FAILURES = 5;
const PAUSE_MS = 2000;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class KeptArchive {
  requests = 0;
  bytes = 0;
  private failures = 0;
  private readonly directories = new Map<number, Entry[]>();
  private readonly lately = new Map<number, Uint8Array>();

  private readonly url: string;
  private readonly folder: string;

  constructor(url: string, folder: string) {
    this.url = url;
    this.folder = folder;
    mkdirSync(folder, { recursive: true });
  }

  /** The tiles of the list that the archive has, unpacked, in its own order: each is given to `take`
   * alone, so that they need not all fit in the memory. */
  async each<T extends { z: number; x: number; y: number }>(
    tiles: readonly T[],
    take: (tile: T, data: Uint8Array) => void,
  ) {
    const found: { tile: T; at: Entry }[] = [];
    const { dataOffset } = await this.header();
    for (const tile of tiles) {
      const at = await this.find(zxyToTileId(tile.z, tile.x, tile.y));
      if (at) found.push({ tile, at });
    }
    found.sort((a, b) => a.at.offset - b.at.offset);
    await this.fetch(found.flatMap(({ at }) => this.piecesOf(dataOffset + at.offset, at.length)));
    for (const { tile, at } of found)
      take(tile, gunzipSync(this.kept(dataOffset + at.offset, at.length)));
  }

  private async read(offset: number, length: number) {
    await this.fetch(this.piecesOf(offset, length));
    return this.kept(offset, length);
  }

  private async header() {
    return decodeHeader(await this.read(0, FIRST_BYTES));
  }

  private async directory(offset: number, length: number) {
    let entries = this.directories.get(offset);
    if (!entries) {
      entries = decodeDirectory(gunzipSync(await this.read(offset, length)));
      this.directories.set(offset, entries);
    }
    return entries;
  }

  private async find(id: number) {
    const { rootOffset, rootLength, leafOffset } = await this.header();
    let [offset, length] = [rootOffset, rootLength];
    for (;;) {
      const entry = findEntry(await this.directory(offset, length), id);
      if (!entry || entry.runLength > 0) return entry;
      [offset, length] = [leafOffset + entry.offset, entry.length];
    }
  }

  private piecesOf(offset: number, length: number) {
    const pieces: number[] = [];
    for (let n = Math.floor(offset / PIECE); n * PIECE < offset + length; n++) pieces.push(n);
    return pieces;
  }

  private fileOf(n: number) {
    return join(this.folder, `${n}.bin`);
  }

  private kept(offset: number, length: number) {
    const out = new Uint8Array(length);
    for (const n of this.piecesOf(offset, length)) {
      let piece = this.lately.get(n);
      if (!piece) this.lately.set(n, (piece = readFileSync(this.fileOf(n))));
      if (this.lately.size > 8) this.lately.delete(this.lately.keys().next().value!);
      const from = n * PIECE;
      const part = piece.subarray(Math.max(0, offset - from), offset + length - from);
      out.set(part, Math.max(0, from - offset));
    }
    return out;
  }

  private async fetch(pieces: number[]) {
    const lacking = [...new Set(pieces)]
      .filter((n) => !existsSync(this.fileOf(n)))
      .sort((a, b) => a - b);
    const asks: { from: number; to: number }[] = [];
    for (const n of lacking) {
      const last = asks.at(-1);
      if (last?.to === n - 1 && n - last.from < TOGETHER) last.to = n;
      else asks.push({ from: n, to: n });
    }
    const work = async () => {
      for (let ask = asks.shift(); ask; ask = asks.shift()) {
        const range = `bytes=${ask.from * PIECE}-${(ask.to + 1) * PIECE - 1}`;
        for (;;) {
          try {
            this.requests++;
            const answer = await fetch(this.url, { headers: { range } });
            if (answer.status !== 206) {
              await answer.body?.cancel();
              throw new Error(`${answer.status} for ${range}`);
            }
            const data = new Uint8Array(await answer.arrayBuffer());
            this.bytes += data.length;
            const whole = (ask.to - ask.from + 1) * PIECE;
            if (data.length !== whole) throw new Error(`${data.length} of ${whole} bytes`);
            for (let n = ask.from; n <= ask.to; n++)
              writeFileSync(
                this.fileOf(n),
                data.subarray((n - ask.from) * PIECE, (n - ask.from + 1) * PIECE),
              );
            break;
          } catch (error) {
            if (++this.failures >= FAILURES) throw error;
            await pause(PAUSE_MS * 2 ** this.failures);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
  }
}
