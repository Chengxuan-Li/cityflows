import type { Random } from '../../geo/random';
import type { Tags } from '../streets';
import type { MorphologyId, Params, StreetRole } from './types';

/**
 * TASK-561: the trees the greenery stage plants, and what each morphology plants where.
 *
 * A tree is written as an OSM `natural=tree` node. The importer keeps its `height`,
 * `diameter_crown` and `leaf_type` (`importers/osm/context.ts`), and the renderer draws it with
 * them: the crown's width and the tree's height, a needle or a broadleaf kit, and in the seasonal
 * looks a deciduous broadleaf goes bare in winter while a conifer keeps its needles
 * (`render3d/vegetation.ts`). `genus`, `species`, `leaf_cycle` and `denotation` are written as OSM
 * maps them, for the facts panel and a later renderer; nothing reads them yet.
 *
 * Sizes are those of established urban trees (a planted tree some 15-30 years on), not of
 * veterans: a street tree's crown is further limited by the verge it stands in (`greenery.ts`).
 */

export interface Species {
  name: string;
  genus: string;
  species: string;
  leaf: 'broadleaved' | 'needleleaved';
  cycle: 'deciduous' | 'evergreen';
  heightM: readonly [number, number];
  crownM: readonly [number, number];
}

export const SPECIES = {
  plane: {
    name: 'London plane',
    genus: 'Platanus',
    species: 'Platanus × acerifolia',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [14, 22],
    crownM: [8, 12],
  },
  lime: {
    name: 'Small-leaved lime',
    genus: 'Tilia',
    species: 'Tilia cordata',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [12, 18],
    crownM: [7, 10],
  },
  maple: {
    name: 'Norway maple',
    genus: 'Acer',
    species: 'Acer platanoides',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [10, 15],
    crownM: [6, 9],
  },
  chestnut: {
    name: 'Horse chestnut',
    genus: 'Aesculus',
    species: 'Aesculus hippocastanum',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [12, 18],
    crownM: [8, 11],
  },
  hackberry: {
    name: 'Nettle tree',
    genus: 'Celtis',
    species: 'Celtis australis',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [10, 16],
    crownM: [6, 9],
  },
  locust: {
    name: 'Honey locust',
    genus: 'Gleditsia',
    species: 'Gleditsia triacanthos',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [10, 15],
    crownM: [6, 9],
  },
  redMaple: {
    name: 'Red maple',
    genus: 'Acer',
    species: 'Acer rubrum',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [9, 14],
    crownM: [6, 9],
  },
  oak: {
    name: 'Red oak',
    genus: 'Quercus',
    species: 'Quercus rubra',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [12, 18],
    crownM: [8, 12],
  },
  hornbeam: {
    name: 'Hornbeam',
    genus: 'Carpinus',
    species: 'Carpinus betulus',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [8, 13],
    crownM: [5, 7],
  },
  birch: {
    name: 'Silver birch',
    genus: 'Betula',
    species: 'Betula pendula',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [10, 15],
    crownM: [4, 6],
  },
  rowan: {
    name: 'Rowan',
    genus: 'Sorbus',
    species: 'Sorbus aucuparia',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [6, 9],
    crownM: [3.5, 5],
  },
  apple: {
    name: 'Apple',
    genus: 'Malus',
    species: 'Malus domestica',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [4, 7],
    crownM: [3.5, 5.5],
  },
  cherry: {
    name: 'Japanese cherry',
    genus: 'Prunus',
    species: 'Prunus serrulata',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [5, 8],
    crownM: [4, 6.5],
  },
  zelkova: {
    name: 'Japanese zelkova',
    genus: 'Zelkova',
    species: 'Zelkova serrata',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [10, 16],
    crownM: [6, 10],
  },
  ginkgo: {
    name: 'Ginkgo',
    genus: 'Ginkgo',
    species: 'Ginkgo biloba',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [10, 16],
    crownM: [4, 6],
  },
  japaneseMaple: {
    name: 'Japanese maple',
    genus: 'Acer',
    species: 'Acer palmatum',
    leaf: 'broadleaved',
    cycle: 'deciduous',
    heightM: [3, 5],
    crownM: [2.5, 4],
  },
  blackPine: {
    name: 'Japanese black pine',
    genus: 'Pinus',
    species: 'Pinus thunbergii',
    leaf: 'needleleaved',
    cycle: 'evergreen',
    heightM: [3, 6],
    crownM: [2.5, 4],
  },
  scotsPine: {
    name: 'Scots pine',
    genus: 'Pinus',
    species: 'Pinus sylvestris',
    leaf: 'needleleaved',
    cycle: 'evergreen',
    heightM: [10, 16],
    crownM: [4, 6],
  },
  spruce: {
    name: 'Colorado spruce',
    genus: 'Picea',
    species: 'Picea pungens',
    leaf: 'needleleaved',
    cycle: 'evergreen',
    heightM: [8, 14],
    crownM: [3.5, 5],
  },
  rainTree: {
    name: 'Rain tree',
    genus: 'Samanea',
    species: 'Samanea saman',
    leaf: 'broadleaved',
    cycle: 'evergreen',
    heightM: [12, 18],
    crownM: [10, 14],
  },
  flame: {
    name: 'Yellow flame',
    genus: 'Peltophorum',
    species: 'Peltophorum pterocarpum',
    leaf: 'broadleaved',
    cycle: 'evergreen',
    heightM: [10, 15],
    crownM: [6, 9],
  },
} as const satisfies Record<string, Species>;

