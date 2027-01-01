import { siteName } from '../../site/pages';

/** The product's name as the rules' authors and credits give it. */
export const maker = siteName;

/** Whose work the regional sets are, and on what terms: they are made from the building packs of
 * 3DGeo-Tiles, changed (bench/earth-packs.ts). */
export const packTerms = {
  author: `3DGeo-Tiles contributors; changed by ${maker}`,
  source: 'https://github.com/MatthewDWilson/3DGeo-Tiles',
  licence: 'CC BY 4.0',
  credit: `3DGeo-Tiles building style library, CC BY 4.0, changed: simplified to ${maker} rules`,
} as const;
