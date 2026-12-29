// Prototype (not for main): what a coarse tile (zoom 12, 10, 8 or 6) is made of, as pure functions
// of the decoded facts. No DOM, no network: job-coarse.ts loads, calls these and paints.
//
// After Frankfurt's coarse levels (src/tiled/coarse.ts, coarse-build.ts and coarse-ground.ts on
// a2-round2): the 64 by 64 cells, the picture's pixel as the level's error, the rule that keeps a
// box, the smallest box round an outline and the roads by class. Frankfurt reads its own baked
// tiles; this reads Overture's.
import { roofRegion } from '../../src/render3d/roof-finish';
import { buildingPieces, tagTopM } from '../../src/render3d/roofs';
import type { ContextAreaFeature } from '../../src/schema/city';
import { GROUND_CELLS, groundMesh, type BaseLayers, type HeightAt } from './ground';
import type { Packed } from './job-build';
import { plainNormals, plainWalls } from './layout';
import { assembleBuildings, neighboursNeeded, type TileBuildings } from './assemble';
import { stepsAt } from './levels';
import {
  NO_ROW,
  paintedBuildings,
  paintingOf,
  rowsAfter,
  type PaintedBuilding,
  type Town,
} from './palette';
import {
  EXTENT,
  WORLD,
  bboxOf,
  tileKey,
  tileOfUnit,
  unitToLonLat,
  type Props,
  type RawFeature,
  type TileFrame,
  type TileId,
  type Unit,
} from './overture';
import type { PlacedPatch } from './patches';
import type { Level } from './select';
import { recordOf, usesOf, type RuleUse, type Uses } from './rebuild';
import { resolve, ruleVersion, scopeAt, type Sheets } from './sheets';

export type CoarseLevel = Extract<Level, 'L2' | 'L3' | 'L4' | 'L5'>;

/** Pixels of the ground picture along a tile's side. */
export const PICTURE_PX = 256;

const spanOf = (tile: TileId) => WORLD / 2 ** tile.z;
/** Units to a pixel of a tile's picture. */
export const pixelU = (tile: TileId) => spanOf(tile) / PICTURE_PX;
/** A tile's error in metres: a pixel of its picture. */
export const coarseErrorM = (frame: TileFrame) => frame.sideM / PICTURE_PX;

export type BaseLayer = 'land_cover' | 'land' | 'land_use' | 'water';

interface CoarseSpec {
  /** The base theme's layers that are decoded. */
  base: readonly BaseLayer[];
  /** Whether the buildings theme has a tile at the level's zoom. */
  footprints: boolean;
  /** The classes of road drawn. */
  roads: readonly string[];
  /** Where the roads are read. Below zoom 13 most of Overture's segments do not say what they are,
   * but no class appears before its zoom (motorway 4, trunk 5, primary 7, rail 8, secondary 9,
   * ferries 10, tertiary 11) and a segment keeps its number at every zoom. So the coarsest of these
   * zooms that holds a segment says the least it can be. A very short segment can be missing at its
   * class's zoom and appear later (`linesFor`). The lines are drawn from the last, which is before
   * anything the level does not draw appears; its lattice is finer than the picture's pixel. */
  thinning: readonly { zoom: number; kind: string }[];
}

export const coarseLevels: Record<CoarseLevel, CoarseSpec> = {
  L2: {
    base: ['land_cover', 'land', 'land_use', 'water'],
    footprints: true,
    roads: ['motorway', 'trunk', 'primary', 'secondary'],
    thinning: [
      { zoom: 7, kind: 'primary' },
      { zoom: 8, kind: 'rail' },
      { zoom: 9, kind: 'secondary' },
    ],
  },
  L3: {
    base: ['land_cover', 'land', 'land_use', 'water'],
    footprints: true,
    roads: ['motorway', 'trunk', 'primary'],
    thinning: [{ zoom: 7, kind: 'primary' }],
  },
  // At zooms 8 and 6 next to no land or land use polygon says what it is.
  L4: {
    base: ['land_cover', 'water'],
    footprints: false,
    roads: ['motorway', 'trunk'],
    thinning: [{ zoom: 6, kind: 'trunk' }],
  },
  L5: {
    base: ['land_cover', 'water'],
    footprints: false,
    roads: ['motorway', 'trunk'],
    thinning: [{ zoom: 6, kind: 'trunk' }],
  },
};

// --- Decoding -------------------------------------------------------------------------------

/** What is read of a vector tile's layer (`VectorTileLayer`). */
export interface LayerLike {
  length: number;
  extent: number;
  feature(i: number): {
    id?: number;
    type: number;
    properties: Props;
    bbox(): number[];
    loadGeometry(): { x: number; y: number }[][];
  };
}

const linesOf = (layer: LayerLike, id: TileId, feature: ReturnType<LayerLike['feature']>) => {
  const span = spanOf(id),
    k = span / layer.extent,
    x0 = id.x * span,
    y0 = id.y * span;
  return feature
    .loadGeometry()
    .map((line) => line.map((p): Unit => [Math.round(x0 + p.x * k), Math.round(y0 + p.y * k)]));
};

