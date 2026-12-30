/** Towns from afar, read from an archive that was made ahead (bench/earth-coarse-pack.ts). Where there is no
 * archive, or none of its tiles, the page makes do with the map's own (openfreemap.ts, cover.ts). */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { CoarseId } from '../page/footprint';
import { COARSE } from './coarse-form';
import { Kept, type Host } from './net';
import type { Built } from './openfreemap';
import { Archive } from './overture';
import { polygonsOf, type Unit } from './shapes';

/** The archive's address. None is published: a build for a trial names one, by the variable
 * VITE_EARTH_TOWNS. */
export const TOWNS_ARCHIVE: string =
  (import.meta.env?.VITE_EARTH_TOWNS as string | undefined) ?? '';

/** After a failure the archive is left alone so long, ms. */
const REST_MS = 20_000;

export class Towns {
  private readonly archive?: Archive;
  /** The blocks and the tint of a tile of zoom 11 come together. */
  private readonly kept = new Kept<Uint8Array | undefined>(24);
  private restsUntil = 0;

  constructor(host: Host, url = TOWNS_ARCHIVE) {
    if (url) this.archive = new Archive(host, url);
  }

  /** A tile as it is in the archive, a vector tile; undefined where there is none, or it cannot be
   * read now. */
  async read({ z, x, y }: CoarseId, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    const { archive } = this;
    if (!archive || performance.now() < this.restsUntil) return undefined;
    try {
      return await this.kept.get(
        `${z}/${x}/${y}`,
        async (stop) => {
          const data = await archive.read(z, x, y, stop);
          return data && new Uint8Array(data);
        },
        signal,
      );
    } catch (error) {
      signal?.throwIfAborted();
      this.restsUntil = performance.now() + REST_MS;
      console.warn('towns', error);
      return undefined;
    }
  }

  /** The houses of a tile, grown together; undefined as with `read`. */
  async blocks(tile: CoarseId, signal?: AbortSignal): Promise<Built[] | undefined> {
    const data = await this.read(tile, signal);
    if (!data) return undefined;
    const layer = new VectorTile(new PbfReader(data)).layers[COARSE.blocks];
    return Array.from({ length: layer?.length ?? 0 }, (_, i) => layer!.feature(i)).flatMap(
      (feature) => {
        const { [COARSE.height]: height, [COARSE.mapped]: mapped } = feature.properties;
        const rings = feature.loadGeometry().map((ring) => ring.map(({ x, y }): Unit => [x, y]));
        return polygonsOf(rings).map((polygon): Built => ({
          polygon,
          ...(height && { heightM: Number(height), mapped: Number(mapped) / 100 }),
        }));
      },
    );
  }
}
