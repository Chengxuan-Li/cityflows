/** The building at a point of the ground, asked of the map's tiles: for a view whose meshes do not say whose
 * they are (../scene). */
import { pointInPolygon } from '../../geo/polyline';
import { createGeoReference, localToLonLat, lonLatToLocal } from '../../geo/projection';
import { tileAt, type FetchTile, type TileId } from '../contract';

/** A building is in the tile with its middle, which may lie so far beside the point, metres. */
const BESIDE_M = 60;

/** `at`: first the surest. */
export async function buildingAt(
  at: readonly { lon: number; lat: number }[],
  fetchTile: FetchTile,
): Promise<{ tile: TileId; id: string } | undefined> {
  const [first] = at;
  if (!first) return undefined;
  const geo = createGeoReference(first);
  const tiles = new Map<string, TileId>();
  for (const [x, y] of [[0, 0], ...[-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => [i, j]))]) {
    const { lon, lat } = localToLonLat(geo, { x: x! * BESIDE_M, y: y! * BESIDE_M });
    const tile = tileAt(lon, lat);
    tiles.set(`${tile.x}/${tile.y}`, tile);
  }
  const { signal } = new AbortController();
  for (const tile of tiles.values()) {
    const read = await fetchTile(tile.z, tile.x, tile.y, signal).catch(() => undefined);
    if (!read) continue;
    const frame = createGeoReference(read.frame);
    for (const point of at.map((one) => lonLatToLocal(frame, one)))
      for (const f of read.features)
        if (f.kind === 'area' && f.class === 'building' && f.ref)
          if (f.rings[0] && pointInPolygon(point, f.rings[0])) return { tile, id: f.ref };
  }
  return undefined;
}
