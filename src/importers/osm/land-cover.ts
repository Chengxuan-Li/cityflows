import type { OsmTags } from './parse';
import { solarCover } from './solar';

/**
 * Land cover (docs/findings/2026-12-12-land-cover): what an area's tags say covers the ground, as
 * the key a context area carries in `sub`. A key is the OSM value (`farmland`, `heath`), or for a
 * refined kind the value and its refinement (`forest:needleleaved`, `wetland:reedbed`,
 * `golf:fairway`, `farmland:maize`); the renderer reads `wood` and `nature_reserve` as `forest`.
 * Vegetated kinds are `green`, bare and hard ones `landuse`. The renderer's table
 * (src/render/land-cover.ts) has an entry for every key made here.
 */
export interface LandCover {
  class: 'green' | 'landuse';
  key: string;
}

/** The values the importer reads, by key: the Overpass query asks for these. */
export const landCoverValues = {
  landuse: [
    'grass',
    'meadow',
    'forest',
    'recreation_ground',
    'village_green',
    'allotments',
    'cemetery',
    'farmland',
    'farmyard',
    'orchard',
    'vineyard',
    'plant_nursery',
    'greenhouse_horticulture',
    'flowerbed',
    'greenfield',
    'brownfield',
    'quarry',
    'landfill',
    'spoil_area',
    'animal_keeping',
  ],
  natural: [
    'wood',
    'scrub',
    'grassland',
    'heath',
    'wetland',
    'fell',
    'moor',
    'beach',
    'sand',
    'shingle',
    'dune',
    'bare_rock',
    'scree',
    'mud',
  ],
  leisure: [
    'park',
    'garden',
    'pitch',
    'playground',
    'golf_course',
    'dog_park',
    'common',
    'nature_reserve',
  ],
  golf: ['fairway', 'green', 'tee', 'rough', 'bunker', 'driving_range'],
} as const;

/** What the app's query asked for before version 16: areas with these values were imported. */
const beforeV16 = {
  landuse: new Set([
    'reservoir',
    'basin',
    'grass',
    'meadow',
    'forest',
    'recreation_ground',
    'village_green',
    'allotments',
    'cemetery',
    'residential',
    'commercial',
    'retail',
    'industrial',
    'railway',
    'construction',
  ]),
  natural: new Set([
    'water',
    'wood',
    'scrub',
    'grassland',
    'coastline',
    'beach',
    'sand',
    'shingle',
  ]),
  leisure: new Set(['park', 'garden', 'pitch', 'playground', 'nature_reserve']),
};

/**
 * Whether an area is land cover only the query of version 16 asks for (a field, an orchard, heath,
 * wetland, golf, a grave yard), with nothing an earlier query fetched it for. Such an area makes
 * no place and owns no parking: the places and parking importers pass over it, so a multipolygon
 * of it does not take a place's way as its member (an industrial plot inside a field), and an
 * extract fetched with version 16 builds the same city as before but for its land cover.
 */
export function landCoverSinceV16(tag: OsmTags): boolean {
  if (tag.building || tag['building:part']) return false;
  if (tag.landuse && beforeV16.landuse.has(tag.landuse)) return false;
  if (tag.natural && beforeV16.natural.has(tag.natural)) return false;
  if (tag.leisure && beforeV16.leisure.has(tag.leisure)) return false;
  return landCover(tag) !== undefined || tag.golf !== undefined;
}

