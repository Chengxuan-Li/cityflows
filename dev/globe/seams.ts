// Prototype (not for main): how units of near detail that lie side by side share the streets that cross
// the edge between them. A unit is a zoom-14 tile, or a quarter of one. It is imported with a margin
// round it, put together from the facts of the tiles beside it, and draws what it owns: every object
// has one owner, by where its middle lies, and all units find the same one. No DOM, no three.js.
//
// The rule is that of src/tiled/grid.ts and docs/decisions/2026-12-20-tiled-region.md on
// origin/claude/a2-round2: one grid for the whole world, each point in the one tile whose west and
// north edges it is not beyond, decided by numbers every tile has alike; a thing that crosses an edge
// is whole, and drawn by one tile. There one build of a region hands its objects out to tiles; here
// every unit is built by itself, so two of them must also build the same thing alike, hence the margin.
import { ClipType, FillRule, booleanOpD } from 'clipper2-ts';
import Flatbush from 'flatbush';
import {
  cumulativeLengths,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
} from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { clip } from '../../src/importers/osm/buildings';
import { drivableClass } from '../../src/importers/osm/filter';
import type { CompiledCity } from '../../src/network';
import { drawnRings } from '../../src/render/layers/nodes';
import type { ContextAreaFeature } from '../../src/schema/city';
import { assembleBuildings, type TileBuildings } from './assemble';
import type { TileFacts } from './osm';
import {
  EXTENT,
  bboxOf,
  joinPieces,
  polygonsOf,
  unitToLonLat,
  type Props,
  type RawFeature,
  type TileFrame,
  type TileId,
  type Unit,
} from './overture';
import type { Sheets } from './sheets';

// --- Who draws what -----------------------------------------------------------------------------

/** Units: west, north, east, south. */
export type Box = [number, number, number, number];

/** The ground of a unit: a tile, or a quarter of it (0 north-west, 1 north-east, 2 south-west, 3
 * south-east). */
export function boxOfUnit({ x, y }: TileId, quarter?: number): Box {
  if (quarter === undefined) return [x * EXTENT, y * EXTENT, (x + 1) * EXTENT, (y + 1) * EXTENT];
  const half = EXTENT / 2;
  const [west, north] = [(2 * x + (quarter & 1)) * half, (2 * y + (quarter >> 1)) * half];
  return [west, north, west + half, north + half];
}

/** Steps to a unit of the lattice on which places are compared: 1 to 2 cm. */
const STEPS = 32;

/** A place in the world, in units, on that lattice. Two builds of the same street round origins of
 * their own have its middle a hair apart: rounded, one that lies on the line between them is the same
 * number for both, since the edges of all units are on the lattice. */
export const settled = ({ x, y }: Vec2): Vec2 => ({
  x: Math.round(x * STEPS) / STEPS,
  y: Math.round(y * STEPS) / STEPS,
});

/** Whether a settled place belongs to a unit. Its west and north edges do, the others do not, so that
 * every place on Earth belongs to one tile, and to one quarter. */
export const holds = ([west, north, east, south]: Box, { x, y }: Vec2) =>
  x >= west && x < east && y >= north && y < south;

/** Whether a unit draws a road or a junction of the city it imported: each is drawn whole, by one
 * unit. `toWorld` takes a point of the city's frame to units, and `inUnit` says whether a place
 * (`settled`) belongs to the unit. The rule: where its middle lies, a road's halfway along its line, a
 * junction's where its nodes are on average (with the roads inside it).
 *
 * The one place that decides it: the surface, the paint, the crossings, the kerbs and the deck of the
 * item follow (`streetShare`). Two units agree where they import the same city round the item. */
export function ownsStreet(
  city: CompiledCity,
  item: { road: number } | { node: number },
  toWorld: (p: Vec2) => Vec2,
  inUnit: (p: Vec2) => boolean,
): boolean {
  return inUnit(settled(toWorld(middleOfStreet(city, item))));
}

/** The middle of a road or a junction, in the city's frame. */
export function middleOfStreet(
  city: CompiledCity,
  item: { road: number } | { node: number },
): Vec2 {
  const road = 'road' in item ? city.roads[item.road]! : undefined;
  const node = 'node' in item ? city.nodes[item.node]! : undefined;
  const group = (road ?? node)!.group;
  if (group !== undefined) {
    const at = city.groups![group]!.nodes.map((n) => city.nodes[n]!.pos);
    return {
      x: at.reduce((sum, p) => sum + p.x, 0) / at.length,
      y: at.reduce((sum, p) => sum + p.y, 0) / at.length,
    };
  }
  if (node) return node.pos;
  const lengths = cumulativeLengths(road!.reference);
  return pointAtDistance(road!.reference, lengths, lengths.at(-1)! / 2);
}