/** A layer's features that a level wants, in units. One smaller than `minU` both ways is skipped
 * before its outline is read. */
export function decodeCoarse(
  layer: LayerLike,
  id: TileId,
  wants: (type: number, props: Props) => boolean,
  minU: number,
) {
  const least = (minU * layer.extent) / spanOf(id);
  const features: RawFeature[] = [];
  let skipped = 0;
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    const [minX, minY, maxX, maxY] = feature.bbox() as [number, number, number, number];
    if (Math.max(maxX - minX, maxY - minY) < least || !wants(feature.type, feature.properties)) {
      skipped++;
      continue;
    }
    features.push({
      id: String(feature.properties.id ?? feature.id ?? i),
      type: feature.type,
      props: feature.properties,
      geometry: linesOf(layer, id, feature),
      crosses: false,
    });
  }
  return { features, skipped };
}

/** A road or rail segment of a coarse tile. */
export interface Segment {
  /** Its number in the vector tile, the same at every zoom. */
  key: number;
  /** What it is, where the tile says. */
  subtype?: string;
  cls?: string;
  lines: Unit[][];
}

/** A tile's segments, the shortest too: nine in ten of a motorway's segments are below a pixel at
 * zoom 6, and it would be dashes without them. */
export function decodeSegments(layer: LayerLike, id: TileId): Segment[] {
  const segments: Segment[] = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 2) continue;
    const { subtype, class: cls } = feature.properties;
    segments.push({
      key: feature.id ?? -1 - i,
      ...(typeof subtype === 'string' && { subtype }),
      ...(typeof cls === 'string' && { cls }),
      lines: linesOf(layer, id, feature),
    });
  }
  return segments;
}

/** The numbers of a tile's segments alone. */
export function segmentKeys(layer: LayerLike) {
  const keys = new Set<number>();
  for (let i = 0; i < layer.length; i++) {
    const { id } = layer.feature(i);
    if (id !== undefined) keys.add(id);
  }
  return keys;
}

const endsOf = ({ lines }: Segment) =>
  lines.flatMap((line) => (line.length ? [line[0]!.join(), line.at(-1)!.join()] : []));
const lengthOf = ({ lines }: Segment) => {
  let sum = 0;
  for (const line of lines)
    for (let i = 1; i < line.length; i++)
      sum += Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]);
  return sum;
};

const notDrawn = new Set(['subway', 'tram', 'monorail', 'funicular']);

/** The road and rail lines of a level that reach a tile, one feature a class. `seen` has the
 * numbers of the segments in the tiles of `thinning`, all but the last, which is `segments`. */
export function linesFor(
  level: CoarseLevel,
  tile: TileId,
  segments: readonly Segment[],
  seen: readonly ReadonlySet<number>[],
): RawFeature[] {
  const { roads, thinning } = coarseLevels[level];
  const kindOf = ({ key, subtype, cls }: Segment) => {
    if (subtype === 'rail') return notDrawn.has(cls ?? '') ? undefined : 'rail';
    if (subtype !== undefined && subtype !== 'road') return undefined;
    if (cls !== undefined) return cls;
    const first = seen.findIndex((keys) => keys.has(key));
    return thinning[first < 0 ? thinning.length - 1 : first]!.kind;
  };
  const found = segments.map((segment) => ({ segment, kind: kindOf(segment) }));
  // A main road's shortest segments are missing at the zoom before rail's and would pass for rail.
  // One that is no longer than a step of that zoom's lattice and meets a road end to end is a road.
  const railAt = thinning.findIndex(({ kind }) => kind === 'rail');
  if (railAt > 0) {
    const { zoom, kind } = thinning[railAt - 1]!;
    const stepU = WORLD / 2 ** zoom / EXTENT;
    const roadEnds = new Set(
      found.flatMap((f) => (roads.includes(f.kind ?? '') ? endsOf(f.segment) : [])),
    );
    for (const f of found)
      if (
        f.kind === 'rail' &&
        f.segment.subtype === undefined &&
        lengthOf(f.segment) <= stepU &&
        endsOf(f.segment).some((end) => roadEnds.has(end))
      )
        f.kind = kind;
  }
  const kinds = [...(stepsAt('rail', level).includes('line') ? ['rail'] : []), ...roads];
  const span = spanOf(tile),
    margin = pixelU(tile),
    x0 = tile.x * span - margin,
    y0 = tile.y * span - margin,
    x1 = x0 + span + 2 * margin,
    y1 = y0 + span + 2 * margin;
  const byKind = new Map(kinds.map((kind) => [kind, [] as Unit[][]]));
  for (const { segment, kind } of found) {
    const lines = byKind.get(kind ?? '');
    if (!lines) continue;
    const box = bboxOf(segment.lines);
    if (box.maxX < x0 || box.minX > x1 || box.maxY < y0 || box.minY > y1) continue;
    lines.push(...segment.lines);
  }
  return kinds.flatMap((kind) => {
    const geometry = byKind.get(kind)!;
    if (!geometry.length) return [];
    const props: Props =
      kind === 'rail' ? { subtype: 'rail', class: 'unknown' } : { subtype: 'road', class: kind };
    return [{ id: kind, type: 2, props, geometry, crosses: false }];
  });
}

