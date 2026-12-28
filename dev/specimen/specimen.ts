import { localToLonLat } from '../../src/geo/projection';
import { importOsm } from '../../src/importers/osm';
import type { BalconyKind } from '../../src/render3d/balconies';
import type { Age, ApartmentVariant, Ground } from '../../src/render3d/facade-style';
import type { RoofRegion } from '../../src/render3d/roof-finish';
import type { City, RoofShape } from '../../src/schema';
import { buildingFacts, type Facts } from './rules';

// TASK-545: the specimen city, a hypothetical town per roofing region in which every building is a
// specimen of how the Model city style turns a building's inputs into its look. Each town is a
// grid of plots along east-west streets: a row per building use, a column per age band or shape
// variant. It is written as OSM XML and read by the app's own importer, so every input is one the
// map could carry. Dev and test builds only (`?city=specimen-<region>`, src/main.tsx).
//
// Age is not in the data: `ageOf` guesses it from the building's type, size, mapped roof and
// material, and the neighbourhood, then its seed (a hash of its outline) picks. The age columns
// move each building by at most a metre, in 10 cm steps, until the rules give the column's band;
// a band no step reaches is reported as unreached. Rows with their own cells (TASK-544's new
// flats) are nudged the same way until each cell's look comes up.

type Tags = [string, string][];

export const specimenRegions = ['tile', 'slate', 'shingle', 'neutral'] as const;

/** Where each town lies: a real place whose location gives the region (`roofRegion`). */
export const specimenPlaces: Record<RoofRegion, { name: string; lat: number; lon: number }> = {
  tile: { name: 'Central Europe (tile)', lat: 48.0, lon: 7.85 },
  slate: { name: 'Britain (slate)', lat: 53.96, lon: -1.08 },
  shingle: { name: 'US north-east (shingle)', lat: 42.36, lon: -71.06 },
  neutral: { name: 'Elsewhere (neutral)', lat: 37.57, lon: 126.98 },
};

export interface SpecimenRow {
  id: string;
  name: string;
  building: string;
  /** Footprint along the street and deep, m; a courtyard's side for a perimeter block. */
  w: number;
  d: number;
  courtyard?: number;
  levels: number;
  heightM?: number;
  landuse: string;
  /** The pitched shape the `pitched` column maps. */
  shape: RoofShape;
  /** The `mapped` column's tags. */
  mapped: Tags;
  /** Every plot of the row is nudged until `groundOf` gives this. */
  ground?: Ground;
  /** A row of its own cells in place of the columns: each plot the row's shape, no roof tags,
   * nudged until the rules give the cell's look. */
  cells?: SpecimenCell[];
}

/** What a plot is nudged toward: the rules' outputs it must show. */
export interface Want {
  age?: Exclude<Age, 'none'>;
  /** TASK-544's new flats (`apartmentStyleOf`). */
  variant?: ApartmentVariant;
  penthouse?: boolean;
  allTall?: boolean;
  /** A green flat roof (`greenRoofOf`). */
  green?: boolean;
  /** Balconies (`balconyStyleOf`). */
  balcony?: BalconyKind;
  staggered?: boolean;
}

export interface SpecimenCell {
  name: string;
  note: string;
  want: Want;
  /** TASK-552: its own footprint (m), `building` value and height, in place of the row's.
   * TASK-555: its levels, a mapped roof shape, and an L (a wing 6 m deep along the north and
   * one down the west side). */
  size?: {
    w: number;
    d: number;
    building?: string;
    heightM?: number;
    levels?: number;
    roof?: string;
    l?: boolean;
  };
}

