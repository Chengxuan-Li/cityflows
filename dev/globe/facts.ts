// Prototype (not for main): the buildings of zoom-14 tiles, kept in the browser as the archive has
// them. The boxes of a coarse tile are made of them (coarse.ts), and a stored zoom-14 tile is drawn
// without them: on a second visit they come from here, and the boxes are those of the first. Each tile
// is kept once, since up to nine zoom-14 tiles read it.
import { cacheHas, contentKey } from './cache';
import type { Kept, Keeper } from './fetcher';
import { inTime } from './in-time';
import { tileKey, type TileId } from './overture';
import { storeBytes, storedBytes, used } from './stored';

/** The key of a tile's buildings: the release alone says what they are. */
const factsKey = (release: string, tile: TileId) =>
  contentKey({
    ...{ release, tile, level: 'L1', sheets: '', patches: '' },
    generators: { archive: 'buildings', form: '1' },
  });

/** The browser is asked whether it has a tile for no longer than this, milliseconds. */
const LOOK_MS = 1000;

/** Bytes that are gzipped, as the archive's tiles are, unpacked. */
async function unzipped(bytes: Uint8Array<ArrayBuffer>) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes.slice().buffer;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

export class FactStore implements Keeper {
  private readonly there = new Set<string>();
  private readonly looked = new Set<string>();

  /** `heard` is called when there may be news of the store (stored.ts `takeNews`). */
  constructor(
    private readonly release: string,
    private readonly heard: () => void = () => {},
  ) {}

  /** Whether a tile's buildings are kept, as far as is known (`look`). */
  has(tile: TileId) {
    return this.there.has(tileKey(tile));
  }

  /** Asks the browser which tiles it has; each once, since what is kept later is known here. */
  async look(tiles: readonly TileId[]) {
    const fresh = tiles.filter((tile) => !this.looked.has(tileKey(tile)));
    for (const tile of fresh) this.looked.add(tileKey(tile));
    await Promise.all(
      fresh.map(async (tile) => {
        const key = await factsKey(this.release, tile);
        if (key && (await inTime((signal) => cacheHas(key, signal), LOOK_MS, false)))
          this.there.add(tileKey(tile));
      }),
    );
  }

  /** The store was emptied. */
  forget() {
    this.there.clear();
  }

  read(theme: string, tile: TileId): Promise<Kept | undefined> | undefined {
    if (theme !== 'buildings' || !this.has(tile)) return undefined;
    return this.readKept(tile);
  }

  private async readKept(tile: TileId): Promise<Kept | undefined> {
    const key = (await factsKey(this.release, tile))!;
    // No bytes: the archive has no such tile.
    const found = await storedBytes<Kept>(key, async (bytes) =>
      bytes.byteLength ? { data: await unzipped(bytes) } : {},
    );
    if (found) void used(key);
    else this.there.delete(tileKey(tile));
    this.heard();
    return found;
  }

  write(theme: string, tile: TileId, packed?: ArrayBuffer) {
    if (theme === 'buildings' && tile.z === 14 && !this.has(tile)) void this.keep(tile, packed);
  }

  private async keep(tile: TileId, packed?: ArrayBuffer) {
    const key = await factsKey(this.release, tile);
    if (!key) return;
    if (await storeBytes(key, new Uint8Array(packed ?? new ArrayBuffer(0))))
      this.there.add(tileKey(tile));
    this.heard();
  }
}