export type SpeciesId = keyof typeof SPECIES;
/** Weighted species. */
export type Mix = Partial<Record<SpeciesId, number>>;

export function pickSpecies(mix: Mix, random: Random): SpeciesId {
  const entries = (Object.entries(mix) as [SpeciesId, number][]).filter(([, w]) => w > 0);
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let u = random.next() * total;
  for (const [id, w] of entries) if ((u -= w) < 0) return id;
  return entries.at(-1)![0];
}

/** A tree's size: its crown drawn from the species' range and held to `maxCrownM`; its height
 * from the species' range, shortened in proportion where the crown was held back. */
export function treeSize(
  id: SpeciesId,
  random: Random,
  maxCrownM = Infinity,
): { heightM: number; crownM: number } {
  const s = SPECIES[id];
  const drawn = random.uniform(s.crownM[0], s.crownM[1]);
  const crownM = Math.max(1, Math.floor(Math.min(drawn, maxCrownM) * 2) / 2);
  const heightM = Math.round(random.uniform(s.heightM[0], s.heightM[1]) * Math.min(1, crownM / drawn));
  return { heightM: Math.max(3, heightM), crownM };
}

/** A tree's OSM tags. `denotation`: `avenue` in a street's row, `landmark` alone on a square,
 * `urban` elsewhere. */
export function treeTags(
  id: SpeciesId,
  size: { heightM: number; crownM: number },
  denotation: 'avenue' | 'urban' | 'landmark',
): Tags {
  const s = SPECIES[id];
  return [
    ['natural', 'tree'],
    ['genus', s.genus],
    ['species', s.species],
    ['leaf_type', s.leaf],
    ['leaf_cycle', s.cycle],
    ['height', String(size.heightM)],
    ['diameter_crown', String(size.crownM)],
    ['denotation', denotation],
  ];
}

/**
 * What one morphology plants. Each form of `greenery.ts` reads its part; a morphology's
 * parameters can override the numbers named in `PARAM_KEYS`.
 */
export interface GreenProfile {
  /** Street rows: the species (one per street, as an avenue is planted), the spacing and the
   * roles that are lined. */
  street: { mix: Mix; spacingM: number; roles: readonly StreetRole[] };
  /** Who plants the yards perimeter blocks leave inside: the `garden` form (the plots' rear
   * gardens running on), or the `courtyard` form, green or paved. */
  yards: 'garden' | 'green' | 'paved';
  /** Private gardens on house plots: the tags of their ground and which sides have one. */
  garden: { tags: Tags; front: boolean; rear: boolean };
  /** Trees in private gardens: how many per plot, least and most, and which. */
  gardenTrees: { perPlot: readonly [number, number]; mix: Mix };
  /** Courtyards: the tags of a green one, ground per tree, a playground from this size, and for a
   * paved one the share that has a tree. */
  courtyard: { tags: Tags; m2PerTree: number; mix: Mix; playgroundM2: number; pavedTreeShare: number };
  /** Parks: the species of the rows along their edges and a playground from this size. */
  park: { mix: Mix; rowSpacingM: number; playgroundM2: number };
  /** Ground round apartment blocks on their own plot. */
  communal: { tags: Tags; m2PerTree: number; mix: Mix; playground: boolean; pool: boolean };
  /** Squares: the species. */
  square: { mix: Mix };
  /** Trees round surface car parks. */
  lot: { mix: Mix; spacingM: number };
}

