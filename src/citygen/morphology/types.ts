import type { Random } from '../../geo/random';
import type { OriginCountry } from '../xml';
import type { Point, Tags } from '../streets';

/**
 * TASK-556: the interfaces of the morphology generator (docs/tasks/TASK-556.md). One pipeline for
 * every morphology: streets → blocks → plots → footprints → parking → greenery → styles, written as
 * OSM XML for the app's importer. A morphology (`<name>.ts`) supplies the street pattern and the
 * rules each stage reads; the stages themselves live in `network.ts`, `parcels.ts`,
 * `footprints.ts`, `parking.ts`, `greenery.ts` and `style.ts`.
 *
 * Coordinates are metres around the area's centre, x east and y north, as in `streets.ts`; rings
 * are counter-clockwise without the closing repeat.
 */

export const MORPHOLOGY_IDS = [
  'medieval',
  'grid',
  'superblock',
  'haussmann',
  'uk-terrace',
  'uk-postwar',
  'sprawl',
  'gated',
  'japanese',
] as const;
export type MorphologyId = (typeof MORPHOLOGY_IDS)[number];

/** A street's role: its OSM tags and its clearance (`network.ts`, `ROLES`). A `footway` is a
 * path for people on foot (TASK-565): it bounds no block and fronts no plot (`splitsBlocks`). */
export type StreetRole =
  'arterial' | 'collector' | 'local' | 'street' | 'lane' | 'alley' | 'cul-de-sac' | 'footway';

/** Streets as a planar graph: they meet only at shared points. */
export interface Network {
  points: Point[];
  streets: NetworkStreet[];
  /** Walls and other lines that are not streets (`barrier=city_wall`), drawn as context. */
  walls?: Point[][];
}
export interface NetworkStreet {
  role: StreetRole;
  /** Indices into `points`; a cul-de-sac's dead end carries a turning circle. */
  nodes: number[];
  name: string;
  /** Runs past the area's bounds (the importer clips it there). */
  stub?: boolean;
  /** Metres from the centreline that buildings keep, where it differs from its role's
   * (`ROLES`): a medieval lane narrower than a living street's usual section (TASK-564). */
  clearance?: number;
}

/** A face of the street graph and the ground it leaves for plots. */
export interface Block {
  id: number;
  /** The face: street centrelines around it (a dead end inside it runs in and back out). */
  face: Point[];
  /** The lot line: each street side moved in by its clearance; null where none is left. */
  lot: Point[] | null;
  /** Each lot-line edge's street role (edge k runs from lot[k] to lot[k + 1]). */
  edgeRoles: StreetRole[];
  /** Each lot-line edge's street, an index into `Network.streets`. */
  edgeStreets: number[];
  /** Lot-line edges that are a corner's chamfer (`GridParams.chamfer`). */
  chamfer: boolean[];
  area: number;
  /** What the morphology made of it. */
  use: BlockUse;
}

/** TASK-560: `parking`, a block given over to car parks: its plots, left without buildings, are
 * the parking stage's sites (`ParkingRules.sites`). */
export type BlockUse =
  'perimeter' | 'square' | 'park' | 'church' | 'commercial' | 'open' | 'parking' | 'none';

/** How a block's lot is divided (`parcels.ts`). */
export type Subdivision =
  | {
      /** Plots along the street sides, a strip `depth` deep, frontages drawn from `frontage`;
       * corner plots where two fronting sides meet; what is left inside is a yard. */
      kind: 'perimeter';
      depth: number;
      frontage: readonly [number, number];
      /** Roles that give a plot its frontage; other sides take none. */
      fronting: readonly StreetRole[];
      /** A share of plots drawn `wide` times wider (two to three old plots joined, TASK-564);
       * absent, none. */
      joined?: { share: number; wide: readonly [number, number] };
      /** Acute corners get a short kite of a plot instead of a long wedge, and a run's folded back
       * line is repaired whole (`untangle`, TASK-564). */
      capCorners?: boolean;
      /** Of the depths tried, the one whose plots cover the most of the lot, not the first that
       * drops none (TASK-564). */
      fullest?: boolean;
      /** With `capCorners`: a plot that meeting another would leave shallower than this (its area
       * over its frontage) is left to the other, its ground a yard (TASK-566); absent, none. */
      minDepth?: number;
    }
  | {
      /** Recursive cuts across the long side of each piece's oriented box until a piece is
       * below `area`; pieces without a fronting side are left open. */
      kind: 'split';
      area: number;
      minWidth: number;
      fronting: readonly StreetRole[];
    }
  | { kind: 'whole' }
  | { kind: 'none' };

export interface Zoning {
  use: BlockUse;
  subdivision: Subdivision;
}

export type PlotKind = 'corner' | 'middle' | 'whole' | 'split';

export interface Plot {
  id: number;
  block: number;
  ring: Point[];
  kind: PlotKind;
  /** Metres of street front, and the depth from it. */
  frontage: number;
  depth: number;
  /** For a perimeter plot: the front line (along the lot line) and the back, point for point,
   * so that a band at any depth between them is the plot's own (`footprints.ts`). */
  front?: Point[];
  back?: Point[];
  /** A corner plot's second front, from its corner to its far end. */
  front2?: Point[];
  /** The block's use, so that the footprint rules can tell a shop plot. */
  use: BlockUse;
  /** The role of the street it fronts (the busier of a corner's two). */
  frontRole?: StreetRole;
}

