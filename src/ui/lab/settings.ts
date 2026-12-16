import type { RoofRegion } from '../../render3d/roof-finish';
import {
  defaultShape,
  shapeKinds,
  shapeRanges,
  type ShapeKind,
  type ShapeParams,
} from './footprints';

// TASK-547: the Building lab's settings, their defaults, and their form in the address
// (`?lab=buildings&s=...`): the settings that differ from the defaults, as JSON in base64url. A
// link read back is checked field by field; anything unknown or out of range takes its default.

export const regions = ['tile', 'slate', 'shingle', 'neutral'] as const satisfies RoofRegion[];

/** The uses the controls offer: the `building=*` value and the land use the plot stands on. */
export const uses = {
  house: { name: 'House', building: 'house', landuse: 'residential' },
  terrace: { name: 'Terrace', building: 'terrace', landuse: 'residential' },
  residential: { name: 'Residential', building: 'residential', landuse: 'residential' },
  apartments: { name: 'Apartments', building: 'apartments', landuse: 'residential' },
  mixed: { name: 'Mixed use, shops', building: 'yes', landuse: 'retail' },
  yes: { name: 'Untagged (yes)', building: 'yes', landuse: 'residential' },
  retail: { name: 'Retail', building: 'retail', landuse: 'retail' },
  office: { name: 'Office', building: 'office', landuse: 'commercial' },
  commercial: { name: 'Commercial', building: 'commercial', landuse: 'commercial' },
  industrial: { name: 'Industrial', building: 'industrial', landuse: 'industrial' },
  warehouse: { name: 'Warehouse', building: 'warehouse', landuse: 'industrial' },
  shed: { name: 'Shed', building: 'shed', landuse: 'residential' },
  garage: { name: 'Garage', building: 'garage', landuse: 'residential' },
} as const;
export type UseId = keyof typeof uses;
export const useIds = Object.keys(uses) as UseId[];

export const roofShapes = [
  'flat',
  'gabled',
  'hipped',
  'half-hipped',
  'pyramidal',
  'skillion',
  'mansard',
  'gambrel',
  'round',
  'dome',
  'onion',
] as const;
export const roofMaterials = [
  'roof_tiles',
  'slate',
  'concrete',
  'metal',
  'copper',
  'asphalt',
  'wood',
  'gravel',
  'grass',
  'glass',
] as const;
export const wallMaterials = [
  'brick',
  'plaster',
  'stone',
  'concrete',
  'metal',
  'wood',
  'glass',
] as const;

/** The tags a city's data carries for one building; null is unset. */
export interface BuildingInputs {
  use: UseId;
  levels: number;
  /** `height`, m; null leaves it to the levels. */
  heightM: number | null;
  roofShape: (typeof roofShapes)[number] | null;
  roofMaterial: (typeof roofMaterials)[number] | null;
  roofColour: string | null;
  wallMaterial: (typeof wallMaterials)[number] | null;
  wallColour: string | null;
}

/** Which real footprints are drawn: a city (or all), a group of `building` values, an area band,
 * and the draw (Shuffle moves it on). */