const GARDEN: Tags = [['leisure', 'garden'], ['garden:type', 'residential'], ['access', 'private']];
const LAWN: Tags = [['landuse', 'grass'], ['access', 'private']];
const ALL_STREETS: StreetRole[] = ['arterial', 'collector', 'local', 'cul-de-sac'];

const BASE: GreenProfile = {
  street: { mix: { lime: 2, maple: 1, plane: 1 }, spacingM: 10, roles: ALL_STREETS },
  yards: 'green',
  garden: { tags: GARDEN, front: true, rear: true },
  gardenTrees: { perPlot: [0, 1], mix: { apple: 2, birch: 1, rowan: 1 } },
  courtyard: {
    tags: [['leisure', 'garden'], ['access', 'private']],
    m2PerTree: 150,
    mix: { maple: 1, hornbeam: 1, birch: 1 },
    playgroundM2: 1500,
    pavedTreeShare: 0.25,
  },
  park: { mix: { lime: 1, plane: 1, chestnut: 1 }, rowSpacingM: 11, playgroundM2: 2500 },
  communal: {
    tags: [['landuse', 'grass']],
    m2PerTree: 250,
    mix: { birch: 2, plane: 1, maple: 1 },
    playground: true,
    pool: false,
  },
  square: { mix: { lime: 1 } },
  lot: { mix: { maple: 1, hornbeam: 1 }, spacingM: 10 },
};

/**
 * Each morphology's planting, from its reference row (docs/tasks/TASK-556.md) and the sources in
 * docs/tasks/TASK-561.md.
 */