export const boxOf = (points: readonly Vec2[]) => {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y } of points) {
    if (x < box.minX) box.minX = x;
    if (y < box.minY) box.minY = y;
    if (x > box.maxX) box.maxX = x;
    if (y > box.maxY) box.maxY = y;
  }
  return box;
};
export type Limits = ReturnType<typeof boxOf>;

/** A kerb or a line at the edge of a street belongs to the street this near to it, metres. */
const BESIDE_M = 6;

/** What of the streets a unit draws, as the road or the junction it is part of (`ownsStreet`). */
export interface StreetShare {
  /** Whether what lies at a point is the unit's. */
  at(p: Vec2): boolean;
  /** The unit's part of an area: all of it, nothing, or the rings of it, holes after them. */
  of(area: readonly Vec2[]): boolean | Vec2[][];
}

/** Digits of a metre the cuts between two owners are made to. */
const CUT_DIGITS = 5;

export function streetShare(
  city: CompiledCity,
  toWorld: (p: Vec2) => Vec2,
  inUnit: (p: Vec2) => boolean,
): StreetShare {
  interface Item {
    /** Its outlines, holes too, closed. */
    rings: Vec2[][];
    own: boolean;
    order: number;
  }
  const items: Item[] = [];
  const add = (outlines: readonly Vec2[][], own: boolean) => {
    const rings = outlines
      .filter((ring) => ring.length > 2)
      .map((ring): Vec2[] => [...ring, ring[0]!]);
    if (!rings.length) return;
    const box = boxOf(rings.flat());
    // Where two overlap (a bridge over a street) every unit must choose the same.
    const { x, y } = toWorld({ x: box.minX + box.maxX, y: box.minY + box.maxY });
    items.push({ rings, own, order: x * 1e4 + y });
  };
  for (const node of city.nodes)
    add(drawnRings(city, node), ownsStreet(city, { node: node.idx }, toWorld, inUnit));
  for (const road of city.roads)
    add([road.surface], ownsStreet(city, { road: road.idx }, toWorld, inUnit));
  const lies = (p: Vec2) => inUnit(settled(toWorld(p)));
  if (!items.length) return { at: lies, of: (area) => lies(meanOf(area)) };
  const index = new Flatbush(items.length);
  for (const { rings } of items) {
    const { minX, minY, maxX, maxY } = boxOf(rings.flat());
    index.add(minX, minY, maxX, maxY);
  }
  index.finish();
  const near = ({ minX, minY, maxX, maxY }: Limits) =>
    index
      .search(minX - BESIDE_M, minY - BESIDE_M, maxX + BESIDE_M, maxY + BESIDE_M)
      .map((i) => items[i]!);
  const inside = (p: Vec2, { rings }: Item) =>
    rings.filter((ring) => pointInPolygon(p, ring)).length % 2 === 1;
  const among = (p: Vec2, list: readonly Item[]) => {
    // Inside a unit all agree, wherever the nearest is: most points need no distance.
    const here = lies(p);
    if (list.every(({ own }) => own === here)) return here;
    let best: Item | undefined,
      away = BESIDE_M;
    for (const item of list) {
      const d = inside(p, item)
        ? 0
        : Math.min(...item.rings.map((ring) => nearestOnPolyline(ring, p).away));
      if (d < away || (best && d === away && item.order < best.order)) [best, away] = [item, d];
    }
    return best ? best.own : here;
  };
  return {
    at: (p) => among(p, near(boxOf([p]))),
    of(area) {
      const list = near(boxOf(area));
      const middle = meanOf(area);
      if (!list.length) return lies(middle);
      if (list.every(({ own }) => own === list[0]!.own)) return among(middle, list);
      // Two units' triangles are not the same ones, but the outlines are: cut there, what one leaves
      // the other draws.
      let rest: Vec2[][] = [[...area]];
      const mine: Vec2[][] = [];
      const cut = (type: ClipType, item: Item) =>
        booleanOpD(type, rest, item.rings, FillRule.EvenOdd, CUT_DIGITS);
      for (const item of list.sort((a, b) => a.order - b.order)) {
        if (item.own) mine.push(...cut(ClipType.Intersection, item));
        rest = cut(ClipType.Difference, item);
        if (!rest.length) break;
      }
      // What is left lies beside the streets.
      if (rest.length && among(middle, list)) mine.push(...rest);
      return mine.length ? mine : false;
    },
  };
}

