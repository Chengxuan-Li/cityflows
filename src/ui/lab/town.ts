import { createGeoReference, localToLonLat } from '../../geo/projection';
import { createRandom, type Random } from '../../geo/random';
import type { Vec2 } from '../../geo/vec2';
import type { ImportResult } from '../../importers/types';
import type { City, ContextAreaFeature } from '../../schema';
import { specimenPlaces } from '../../../dev/specimen/specimen';
import {
  defaultShape,
  footprintOf,
  outlineArea,
  rotateOutline,
  shapeNames,
  type Outline,
  type ShapeKind,
  type ShapeParams,
} from './footprints';
import {
  drawReal,
  realFootprints,
  realLabel,
  realMatches,
  realOutline,
  type RealFootprint,
} from './real';
import {
  useIds,
  uses,
  type LabSettings,
  type StockShape,
  type SweepParam,
  type UseId,
} from './settings';

// TASK-547: the Building lab's town: the settings' buildings on plots along streets, written as
// OSM XML at the region's real place (as the specimen towns are, dev/specimen) and read by the
// app's own importer, so each building carries only what a city's data could.

type Tags = [string, string][];
type Box = { minX: number; minY: number; maxX: number; maxY: number };

export interface LabBuilding {
  outline: Outline;
  tags: Tags;
  /** The land use under its plot, and the plot. */
  landuse: string;
  plot: Box;
  /** What made the outline: a generator or a real footprint (city and OSM id). */
  shape: StockShape;
  source: string;
  real?: RealFootprint;
  use: string;
  levels?: number;
  /** A neighbour put round the single building, not one of the lab's own. */
  neighbour?: boolean;
  /** Stock: its row and column. */
  cell?: { row: number; col: number };
}

export interface LabTown {
  region: LabSettings['region'];
  buildings: LabBuilding[];
  roads: Vec2[][];
  /** Stock: what each column (west to east) and row (north to south) sweeps, value by value. */
  axes: { x?: Axis; y?: Axis };
}
export interface Axis {
  param: Exclude<SweepParam, 'none'>;
  values: string[];
}

const boxOf = (points: readonly Vec2[]): Box => ({
  minX: Math.min(...points.map((p) => p.x)),
  minY: Math.min(...points.map((p) => p.y)),
  maxX: Math.max(...points.map((p) => p.x)),
  maxY: Math.max(...points.map((p) => p.y)),
});
const move = (o: Outline, dx: number, dy: number): Outline => {
  const shift = (r: Vec2[]) => r.map((p) => ({ x: p.x + dx, y: p.y + dy }));
  return { outer: shift(o.outer), holes: o.holes.map(shift) };
};
/** The outline with its bounding box's middle at the origin. */
const centred = (o: Outline) => {
  const b = boxOf(o.outer);
  return move(o, -(b.minX + b.maxX) / 2, -(b.minY + b.maxY) / 2);
};

/** Tags as `building:levels` and `height` give them. */
const heightTags = (levels: number | undefined, heightM?: number | null): Tags => [
  ...(levels === undefined ? [] : ([['building:levels', String(levels)]] as Tags)),
  ...(heightM ? ([['height', String(Math.round(heightM * 10) / 10)]] as Tags) : []),
];

/** The single building's position: moved by up to a metre, in 10 cm steps, by the nudge. */
export function nudgeOf(nudge: number): Vec2 {
  if (!nudge) return { x: 0, y: 0 };
  const random = createRandom(nudge);
  const step = () => Math.round((random.next() * 2 - 1) * 10) / 10;
  return { x: step(), y: step() };
}

/** The single building's real footprint, if the settings draw one. */
export function singleReal(settings: LabSettings) {
  if (settings.source !== 'real') return undefined;
  const drawn = drawReal(settings.real);
  return drawn[Math.min(settings.real.index, drawn.length - 1)];
}

/** One building in the middle of its plot, a street along its south side; with dense
 * surroundings, plain neighbours round it as close as a town centre's. */
