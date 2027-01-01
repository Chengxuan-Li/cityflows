/** The place files on the page: every tile is given its entries on its way to be built, and what was
 * decided is kept for the building card. */
import type { ContextAreaFeature } from '../../schema/city';
import { tileKey, type FetchTile, type Rules, type TileFeatures, type TileId } from '../contract';
import { unpack } from '../tiles/packed';
import { applyPlaces, touches, type Applied } from './apply';
import type { Standing } from './decide';
import { rulesByBuilding } from './ruled';
import type { Place } from './types';

/** A building that an entry reaches. */
export interface PlacedBuilding {
  /** With what its entries gave it. */
  building: ContextAreaFeature;
  tile: TileFeatures;
  standing: Standing;
  /** The rules it is drawn by, made from the tile's. */
  rules(rules: Rules): Rules;
}

export class PlacesOnPage {
  /** By tile, those alone that hold ground of a place. */
  private readonly applied = new Map<string, Applied>();

  constructor(private readonly places: Promise<Place[]>) {}

  /** The same fetch, with the entries brought to what it gives. */
  on(fetchTile: FetchTile): FetchTile {
    return async (z, x, y, signal) => {
      const [tile, places] = await Promise.all([fetchTile(z, x, y, signal), this.places]);
      if (!places.some((place) => touches(tile, place))) return tile;
      const applied = applyPlaces(unpack(tile), places);
      const key = tileKey(tile.tile);
      // The quick first answer may come after the full one.
      if (!tile.partial || !this.applied.has(key)) this.applied.set(key, applied);
      if (applied.told.length) console.warn('places', key, applied.told);
      return applied.tile;
    };
  }

  /** Undefined for a building without an entry. */
  of(id: TileId, ref: string): PlacedBuilding | undefined {
    const { tile, standings } = this.applied.get(tileKey(id)) ?? {};
    const standing = standings?.get(ref);
    const building = tile?.features.find((f) => f.kind === 'area' && f.ref === ref);
    if (!standing || building?.kind !== 'area') return undefined;
    return {
      building,
      tile: tile!,
      standing,
      rules: (rules) => rulesByBuilding(tile!, rules)(ref),
    };
  }
}