const meanOf = (points: readonly Vec2[]): Vec2 => ({
  x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
  y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
});

// --- The facts of several tiles as one ------------------------------------------------------------

/** One tile's piece of a line, in the order it runs. An open end is where the tile cut the line, at a
 * point that is not on it as mapped but for the rounding. */
interface Run {
  points: Unit[];
  openStart: boolean;
  openEnd: boolean;
}

const same = (a: Unit | undefined, b: Unit | undefined) =>
  a !== undefined && b !== undefined && a[0] === b[0] && a[1] === b[1];

/** Whether a point lies on the edge from a to b, to within the rounding of a cut end. */
function onEdge(p: Unit, a: Unit, b: Unit) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
  const at = Math.min(1, Math.max(0, t));
  return Math.hypot(a[0] + at * dx - p[0], a[1] + at * dy - p[1]) <= 1.5;
}

const mapped = ({ points, openStart, openEnd }: Run) =>
  points.slice(openStart ? 1 : 0, openEnd ? -1 : undefined);

/** Whether all of a run is in another. */
function covers(whole: Run, run: Run) {
  const own = mapped(run),
    { points } = whole;
  const [first, last] = [run.points[0]!, run.points.at(-1)!];
  if (!own.length)
    return points.some((p, i) => i > 0 && [first, last].every((q) => onEdge(q, points[i - 1]!, p)));
  for (let i = 0; i + own.length <= points.length; i++) {
    if (!own.every((p, n) => same(p, points[i + n]))) continue;
    const end = i + own.length - 1;
    if (run.openStart && !(i > 0 && onEdge(first, points[i - 1]!, points[i]!))) continue;
    if (run.openEnd && !(end + 1 < points.length && onEdge(last, points[end]!, points[end + 1]!)))
      continue;
    return true;
  }
  return false;
}

/** The two as one, where the first goes on as the second: they share the points between the two tiles'
 * cuts, or one edge without a point there. */
function follow(a: Run, b: Run): Run | undefined {
  if (!a.openEnd || !b.openStart) return undefined;
  const ends = mapped(a),
    starts = mapped(b);
  let shared = Math.min(ends.length, starts.length);
  while (shared > 0 && !starts.slice(0, shared).every((p, i) => same(p, ends.at(i - shared))))
    shared--;
  if (!shared) {
    const [a1, a2] = [a.points.at(-2)!, a.points.at(-1)!],
      [b1, b2] = [b.points[0]!, b.points[1]!];
    const ahead = (a2[0] - a1[0]) * (b2[0] - b1[0]) + (a2[1] - a1[1]) * (b2[1] - b1[1]) > 0;
    if (!ahead || !onEdge(a2, b1, b2) || !onEdge(b1, a1, a2)) return undefined;
  }
  return {
    points: [...a.points.slice(0, -1), ...b.points.slice(1 + shared)],
    openStart: a.openStart,
    openEnd: b.openEnd,
  };
}

/** A line from its pieces in several tiles, as it was before the tiles cut it: the same points
 * whichever tiles are at hand, as far as they reach. Each tile holds a line to a little past its own
 * edge, so two pieces overlap. `ends` says whether a point is mapped, however near the edge. */
export function joinLines(
  pieces: readonly { tile: TileId; geometry: Unit[][] }[],
  ends: (p: Unit) => boolean = () => false,
): Unit[][] {
  let runs: Run[] = pieces.flatMap(({ tile: { z, x, y }, geometry }) => {
    const span = EXTENT * 2 ** (14 - z);
    const cut = (p: Unit) =>
      (p[0] <= x * span || p[0] >= (x + 1) * span || p[1] <= y * span || p[1] >= (y + 1) * span) &&
      !ends(p);
    return geometry
      .map((line) => line.filter((p, i) => !same(p, line[i - 1])))
      .filter((points) => points.length > 1)
      .map((points) => ({ points, openStart: cut(points[0]!), openEnd: cut(points.at(-1)!) }));
  });
  for (let found = true; found;) {
    found = false;
    const kept: Run[] = [];
    for (const run of runs)
      if (!kept.some((other) => covers(other, run)))
        kept.splice(0, kept.length, ...kept.filter((other) => !covers(run, other)), run);
    runs = kept;
    for (let i = 0; i < runs.length && !found; i++)
      for (let j = 0; j < runs.length && !found; j++) {
        const joined = i === j ? undefined : follow(runs[i]!, runs[j]!);
        if (!joined) continue;
        runs = runs.filter((_, n) => n !== i && n !== j).concat(joined);
        found = true;
      }
  }
  return runs
    .map(({ points }) => points)
    .sort((a, b) => a[0]![0] - b[0]![0] || a[0]![1] - b[0]![1] || a.length - b.length);
}

