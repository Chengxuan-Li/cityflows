/** The form of the archive of towns from afar: what the batch writes (bench/earth-coarse-pack.ts) and the page
 * reads (coarse.ts). Its tiles are vector tiles. */

/** The layers and their properties. */
export const COARSE = {
  /** Houses grown together, in the tiles of zoom 11, 12 and 13. */
  blocks: 'blocks',
  /** The mean height of those houses of a block whose height is mapped, metres, and how much of its
   * built ground they have, percent. Neither is there where none is mapped. */
  height: 'h',
  mapped: 'k',
  /** The built-up ground, in the tiles of zoom 6 to 11: areas that lie in each other, one for each of
   * `TOWN_STEPS`, counted from 1. */
  town: 'town',
  step: 's',
} as const;

/** How much of the ground is town in each of the areas, at its edge, and how strong the tint of all
 * the areas over a place is then together. */
export const TOWN_STEPS = [
  { over: 0.12, tint: 0.22 },
  { over: 0.35, tint: 0.48 },
  { over: 0.6, tint: 0.74 },
  { over: 0.82, tint: 0.95 },
] as const;