export const PROFILES: Record<MorphologyId, GreenProfile> = {
  // Few street trees, on the main streets only; rear gardens with a fruit tree; a lime on the
  // market square.
  medieval: {
    ...BASE,
    street: { mix: { lime: 1 }, spacingM: 12, roles: ['arterial', 'collector'] },
    yards: 'garden',
    garden: { tags: GARDEN, front: false, rear: true },
    gardenTrees: { perPlot: [0, 1], mix: { apple: 3, maple: 1 } },
    square: { mix: { lime: 1 } },
  },
  // US grid and the Eixample: planes, honey locusts and nettle trees 8-10 m apart; green inner
  // courtyards.
  grid: {
    ...BASE,
    street: { mix: { plane: 3, locust: 2, hackberry: 2 }, spacingM: 9, roles: ALL_STREETS },
    yards: 'green',
    gardenTrees: { perPlot: [0, 2], mix: { redMaple: 1, locust: 1, apple: 1 } },
    courtyard: { ...BASE.courtyard, mix: { hackberry: 1, plane: 1, locust: 1 }, m2PerTree: 120 },
    park: { mix: { plane: 2, oak: 1, locust: 1 }, rowSpacingM: 10, playgroundM2: 2500 },
  },
  // Barcelona's superblocks: nettle trees and planes 8 m apart; the courtyards and the calmed
  // streets green, a playground in each large courtyard.
  superblock: {
    ...BASE,
    street: { mix: { hackberry: 3, plane: 2 }, spacingM: 8, roles: ALL_STREETS },
    yards: 'green',
    courtyard: {
      ...BASE.courtyard,
      mix: { hackberry: 1, plane: 1, lime: 1 },
      m2PerTree: 100,
      playgroundM2: 1000,
    },
    park: { mix: { plane: 1, hackberry: 1 }, rowSpacingM: 9, playgroundM2: 2000 },
  },
  // Paris: planes and horse chestnuts in rows along the boulevards (double where the sidewalk
  // allows), courtyards paved light wells, a tree in a few; chestnuts on the squares.
  haussmann: {
    ...BASE,
    street: { mix: { plane: 3, chestnut: 1 }, spacingM: 9, roles: ['arterial', 'collector'] },
    yards: 'paved',
    courtyard: { ...BASE.courtyard, mix: { maple: 1, hornbeam: 1 }, pavedTreeShare: 0.2 },
    park: { mix: { chestnut: 2, plane: 1, lime: 1 }, rowSpacingM: 9, playgroundM2: 2500 },
    square: { mix: { chestnut: 2, plane: 1 } },
  },
  // Victorian terraces: planes, limes and cherries 12 m apart; a small front garden, a long rear
  // garden, a tree in some.
  'uk-terrace': {
    ...BASE,
    street: { mix: { plane: 2, lime: 2, cherry: 1 }, spacingM: 12, roles: ALL_STREETS },
    yards: 'garden',
    garden: { tags: GARDEN, front: true, rear: true },
    gardenTrees: { perPlot: [0, 1], mix: { apple: 2, birch: 1, cherry: 1, rowan: 1 } },
  },
  // Towers in the park: mown amenity grass round the slabs, birches and planes in loose groups,
  // a playground per estate.
  'uk-postwar': {
    ...BASE,
    street: { mix: { lime: 1, plane: 1, birch: 1 }, spacingM: 12, roles: ALL_STREETS },
    yards: 'green',
    courtyard: { ...BASE.courtyard, tags: [['landuse', 'grass']] },
    communal: {
      tags: [['landuse', 'grass']],
      m2PerTree: 220,
      mix: { birch: 3, plane: 1, rowan: 1, scotsPine: 1 },
      playground: true,
      pool: false,
    },
  },
  // US suburbs: maples, oaks and honey locusts 12 m apart; front and back lawns, one to three
  // trees a lot, a conifer among them now and then.
  sprawl: {
    ...BASE,
    street: { mix: { redMaple: 2, oak: 1, locust: 1 }, spacingM: 12, roles: ALL_STREETS },
    yards: 'garden',
    garden: { tags: LAWN, front: true, rear: true },
    gardenTrees: { perPlot: [1, 3], mix: { redMaple: 3, oak: 2, spruce: 1, apple: 1 } },
    park: { mix: { oak: 2, redMaple: 1, spruce: 1 }, rowSpacingM: 12, playgroundM2: 3000 },
    lot: { mix: { redMaple: 1, locust: 1 }, spacingM: 10 },
  },
  // Singapore and Chinese estates: rain trees and yellow flames, landscaped grounds with a pool
  // and a playground. Evergreen broadleaves: the renderer's seasonal looks bare every broadleaf
  // in winter (TASK-561, owner question).
  gated: {
    ...BASE,
    street: { mix: { rainTree: 2, flame: 1 }, spacingM: 10, roles: ALL_STREETS },
    yards: 'green',
    courtyard: { ...BASE.courtyard, mix: { flame: 1, rainTree: 1 } },
    communal: {
      tags: [['leisure', 'garden'], ['access', 'private']],
      m2PerTree: 120,
      mix: { rainTree: 1, flame: 2 },
      playground: true,
      pool: true,
    },
    park: { mix: { rainTree: 2, flame: 1 }, rowSpacingM: 12, playgroundM2: 2000 },
    lot: { mix: { flame: 1 }, spacingM: 10 },
  },
  // Japanese neighbourhoods: zelkovas, ginkgos and cherries on the wider streets only; narrow
  // front strips with a small pine or maple where the street-facing plants stand in pots.
  japanese: {
    ...BASE,
    street: { mix: { zelkova: 2, ginkgo: 2, cherry: 1 }, spacingM: 10, roles: ['arterial', 'collector'] },
    yards: 'garden',
    garden: { tags: GARDEN, front: true, rear: true },
    gardenTrees: { perPlot: [0, 2], mix: { japaneseMaple: 2, blackPine: 2, cherry: 1 } },
    park: { mix: { cherry: 2, zelkova: 1, ginkgo: 1 }, rowSpacingM: 8, playgroundM2: 1500 },
  },
};

/** The parameters a morphology may set to override its profile's numbers (`ParamSpec.key`). */
export const PARAM_KEYS = {
  /** Street tree spacing, metres (8-12 in the references). */
  treeSpacing: 'treeSpacing',
  /** Garden trees per plot, most. */
  gardenTrees: 'gardenTrees',
  /** Ground per courtyard or communal tree, square metres. */
  m2PerTree: 'm2PerTree',
} as const;

/** The profile with the morphology's parameter overrides. */
export function profileOf(id: MorphologyId, params: Params): GreenProfile {
  const p = PROFILES[id];
  const spacing = params[PARAM_KEYS.treeSpacing];
  const most = params[PARAM_KEYS.gardenTrees];
  const m2 = params[PARAM_KEYS.m2PerTree];
  return {
    ...p,
    street: { ...p.street, spacingM: spacing && spacing >= 4 ? spacing : p.street.spacingM },
    gardenTrees:
      most !== undefined && most >= 0
        ? { ...p.gardenTrees, perPlot: [Math.min(p.gardenTrees.perPlot[0], most), most] }
        : p.gardenTrees,
    courtyard: m2 && m2 >= 20 ? { ...p.courtyard, m2PerTree: m2 } : p.courtyard,
    communal: m2 && m2 >= 20 ? { ...p.communal, m2PerTree: m2 } : p.communal,
  };
}