/** What a transportation tile holds. */
export interface Streets {
  segments: RawFeature[];
  connectors: RawFeature[];
}
/** What a base tile holds, by layer. */
export type Land = Omit<TileFacts, keyof Streets>;

const byId = (a: RawFeature, b: RawFeature) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The features of several tiles, each once. */
function joined<T extends RawFeature>(
  tiles: readonly { tile: TileId; list: readonly T[] }[],
  join: (pieces: { tile: TileId; feature: T }[]) => T,
): T[] {
  const pieces = new Map<string, { tile: TileId; feature: T }[]>();
  for (const { tile, list } of tiles)
    for (const feature of list) {
      const key = `${feature.type}:${feature.id}`;
      const known = pieces.get(key);
      if (known) known.push({ tile, feature });
      else pieces.set(key, [{ tile, feature }]);
    }
  return [...pieces.values()].map((list) => (list.length > 1 ? join(list) : list[0]!.feature));
}

/** The streets of several tiles as if one tile held them all, in an order of their own, not that of
 * the tiles: what comes first of two decides here and there (a signal between two streets). */
export function joinStreets(tiles: readonly ({ tile: TileId } & Streets)[]): Streets {
  const connectors = joined(
    tiles.map(({ tile, connectors }) => ({ tile, list: connectors })),
    ([first]) => first!.feature,
  ).sort(byId);
  const joints = new Set(connectors.map(({ geometry }) => String(geometry[0]?.[0])));
  const segments = joined(
    tiles.map(({ tile, segments }) => ({ tile, list: segments })),
    (pieces) => ({
      ...pieces[0]!.feature,
      geometry: joinLines(
        pieces.map(({ tile, feature }) => ({ tile, geometry: feature.geometry })),
        (p) => joints.has(String(p)),
      ),
    }),
  ).sort(byId);
  return { segments, connectors };
}

/** A layer of the base of several tiles as if one tile held them all. */
export const joinLand = (tiles: readonly { tile: TileId; list: readonly RawFeature[] }[]) =>
  joined(tiles, (pieces) => {
    const { feature } = pieces[0]!;
    if (feature.type === 1) return feature;
    return {
      ...feature,
      geometry:
        feature.type === 2
          ? joinLines(pieces.map(({ tile, feature: { geometry } }) => ({ tile, geometry })))
          : joinPieces(pieces.flatMap((piece) => polygonsOf(piece.feature.geometry))).flat(),
    };
  });

// --- What a unit imports --------------------------------------------------------------------------

/** A unit is imported with the facts to this far past its edge, metres. Chosen by building tiles side by
 * side at 60, 120 and 200 m and comparing the streets near the line. In Freiburg, Burkheim and Cusco
 * those that cross it agree at 60 already; within 60 m of it Cusco lacks two of them at 60, none at
 * 120, and 200 brings little more. In Shinjuku 4 of 100 that cross still differ at 120: none with 200
 * here and 100 below. */
export const MARGIN_M = 120;
/** And to this far round every street that crosses its edge, for the junctions the street ends at. */
export const JUNCTION_M = 40;
/** But no further than this from the middle of the tile: the importer takes 50 square kilometres. */
const MOST_M = 3500;
/** An area wider than this both ways, metres, is land: no street is built by it. */
const LAND_M = 60;

const streetUses = ['parking', 'highway', 'railway', 'public_transport', 'aeroway', 'building'];

/** Whether a feature is land, which its tile alone draws, cut at its edge: a wood, a park, a lake. The
 * rest (car parks, medians, hedges, signals) can shape a street. */