/** A building's role: what its style table and the facts panel call it. TASK-557 adds a
 * microdistrict's slab block, a school, an estate's clubhouse and its gatehouse, and a one-storey
 * workshop over a block's interior; TASK-559 the post-war tower and slab block (storeys of their
 * own, apart from the houses') and the shrine; TASK-558 the works on a terrace estate's small
 * blocks. */
export type BuildingRole =
  | 'house'
  | 'townhouse'
  | 'apartments'
  | 'shop'
  | 'garage'
  | 'church'
  | 'mall'
  | 'slab'
  | 'school'
  | 'clubhouse'
  | 'gatehouse'
  | 'workshop'
  | 'tower'
  | 'shrine'
  | 'works';

export interface Footprint {
  id: number;
  plot: number;
  ring: Point[];
  role: BuildingRole;
  /** Shares a wall with its neighbour. */
  attached: boolean;
  /** The rules that made it, in plain words (the lab's facts panel). */
  rules: string[];
  /** Filled by the style stage. */
  tags: Tags;
}

/**
 * TASK-560: the parking forms (`parking.ts`). `surface-lot`: a car park of bays along aisles, on a
 * shop's plot or a site; `on-street`: bays along the kerb, tagged on the streets; `driveway`: a
 * house's paved pad in front of its garage, or a one-car pad; `garage`: a garage court, rows of
 * lock-ups facing a forecourt; `multistorey`: a car park building; `underground`: a basement car
 * park under a block of flats, entered by a ramp from the street; `coin`: a small pay lot on a
 * vacant plot (Japan).
 */
export type ParkingForm =
  'surface-lot' | 'on-street' | 'driveway' | 'garage' | 'multistorey' | 'underground' | 'coin';

/** The forms that take a site: a plot of a block zoned `parking`, or a plot left vacant. */
export type SiteForm = 'surface-lot' | 'garage' | 'multistorey' | 'coin';

/** Bays along the kerb, by street role; `none` tags the street `parking:both=no`. */
export type KerbLayout = 'parallel' | 'angled' | 'perpendicular' | 'none';

/** TASK-560: how a morphology parks its cars; every field optional (defaults in `parking.ts`). */
export interface ParkingRules {
  /** Kerb parking by street role. A role left out is not tagged: the importer's own reading
   * (parallel bays both sides of a residential street). A layout that the role's clearance has
   * no room for steps down to one that fits (perpendicular, angled, parallel, none). */
  onStreet?: Partial<Record<StreetRole, KerbLayout>>;
  /** Weights of the forms a site takes, among the listed forms; the first that fits wins. */
  sites?: Partial<Record<SiteForm, number>>;
  /** Share of vacant plots (in blocks not zoned `parking`) that become sites; default 0. */
  vacant?: number;
  /** Share of houses without a garage that get a pad; one with a garage always gets one. */
  driveways?: number;
  /** Share of blocks of flats with an underground car park. */
  underground?: number;
  /** A tree island every so many bays along a surface lot's outer rows; 0 for none. */
  treeEvery?: number;
  /** Storeys of a multistorey car park, least and most. */
  storeys?: readonly [number, number];
}

export interface ParkingArea {
  form: ParkingForm;
  /** The ground it covers: the lot, the pad, the court, the car park's footprint, the basement
   * (under its building), the kerb band. */
  ring: Point[];
  /** The plot it serves; -1 for kerb parking. */
  plot: number;
  /** Phase 1's drive and single aisle (still written as before; TASK-560's forms use `drive` and
   * `aisles`). */
  access?: { street: number; mouth: Point; entry: Point; end: Point };
  rules: string[];
  /** TASK-560: the OSM tags of `ring`; absent for kerb bands (their street carries the tags). */
  tags?: Tags;
  /** The bays as laid out, for the plan and the tests (the importer lays its own by its rules). */
  bays?: Point[][];
  /** Spaces it offers (`capacity`). */
  spaces?: number;
  /** The drive from the street: `mouth` is a point of `Network.points` on street `street`, the
   * line runs from it to the lot's aisle, the court's end or the car park's entrance. */
  drive?: { street: number; mouth: number; line: Point[] };
  /** Parking aisles (`service=parking_aisle`); they meet each other and the drive at shared
   * points (compared by value). */
  aisles?: Point[][];
  /** `amenity=parking_entrance` at the drive's end, for a building's car park. */
  entrance?: Point;
  /** Buildings of the car park: the garage rows, the multistorey. */
  structures?: { ring: Point[]; tags: Tags }[];
  /** Trees on the lot's islands. */
  trees?: Point[];
  /** For kerb bands: the street, its side (left of its node order) and the layout. */
  kerb?: { street: number; side: 'left' | 'right'; layout: Exclude<KerbLayout, 'none'> };
}