export const specimenRows: SpecimenRow[] = [
  {
    id: 'house',
    name: 'Detached house',
    building: 'house',
    w: 11,
    d: 9,
    levels: 2,
    landuse: 'residential',
    shape: 'gabled',
    mapped: [
      ['building:material', 'brick'],
      ['roof:material', 'roof_tiles'],
      ['roof:colour', '#5a3a2e'],
      ['roof:shape', 'gabled'],
    ],
  },
  {
    id: 'terrace',
    name: 'Terraced houses',
    building: 'terrace',
    w: 30,
    d: 9,
    levels: 2,
    landuse: 'residential',
    shape: 'half-hipped',
    // TASK-546: a roof:material with no roof:shape; the shape is guessed, the slate kept.
    mapped: [
      ['building:material', 'stone'],
      ['roof:material', 'slate'],
    ],
  },
  {
    id: 'newhouse',
    name: 'New houses (TASK-546)',
    building: 'house',
    w: 12,
    d: 10,
    levels: 2,
    landuse: 'residential',
    shape: 'gabled',
    mapped: [],
    cells: Array.from({ length: 8 }, (_, i) => ({
      name: `New house ${i + 1}`,
      note: 'ageOf = modern, no roof tags',
      want: { age: 'modern' as const },
    })),
  },
  {
    id: 'outbuilding',
    name: 'Garage, one storey under 4 m (TASK-546)',
    building: 'garage',
    w: 6,
    d: 6,
    levels: 1,
    heightM: 3,
    landuse: 'residential',
    shape: 'gabled',
    mapped: [
      ['building:material', 'brick'],
      ['roof:material', 'metal'],
    ],
  },
  {
    id: 'garages',
    name: 'Garages and their doors (TASK-552)',
    building: 'garage',
    w: 3,
    d: 6,
    levels: 1,
    heightM: 2.6,
    landuse: 'residential',
    shape: 'gabled',
    mapped: [],
    cells: [
      { name: 'Single 3 × 6 m', note: 'one door', want: {}, size: { w: 3, d: 6 } },
      { name: 'Single 3.4 × 5.6 m', note: 'one door', want: {}, size: { w: 3.4, d: 5.6 } },
      { name: 'Double 6 × 6 m', note: 'a double bay', want: {}, size: { w: 6, d: 6 } },
      { name: 'Double 6.4 × 6.6 m', note: 'a double bay', want: {}, size: { w: 6.4, d: 6.6 } },
      {
        name: 'Row of garages 18 × 6 m',
        note: 'building=garages',
        want: {},
        size: { w: 18, d: 6, building: 'garages' },
      },
      {
        name: 'Back-to-back row 15 × 12 m',
        note: 'building=garages, two deep',
        want: {},
        size: { w: 15, d: 12, building: 'garages' },
      },
      { name: 'Too shallow 3.6 × 3.6 m', note: 'no door', want: {}, size: { w: 3.6, d: 3.6 } },
      {
        name: 'Low, 2.2 m',
        note: 'a storey of wall (TASK-554): a door',
        want: {},
        size: { w: 3, d: 6, heightM: 2.2 },
      },
    ],
  },
  {
    id: 'unlabelled',
    name: 'Garages the map leaves unlabelled, an L-shaped row, a low gabled garage (TASK-555)',
    building: 'yes',
    w: 18,
    d: 6,
    levels: 1,
    landuse: 'residential',
    shape: 'gabled',
    mapped: [],
    cells: [
      { name: 'Row 18 × 6 m', note: 'building=yes: garages', want: {}, size: { w: 18, d: 6 } },
      {
        name: 'Row 12 × 5.5 m',
        note: 'building=yes: garages',
        want: {},
        size: { w: 12, d: 5.5 },
      },
      { name: 'Single 3 × 6 m', note: 'building=yes: a shed', want: {}, size: { w: 3, d: 6 } },
      { name: 'Short 8 × 6 m', note: 'building=yes: three bays', want: {}, size: { w: 8, d: 6 } },
      { name: 'Deep 15 × 8.5 m', note: 'building=yes: a house', want: {}, size: { w: 15, d: 8.5 } },
      {
        name: 'Row 18 × 6 m, two storeys',
        note: 'building=yes, levels 2',
        want: {},
        size: { w: 18, d: 6, levels: 2 },
      },
      {
        name: 'L-shaped row 18 × 15 m',
        note: 'building=garages',
        want: {},
        size: { w: 18, d: 15, building: 'garages', l: true },
      },
      {
        name: 'Gabled garage, 3 m',
        note: 'building=garage, roof:shape=gabled',
        want: {},
        size: { w: 3, d: 6, building: 'garage', heightM: 3, roof: 'gabled' },
      },
    ],
  },
  {
    id: 'residential',
    name: 'Small block (building=residential)',
    building: 'residential',
    w: 20,
    d: 12,
    levels: 4,
    landuse: 'residential',
    shape: 'hipped',
    mapped: [
      ['building:colour', '#6f8fa8'],
      ['roof:colour', '#3c4a5a'],
      ['roof:shape', 'hipped'],
    ],
  },
  {
    id: 'perimeter',
    name: 'Perimeter block apartments',
    building: 'apartments',
    w: 44,
    d: 44,
    courtyard: 26,
    levels: 5,
    landuse: 'residential',
    shape: 'mansard',
    mapped: [
      ['building:material', 'plaster'],
      ['building:colour', '#e8d9a0'],
    ],
  },
  {
    id: 'slab',
    name: 'Modern apartment block',
    building: 'apartments',
    w: 42,
    d: 14,
    levels: 8,
    landuse: 'residential',
    shape: 'skillion',
    mapped: [['building:material', 'concrete']],
  },
  {
    id: 'flats',
    name: 'New apartment blocks (TASK-544)',
    building: 'apartments',
    w: 34,
    d: 15,
    levels: 6,
    landuse: 'residential',
    shape: 'gabled',
    mapped: [],
    cells: [
      {
        name: 'Recessed bays',
        note: 'variant recessed',
        want: { age: 'modern', variant: 'recessed' },
      },
      {
        name: 'Projecting frames',
        note: 'variant projecting',
        want: { age: 'modern', variant: 'projecting' },
      },
      {
        name: 'Coloured panels',
        note: 'variant panels',
        want: { age: 'modern', variant: 'panels' },
      },
      { name: 'Floor bands', note: 'variant banded', want: { age: 'modern', variant: 'banded' } },
      { name: 'Penthouse', note: 'penthouse wanted', want: { age: 'modern', penthouse: true } },
      {
        name: 'Tall windows throughout',
        note: 'allTall',
        want: { age: 'modern', allTall: true },
      },
      { name: 'Green roof', note: 'greenRoofOf', want: { age: 'modern', green: true } },
      {
        name: 'Staggered balconies',
        note: 'deep, staggered',
        want: { age: 'modern', balcony: 'deep', staggered: true },
      },
    ],
  },
  {
    id: 'mixed',
    name: 'Mixed use with shops',
    building: 'yes',
    w: 22,
    d: 14,
    levels: 5,
    landuse: 'retail',
    shape: 'mansard',
    ground: 'shop',
    mapped: [
      ['building:material', 'brick'],
      ['building:colour', '#b05a3c'],
      ['roof:material', 'copper'],
      ['roof:shape', 'mansard'],
    ],
  },
  {
    id: 'office',
    name: 'Office',
    building: 'office',
    w: 30,
    d: 20,
    levels: 6,
    landuse: 'commercial',
    shape: 'pyramidal',
    mapped: [
      ['building:material', 'glass'],
      ['roof:material', 'gravel'],
    ],
  },
  {
    id: 'bigoffice',
    name: 'Large office (rooftop plant)',
    building: 'office',
    w: 60,
    d: 56,
    levels: 7,
    landuse: 'commercial',
    shape: 'hipped',
    mapped: [
      ['building:material', 'concrete'],
      ['roof:material', 'grass'],
    ],
  },
  {
    id: 'bigbox',
    name: 'Big-box retail',
    building: 'retail',
    w: 58,
    d: 44,
    levels: 1,
    heightM: 8,
    landuse: 'retail',
    shape: 'skillion',
    mapped: [
      ['building:material', 'metal'],
      ['roof:material', 'metal'],
    ],
  },
  {
    id: 'shop',
    name: 'Small retail (TASK-546)',
    building: 'retail',
    w: 14,
    d: 12,
    levels: 1,
    heightM: 5,
    landuse: 'retail',
    shape: 'gabled',
    mapped: [
      ['building:material', 'brick'],
      ['roof:material', 'roof_tiles'],
    ],
  },
  {
    id: 'shed',
    name: 'Industrial shed',
    building: 'industrial',
    w: 48,
    d: 30,
    levels: 1,
    heightM: 9,
    landuse: 'industrial',
    shape: 'gabled',
    mapped: [
      ['building:material', 'metal'],
      ['building:colour', '#3f6e9a'],
      ['roof:material', 'metal'],
    ],
  },
  {
    id: 'warehouse',
    name: 'Warehouse',
    building: 'warehouse',
    w: 56,
    d: 36,
    levels: 1,
    heightM: 11,
    landuse: 'industrial',
    shape: 'gambrel',
    mapped: [
      ['building:material', 'concrete'],
      ['roof:material', 'asphalt'],
    ],
  },
];