/** The water with the sea's outlines as lines too. The sea comes cut into squares, and the land
 * would show through where two of them meet inside a pixel. */
export function closeSea(water: readonly RawFeature[]): RawFeature[] {
  const outlines = water
    .filter((feature) => feature.type === 3 && feature.props.subtype === 'ocean')
    .flatMap((feature) => feature.geometry);
  if (!outlines.length) return [...water];
  const line = {
    id: 'sea',
    type: 2,
    props: { class: 'ocean' },
    geometry: outlines,
    crosses: false,
  };
  return [...water, line];
}

// --- The built-up ground ----------------------------------------------------------------------
//
// The ground of a coarse tile goes to the look of its towns by the share that is built on. It has two
// layers. The base is made of the tile's own facts and the sheets alone: the ground its footprints
// cover, and over its urban land cover, off the water, a share for the buildings that coarse tiles
// leave out (the sheets' `urban.built-missing`). The refinement puts a measured share in place of that
// one in the squares whose zoom-14 tile is known (`refined`). The page does it, by numbers of the
// shader, so nothing that is made or stored for a tile depends on what else is held.

/** Points a pixel's side is sampled at. */
const SUB = 4;
/** Squares along a tile's side, each with its own missing share: at L2 a zoom-14 tile each. */
export const SQUARES = 4;
/** How many pixels a side the built shares have: a quarter of the picture's, some 100 m at `L2`.
 * They count against the budget of the coarse tiles (budget.ts): as large as the picture, or half
 * as large, they took so much of it that a view of 50 km was drawn from coarser tiles. */
export const SHARE_PX = PICTURE_PX / 4;

/** Marks the sample points inside a polygon (even-odd), row by row. */
function fill(
  points: Uint8Array,
  side: number,
  rings: Unit[][],
  x0: number,
  y0: number,
  k: number,
) {
  const rows = new Map<number, number[]>();
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = (ring[j]![0] - x0) * k,
        ay = (ring[j]![1] - y0) * k,
        bx = (ring[i]![0] - x0) * k,
        by = (ring[i]![1] - y0) * k;
      if (ay === by) continue;
      const first = Math.max(0, Math.ceil(Math.min(ay, by) - 0.5)),
        end = Math.min(side, Math.ceil(Math.max(ay, by) - 0.5));
      for (let row = first; row < end; row++) {
        const x = ax + ((row + 0.5 - ay) / (by - ay)) * (bx - ax);
        const crossings = rows.get(row);
        if (crossings) crossings.push(x);
        else rows.set(row, [x]);
      }
    }
  for (const [row, crossings] of rows) {
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const from = Math.max(0, Math.ceil(crossings[i]! - 0.5)),
        to = Math.min(side, Math.ceil(crossings[i + 1]! - 0.5));
      if (to > from) points.fill(1, row * side + from, row * side + to);
    }
  }
}

/** The points of a tile, `side` along it, that lie in the polygons of `features`. */
function pointsIn(tile: TileId, features: readonly RawFeature[], side: number) {
  const span = spanOf(tile),
    points = new Uint8Array(side * side);
  for (const { type, geometry } of features)
    if (type === 3) fill(points, side, geometry, tile.x * span, tile.y * span, side / span);
  return points;
}

const areaOf = ({ geometry }: RawFeature) => {
  let sum = 0;
  for (const ring of geometry)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
      sum += ring[j]![0] * ring[i]![1] - ring[i]![0] * ring[j]![1];
  return Math.abs(sum) / 2;
};
const standing = (feature: RawFeature) =>
  feature.type === 3 && feature.props.is_underground !== true;
const isUrban = (feature: RawFeature) => feature.props.subtype === 'urban';

type Cover = Pick<BaseLayers, 'landCover' | 'water'>;

/** The base of a coarse tile's built-up ground, which its shader (tile-layer.ts) reads. */
export interface BuiltGround {
  tile: TileId;
  /** Two numbers a pixel of its picture, 0 to 255: how much of it the tile's footprints cover, and how
   * much is urban land cover off the water. */
  shares: Uint8Array;
  /** By square, row by row: how much of its ground is such urban cover, and how much is that and
   * under the tile's own footprints too. */
  urban: number[];
  own: number[];
  /** By square: the share of the urban cover that is built on and not among the footprints, by the
   * sheets (`missingAt`). */
  missing: number[];
  /** What the towns look like. */
  town: Town;
}