export function singleTown(settings: LabSettings): LabTown {
  const { inputs } = settings;
  const real = singleReal(settings);
  const outline = centred(
    real ? rotateOutline(realOutline(real), settings.shape.rotation) : footprintOf(settings.shape),
  );
  const nudge = nudgeOf(settings.nudge);
  const placed = move(outline, nudge.x, nudge.y);
  const mapped = real && settings.real.mapped;
  const use = uses[inputs.use];
  const tags: Tags = [
    ['building', mapped ? real.building : use.building],
    ...(mapped ? heightTags(real.levels, real.heightM) : heightTags(inputs.levels, inputs.heightM)),
    ...(mapped && real.roofShape ? ([['roof:shape', real.roofShape]] as Tags) : []),
    ...(!mapped && inputs.roofShape ? ([['roof:shape', inputs.roofShape]] as Tags) : []),
    ...(inputs.roofMaterial ? ([['roof:material', inputs.roofMaterial]] as Tags) : []),
    ...(inputs.roofColour ? ([['roof:colour', inputs.roofColour]] as Tags) : []),
    ...(inputs.wallMaterial ? ([['building:material', inputs.wallMaterial]] as Tags) : []),
    ...(inputs.wallColour ? ([['building:colour', inputs.wallColour]] as Tags) : []),
  ];
  const b = boxOf(outline.outer);
  const dense = settings.surround === 'dense';
  const street = b.maxY + (dense ? 9 : 14);
  const margin = dense ? 1 : 10;
  const plot = {
    minX: b.minX - margin,
    minY: b.minY - margin,
    maxX: b.maxX + margin,
    maxY: street - 6,
  };
  const landuse = mapped ? landuseOf(real.building) : use.landuse;
  const buildings: LabBuilding[] = [
    {
      outline: placed,
      tags,
      landuse,
      plot,
      shape: real ? 'real' : settings.shape.shape,
      source: real ? realLabel(real) : shapeNames[settings.shape.shape],
      ...(real && { real }),
      use: mapped ? real.building : use.building,
      ...(!mapped && { levels: inputs.levels }),
    },
  ];
  const roads = [
    [
      { x: b.minX - 80, y: street },
      { x: 0, y: street },
      { x: b.maxX + 80, y: street },
    ],
  ];
  if (dense) buildings.push(...neighbours(b, street));
  return { region: settings.region, buildings, roads, axes: {} };
}

/** Plain four-storey blocks round the building, 2 m apart, 16 m deep, along both sides of the
 * street and in two rows behind: more than the 0.4 of the ground built on that `builtShare` reads
 * as a dense centre. */
function neighbours(b: Box, street: number): LabBuilding[] {
  const out: LabBuilding[] = [];
  const add = (minX: number, minY: number, maxX: number, maxY: number) => {
    if (maxX - minX < 4 || maxY - minY < 4) return;
    const outline = {
      outer: [
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY },
      ],
      holes: [],
    };
    out.push({
      outline,
      tags: [
        ['building', 'apartments'],
        ['building:levels', '4'],
      ],
      landuse: 'residential',
      plot: { minX: minX - 1, minY: minY - 1, maxX: maxX + 1, maxY: maxY + 1 },
      shape: 'rect',
      source: 'Neighbour',
      use: 'apartments',
      levels: 4,
      neighbour: true,
    });
  };
  const gap = 2,
    depth = 16,
    width = 18;
  const west = b.minX - 50,
    east = b.maxX + 50;
  const row = (from: number, to: number, y0: number, y1: number) => {
    for (let x = from; x < to - 4; x += width + gap) add(x, y0, Math.min(x + width, to), y1);
  };
  const front = street - 6;
  row(west, b.minX - gap, front - depth, front);
  row(b.maxX + gap, east, front - depth, front);
  const back = Math.min(b.minY, front - depth) - gap;
  row(west, east, back - depth, back);
  row(west, east, back - 2 * depth - gap, back - depth - gap);
  row(west, east, street + 6, street + 6 + depth);
  return out;
}

const landuseOf = (building: string) =>
  useIds.map((id) => uses[id]).find((u) => u.building === building)?.landuse ?? 'residential';

// ---- Stock -----------------------------------------------------------------------------------

/** Each building's pick: a weighted draw, or the axis's value where a sweep sets it. */
const weighted = <K extends string>(weights: Record<K, number>, random: Random): K => {
  const entries = (Object.entries(weights) as [K, number][]).filter(([, w]) => w > 0);
  if (!entries.length) return Object.keys(weights)[0] as K;
  let u = random.next() * entries.reduce((s, [, w]) => s + w, 0);
  for (const [k, w] of entries) if ((u -= w) < 0) return k;
  return entries.at(-1)![0];
};
const chosen = <K extends string>(weights: Record<K, number>) => {
  const keys = (Object.keys(weights) as K[]).filter((k) => weights[k] > 0);
  return keys.length ? keys : (Object.keys(weights).slice(0, 1) as K[]);
};
const logLerp = (lo: number, hi: number, t: number) =>
  Math.exp(Math.log(Math.max(1, lo)) + t * (Math.log(Math.max(1, hi)) - Math.log(Math.max(1, lo))));