export interface SpecimenColumn {
  id: string;
  name: string;
  /** What the column sets, for its heading. */
  note: string;
  age?: Exclude<Age, 'none'>;
  /** Footprint scale along each side, and the storeys (or height) times this. */
  scale?: number;
  storeys?: number;
  roof?: 'pitched' | 'flat' | 'mapped';
}

export const specimenColumns: SpecimenColumn[] = [
  { id: 'old', name: 'Old', note: 'no roof tags; nudged until ageOf = old', age: 'old' },
  {
    id: 'postwar',
    name: 'Post-war',
    note: 'no roof tags; nudged until ageOf = postwar',
    age: 'postwar',
  },
  {
    id: 'modern',
    name: 'Modern',
    note: 'no roof tags; nudged until ageOf = modern',
    age: 'modern',
  },
  {
    id: 'small',
    name: 'Smaller, lower',
    note: '0.7 × each side, fewer storeys',
    scale: 0.7,
    storeys: 0.6,
  },
  {
    id: 'large',
    name: 'Larger, taller',
    note: '1.25 × each side, 1.5 × storeys',
    scale: 1.25,
    storeys: 1.5,
  },
  { id: 'pitched', name: 'roof:shape mapped', note: 'a pitched roof:shape tag', roof: 'pitched' },
  { id: 'flat', name: 'roof:shape=flat', note: 'roof:shape=flat tagged', roof: 'flat' },
  {
    id: 'mapped',
    name: 'Materials mapped',
    note: 'building:/roof: material and colour tags',
    roof: 'mapped',
  },
];

