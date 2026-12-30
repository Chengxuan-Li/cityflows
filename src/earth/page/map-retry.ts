/** The flat map asks for a tile once, and leaves a hole where that fails. This asks again: after a
 * second, and each time after twice as long. Labels need no such care: without their font the map
 * draws them in one of the machine's. */
import type { ICanonicalTileID, Map as GlMap, VectorTileSource } from 'maplibre-gl';

const FIRST_MS = 1000;
const TRIES = 6;

type FailingMap = Pick<GlMap, 'getSource' | 'refreshTiles'> & {
  on: (type: 'error', heard: (event: object) => void) => unknown;
};

export function retryMap(map: FailingMap) {
  /** How often each tile failed. It is not counted down: one that never comes is left alone. */
  const failed = new Map<string, number>();
  const later = (key: string, again: () => void) => {
    const times = (failed.get(key) ?? 0) + 1;
    failed.set(key, times);
    if (times <= TRIES) setTimeout(again, FIRST_MS * 2 ** (times - 1));
  };
  map.on('error', (event) => {
    const { sourceId, tile } = event as {
      sourceId?: string;
      tile?: { tileID: { canonical: ICanonicalTileID } };
    };
    if (!sourceId) return;
    if (tile) {
      const { canonical } = tile.tileID;
      const { z, x, y } = canonical;
      // One that is out of view by then is not asked for.
      later(`${sourceId}/${z}/${x}/${y}`, () => map.refreshTiles(sourceId, [canonical]));
      return;
    }
    // The list of the source's tiles: without it there is no map at all.
    later(sourceId, () => {
      const source = map.getSource<VectorTileSource>(sourceId);
      if (source?.url) source.setUrl(source.url);
    });
  });
}