/** A generated footprint of about `areaM2`, as irregular as `irregularity` says. */
export function stockFootprint(
  shape: ShapeKind,
  areaM2: number,
  irregularity: number,
  random: Random,
): Outline {
  const u = () => random.next();
  const aspect =
    shape === 'terrace' ? 2.5 + 2 * u() : shape === 'curved' ? 2 + 2 * u() : 1 + 1.2 * u();
  const params: ShapeParams = {
    ...defaultShape,
    shape,
    w: Math.sqrt(areaM2 * aspect),
    d: Math.sqrt(areaM2 / aspect),
    rotation: (u() * 2 - 1) * irregularity * 20,
    free: irregularity * 0.8,
    corner: u() < irregularity * 0.5 ? (u() < 0.5 ? 'notch' : 'chamfer') : 'none',
    taper: 0.15 + 0.4 * u(),
    skew: u() * 2 - 1,
    vertices: 5 + Math.floor(u() * 8),
    radiusJitter: 0.1 + 0.4 * irregularity,
    angleJitter: irregularity,
    unitJitter: irregularity,
    arc: 40 + 100 * u(),
    seed: Math.floor(u() * 99999),
  };
  const armShare = shape === 'courtyard' ? 0.22 + 0.1 * u() : 0.35 + 0.15 * u();
  const sized = (scale: number): ShapeParams => {
    const w = params.w * scale,
      d = params.d * scale;
    return {
      ...params,
      w,
      d,
      arm: Math.min(w, d) * armShare,
      cornerM: Math.max(0.5, Math.min(w, d) * 0.15),
      units: Math.max(2, Math.round(w / 7)),
    };
  };
  // The shapes take a share of their box: scaled once to come near the area asked for.
  const first = sized(1);
  const scale = Math.sqrt(areaM2 / Math.max(1, outlineArea(footprintOf(first))));
  return footprintOf(sized(scale));
}

const sweepNames: Record<Exclude<SweepParam, 'none'>, string> = {
  area: 'Footprint area',
  height: 'Storeys',
  irregularity: 'Irregularity',
  use: 'Use',
  shape: 'Shape',
};
export const sweepName = (p: Exclude<SweepParam, 'none'>) => sweepNames[p];

/** A grid of rows × columns: pairs of rows back to back in blocks, streets between the blocks
 * and round the town, each building drawn from the settings' mixes and ranges, or set by the
 * axis that sweeps it. */