const pitchM = 78;
const streetGapM = 7;
const setbackM = 5;
/** Open ground behind each row's buildings, where the boards put the labels of the row before. */
const labelRoomM = 26;

export interface Plot {
  row: SpecimenRow;
  column: SpecimenColumn;
  /** The footprint's centre before any nudge, its sides and its height. */
  x: number;
  y: number;
  w: number;
  d: number;
  levels: number;
  heightM: number | undefined;
  tags: Tags;
  /** The row's own cell in this column, if it has cells. */
  cell?: SpecimenCell;
}

/** The plots and streets, in local metres (x east, y south) about the town's centre. */
export function specimenLayout() {
  const plots: Plot[] = [];
  const streets: number[] = [];
  const rowSpans: { row: SpecimenRow; north: number; south: number }[] = [];
  const largest = (row: SpecimenRow) =>
    row.cells
      ? Math.max(...row.cells.map((c) => c.size?.d ?? row.d))
      : Math.max(...specimenColumns.map((c) => row.d * (c.scale ?? 1)));
  const depth = specimenRows.reduce(
    (sum, row) => sum + labelRoomM + largest(row) + setbackM + 2 * streetGapM,
    0,
  );
  let y = -depth / 2;
  for (const row of specimenRows) {
    const north = y + streetGapM;
    const front = north + labelRoomM + largest(row);
    const south = front + setbackM + streetGapM;
    streets.push(y);
    rowSpans.push({ row, north, south: front + setbackM });
    specimenColumns.forEach((plain, j) => {
      const cell = row.cells?.[j];
      // A row of cells keeps its shape in every column.
      const column: SpecimenColumn = cell
        ? { id: plain.id, name: cell.name, note: cell.note }
        : plain;
      const scale = column.scale ?? 1;
      const d = cell?.size?.d ?? Math.round(row.d * scale * 10) / 10;
      const w = cell?.size?.w ?? Math.round(row.w * scale * 10) / 10;
      const levels =
        cell?.size?.levels ?? Math.max(1, Math.round(row.levels * (column.storeys ?? 1)));
      const heightM =
        cell?.size?.heightM ??
        (row.heightM === undefined ? undefined : Math.round(row.heightM * (column.storeys ?? 1)));
      const tags: Tags = [
        ['building', cell?.size?.building ?? row.building],
        ['building:levels', String(levels)],
        ...(heightM === undefined ? [] : ([['height', String(heightM)]] as Tags)),
        ...(cell?.size?.roof ? ([['roof:shape', cell.size.roof]] as Tags) : []),
        ...(column.roof === 'pitched'
          ? ([['roof:shape', row.shape]] as Tags)
          : column.roof === 'flat'
            ? ([['roof:shape', 'flat']] as Tags)
            : column.roof === 'mapped'
              ? row.mapped
              : []),
      ];
      plots.push({
        row,
        column,
        x: (j - (specimenColumns.length - 1) / 2) * pitchM,
        y: front - d / 2,
        w,
        d,
        levels,
        heightM,
        tags,
        ...(cell && { cell }),
      });
    });
    y = south;
  }
  streets.push(y);
  const halfWidth = (specimenColumns.length / 2) * pitchM;
  return { plots, streets, rowSpans, halfWidth };
}

