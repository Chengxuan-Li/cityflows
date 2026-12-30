/** Overture's land cover, for what is built up as seen from orbit: it knows the districts for which the
 * map's tiles have no use of the land. */
import { PbfReader } from 'pbf';
import type { CoarseId } from '../page/footprint';
import { Kept, type Host } from './net';
import { Archive, archiveUrl } from './overture';

export const COVER_LAYER = 'land_cover';

/** A vector tile with one of its layers alone, as it is: the rest is most of it. */
export function layerAlone(data: Uint8Array, name: string): Uint8Array<ArrayBuffer> {
  const LAYER = 3,
    NAME = 1;
  const reader = new PbfReader(data);
  while (reader.pos < reader.length) {
    const from = reader.pos;
    const tag = reader.readVarint();
    if (tag >> 3 !== LAYER) {
      reader.skip(tag);
      continue;
    }
    const end = reader.readVarint() + reader.pos;
    let its = '';
    while (reader.pos < end && !its) {
      const inner = reader.readVarint();
      if (inner >> 3 === NAME) its = reader.readString();
      else reader.skip(inner);
    }
    if (its === name) return data.slice(from, end) as Uint8Array<ArrayBuffer>;
    reader.pos = end;
  }
  return new Uint8Array();
}

export class LandCover {
  private readonly archive: Archive;
  /** The map cuts a tile into many small ones as it is seen closer, and asks for it for each. */
  private readonly kept = new Kept<Uint8Array>(16);

  constructor(host: Host, release: string) {
    this.archive = new Archive(host, archiveUrl('base', release));
  }

  /** The land cover of a tile as a vector tile; empty where there is none. */
  async read({ z, x, y }: CoarseId, signal?: AbortSignal): Promise<ArrayBuffer> {
    const layer = await this.kept.get(
      `${z}/${x}/${y}`,
      async (stop) => {
        const data = await this.archive.read(z, x, y, stop);
        return data ? layerAlone(new Uint8Array(data), COVER_LAYER) : new Uint8Array();
      },
      signal,
    );
    // Who asks takes it away.
    return layer.slice().buffer;
  }
}
