/** Reads the streets and the land of a piece of ground from Overture's published archives. */
import { Host, netDefaults } from '../../tiles/net';
import { Archive, archiveUrl } from '../../tiles/overture';
import { decodeLayer, parentsOf, readTile, tilesOn, WORLD, type Box, type TileId } from './facts';
import { joinLand, joinStreets } from './join';
import { isShoreFact } from '../water-level';
import type { Facts } from './osm';

const host = new Host({ ...netDefaults, atOnce: 8 });
const streets = new Archive(host, archiveUrl('transportation'));
const base = new Archive(host, archiveUrl('base'));

/** The headers and directories, before a place is known. Never rejects. */
export const warmStreets = () => Promise.allSettled([streets.warm(), base.warm()]);

/** What the archives say of the ground in a box of units, each street and area once and whole as far
 * as the tiles there hold it. Its water `over` units further round it, too, with what makes its shores. */
export async function readFacts(box: Box, over = 0, signal?: AbortSignal): Promise<Facts> {
  const tiles = tilesOn(box);
  const parents = parentsOf(tiles);
  const wide = tilesOn({
    ...{ minX: Math.max(0, box.minX - over), minY: Math.max(0, box.minY - over) },
    ...{ maxX: Math.min(WORLD, box.maxX + over), maxY: Math.min(WORLD, box.maxY + over) },
  });
  const read = (archive: Archive, list: TileId[]) =>
    Promise.all(
      list.map(async (tile) => {
        const data = await archive.read(tile.z, tile.x, tile.y, signal);
        return { tile, data: data && readTile(data) };
      }),
    );
  // The base has no zoom 14.
  const [roads, land] = await Promise.all([
    read(streets, tiles),
    read(base, parentsOf([...tiles, ...wide])),
  ]);
  // The box's own come first.
  const layer = (name: string, of = land.slice(0, parents.length)) =>
    joinLand(
      of.map(({ tile, data }) => ({ tile, list: data ? decodeLayer(data, name, tile) : [] })),
    );
  return {
    ...joinStreets(
      roads.map(({ tile, data }) => ({
        tile,
        segments: data ? decodeLayer(data, 'segment', tile) : [],
        connectors: data ? decodeLayer(data, 'connector', tile) : [],
      })),
    ),
    land: layer('land'),
    landUse: layer('land_use'),
    water: layer('water', land),
    infrastructure: layer('infrastructure'),
    ...(over && {
      shores: ['land', 'infrastructure'].flatMap((name) =>
        joinLand(
          land.map(({ tile, data }) => ({
            tile,
            list: data ? decodeLayer(data, name, tile).filter(isShoreFact) : [],
          })),
        ),
      ),
    }),
  };
}