/** A 10 cm lattice within a metre of the plot, nearest first: the nudges the age columns try. */
const nudges = (() => {
  const list: [number, number][] = [];
  for (let i = -10; i <= 10; i++) for (let j = -10; j <= 10; j++) list.push([i / 10, j / 10]);
  return list.sort((a, b) => Math.hypot(...a) - Math.hypot(...b) || a[0] - b[0] || a[1] - b[1]);
})();

/** The town as OSM XML, each plot moved by its nudge. */
export function specimenXml(region: RoofRegion, moved: readonly number[] = []) {
  const place = specimenPlaces[region];
  const { plots, streets, rowSpans, halfWidth } = specimenLayout();
  const ref = {
    origin: { lon: place.lon, lat: place.lat },
    scale: Math.cos((place.lat * Math.PI) / 180),
  };
  const nodes: string[] = [];
  const ways: string[] = [];
  const relations: string[] = [];
  let id = 1;
  const node = (x: number, y: number) => {
    const { lon, lat } = localToLonLat(ref, { x, y });
    nodes.push(`  <node id="${id}" lat="${lat.toFixed(8)}" lon="${lon.toFixed(8)}"/>`);
    return id++;
  };
  const tagLines = (tags: Tags) => tags.map(([k, v]) => `    <tag k="${k}" v="${v}"/>`);
  const way = (refs: number[], tags: Tags) => {
    ways.push(
      `  <way id="${id}">`,
      ...refs.map((r) => `    <nd ref="${r}"/>`),
      ...tagLines(tags),
      '  </way>',
    );
    return id++;
  };
  const ring = (x0: number, y0: number, x1: number, y1: number) => {
    const ids = [node(x0, y0), node(x1, y0), node(x1, y1), node(x0, y1)];
    return [...ids, ids[0]!];
  };
  const west = -halfWidth - 20,
    east = halfWidth + 20;
  // Streets: one along the south of each row, joined at both ends.
  const ends = streets.map((y) => [node(west, y), node(east, y)] as const);
  ends.forEach(([a, b], i) =>
    way(
      [a, b],
      [
        ['highway', 'residential'],
        ['name', `Specimen Street ${i + 1}`],
      ],
    ),
  );
  for (const side of [0, 1] as const)
    way(
      ends.map((e) => e[side]),
      [
        ['highway', 'residential'],
        ['name', side ? 'East Avenue' : 'West Avenue'],
      ],
    );
  for (const { row, north, south } of rowSpans)
    way(ring(west + 6, north, east - 6, south), [['landuse', row.landuse]]);
  plots.forEach((plot, i) => {
    const [dx, dy] = nudges[moved[i] ?? 0]!;
    const x = plot.x + dx,
      y = plot.y + dy;
    if (plot.cell?.size?.l) {
      // TASK-555: an L, its wings 6 m deep: along the north side and down the west.
      const [x0, y0, x1, y1] = [x - plot.w / 2, y - plot.d / 2, x + plot.w / 2, y + plot.d / 2];
      const ids = [
        node(x0, y0),
        node(x1, y0),
        node(x1, y0 + 6),
        node(x0 + 6, y0 + 6),
        node(x0 + 6, y1),
        node(x0, y1),
      ];
      return way([...ids, ids[0]!], plot.tags);
    }
    const outer = ring(x - plot.w / 2, y - plot.d / 2, x + plot.w / 2, y + plot.d / 2);
    if (!plot.row.courtyard) return way(outer, plot.tags);
    const c = (plot.row.courtyard * plot.w) / plot.row.w / 2;
    const inner = ring(x - c, y - c, x + c, y + c);
    const a = way(outer, []),
      b = way(inner, []);
    relations.push(
      `  <relation id="${id++}">`,
      `    <member type="way" ref="${a}" role="outer"/>`,
      `    <member type="way" ref="${b}" role="inner"/>`,
      ...tagLines([['type', 'multipolygon'], ...plot.tags]),
      '  </relation>',
    );
  });
  const corner = (x: number, y: number) => localToLonLat(ref, { x, y });
  const nw = corner(west - 30, streets[0]! - 30),
    se = corner(east + 30, streets.at(-1)! + 30);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<osm version="0.6" generator="CityFlows specimen">',
    `  <bounds minlat="${se.lat.toFixed(8)}" minlon="${nw.lon.toFixed(8)}" maxlat="${nw.lat.toFixed(8)}" maxlon="${se.lon.toFixed(8)}"/>`,
    ...nodes,
    ...ways,
    ...relations,
    '</osm>',
    '',
  ].join('\n');
}