export interface RealPick {
  city: string;
  group: RealGroup;
  minM2: number;
  maxM2: number;
  draw: number;
  /** The one of the drawn set the single view shows. */
  index: number;
  /** The single view takes the footprint's own `building`, levels and height. */
  mapped: boolean;
}
export const realGroups = {
  all: { name: 'Any', values: [] },
  house: {
    name: 'Houses',
    values: ['house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'dwelling_house'],
  },
  flats: { name: 'Apartments', values: ['apartments', 'residential', 'dormitory'] },
  work: {
    name: 'Offices, shops',
    values: ['office', 'commercial', 'retail', 'supermarket', 'kiosk'],
  },
  industry: { name: 'Industry', values: ['industrial', 'warehouse', 'manufacture', 'service'] },
  small: { name: 'Sheds, garages', values: ['shed', 'garage', 'garages', 'hut', 'container'] },
  yes: { name: 'Untagged (yes)', values: ['yes'] },
  // Every other `building` value: churches, schools, hotels, stations, public buildings.
  other: { name: 'Other (churches, schools…)', values: [] },
} as const;

/** `building` values that are not buildings with walls: canopies, carports, ships, bridges, ruins.
 *  The real footprints leave them out (dev/lab/real-footprints.ts). */
export const notWalled = new Set([
  'roof',
  'carport',
  'canopy',
  'ship',
  'boat',
  'bridge',
  'construction',
  'ruins',
  'demolished',
  'collapsed',
  'no',
]);

/** The real-footprint class of a `building` value. */
export function realGroupOf(building: string): Exclude<RealGroup, 'all'> {
  for (const [group, { values }] of Object.entries(realGroups) as [
    RealGroup,
    { values: readonly string[] },
  ][])
    if (group !== 'all' && group !== 'other' && values.includes(building)) return group;
  return 'other';
}

export type RealGroup = keyof typeof realGroups;

export type StockShape = ShapeKind | 'real';
export const stockShapes: StockShape[] = [...shapeKinds, 'real'];
export const sweepParams = ['none', 'area', 'height', 'irregularity', 'use', 'shape'] as const;
export type SweepParam = (typeof sweepParams)[number];

export interface StockSettings {
  rows: number;
  cols: number;
  /** Weights, 0 to 10. */
  shapes: Record<StockShape, number>;
  uses: Record<UseId, number>;
  /** Footprint area, m², drawn evenly on a log scale. */
  minM2: number;
  maxM2: number;
  minLevels: number;
  maxLevels: number;
  /** 0 to 1: free corners, jitter, corner cuts, the turn of each building. */
  irregularity: number;
  /** The open ground between neighbouring buildings, m. */
  spacingM: number;
  sweepX: SweepParam;
  sweepY: SweepParam;
  seed: number;
}

export interface LabSettings {
  mode: 'single' | 'stock';
  region: RoofRegion;
  light: 'day' | 'evening' | 'night';
  /** The Model city's trees, off by default so they stand in front of no facade. */
  trees: boolean;
  /** Single: a generated footprint or a real one. */
  source: 'generated' | 'real';
  shape: ShapeParams;
  real: RealPick;
  inputs: BuildingInputs;
  /** Moves the building by up to a metre: the rules hash its outline, so this re-draws their
   * picks. 0 leaves it in place. */
  nudge: number;
  /** Single: open ground round the plot, or neighbours as close as a town centre's (the rules
   * read the share of the ground built on). */
  surround: 'open' | 'dense';
  stock: StockSettings;
}

const zeros = <K extends string>(keys: readonly K[]) =>
  Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

export const defaultSettings: LabSettings = {
  mode: 'single',
  region: 'tile',
  light: 'day',
  trees: false,
  source: 'generated',
  shape: defaultShape,
  real: { city: 'all', group: 'all', minM2: 50, maxM2: 2000, draw: 1, index: 0, mapped: false },
  inputs: {
    use: 'apartments',
    levels: 4,
    heightM: null,
    roofShape: null,
    roofMaterial: null,
    roofColour: null,
    wallMaterial: null,
    wallColour: null,
  },
  nudge: 0,
  surround: 'open',
  stock: {
    rows: 6,
    cols: 6,
    shapes: { ...zeros(stockShapes), rect: 4, L: 2, T: 1, U: 1, courtyard: 1, irregular: 1 },
    uses: { ...zeros(useIds), house: 2, apartments: 3, residential: 2, mixed: 1, office: 1 },
    minM2: 80,
    maxM2: 1200,
    minLevels: 2,
    maxLevels: 6,
    irregularity: 0.2,
    spacingM: 8,
    sweepX: 'none',
    sweepY: 'none',
    seed: 1,
  },
};

export const stockRanges = {
  rows: [1, 12],
  cols: [1, 12],
  minM2: [20, 6000],
  maxM2: [20, 6000],
  minLevels: [1, 30],
  maxLevels: [1, 30],
  irregularity: [0, 1],
  spacingM: [0, 60],
  seed: [0, 99999],
} as const;

// ---- The address form -----------------------------------------------------------------------

/** The settings that differ from `base`, or undefined where none do. */
function diff(value: unknown, base: unknown): unknown {
  if (typeof value === 'object' && value !== null && typeof base === 'object' && base !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const d = diff(v, (base as Record<string, unknown>)[k]);
      if (d !== undefined) out[k] = d;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value === base ? undefined : value;
}

const toBase64Url = (text: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
const fromBase64Url = (text: string) =>
  new TextDecoder().decode(
    Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)),
  );

/** The address's query for the settings: `lab=buildings`, and `s` when any differs from the
 * defaults. */
export function settingsQuery(settings: LabSettings) {
  const changed = diff(settings, defaultSettings);
  const query = new URLSearchParams({ lab: 'buildings' });
  if (changed) query.set('s', toBase64Url(JSON.stringify(changed)));
  return `?${query}`;
}

type Raw = Record<string, unknown>;
const object = (v: unknown): Raw => (typeof v === 'object' && v !== null ? (v as Raw) : {});
const number = (v: unknown, fallback: number, [lo, hi]: readonly [number, number]) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const oneOf = <T>(v: unknown, list: readonly T[], fallback: T): T =>
  list.includes(v as T) ? (v as T) : fallback;
const orNull = <T>(v: unknown, list: readonly T[], fallback: T | null): T | null =>
  v === null ? null : list.includes(v as T) ? (v as T) : fallback;
/** A colour as OSM maps it: `#rgb`, `#rrggbb` or a word. */
export const colourValue = (v: unknown) =>
  typeof v === 'string' && /^(#[0-9a-f]{3}|#[0-9a-f]{6}|[a-z]{3,20})$/i.test(v.trim())
    ? v.trim()
    : null;
const weights = <K extends string>(v: unknown, base: Record<K, number>) => {
  const raw = object(v);
  return Object.fromEntries(
    Object.entries<number>(base).map(([k, w]) => [k, number(raw[k], w, [0, 10])]),
  ) as Record<K, number>;
};

/** Settings from untrusted JSON (an address), each field checked against `base`. */
export function parseSettings(value: unknown, base = defaultSettings): LabSettings {
  const v = object(value);
  const shape = object(v.shape),
    real = object(v.real),
    inputs = object(v.inputs),
    stock = object(v.stock);
  const shapeNumber = (key: keyof typeof shapeRanges) =>
    number(shape[key], base.shape[key], shapeRanges[key]);
  const stockNumber = (key: keyof typeof stockRanges) =>
    number(stock[key], base.stock[key], stockRanges[key]);
  return {
    mode: oneOf(v.mode, ['single', 'stock'] as const, base.mode),
    region: oneOf(v.region, regions, base.region),
    light: oneOf(v.light, ['day', 'evening', 'night'] as const, base.light),
    trees: typeof v.trees === 'boolean' ? v.trees : base.trees,
    source: oneOf(v.source, ['generated', 'real'] as const, base.source),
    shape: {
      shape: oneOf(shape.shape, shapeKinds, base.shape.shape),
      w: shapeNumber('w'),
      d: shapeNumber('d'),
      rotation: shapeNumber('rotation'),
      free: shapeNumber('free'),
      corner: oneOf(shape.corner, ['none', 'notch', 'chamfer'] as const, base.shape.corner),
      cornerM: shapeNumber('cornerM'),
      arm: shapeNumber('arm'),
      taper: shapeNumber('taper'),
      skew: shapeNumber('skew'),
      vertices: Math.round(shapeNumber('vertices')),
      radiusJitter: shapeNumber('radiusJitter'),
      angleJitter: shapeNumber('angleJitter'),
      units: Math.round(shapeNumber('units')),
      unitJitter: shapeNumber('unitJitter'),
      arc: shapeNumber('arc'),
      seed: Math.round(number(shape.seed, base.shape.seed, [0, 99999])),
    },
    real: {
      city:
        typeof real.city === 'string' && /^[a-z]{1,20}$/.test(real.city)
          ? real.city
          : base.real.city,
      group: oneOf(real.group, Object.keys(realGroups) as RealGroup[], base.real.group),
      minM2: number(real.minM2, base.real.minM2, [0, 50000]),
      maxM2: number(real.maxM2, base.real.maxM2, [0, 50000]),
      draw: Math.round(number(real.draw, base.real.draw, [0, 99999])),
      index: Math.round(number(real.index, base.real.index, [0, 99])),
      mapped: typeof real.mapped === 'boolean' ? real.mapped : base.real.mapped,
    },
    inputs: {
      use: oneOf(inputs.use, useIds, base.inputs.use),
      levels: Math.round(number(inputs.levels, base.inputs.levels, [1, 60])),
      heightM:
        inputs.heightM === undefined
          ? base.inputs.heightM
          : typeof inputs.heightM === 'number'
            ? number(inputs.heightM, 0, [2, 250])
            : null,
      roofShape: orNull(inputs.roofShape, roofShapes, base.inputs.roofShape),
      roofMaterial: orNull(inputs.roofMaterial, roofMaterials, base.inputs.roofMaterial),
      roofColour:
        inputs.roofColour === undefined ? base.inputs.roofColour : colourValue(inputs.roofColour),
      wallMaterial: orNull(inputs.wallMaterial, wallMaterials, base.inputs.wallMaterial),
      wallColour:
        inputs.wallColour === undefined ? base.inputs.wallColour : colourValue(inputs.wallColour),
    },
    nudge: Math.round(number(v.nudge, base.nudge, [0, 99999])),
    surround: oneOf(v.surround, ['open', 'dense'] as const, base.surround),
    stock: {
      rows: Math.round(stockNumber('rows')),
      cols: Math.round(stockNumber('cols')),
      shapes: weights(stock.shapes, base.stock.shapes),
      uses: weights(stock.uses, base.stock.uses),
      minM2: stockNumber('minM2'),
      maxM2: stockNumber('maxM2'),
      minLevels: Math.round(stockNumber('minLevels')),
      maxLevels: Math.round(stockNumber('maxLevels')),
      irregularity: stockNumber('irregularity'),
      spacingM: stockNumber('spacingM'),
      sweepX: oneOf(stock.sweepX, sweepParams, base.stock.sweepX),
      sweepY: oneOf(stock.sweepY, sweepParams, base.stock.sweepY),
      seed: Math.round(stockNumber('seed')),
    },
  };
}

/** The settings an address carries (`?lab=buildings&s=...`); the defaults where it has none or
 * they cannot be read. */
export function settingsFromQuery(search: string): LabSettings {
  const s = new URLSearchParams(search).get('s');
  if (!s) return defaultSettings;
  try {
    return parseSettings(JSON.parse(fromBase64Url(s)));
  } catch {
    return defaultSettings;
  }
}