const leafTypes = new Set(['broadleaved', 'needleleaved', 'mixed']);
const wetlands: Record<string, string> = {
  marsh: 'marsh',
  fen: 'marsh',
  saltmarsh: 'marsh',
  reedbed: 'reedbed',
  swamp: 'swamp',
  mangrove: 'swamp',
  bog: 'bog',
  string_bog: 'bog',
  wet_meadow: 'wet_meadow',
};
/** `crop` and `produce` values by the look of the field. */
const crops: Record<string, string> = {
  ...Object.fromEntries(
    ['wheat', 'barley', 'rye', 'oats', 'cereal', 'cereals', 'triticale', 'spelt', 'grain'].map(
      (c) => [c, 'cereal'],
    ),
  ),
  maize: 'maize',
  corn: 'maize',
  rape: 'rapeseed',
  rapeseed: 'rapeseed',
  canola: 'rapeseed',
  ...Object.fromEntries(
    [
      'potato',
      'potatoes',
      'sugar_beet',
      'beet',
      'vegetables',
      'vegetable',
      'asparagus',
      'market_gardening',
    ].map((c) => [c, 'vegetables']),
  ),
  ...Object.fromEntries(['grass', 'hay', 'clover', 'alfalfa', 'fodder'].map((c) => [c, 'grass'])),
  flowers: 'flowers',
  sunflower: 'flowers',
  sunflowers: 'flowers',
};

const refined = (key: string, refinement: string | undefined) =>
  refinement ? `${key}:${refinement}` : key;
const leaf = (tag: OsmTags) => (leafTypes.has(tag.leaf_type ?? '') ? tag.leaf_type : undefined);

/** The land cover an area's tags name, or none. Golf's parts come first (a fairway is often also
 * `landuse=grass`), then `landuse`, `natural` and `leisure`, as the context's `sub` always read. */
export function landCover(tag: OsmTags): LandCover | undefined {
  const golf = tag.golf;
  if (golf && (landCoverValues.golf as readonly string[]).includes(golf))
    return {
      class: golf === 'bunker' ? 'landuse' : 'green',
      key: `golf:${golf === 'driving_range' ? 'fairway' : golf}`,
    };
  // Ground solar (solar.ts), before `landuse`: a park tagged industrial is a solar park.
  const solar = solarCover(tag);
  if (solar) return solar;
  const green = (key: string): LandCover => ({ class: 'green', key });
  const bare = (key: string): LandCover => ({ class: 'landuse', key });
  switch (tag.landuse) {
    case 'forest':
      return green(refined('forest', leaf(tag)));
    case 'meadow':
      return green(tag.meadow === 'meadow_orchard' ? 'orchard:meadow' : 'meadow');
    case 'farmland': {
      const crop = (tag.crop ?? tag.produce)?.split(';')[0]?.trim().toLowerCase();
      return green(refined('farmland', crops[crop ?? '']));
    }
    case 'orchard':
      return green(
        tag.orchard === 'meadow_orchard' || tag.meadow === 'meadow_orchard'
          ? 'orchard:meadow'
          : 'orchard',
      );
    case 'grass':
    case 'recreation_ground':
    case 'village_green':
    case 'allotments':
    case 'cemetery':
    case 'vineyard':
    case 'plant_nursery':
    case 'flowerbed':
    case 'greenfield':
    case 'animal_keeping':
      return green(tag.landuse);
    case 'farmyard':
    case 'greenhouse_horticulture':
    case 'brownfield':
    case 'quarry':
    case 'landfill':
      return bare(tag.landuse);
    case 'spoil_area':
      return bare('brownfield');
  }
  switch (tag.natural) {
    case 'wood':
      return green(refined('wood', leaf(tag)));
    case 'scrub':
    case 'grassland':
    case 'heath':
      return green(tag.natural);
    case 'fell':
      return green('grassland');
    case 'moor':
      return green('heath');
    case 'wetland':
      return tag.wetland === 'tidalflat'
        ? bare('mud')
        : green(refined('wetland', wetlands[tag.wetland ?? '']));
    case 'beach':
    case 'sand':
    case 'shingle':
    case 'dune':
    case 'mud':
      return bare(tag.natural);
    case 'bare_rock':
    case 'scree':
      return bare('rock');
  }
  switch (tag.leisure) {
    case 'park':
    case 'garden':
    case 'pitch':
    case 'playground':
    case 'golf_course':
    case 'nature_reserve':
      return green(tag.leisure);
    case 'dog_park':
    case 'common':
      return green('grass');
  }
  if (tag.amenity === 'grave_yard') return green('cemetery');
}