function importXml(xml: string, region: RoofRegion): City {
  const result = importOsm(xml, { importerVersion: '1', context: true, terrain: false });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('\n'));
  const { city } = result;
  // TASK-593: a specimen plot is no map object. Without a ref its seed is its outline's, which
  // the nudges move.
  const bare = <T extends { ref?: string }>(item: T): T => {
    const copy = { ...item };
    delete copy.ref;
    return copy;
  };
  return {
    ...city,
    context: city.context && {
      ...city.context,
      features: city.context.features.map((feature) =>
        feature.kind === 'area' && feature.parts
          ? { ...bare(feature), parts: feature.parts.map(bare) }
          : bare(feature),
      ),
    },
    name: `Specimen city: ${specimenPlaces[region].name}`,
    geo: city.geo && {
      ...city.geo,
      source: { ...city.geo.source, kind: 'file', attribution: 'Synthetic specimen city' },
    },
  };
}

/** Whether a plot's facts meet its column's age (or its cell's look) and its row's street
 * storey. */
const meets = (plot: Plot, facts: Facts) => {
  const want: Want = plot.cell?.want ?? (plot.column.age ? { age: plot.column.age } : {});
  return (
    (!want.age || facts.age === want.age) &&
    (!plot.row.ground || facts.ground === plot.row.ground) &&
    (!want.variant || facts.flats?.variant === want.variant) &&
    (!want.penthouse || facts.flats?.penthouse === true) &&
    (!want.allTall || facts.flats?.allTall === true) &&
    (!want.green || !!facts.green) &&
    (!want.balcony || facts.balcony?.kind === want.balcony) &&
    (!want.staggered || facts.balcony?.staggered === true)
  );
};

/** The plot each building of the city stands on, by its footprint's centre. */
export function plotFeatures(city: City) {
  const { plots } = specimenLayout();
  const buildings = (city.context?.features ?? []).filter(
    (f): f is Extract<typeof f, { kind: 'area' }> => f.kind === 'area' && f.class === 'building',
  );
  return plots.map((plot) => {
    const found = buildings.find((f) => {
      const xs = f.rings[0]!.map((p) => p.x),
        ys = f.rings[0]!.map((p) => p.y);
      const x = (Math.min(...xs) + Math.max(...xs)) / 2,
        y = (Math.min(...ys) + Math.max(...ys)) / 2;
      return Math.abs(x - plot.x) < 2 && Math.abs(y - plot.y) < 2;
    });
    if (!found) throw new Error(`No building on the ${plot.row.id} × ${plot.column.id} plot`);
    return found;
  });
}

/**
 * The specimen town of a region: imported, its plots nudged until each meets its targets. Each
 * round tries, for every plot that misses, the next nudge whose moved outline the rules say meets
 * them; the import checks it. A plot whose every nudge misses keeps none and is reported.
 */
export function specimenCity(region: RoofRegion) {
  const { plots } = specimenLayout();
  const moved = plots.map(() => 0);
  const unreached = new Set<number>();
  for (let round = 0; ; round++) {
    const city = importXml(specimenXml(region, moved), region);
    const features = plotFeatures(city);
    const misses = plots.flatMap((plot, i) =>
      unreached.has(i) || meets(plot, buildingFacts(city, features[i]!)) ? [] : [i],
    );
    if (!misses.length) return { city, plots, unreached: [...unreached].map((i) => plots[i]!) };
    if (round === 8) throw new Error(`Specimen plots still miss after ${round} rounds: ${misses}`);
    for (const i of misses) {
      const [dx0, dy0] = nudges[moved[i]!]!;
      const next = nudges.findIndex(([dx, dy], k) => {
        if (k <= moved[i]!) return false;
        const shift = (p: { x: number; y: number }) => ({ x: p.x + dx - dx0, y: p.y + dy - dy0 });
        const feature = features[i]!;
        return meets(
          plots[i]!,
          buildingFacts(city, { ...feature, rings: feature.rings.map((r) => r.map(shift)) }),
        );
      });
      if (next < 0) {
        unreached.add(i);
        moved[i] = 0;
      } else moved[i] = next;
    }
  }
}