/** The part of the base that comes from the facts alone. */
export function sharesOf(tile: TileId, footprints: readonly RawFeature[], base: Cover) {
  const side = PICTURE_PX * SUB;
  const covered = pointsIn(tile, footprints.filter(standing), side),
    town = pointsIn(tile, base.landCover.filter(isUrban), side),
    wet = pointsIn(tile, base.water, side);
  const points = side / SHARE_PX;
  const counts = new Array<number>(SHARE_PX * SHARE_PX * 2).fill(0);
  const urban = new Array<number>(SQUARES ** 2).fill(0),
    own = new Array<number>(SQUARES ** 2).fill(0);
  const square = side / SQUARES;
  for (let r = 0; r < side; r++)
    for (let c = 0; c < side; c++) {
      const i = r * side + c,
        pixel = (Math.floor(r / points) * SHARE_PX + Math.floor(c / points)) * 2,
        at = Math.floor(r / square) * SQUARES + Math.floor(c / square);
      counts[pixel]! += covered[i]!;
      if (!town[i] || wet[i]) continue;
      counts[pixel + 1]!++;
      urban[at]!++;
      own[at]! += covered[i]!;
    }
  const ofSquare = (count: number) => count / square ** 2;
  return {
    shares: Uint8Array.from(counts, (count) => Math.round((255 * count) / points ** 2)),
    urban: urban.map(ofSquare),
    own: own.map(ofSquare),
  };
}

/** How much of a zoom-14 tile's ground is urban land cover off the water with a building on it: what
 * `refined` measures a coarse tile's square by. */
export function builtOnUrban(tile: TileId, buildings: readonly RawFeature[], base: Cover) {
  const side = (PICTURE_PX * SUB) / SQUARES;
  const covered = pointsIn(tile, buildings.filter(standing), side),
    town = pointsIn(tile, base.landCover.filter(isUrban), side),
    wet = pointsIn(tile, base.water, side);
  let count = 0;
  for (let i = 0; i < covered.length; i++) if (covered[i] && town[i] && !wet[i]) count++;
  return count / side ** 2;
}

/** The sheets' `urban.built-missing` in each square of a tile, at its middle. `sheets` as they hold
 * at the tile's level. */
export function missingAt(tile: TileId, sheets: Sheets): number[] {
  const span = spanOf(tile);
  return Array.from({ length: SQUARES ** 2 }, (_, i) => {
    const { lon, lat } = unitToLonLat(
      (tile.x + ((i % SQUARES) + 0.5) / SQUARES) * span,
      (tile.y + (Math.floor(i / SQUARES) + 0.5) / SQUARES) * span,
    );
    return scopeAt(sheets, lon, lat).sheet['urban.built-missing'];
  });
}

/** A measured share takes the place of the sheets' where the two are at least this far apart: less
 * than that is hardly seen (about one unit of CIELAB). */
export const REFINE_FROM = 0.02;
/** A square with less urban cover than this is left to the sheets: a twentieth, as in what they were
 * measured by. The measured comes from the zoom-13 land cover, and where zoom 12 has only a trace
 * of a town that zoom 13 has more of, the one over the other would make that trace all roofs. */
export const LEAST_URBAN = 0.05;

/** The missing shares by square, with the measured in place of the sheets' where the square's
 * zoom-14 tile is known: `measured` has its `builtOnUrban`. It is worked out from the base each time,
 * so it is the same whatever was known before. */
export function refined(
  { urban, own, missing }: Pick<BuiltGround, 'urban' | 'own' | 'missing'>,
  measured: readonly (number | undefined)[],
): number[] {
  return missing.map((share, i) => {
    const built = measured[i];
    if (built === undefined || urban[i]! < LEAST_URBAN) return share;
    const found = Math.min(1, Math.max(0, (built - own[i]!) / urban[i]!));
    return Math.abs(found - share) < REFINE_FROM ? share : found;
  });
}

/** Buildings that speak for a tile's towns: as many of its own are taken at most, and where it has
 * fewer, houses of its region make up the number. */
const SAMPLES = 256,
  LEAST = 64;

/** What a house as long and as broad as it is high shows from the side, to its footprint (`sideOf`). */
export const HOUSE_SIDES = 4 / Math.PI;
/** Houses as the sheets and the region have them where the map says nothing. Their one measure is
 * the sheets' height: they are as long and as broad as they are high. The same in every tile of a
 * region, so that neighbours without buildings agree. */
function regionHouses({ cx, cy, mPerUnit }: TileFrame, sheets: Sheets, count: number) {
  const { lon, lat } = unitToLonLat(cx, cy);
  const side = scopeAt(sheets, lon, lat).sheet['height.default'] / mPerUnit;
  return Array.from({ length: count }, (_, i): RawFeature => {
    // Apart from each other, round the tile's middle.
    const x = cx + ((i % 8) - 4) * 2 * side,
      y = cy + (Math.floor(i / 8) - 4) * 2 * side;
    const ring: Unit[] = [
      [x, y],
      [x + side, y],
      [x + side, y + side],
      [x, y + side],
    ];
    return { id: `region-house-${i}`, type: 3, props: {}, geometry: [ring], crosses: false };
  });
}