function isLand({ type, geometry, props }: RawFeature, { mPerUnit }: TileFrame) {
  if (type !== 3) return false;
  const { minX, minY, maxX, maxY } = bboxOf(geometry);
  if (Math.min(maxX - minX, maxY - minY) * mPerUnit <= LAND_M) return false;
  const { source_tags: text } = props as Props & { source_tags?: string };
  if (typeof text !== 'string') return true;
  return !streetUses.some((use) => text.includes(`"${use}"`));
}

/** The facts a tile's units are imported from: its own, and those of the tiles beside it as far as
 * they can shape a street. The tile's own base (`bases[0]`) is a zoom coarser than it. */
export function factsRound(
  frame: TileFrame,
  streets: readonly ({ tile: TileId } & Streets)[],
  bases: readonly ({ tile: TileId } & Land)[],
): TileFacts {
  const layer = (name: keyof Land) => {
    const land = bases[0]![name].filter((feature) => isLand(feature, frame));
    const rest = joinLand(
      bases.map((base) => ({
        tile: base.tile,
        list: base[name].filter((feature) => !isLand(feature, frame)),
      })),
    );
    return [...land, ...rest];
  };
  return {
    ...joinStreets(streets),
    land: layer('land'),
    landUse: layer('landUse'),
    water: layer('water'),
    infrastructure: layer('infrastructure'),
    landCover: bases[0]!.landCover,
  };
}

/** The streets the importer makes, each as the boxes round its edges: from one junction of streets to
 * the next. Where a path meets a street, and where one segment goes on as another, the street goes
 * on. */
function streetBoxes({ segments, connectors }: Streets): Limits[][] {
  const joints = new Set(connectors.map(({ geometry }) => String(geometry[0]?.[0])));
  /** The pieces between two connectors, and by connector those that end there. */
  const pieces: { line: Unit[]; ends: [string, string] }[] = [];
  const at = new Map<string, number[]>();
  for (const { props, geometry } of segments) {
    // As osm.ts writes them: a drive or an aisle of a car park is no street.
    const tag = { highway: String(props.class), service: String(props.subclass) };
    if (props.subtype !== 'road' || !drivableClass({ tag } as never)) continue;
    for (const line of geometry) {
      let from = 0;
      for (let i = 1; i < line.length; i++) {
        if (i < line.length - 1 && !joints.has(String(line[i]))) continue;
        const ends: [string, string] = [String(line[from]), String(line[i])];
        for (const end of ends) at.set(end, [...(at.get(end) ?? []), pieces.length]);
        pieces.push({ line: line.slice(from, i + 1), ends });
        from = i;
      }
    }
  }
  const streets: Limits[][] = [];
  const seen = new Set<number>();
  pieces.forEach((_, first) => {
    if (seen.has(first)) return;
    seen.add(first);
    const boxes: Limits[] = [];
    const open = [first];
    for (const n of open) {
      const { line, ends } = pieces[n]!;
      for (let i = 1; i < line.length; i++) boxes.push(bboxOf([[line[i - 1]!, line[i]!]]));
      for (const end of ends) {
        const here = at.get(end)!;
        if (here.length !== 2) continue;
        for (const next of here)
          if (!seen.has(next)) {
            seen.add(next);
            open.push(next);
          }
      }
    }
    streets.push(boxes);
  });
  return streets;
}

const grown = ([west, north, east, south]: Box, by: number): Box => [
  west - by,
  north - by,
  east + by,
  south + by,
];
const meets = (a: Limits, [west, north, east, south]: Box) =>
  a.maxX >= west && a.minX <= east && a.maxY >= north && a.minY <= south;

/** The ground whose facts a unit reads. */
export interface Region {
  own: Box;
  /** The parts of it: the unit with its margin, and boxes along the streets that cross its edge. */
  parts: Box[];
  /** The box round them all. */
  read: Box;
  /** Whether something reaches it, by the box round it in units. */
  meets(box: Limits): boolean;
}

/** The ground a unit imports: its own and a margin, and the whole of every street that crosses its
 * edge, so that both units see the same street with the same middle. */
