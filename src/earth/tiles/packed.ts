/** A tile's features on their way from the worker that read them to the one that builds: as bytes,
 * which the page hands on without a look. As objects the page would take them apart and put them
 * together again, a tenth of a second for a tile of a large city. What the page itself wants to know
 * of the buildings comes beside them. */
import type { TileFeatures } from '../contract';
import { buildingsOf } from '../page/in-view';
import type { StreetedTile } from './openfreemap';

/** `packed` holds `features`, `roofShapeUnmapped` and the streets, as JSON in UTF-8. */
export type PackedFeatures = TileFeatures &
  Required<Pick<TileFeatures, 'packed' | 'count' | 'buildings'>>;

export const isPacked = (features: TileFeatures): features is PackedFeatures =>
  features.packed !== undefined;

export function pack(tile: StreetedTile): { value: PackedFeatures; transfer: ArrayBuffer[] } {
  const { features, roofShapeUnmapped, streets, ...rest } = tile;
  const packed = new TextEncoder().encode(JSON.stringify({ features, roofShapeUnmapped, streets }))
    .buffer as ArrayBuffer;
  const buildings = buildingsOf(tile);
  return {
    value: { ...rest, features: [], packed, count: features.length, buildings },
    transfer: [
      packed,
      ...[buildings.middles, buildings.mapped].map(({ buffer }) => buffer),
    ] as ArrayBuffer[],
  };
}

/** The features themselves again; itself if they are there. */
export function unpack(tile: TileFeatures): StreetedTile {
  if (!isPacked(tile)) return tile;
  const { features, roofShapeUnmapped, streets } = JSON.parse(
    new TextDecoder().decode(tile.packed),
  ) as StreetedTile;
  const { frame, country, subdivision, source, release, partial } = tile;
  return {
    ...{ tile: tile.tile, frame, features, country, subdivision, source, release, partial },
    roofShapeUnmapped,
    ...(streets && { streets }),
  };
}

/** How many features a tile has. */
export const countOf = (tile: TileFeatures) => (isPacked(tile) ? tile.count : tile.features.length);