/** What the towns of a tile look like, by its own footprints: every so many square metres of them one
 * is taken, in the order they come. The sheets give them their colours, so `repaint` moves the town
 * too. */
export function townOf(
  frame: TileFrame,
  footprints: readonly RawFeature[],
  sheets: Sheets,
  key = '',
): Town {
  const { tile } = frame,
    down = 14 - tile.z;
  const own = footprints.filter((feature) => {
    if (!standing(feature)) return false;
    const box = bboxOf(feature.geometry);
    const home = tileOfUnit((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2);
    return home.x >> down === tile.x && home.y >> down === tile.y && areaOf(feature) > 0;
  });
  const all = [...own, ...regionHouses(frame, sheets, Math.max(0, LEAST - own.length))].map(
    (feature) => ({ feature, area: areaOf(feature) }),
  );
  const step = all.reduce((sum, { area }) => sum + area, 0) / SAMPLES;
  const taken = new Map<string, { feature: RawFeature; times: number }>();
  let sum = 0;
  for (const { feature, area } of all) {
    const times = Math.floor((sum + area) / step + 0.5) - Math.floor(sum / step + 0.5);
    sum += area;
    if (!times) continue;
    const same = taken.get(feature.id);
    if (same) same.times += times;
    // It is drawn here, wherever its other pieces are.
    else taken.set(feature.id, { feature: { ...feature, crosses: false }, times });
  }
  const buildings = [...taken.values()].map(({ feature }) => feature);
  const assembled = assembleBuildings(frame, { buildings, parts: [] }, [], sheets);
  const outlines = new Map<string, number>();
  for (const { gers } of assembled.picks) outlines.set(gers, (outlines.get(gers) ?? 0) + 1);
  const painted = paintedBuildings(frame, assembled);
  return {
    painting: paintingOf(key, roofRegion(undefined, frame.origin), painted),
    weights: assembled.picks.map(({ gers }) => taken.get(gers)!.times / outlines.get(gers)!),
    sides: assembled.features.map(sideOf),
    areas: assembled.picks.map(({ areaM2 }) => areaM2),
  };
}

/** What a town was made by and is painted by, as parts of its tile's record (rebuild.ts). */
export function townUses({ cx, cy }: TileFrame, { painting, areas }: Town, sheets: Sheets) {
  const used = recordOf(
    painting.buildings.map(({ ref, facts, at }, i) => {
      const scope = scopeAt(sheets, ...at),
        areaM2 = areas[i]!;
      return { facts, areaM2, scope, why: resolve(facts, ref, areaM2, scope).why };
    }),
  );
  // The houses of `regionHouses` are as broad as this rule says where the tile's middle is.
  const { lon, lat } = unitToLonLat(cx, cy);
  const { sheet, from } = scopeAt(sheets, lon, lat),
    rule = 'height.default';
  const breadth: RuleUse = {
    ...{ rule, scope: from[rule] ?? 'world', version: ruleVersion(sheet[rule]) },
    ...{ read: 0, won: 0 },
  };
  return [used, { scopes: {}, classes: {}, rules: [breadth] }];
}

/** The base of a tile's built-up ground; nothing where it has neither footprints nor urban cover. */
export function builtGround(
  frame: TileFrame,
  footprints: readonly RawFeature[],
  base: Cover,
  sheets: Sheets,
  key = '',
): BuiltGround | undefined {
  const { tile } = frame;
  const facts = sharesOf(tile, footprints, base);
  if (!facts.shares.some((share) => share > 0)) return undefined;
  return {
    tile,
    ...facts,
    missing: missingAt(tile, sheets),
    town: townOf(frame, footprints, sheets, key),
  };
}

/** A building seen from the side, on the mean over all sides, to its footprint: an outline is as
 * broad as its length round over pi, where it is convex. */
function sideOf(feature: ContextAreaFeature) {
  const ring = feature.rings[0]!;
  let round = 0,
    area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j]!,
      b = ring[i]!;
    round += Math.hypot(b.x - a.x, b.y - a.y);
    area += (a.x * b.y - b.x * a.y) / 2;
  }
  return (tagTopM(feature) * round) / Math.PI / Math.max(1, Math.abs(area));
}

// --- Heights and the ground mesh ------------------------------------------------------------

/** Pixels of a height tile's side. */
export const RASTER = 512;

/** The zoom of the height tiles a coarse tile reads: a pixel to a cell of its ground. */
export const rasterZoomOf = (tile: TileId) => tile.z - Math.log2(RASTER / GROUND_CELLS);