export function stockTown(settings: LabSettings): LabTown {
  const s = settings.stock;
  const root = createRandom(s.seed);
  const shapes = chosen(s.shapes),
    useList = chosen(s.uses);
  const [minM2, maxM2] = [Math.min(s.minM2, s.maxM2), Math.max(s.minM2, s.maxM2)];
  const [minLevels, maxLevels] = [
    Math.min(s.minLevels, s.maxLevels),
    Math.max(s.minLevels, s.maxLevels),
  ];
  const along = (param: SweepParam, row: number, col: number) =>
    s.sweepX === param
      ? { t: s.cols > 1 ? col / (s.cols - 1) : 0.5, i: col }
      : s.sweepY === param
        ? { t: s.rows > 1 ? row / (s.rows - 1) : 0.5, i: row }
        : undefined;
  const realPool = realMatches({ city: 'all', group: 'all', minM2, maxM2 });
  const grid: LabBuilding[][] = [];
  for (let row = 0; row < s.rows; row++) {
    const line: LabBuilding[] = [];
    for (let col = 0; col < s.cols; col++) {
      const random = root.derive(`${row}:${col}`);
      const shapeAt = along('shape', row, col);
      const shape = shapeAt ? shapes[shapeAt.i % shapes.length]! : weighted(s.shapes, random);
      const useAt = along('use', row, col);
      const useId: UseId = useAt ? useList[useAt.i % useList.length]! : weighted(s.uses, random);
      const areaAt = along('area', row, col);
      const areaM2 = logLerp(minM2, maxM2, areaAt ? areaAt.t : random.next());
      const heightAt = along('height', row, col);
      const levels = Math.round(
        minLevels + (heightAt ? heightAt.t : random.next()) * (maxLevels - minLevels),
      );
      const irregularity = along('irregularity', row, col)?.t ?? s.irregularity;
      let real: RealFootprint | undefined;
      let outline: Outline;
      if (shape === 'real') {
        // The real footprint nearest the area asked for, among a few drawn from the area band.
        const pool = realPool.length ? realPool : realFootprints;
        const few = Array.from({ length: 5 }, () => pool[Math.floor(random.next() * pool.length)]!);
        real = few.sort((a, b) => Math.abs(a.areaM2 - areaM2) - Math.abs(b.areaM2 - areaM2))[0]!;
        outline = rotateOutline(realOutline(real), (random.next() * 2 - 1) * irregularity * 20);
      } else outline = stockFootprint(shape, areaM2, irregularity, random);
      const use = uses[useId];
      line.push({
        outline: centred(outline),
        tags: [['building', use.building], ...heightTags(levels)],
        landuse: use.landuse,
        plot: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        shape,
        source: shape === 'real' ? realLabel(real!) : shapeNames[shape],
        ...(real && { real }),
        use: use.building,
        levels,
        cell: { row, col },
      });
    }
    grid.push(line);
  }
  // Column widths and row depths: the widest and deepest building, and the spacing.
  const widths = Array.from(
    { length: s.cols },
    (_, col) => Math.max(...grid.map((line) => size(line[col]!.outline).w)) + s.spacingM,
  );
  const depths = grid.map((line) => Math.max(...line.map((b) => size(b.outline).d)) + s.spacingM);
  const half = 7;
  const xs: number[] = [];
  let x = half;
  for (const w of widths) xs.push((x += w) - w);
  const east = x + half;
  const ys: number[] = [];
  const streets = [0];
  let y = half;
  depths.forEach((d, row) => {
    ys.push(y);
    y += d;
    if (row % 2 === 1 || row === depths.length - 1) {
      streets.push(y + half);
      y += 2 * half;
    }
  });
  const ox = east / 2,
    oy = streets.at(-1)! / 2;
  const buildings = grid.flatMap((line, row) =>
    line.map((b, col) => {
      const plot = {
        minX: xs[col]! - ox,
        minY: ys[row]! - oy,
        maxX: xs[col]! + widths[col]! - ox,
        maxY: ys[row]! + depths[row]! - oy,
      };
      return {
        ...b,
        outline: move(b.outline, (plot.minX + plot.maxX) / 2, (plot.minY + plot.maxY) / 2),
        plot,
      };
    }),
  );
  const roads = [
    ...streets.map((sy) => [
      { x: -ox, y: sy - oy },
      { x: east - ox, y: sy - oy },
    ]),
    ...[-ox, east - ox].map((ax) => streets.map((sy) => ({ x: ax, y: sy - oy }))),
  ];
  const axis = (param: SweepParam, n: number): Axis | undefined => {
    if (param === 'none') return undefined;
    const t = (i: number) => (n > 1 ? i / (n - 1) : 0.5);
    const values = Array.from({ length: n }, (_, i) =>
      param === 'area'
        ? `${Math.round(logLerp(minM2, maxM2, t(i)))} m²`
        : param === 'height'
          ? `${Math.round(minLevels + t(i) * (maxLevels - minLevels))}`
          : param === 'irregularity'
            ? t(i).toFixed(2)
            : param === 'use'
              ? uses[useList[i % useList.length]!].name
              : shapes[i % shapes.length] === 'real'
                ? 'Real'
                : shapeNames[shapes[i % shapes.length] as ShapeKind],
    );
    return { param, values };
  };
  const ax = axis(s.sweepX, s.cols),
    ay = axis(s.sweepY, s.rows);
  return {
    region: settings.region,
    buildings,
    roads,
    axes: { ...(ax && { x: ax }), ...(ay && { y: ay }) },
  };
}

const size = (o: Outline) => {
  const b = boxOf(o.outer);
  return { w: b.maxX - b.minX, d: b.maxY - b.minY };
};

export const labTown = (settings: LabSettings) =>
  settings.mode === 'single' ? singleTown(settings) : stockTown(settings);

// ---- OSM XML and the import ------------------------------------------------------------------

