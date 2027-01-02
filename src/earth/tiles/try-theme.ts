/** A switch for looking at one design theme on a real town: `#...&theme=haussmann` gives every
 * building that has no parts that theme, before the tile is built. For tests and for judging a theme
 * only: on the page as visitors have it, nothing names a theme. */
import { buildingThemes, type BuildingTheme } from '../../schema/city';
import type { FetchTile } from '../contract';
import { unpack } from './packed';

/** The theme an address asks for; undefined without one, or with a word that names none. */
export function themeIn(hash: string): BuildingTheme | undefined {
  const word = new URLSearchParams(hash.replace(/^#/, '')).get('theme');
  return buildingThemes.find((theme) => theme === word);
}

/** The same fetch; with a theme, its buildings name it. */
export const withTheme =
  (fetchIt: FetchTile, theme: BuildingTheme | undefined): FetchTile =>
  async (z, x, y, signal) => {
    const fetched = await fetchIt(z, x, y, signal);
    if (!theme) return fetched;
    const tile = unpack(fetched);
    return {
      ...tile,
      features: tile.features.map((feature) =>
        feature.kind === 'area' && feature.class === 'building' && !feature.parts?.length
          ? { ...feature, architecture: theme }
          : feature,
      ),
    };
  };