/** The value at a unit between the centres of the four pixels round it. */
export function betweenPixels(
  pixel: (px: number, py: number) => number,
  pixelUnits: number,
  ux: number,
  uy: number,
) {
  const gx = ux / pixelUnits - 0.5,
    gy = uy / pixelUnits - 0.5;
  const ix = Math.floor(gx),
    iy = Math.floor(gy),
    fx = gx - ix,
    fy = gy - iy;
  return (
    (pixel(ix, iy) * (1 - fx) + pixel(ix + 1, iy) * fx) * (1 - fy) +
    (pixel(ix, iy + 1) * (1 - fx) + pixel(ix + 1, iy + 1) * fx) * fy
  );
}

/** The height tiles that a coarse tile's corners and the row of corners round it read. */
export function rastersFor(tile: TileId): { x: number; y: number }[] {
  const across = 2 ** rasterZoomOf(tile);
  const range = (n: number) => {
    const first = Math.floor((n * GROUND_CELLS - 2) / RASTER),
      last = Math.floor(((n + 1) * GROUND_CELLS + 1) / RASTER);
    return first === last ? [first] : [first, last];
  };
  const found = new Map<string, { x: number; y: number }>();
  for (const row of range(tile.y))
    for (const column of range(tile.x)) {
      const x = (column + across) % across,
        y = Math.max(0, Math.min(across - 1, row));
      found.set(`${x}/${y}`, { x, y });
    }
  return [...found.values()];
}

/** Heights from the tiles of one zoom, by `x/y`; 0 where there is none (the sea). It goes round
 * the world, and keeps to it at the poles. */
export function heightField(
  z: number,
  rasters: ReadonlyMap<string, Float32Array | null>,
): HeightAt {
  const total = RASTER * 2 ** z;
  const pixel = (px: number, py: number) => {
    const x = ((px % total) + total) % total,
      y = Math.max(0, Math.min(total - 1, py));
    const raster = rasters.get(`${Math.floor(x / RASTER)}/${Math.floor(y / RASTER)}`);
    return raster ? raster[(y % RASTER) * RASTER + (x % RASTER)]! : 0;
  };
  return (ux, uy) => betweenPixels(pixel, WORLD / total, ux, uy);
}

/** Corners along a side of a tile's heights: the mesh's, and one more each way for its normals. */
const SIDE = GROUND_CELLS + 3;

/** The heights of a tile's corners and the row round them. A corner is a point of the integer
 * lattice, the same number in every tile that has it, so its height is too. */
export function coarseHeights(tile: TileId, heightAt: HeightAt): Float32Array {
  const cellU = spanOf(tile) / GROUND_CELLS;
  const first = { x: tile.x * GROUND_CELLS - 1, y: tile.y * GROUND_CELLS - 1 };
  const heights = new Float32Array(SIDE * SIDE);
  for (let r = 0; r < SIDE; r++)
    for (let c = 0; c < SIDE; c++)
      heights[r * SIDE + c] = heightAt((first.x + c) * cellU, (first.y + r) * cellU);
  return heights;
}

/** The least a skirt goes below its edge, metres. */
const SKIRT_M = 40;

/** The ground mesh of a tile (ground.ts), with its skirts let down to one line below the lowest
 * corner of their edge, by the level's error. That hides most of what a neighbour of another level
 * differs by. It is an estimate, not a bound: a valley across the edge that is narrower than a cell
 * can be deeper in a finer neighbour. */
export function coarseGround(frame: TileFrame, heights: Float32Array) {
  const cellM = frame.sideM / GROUND_CELLS,
    half = frame.sideM / 2;
  const at = (metres: number) => Math.round((metres + half) / cellM) + 1;
  const mesh = groundMesh(frame, (x, y) => heights[at(y) * SIDE + at(x)]!);
  const n = GROUND_CELLS + 1,
    depth = Math.max(SKIRT_M, coarseErrorM(frame));
  // The mesh's order: its corners, then the skirts of the north, south, west and east edges.
  const edges = [
    [0, 1],
    [(n - 1) * n, 1],
    [0, n],
    [n - 1, n],
  ] as const;
  edges.forEach(([from, step], side) => {
    let low = Infinity;
    for (let k = 0; k < n; k++) low = Math.min(low, mesh.positions[(from + k * step) * 3 + 1]!);
    for (let k = 0; k < n; k++) mesh.positions[(n * n + side * n + k) * 3 + 1] = low - depth;
  });
  return mesh;
}

/** The height of the ground as the mesh draws it, at a point of the tile's frame. */
export function surfaceOf(frame: TileFrame, heights: Float32Array) {
  const cellM = frame.sideM / GROUND_CELLS,
    half = frame.sideM / 2;
  return (x: number, y: number) => {
    const u = (x + half) / cellM + 1,
      v = (y + half) / cellM + 1;
    const c = Math.max(0, Math.min(SIDE - 2, Math.floor(u))),
      r = Math.max(0, Math.min(SIDE - 2, Math.floor(v)));
    const fx = u - c,
      fy = v - r,
      i = r * SIDE + c;
    const nw = heights[i]!,
      ne = heights[i + 1]!,
      sw = heights[i + SIDE]!,
      se = heights[i + SIDE + 1]!;
    return fx + fy <= 1
      ? nw + (ne - nw) * fx + (sw - nw) * fy
      : se + (sw - se) * (1 - fx) + (ne - se) * (1 - fy);
  };
}