const escape = (v: string) =>
  v
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** The town as OSM XML at its region's place. */
export function townXml(town: LabTown) {
  const place = specimenPlaces[town.region];
  const ref = createGeoReference({ lon: place.lon, lat: place.lat });
  const nodes: string[] = [],
    ways: string[] = [],
    relations: string[] = [];
  let id = 1;
  const node = (p: Vec2) => {
    const { lon, lat } = localToLonLat(ref, p);
    nodes.push(`  <node id="${id}" lat="${lat.toFixed(8)}" lon="${lon.toFixed(8)}"/>`);
    return id++;
  };
  const tagLines = (tags: Tags) =>
    tags.map(([k, v]) => `    <tag k="${escape(k)}" v="${escape(v)}"/>`);
  const way = (refs: number[], tags: Tags) => {
    ways.push(
      `  <way id="${id}">`,
      ...refs.map((r) => `    <nd ref="${r}"/>`),
      ...tagLines(tags),
      '  </way>',
    );
    return id++;
  };
  const ring = (points: Vec2[]) => {
    const ids = points.map(node);
    return [...ids, ids[0]!];
  };
  const rect = (b: Box) => [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ];
  // Roads share their end nodes where they meet.
  const shared = new Map<string, number>();
  town.roads.forEach((line, i) =>
    way(
      line.map((p) => {
        const key = `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
        return shared.get(key) ?? shared.set(key, node(p)).get(key)!;
      }),
      [
        ['highway', 'residential'],
        ['name', `Lab Street ${i + 1}`],
      ],
    ),
  );
  for (const b of town.buildings) way(ring(rect(b.plot)), [['landuse', b.landuse]]);
  for (const b of town.buildings) {
    if (!b.outline.holes.length) {
      way(ring(b.outline.outer), b.tags);
      continue;
    }
    const outer = way(ring(b.outline.outer), []);
    const inner = b.outline.holes.map((h) => way(ring(h), []));
    relations.push(
      `  <relation id="${id++}">`,
      `    <member type="way" ref="${outer}" role="outer"/>`,
      ...inner.map((r) => `    <member type="way" ref="${r}" role="inner"/>`),
      ...tagLines([['type', 'multipolygon'], ...b.tags]),
      '  </relation>',
    );
  }
  const all = [...town.roads.flat(), ...town.buildings.flatMap((b) => rect(b.plot))];
  // Bounds about the place, so the importer's origin (their middle) is the place itself and the
  // city's metres are the town's.
  const reach = 60 + Math.max(...all.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y))));
  const nw = localToLonLat(ref, { x: -reach, y: -reach }),
    se = localToLonLat(ref, { x: reach, y: reach });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<osm version="0.6" generator="CityFlows building lab">',
    `  <bounds minlat="${se.lat.toFixed(8)}" minlon="${nw.lon.toFixed(8)}" maxlat="${nw.lat.toFixed(8)}" maxlon="${se.lon.toFixed(8)}"/>`,
    ...nodes,
    ...ways,
    ...relations,
    '</osm>',
    '',
  ].join('\n');
}

/** How the lab has the app's OSM importer read its town's XML (`townXml`). */
export const townImport = { importerVersion: '1', context: true, terrain: false } as const;

/** The town as the app's OSM importer read it: the importer's city, named for the lab. The lab
 *  reads it in the importer's worker (lab.tsx), the tests in place (./import.ts). */
export function labCity(town: LabTown, result: ImportResult): City {
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('\n'));
  const { city } = result;
  const real = town.buildings.some((b) => b.real);
  return {
    ...city,
    name: `Building lab: ${specimenPlaces[town.region].name}`,
    geo: city.geo && {
      ...city.geo,
      source: {
        ...city.geo.source,
        kind: 'file',
        attribution: real
          ? 'Synthetic building lab; real outlines © OpenStreetMap contributors'
          : 'Synthetic building lab',
      },
    },
  };
}

type Area = ContextAreaFeature;

/** Each of the town's buildings as the imported city holds it, found by its outline's middle. */
export function townFeatures(city: City, town: LabTown): Area[] {
  const features = (city.context?.features ?? []).filter(
    (f): f is Area => f.kind === 'area' && f.class === 'building',
  );
  const middle = (points: readonly Vec2[]) => {
    const b = boxOf(points);
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  };
  const found = features.map((f) => ({ f, m: middle(f.rings[0]!) }));
  return town.buildings.map((b, i) => {
    const m = middle(b.outline.outer);
    const hit = found.find((e) => Math.abs(e.m.x - m.x) < 0.3 && Math.abs(e.m.y - m.y) < 0.3);
    if (!hit) throw new Error(`Building ${i + 1} (${b.source}) did not import`);
    return hit.f;
  });
}