export function regionOf(
  { tile, mPerUnit }: TileFrame,
  facts: Pick<TileFacts, keyof Streets>,
  quarter?: number,
): Region {
  const own = boxOfUnit(tile, quarter);
  const near = grown(own, MARGIN_M / mPerUnit);
  const past = JUNCTION_M / mPerUnit;
  const most = MOST_M / mPerUnit;
  const [cx, cy] = [(tile.x + 0.5) * EXTENT, (tile.y + 0.5) * EXTENT];
  const parts = [near];
  for (const boxes of streetBoxes(facts)) {
    if (!boxes.some((box) => meets(box, own))) continue;
    for (const { minX, minY, maxX, maxY } of boxes) {
      const box = grown([minX, minY, maxX, maxY], past);
      const inside =
        box[0] >= near[0] && box[1] >= near[1] && box[2] <= near[2] && box[3] <= near[3];
      if (!inside)
        parts.push([
          Math.max(box[0], cx - most),
          Math.max(box[1], cy - most),
          Math.min(box[2], cx + most),
          Math.min(box[3], cy + most),
        ]);
    }
  }
  const read: Box = [
    Math.min(...parts.map((box) => box[0])),
    Math.min(...parts.map((box) => box[1])),
    Math.max(...parts.map((box) => box[2])),
    Math.max(...parts.map((box) => box[3])),
  ];
  return {
    own,
    parts,
    read,
    meets: (box) => meets(box, read) && parts.some((part) => meets(box, part)),
  };
}

/** The box the importer is given for a unit that reads `read`: west, south, east, north, in degrees. It
 * is as wide to either side of the tile's middle, where the importer puts its origin, so the tile and
 * its quarters are all built in the tile's own frame, and the tiles of a row at one scale. */
export function boundsRound(
  { origin: { lon, lat } }: TileFrame,
  [west, north, east, south]: Box,
): [number, number, number, number] {
  const [from, to] = [unitToLonLat(west, north), unitToLonLat(east, south)];
  const [dLon, dLat] = [
    Math.max(Math.abs(from.lon - lon), Math.abs(to.lon - lon)),
    Math.max(Math.abs(from.lat - lat), Math.abs(to.lat - lat)),
  ];
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
}

/** What a unit imports of the facts round its tile (`factsRound`), and the box round it. */
export function factsOfUnit(
  frame: TileFrame,
  facts: TileFacts,
  quarter?: number,
): { facts: TileFacts; read: Box } {
  const region = regionOf(frame, facts, quarter);
  const within = (list: readonly RawFeature[]) =>
    list.filter(({ geometry }) => region.meets(bboxOf(geometry)));
  // Land is the tile's own to its edge; of a quarter, to the quarter's margin.
  const [near] = region.parts,
    whole = boxOfUnit(frame.tile);
  const bounds = {
    min: { x: Math.max(near![0], whole[0]), y: Math.max(near![1], whole[1]) },
    max: { x: Math.min(near![2], whole[2]), y: Math.min(near![3], whole[3]) },
  };
  const cut = (ring: readonly Unit[]) =>
    clip(
      ring.map(([x, y]) => ({ x, y })),
      bounds,
    ).map(({ x, y }): Unit => [x, y]);
  const land = (list: readonly RawFeature[]) =>
    within(list).flatMap((feature) => {
      if (!isLand(feature, frame)) return [feature];
      const geometry = polygonsOf(feature.geometry).flatMap(([outer, ...holes]) => {
        const ring = cut(outer!);
        return ring.length > 2 ? [ring, ...holes.map(cut).filter((hole) => hole.length > 2)] : [];
      });
      return geometry.length ? [{ ...feature, geometry }] : [];
    });
  return {
    facts: {
      segments: within(facts.segments),
      connectors: facts.connectors,
      land: land(facts.land),
      landUse: land(facts.landUse),
      water: land(facts.water),
      infrastructure: land(facts.infrastructure),
      landCover: land(facts.landCover),
    },
    read: region.read,
  };
}

/** The buildings round a tile that its region reaches, as the tiles that own them make them, in the
 * tile's frame. `tiles` are the tile, first, and those beside it. */
export function buildingsBeside(
  frame: TileFrame,
  tiles: readonly ({ tile: TileId } & TileBuildings)[],
  region: Region,
  sheets: Sheets,
): ContextAreaFeature[] {
  const near = new Set<string>();
  for (const { buildings } of tiles)
    for (const { id, geometry } of buildings) if (region.meets(bboxOf(geometry))) near.add(id);
  const some = tiles.map(({ tile, buildings, parts }) => ({
    tile,
    buildings: buildings.filter(({ id }) => near.has(id)),
    parts: parts.filter(({ props }) => near.has(String(props.building_id))),
  }));
  return some.slice(1).flatMap(
    (own) =>
      assembleBuildings(
        { ...frame, tile: own.tile },
        own,
        some.filter((other) => other !== own),
        sheets,
      ).features,
  );
}