// --- Building boxes -------------------------------------------------------------------------

/** A building, or a part of one, as a box in the tile's frame, metres. */
export interface Box {
  x: number;
  y: number;
  /** The direction of its long side. */
  ux: number;
  uy: number;
  long: number;
  short: number;
  /** Over the ground. */
  bottomM: number;
  topM: number;
  /** The row of its walls' colour (palette.ts); its roof's is the next. */
  row?: number;
}

/** Whether a level of error `errorM` keeps a box. */
export const keepsBox = (longM: number, heightM: number, errorM: number) =>
  Math.max(longM, heightM) >= errorM;

/** The smallest box round an outline with a side along one of the outline's. */
function boxRound(ring: readonly { x: number; y: number }[]) {
  let best: (Pick<Box, 'x' | 'y' | 'ux' | 'uy' | 'long' | 'short'> & { area: number }) | undefined;
  for (let i = 1; i < ring.length; i++) {
    const dx = ring[i]!.x - ring[i - 1]!.x,
      dy = ring[i]!.y - ring[i - 1]!.y,
      length = Math.hypot(dx, dy);
    if (length < 0.01) continue;
    const ux = dx / length,
      uy = dy / length;
    let minU = Infinity,
      maxU = -Infinity,
      minV = Infinity,
      maxV = -Infinity;
    for (const p of ring) {
      const u = p.x * ux + p.y * uy,
        v = p.y * ux - p.x * uy;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const along = maxU - minU,
      across = maxV - minV,
      area = along * across;
    if (best && area >= best.area - 1e-6) continue;
    const u = (minU + maxU) / 2,
      v = (minV + maxV) / 2;
    best = {
      x: u * ux - v * uy,
      y: u * uy + v * ux,
      ...(along >= across ? { ux, uy } : { ux: -uy, uy: ux }),
      long: Math.max(along, across),
      short: Math.min(along, across),
      area,
    };
  }
  return best;
}

/** The boxes of buildings that a level of error `errorM` keeps; a building mapped in parts gives
 * a box a part. Only tests call it. */
export const boxesOf = (features: readonly ContextAreaFeature[], errorM: number): Box[] =>
  piecesKept(features, errorM).map(({ box }) => box);

function piecesKept(features: readonly ContextAreaFeature[], errorM: number) {
  /** `piece`: its place among the building's pieces. */
  const kept: { feature: ContextAreaFeature; piece: number; box: Box }[] = [];
  for (const feature of features)
    for (const [i, piece] of buildingPieces(feature).entries()) {
      const topM = tagTopM(piece);
      // As the app builds it: an outline stands on the ground, a part on its own minimum height.
      const bottomM = piece === feature ? 0 : Math.min(piece.minHeightM ?? 0, topM);
      const round = boxRound(piece.rings[0]!);
      if (!round || !keepsBox(round.long, topM - bottomM, errorM)) continue;
      const { x, y, ux, uy, long, short } = round;
      kept.push({ feature, piece: i, box: { x, y, ux, uy, long, short, bottomM, topM } });
    }
  return kept;
}

/** The boxes of the zoom-14 tiles below a coarse tile that are held, in the coarse tile's frame, and
 * the rows of their colours: each box has those of its building, as in the building's own tile. A
 * building that reaches into a tile that is not held is left out: only a piece of it is known.
 * `key`: the `paintKey` of the sheets. */
export function heldBoxes(
  frame: TileFrame,
  held: (tile: TileId) => TileBuildings | undefined,
  sheets: Sheets,
  key = '',
  patches: readonly PlacedPatch[] = [],
) {
  const { tile } = frame,
    across = 2 ** (14 - tile.z);
  const cut = new Map<string, Map<string, RawFeature[]>>();
  /** The pieces of a building in a tile, of those its edges cut. */
  const piecesIn = (home: TileId, own: TileBuildings, id: string) => {
    let byId = cut.get(tileKey(home));
    if (!byId) {
      cut.set(tileKey(home), (byId = new Map<string, RawFeature[]>()));
      for (const feature of own.buildings) {
        if (!feature.crosses) continue;
        const pieces = byId.get(feature.id);
        if (pieces) pieces.push(feature);
        else byId.set(feature.id, [feature]);
      }
    }
    return byId.get(id) ?? [];
  };
  /** The tiles a cut building may have pieces in, or none if one of them is not held. */
  const reach = (start: TileId, id: string) => {
    const tiles = new Map([[tileKey(start), start]]);
    for (const at of tiles.values()) {
      const pieces = piecesIn(at, held(at)!, id);
      for (const [dx, dy] of neighboursNeeded(at, { buildings: pieces, parts: [] })) {
        const next = { z: 14, x: at.x + dx, y: at.y + dy };
        if (!held(next)) return undefined;
        tiles.set(tileKey(next), next);
      }
    }
    return [...tiles.values()];
  };
  const children: TileId[] = [],
    boxes: Box[] = [],
    painted: PaintedBuilding[] = [],
    uses: Uses[] = [];
  for (let dy = 0; dy < across; dy++)
    for (let dx = 0; dx < across; dx++) {
      const child = { z: 14, x: tile.x * across + dx, y: tile.y * across + dy };
      const own = held(child);
      if (!own) continue;
      children.push(child);
      const others = new Map<string, TileId>();
      const buildings = own.buildings.filter((feature) => {
        if (!feature.crosses) return true;
        const tiles = reach(child, feature.id);
        tiles?.slice(1).forEach((other) => others.set(tileKey(other), other));
        return tiles !== undefined;
      });
      // The frame's tile says which buildings are the child's; its metres are the coarse tile's.
      const at = { ...frame, tile: child };
      const assembled = assembleBuildings(
        at,
        { ...own, buildings },
        [...others.values()].map((other) => held(other)!),
        sheets,
        patches,
      );
      // Of all buildings: whether one is kept depends on its height.
      uses.push(usesOf(at, assembled.picks, { sheets, patches }, {}));
      const kept = piecesKept(assembled.features, coarseErrorM(frame));
      const painters = paintedBuildings(at, assembled, {
        first: rowsAfter(painted),
        keep: new Set(kept.map(({ feature }) => feature)),
      });
      const rows = new Map(painters.map(({ ref, first }) => [ref, first]));
      for (const { feature, piece, box } of kept)
        boxes.push({ ...box, row: rows.get(feature.ref!)! + 2 * piece });
      painted.push(...painters);
    }
  const region = roofRegion(undefined, frame.origin);
  return { children, boxes, painting: paintingOf(key, region, painted), uses };
}

/** Corners of a box as drawn: four walls and a roof. */
const BOX_VERTICES = 20;

/** Boxes as one mesh, with the attributes of L1's plain buildings (job-build.ts `buildingMesh`), so that
 * the same material draws them. */
export function boxMesh(
  boxes: readonly Box[],
  surfaceAt: (x: number, y: number) => number,
): Packed {
  const count = boxes.length * BOX_VERTICES;
  const positions = new Float32Array(count * 3),
    normals = new Float32Array(count * 3),
    // How high over its building's foot a corner is (job-build.ts `measureHeights`), to a metre: the
    // shade it is for ends far below 255 m.
    heights = new Uint8Array(count),
    rows = new Uint32Array(count);
  const index =
    count > 65535 ? new Uint32Array(boxes.length * 30) : new Uint16Array(boxes.length * 30);
  let vertex = 0,
    at = 0;
  const quad = (points: number[][], normal: number[], row: number, footM: number) => {
    for (const p of points) {
      positions.set(p, vertex * 3);
      heights[vertex] = Math.min(255, Math.max(0, Math.round(p[1]! - footM)));
      normals.set(normal, vertex * 3);
      rows[vertex] = row;
      vertex++;
    }
    const a = vertex - 4;
    index.set([a, a + 1, a + 2, a, a + 2, a + 3], at);
    at += 6;
  };
  for (const box of boxes) {
    const { x, y, ux, uy, row: wall = NO_ROW } = box,
      lx = (ux * box.long) / 2,
      ly = (uy * box.long) / 2,
      sx = (-uy * box.short) / 2,
      sy = (ux * box.short) / 2;
    const corners = [
      [x - lx - sx, y - ly - sy],
      [x + lx - sx, y + ly - sy],
      [x + lx + sx, y + ly + sy],
      [x - lx + sx, y - ly + sy],
    ] as const;
    const base = surfaceAt(x, y);
    // On the ground, its walls go down into it at the lowest corner.
    const foot = box.bottomM
      ? base + box.bottomM
      : Math.min(base, ...corners.map(([cx, cy]) => surfaceAt(cx, cy))) - 0.5;
    const top = base + box.topM;
    const outward = [
      [uy, 0, -ux],
      [ux, 0, uy],
      [-uy, 0, ux],
      [-ux, 0, -uy],
    ];
    corners.forEach(([ax, ay], i) => {
      const [bx, by] = corners[(i + 1) % 4]!;
      quad(
        [
          [ax, foot, ay],
          [ax, top, ay],
          [bx, top, by],
          [bx, foot, by],
        ],
        outward[i]!,
        wall,
        base,
      );
    });
    quad(
      [0, 3, 2, 1].map((i) => [corners[i]![0], top, corners[i]![1]]),
      [0, 1, 0],
      wall + 1,
      base,
    );
  }
  return {
    attributes: {
      position: { array: positions, itemSize: 3, normalized: false },
      normal: plainNormals(normals),
      wall: plainWalls(rows, (i) => heights[i]!),
    },
    index,
  };
}