/** TASK-561: `communal` is the open ground round apartment blocks on their own plot; `lot-trees`
 * the trees round and between surface car parks (`greenery.ts`). */
export type GreeneryForm =
  | 'park'
  | 'garden'
  | 'courtyard'
  | 'street-trees'
  | 'yard-trees'
  | 'square'
  | 'communal'
  | 'lot-trees';

export interface Green {
  form: GreeneryForm;
  /** An area (park, garden), or points (trees). */
  ring?: Point[];
  points?: Point[];
  block: number;
  tags: Tags;
}

/** The layout so far, as the parking and greenery stages see it. */
export interface Layout {
  network: Network;
  blocks: Block[];
  plots: Plot[];
  buildings: Omit<Footprint, 'tags'>[];
  /** Each block's yard: the ground its perimeter plots leave inside. */
  yards: (Point[] | null)[];
  /** TASK-560: the parking placed so far (the parking stage fills it; greenery may read it). */
  parking?: ParkingArea[];
}

/** One of a morphology's main parameters, as the lab shows it. */
export interface ParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
  /** A switch: 0 or 1. */
  toggle?: boolean;
}
export type Params = Record<string, number>;

export interface GenerateOptions {
  morphology: MorphologyId;
  /** The geometry's seed. */
  seed: number;
  /** The styles' seed: a new one rerolls the tags and keeps every outline. */
  styleSeed: number;
  /** The side of the square area, metres. */
  sizeM: number;
  /** The morphology's parameters; missing ones take its defaults. */
  params?: Params;
  /** Weights over the style table's (`StyleTable`), by role, tag and value. */
  styleWeights?: StyleOverrides;
}

/** Everything one run of the pipeline makes. */
export interface Generated {
  options: GenerateOptions & { params: Params };
  country: OriginCountry;
  network: Network;
  blocks: Block[];
  plots: Plot[];
  buildings: Footprint[];
  parking: ParkingArea[];
  greenery: Green[];
  /** Metres around the centre. */
  bounds: { west: number; south: number; east: number; north: number };
}

/** What a stage sees: the options, the parameters and a random stream of its own. */
export interface Context {
  options: GenerateOptions;
  params: Params;
  sizeM: number;
  random: (stage: string) => Random;
}

/** Weighted values of one tag; a weight of 0 leaves the value out. */
export type Weights = Record<string, number>;
export type StyleTag =
  | 'building'
  | 'roof:shape'
  | 'roof:material'
  | 'roof:colour'
  | 'building:material'
  | 'building:colour';
export const STYLE_TAGS: StyleTag[] = [
  'building',
  'roof:shape',
  'roof:material',
  'roof:colour',
  'building:material',
  'building:colour',
];

export interface RoleStyle {
  tags: Record<StyleTag, Weights>;
  /** Storeys, least and most; the morphology's `minLevels` and `maxLevels` override the main
   * roles' (`style.ts`). */
  levels: readonly [number, number];
  /** `start_date`, a year drawn between the two. */
  built: readonly [number, number];
  /** Tags written as given on every building of the role (a spire's `roof:height`). */
  fixed?: Tags;
}
export type StyleTable = Partial<Record<BuildingRole, RoleStyle>>;
export type StyleOverrides = Partial<Record<BuildingRole, Partial<Record<StyleTag, Weights>>>>;

/** A row of the reference table in docs/tasks/TASK-556.md: typical real dimensions. */
export interface Reference {
  blockM: string;
  streetsM: string;
  plotM: string;
  setbackM: string;
  coverage: string;
  storeys: string;
  roofs: string;
  parking: string;
  greenery: string;
}

/**
 * A morphology. Phase 1 builds `grid`, `medieval` and `sprawl`; the other six carry their name,
 * reference and parameters only (`build` absent) until phase 2 builds them, each in its own file.
 */
export interface Morphology {
  id: MorphologyId;
  name: string;
  /** Where the generated area lies, for the importer's country rules and the Model city's
   * region (`xml.ts`): `fr` drives on the right, `jp` and `sg` on the left (TASK-565). */
  country: OriginCountry;
  reference: Reference;
  params: ParamSpec[];
  defaults: Params;
  /** Named sets of parameters (Eixample on the grid). */
  presets?: Record<string, Params>;
  /** The default area, metres a side. */
  sizeM: number;
  styles: StyleTable;
  build?: MorphologyBuild;
  /** Buildings write one node where their corners meet (party walls share their nodes, as in
   * OSM), so that a closed row reads as one built ring round its yard (TASK-564). */
  sharedNodes?: boolean;
}

export interface MorphologyBuild {
  /** The street network. */
  streets(ctx: Context): Network;
  /** Each block's use and subdivision, given every block (so that a few become parks or the
   * market square). */
  zone(ctx: Context, blocks: Block[], network: Network): Zoning[];
  /** The footprints on one plot, inside it; `nextId` numbers them. */
  footprints(ctx: Context, plot: Plot, block: Block): Omit<Footprint, 'id' | 'tags'>[];
  parking: ParkingForm[];
  /** TASK-560: the parking forms' rules; defaults in `parking.ts`. */
  parkingRules?: ParkingRules;
  greenery: GreeneryForm[];
}
