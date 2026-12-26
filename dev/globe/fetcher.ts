// Prototype (not for main): one reader for Overture's archives, on the main thread. Every worker
// asks here, so an archive's directories and a tile several neighbours need are fetched once, and
// the tiles of a new place are asked for at once, before any worker is free to build them.
import { PMTiles } from 'pmtiles';
import { tileKey, type TileId } from './overture';

export class Fetcher {
  private readonly archives = new Map<string, PMTiles>();
  private readonly tiles = new Map<string, Promise<ArrayBuffer | undefined>>();
  /** Requests sent, and bytes received unpacked. */
  requests = 0;
  bytes = 0;

  constructor(
    readonly release: string,
    private readonly limit = 160,
  ) {}

  get(theme: string, tile: TileId): Promise<ArrayBuffer | undefined> {
    const key = `${theme}/${tileKey(tile)}`;
    let found = this.tiles.get(key);
    if (found) {
      this.tiles.delete(key);
    } else {
      let archive = this.archives.get(theme);
      if (!archive) {
        archive = new PMTiles(`https://tiles.overturemaps.org/${this.release}/${theme}.pmtiles`);
        this.archives.set(theme, archive);
      }
      this.requests++;
      found = archive.getZxy(tile.z, tile.x, tile.y).then((got) => {
        if (got?.data) this.bytes += got.data.byteLength;
        return got?.data;
      });
      found.catch(() => this.tiles.delete(key));
      if (this.tiles.size >= this.limit) this.tiles.delete(this.tiles.keys().next().value!);
    }
    this.tiles.set(key, found);
    return found;
  }

  /** Everything a z14 tile's first view and completion read, asked for now. */
  prefetch(tile: TileId) {
    void this.get('buildings', tile).catch(() => undefined);
    void this.get('base', { z: 13, x: tile.x >> 1, y: tile.y >> 1 }).catch(() => undefined);
    void this.get('transportation', tile).catch(() => undefined);
    // The height tile, into the browser's HTTP cache, where the worker's own request finds it.
    void fetch(`https://tiles.mapterhorn.com/12/${tile.x >> 2}/${tile.y >> 2}.webp`).catch(
      () => undefined,
    );
  }
}
