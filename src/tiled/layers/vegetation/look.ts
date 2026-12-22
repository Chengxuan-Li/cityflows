import {
  climateZone,
  defaultVisual,
  foliageSeason,
  lightPlace,
  firstVisual,
  mixWeights,
  type ClimateZone,
  type Season,
  type VisualSettings,
} from '../../../render/lighting';
import type { TreeLook } from '../../../render3d/vegetation';

/**
 * Tiled region, phase D: what the vegetation layers are built and drawn in, shared by the builder
 * (node) and the view (the page). The app's Model style as a viewer with no stored settings gets
 * it (`firstVisual`: the model look, natural foliage colours, variation 0.35, trees casting no
 * shadow), in a fixed season and climate (the tiles carry no clock: D37's clear day).
 */

/** Where the region's light and phenology are taken: Lübeck (its old town). */
const LUEBECK = { lon: 10.6855, lat: 53.8677 };

/** The season the trees, shrubs, flowers and crops show: the app's default's (`foliageSeason` of
 * `firstVisual`, its date 21 March at Lübeck's phenology: winter, the broadleaves bare, as the
 * reference pictures show them). The builder bakes it into the shrubs' and flowers' colours
 * (greenery, ground cover); the trees and crops take it in the page. */
export const SEASON: Season = foliageSeason(firstVisual, LUEBECK);

/** Lübeck's climate: the ground cover's growth and tuft colour. */
export const ZONE: ClimateZone = climateZone(lightPlace(firstVisual, LUEBECK));

/** The visual settings a style is drawn with: the model city's or the standard one's. */
export const visualOf = (style: 'model' | 'standard'): VisualSettings =>
  style === 'model' ? firstVisual : defaultVisual;

/** The trees' look in `style` (scene.ts `currentTreeLook` with the season fixed). */
export function treeLook(style: 'model' | 'standard'): TreeLook {
  const v = visualOf(style);
  return {
    weights: mixWeights(v),
    season: SEASON,
    colour: v.foliageColour,
    variation: v.colourVariation,
    castShadow: v.casters.trees,
    seasonal: v.seasonalTrees,
  };
}

/** The crops' reach round the target in the app's default quality (Balanced, crops.ts
 * `cropReach`): within 90 m, at most 30,000 plants. */
export const CROP_REACH = { radiusM: 90, budget: 30000 } as const;

/** The trees' sources, by their index in a tile's `k` attribute (render/land-cover.ts). */
export const TREE_SOURCES = [
  'osm',
  'row',
  'wood',
  'scrub',
  'park',
  'street',
  'orchard',
  'shrub',
  'hedge',
] as const;

/** The shrubs' shapes, by their set names (shrubs.ts `shrubShapes` and the winter twigs). */
export const SHRUB_SHAPES = [
  'mound',
  'cluster',
  'columnar',
  'spreading',
  'hedge',
  'twigs',
] as const;
