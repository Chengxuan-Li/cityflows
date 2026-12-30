/** Reads the streets and the land of a piece of ground from Overture's published archives. */
import { TILE_Z } from '../../contract';
import { Host, netDefaults } from '../../tiles/net';
import { Archive, archiveUrl } from '../../tiles/overture';
import { decodeLayer, EXTENT, parentsOf, readTile, type Box, type TileId } from './facts';
import { joinLand, joinStreets } from './join';
import type { Facts } from './osm';

const host = new Host({ ...netDefaults, atOnce: 8 });
const streets = new Archive(host, archiveUrl('transportation'));
const base = new Archive(host, archiveUrl('base'));

/** The headers and directories, before a place is known. Never rejects. */
export const warmStreets = () => Promise.allSettled([streets.warm(), base.warm()]);

/** The tiles of zoom 14 that a box touches. */
function tilesOf({ minX, minY, maxX, maxY }: Box): TileId[] {
  const tiles: TileId[] = [];
  for (let y = Math.floor(minY / EXTENT); y * EXTENT < maxY; y++)
    for (let x = Math.floor(minX / EXTENT); x * EXTENT < maxX; x++) tiles.push({ z: TILE_Z, x, y });
  return tiles;
}

/** What the archives say of the ground in a box of units, each street and area once and whole as far
 * as the tiles there hold it. */
export async function readFacts(box: Box, signal?: AbortSignal): Promise<Facts> {
  const tiles = tilesOf(box);
  const read = (archive: Archive, list: TileId[]) =>
    Promise.all(
      list.map(async (tile) => {
        const data = await archive.read(tile.z, tile.x, tile.y, signal);
        return { tile, data: data && readTile(data) };
      }),
    );
  // The base has no zoom 14.
  const [roads, land] = await Promise.all([read(streets, tiles), read(base, parentsOf(tiles))]);
  const layer = (name: string) =>
    joinLand(
      land.map(({ tile, data }) => ({ tile, list: data ? decodeLayer(data, name, tile) : [] })),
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
    water: layer('water'),
    infrastructure: layer('infrastructure'),
  };
}

export const streetStats = () => ({ requests: host.requests, bytes: host.bytes });
