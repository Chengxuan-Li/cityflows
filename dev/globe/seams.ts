// Prototype (not for main): how units of near detail that lie side by side come to agree about the streets
// that cross the edge between them. A unit is a zoom-14 tile, or a quarter of one. It is built by itself,
// with a margin round it, put together from the facts of the tiles beside it (join.ts), so that both
// sides of an edge import the same street alike. No DOM, no three.js.
//
// What a unit draws is what lies on its own ground, whatever is drawn beside it: surfaces are cut at its
// edge (quarters.ts `cutObject`), and what stands somewhere (a lamp, a tree, a pier) belongs to the one
// unit that holds the place. That rule is the one of src/tiled/grid.ts and
// docs/decisions/2026-12-20-tiled-region.md on origin/claude/a2-round2: one grid for the whole world,
// each point in the one tile whose west and north edges it is not beyond, decided by numbers every tile
// has alike. There a surface that crosses an edge is whole, and one tile's, since all tiles of a region
// are built together; here a neighbour may show no near detail at all.
import type { Vec2 } from '../../src/geo/vec2';
import { clip } from '../../src/importers/osm/buildings';
import { drivableClass } from '../../src/importers/osm/filter';
import { grassStripM, transitionM } from '../../src/importers/osm/rail';
import type { ContextAreaFeature } from '../../src/schema/city';
import { assembleBuildings, type Pick as Picked, type TileBuildings } from './assemble';
import { joinLand, joinStreets, type Land, type Streets } from './join';
import type { TileFacts } from './osm';
import {
  EXTENT,
  bboxOf,
  polygonsOf,
  unitToLonLat,
  type Props,
  type RawFeature,
  type TileFrame,
  type TileId,
  type Unit,
} from './overture';
import type { PlacedPatch } from './patches';
import type { Sheets } from './sheets';

// --- The ground of a unit -------------------------------------------------------------------------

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
 * their own have a lamp of it a hair apart: rounded, one that lies on the line between them is the same
 * number for both, since the edges of all units are on the lattice. */
export const settled = ({ x, y }: Vec2): Vec2 => ({
  x: Math.round(x * STEPS) / STEPS,
  y: Math.round(y * STEPS) / STEPS,
});

/** Whether a settled place belongs to a unit. Its west and north edges do, the others do not, so that
 * every place on Earth belongs to one tile, and to one quarter. */
export const holds = ([west, north, east, south]: Box, { x, y }: Vec2) =>
  x >= west && x < east && y >= north && y < south;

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

// --- What a unit imports --------------------------------------------------------------------------

/** A unit is imported with the facts to this far past its edge, metres. Chosen by building tiles side by
 * side at 60, 120 and 200 m: at 120 the streets of Freiburg, Burkheim and Cusco near the line are the
 * same in both. What counts is where they meet the edge, at which each unit cuts its own: at 120 the
 * centre lines of all 457 that cross the edges of a tile there and in Shinjuku meet to a millimetre.
 * A street on one level needs no more: to follow it to the junctions it ends at makes none of them meet
 * better, and the import up to 40 % longer. */
export const MARGIN_M = 120;
/** And to this far round what crosses its edge and is followed to its ends: a street that climbs
 * (`climbs`) and a tram track (`tramBoxes`). */
const FOLLOWED_M = 20;
/** A raised street goes on through a junction to the other raised ones there, since the app gives a whole
 * structure its height at once (src/render3d/heights.ts `bridgeSpans`): but only at junctions this near
 * the unit, metres. Without a bound the motorways over Shinjuku bring in all of nine tiles, and the
 * import takes 40 % longer. It is measured from each unit, so two neighbours do not reach the same
 * junctions: they agree on a structure whose junctions both reach, and one with a raised junction that
 * only one of them reaches can have a step at the edge, of up to about the height of the deck. With 500 m
 * the quarters at Shinjuku's east edge had one of 4.5 m, and the whole tiles none. */
const STRUCTURE_M = 800;
/** But no further than this from the middle of the tile: the importer takes 50 square kilometres. */
export const MOST_M = 3500;
/** An area wider than this both ways, metres, is land: no street is built by it. */
const LAND_M = 60;

const streetUses = ['parking', 'highway', 'railway', 'public_transport', 'aeroway', 'building'];

/** Whether an area is long and thin, by its mean width: a tram on one of grass has its bed of it. */
function isStrip(geometry: Unit[][], mPerUnit: number) {
  let twice = 0,
    round = 0;
  for (const ring of geometry)
    ring.forEach(([x, y], i) => {
      const [toX, toY] = ring[(i + 1) % ring.length]!;
      twice += x * toY - toX * y;
      round += Math.hypot(toX - x, toY - y);
    });
  return (Math.abs(twice) / round) * mPerUnit <= grassStripM;
}

/** Whether a segment is a street to the importer, as osm.ts writes it: a drive or an aisle of a car park
 * is none, nor is a path. */
const isStreet = ({ subtype, class: kind, subclass }: Props) =>
  subtype === 'road' &&
  drivableClass({ tag: { highway: String(kind), service: String(subclass) } } as never) !==
    undefined;

/** Whether some of a segment is on another level than the ground's, or a bridge or a tunnel. */
const isRaised = ({ level_rules: levels, road_flags: flags }: Props) =>
  (typeof levels === 'string' && /"value":\s*-?[1-9]/.test(levels)) ||
  (typeof flags === 'string' && /is_(bridge|tunnel)/.test(flags));

/** Whether a segment is a path on a bridge somewhere: a footbridge, which the app gives its height as it
 * does a street's bridge. */
const isFootbridge = ({ subtype, level_rules: levels, road_flags: flags, ...props }: Props) =>
  subtype === 'road' &&
  !isStreet({ subtype, ...props }) &&
  ((typeof levels === 'string' && /"value":\s*[1-9]/.test(levels)) ||
    (typeof flags === 'string' && flags.includes('is_bridge')));

/** Whether a feature is land, which its tile alone draws, cut at its edge: a wood, a park, a lake. The
 * rest (car parks, medians, hedges, signals) can shape a street. */
function isLand({ type, geometry, props }: RawFeature, { mPerUnit }: TileFrame) {
  if (type !== 3) return false;
  const { minX, minY, maxX, maxY } = bboxOf(geometry);
  if (Math.min(maxX - minX, maxY - minY) * mPerUnit <= LAND_M) return false;
  if (isStrip(geometry, mPerUnit)) return false;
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
    waterRound: joinLand(bases.map(({ tile, water }) => ({ tile, list: water }))),
    infrastructure: layer('infrastructure'),
    landCover: bases[0]!.landCover,
  };
}

/** The streets that climb, each as the boxes round its edges, from one junction of streets to the next:
 * where a path meets it, and where one segment goes on as another, it goes on. The app draws a street
 * in one curve from the level of its one end to that of the other, so its height at an edge hangs on
 * both, and on the level of the streets they are on. What is raised goes on past a junction in `reach`
 * with all that is raised there (`STRUCTURE_M`). Footbridges are followed the same way, by themselves. */
function climbs(
  { segments, connectors }: Streets,
  reach: Box,
  takes: (props: Props) => boolean,
): Limits[][] {
  const joints = new Set(connectors.map(({ geometry }) => String(geometry[0]?.[0])));
  const reached = new Set(
    connectors.flatMap(({ geometry }) => {
      const p = geometry[0]?.[0];
      return p && holds(reach, { x: p[0], y: p[1] }) ? [String(p)] : [];
    }),
  );
  /** The pieces between two connectors, and by connector those that end there. */
  const pieces: { line: Unit[]; ends: [string, string]; raised: boolean }[] = [];
  const at = new Map<string, number[]>();
  for (const { props, geometry } of segments) {
    if (!takes(props)) continue;
    const raised = isRaised(props);
    for (const line of geometry) {
      let from = 0;
      for (let i = 1; i < line.length; i++) {
        if (i < line.length - 1 && !joints.has(String(line[i]))) continue;
        const ends: [string, string] = [String(line[from]), String(line[i])];
        for (const end of ends) {
          const here = at.get(end);
          if (here) here.push(pieces.length);
          else at.set(end, [pieces.length]);
        }
        pieces.push({ line: line.slice(from, i + 1), ends, raised });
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
    let climbing = false;
    for (const n of open) {
      const { line, ends, raised } = pieces[n]!;
      for (let i = 1; i < line.length; i++) boxes.push(bboxOf([[line[i - 1]!, line[i]!]]));
      for (const end of ends) {
        const here = at.get(end)!;
        climbing ||= here.some((next) => pieces[next]!.raised);
        for (const next of here) {
          if (seen.has(next)) continue;
          if (here.length !== 2 && !(reached.has(end) && raised && pieces[next]!.raised)) continue;
          seen.add(next);
          open.push(next);
        }
      }
    }
    if (climbing) streets.push(boxes);
  });
  return streets;
}

/** The tram tracks the importer makes, each as the boxes round its edges, from where one meets another to
 * where it meets the next: it chooses a track's bed (grass, ballast, the street) by what most of its
 * length lies on. The bed of a short one is that of those it lies between, so they come with it. Of
 * other railways only the place matters. */
function tramBoxes(segments: readonly RawFeature[], mPerUnit: number): Limits[][] {
  const tracks = segments.filter(({ props }) => props.subtype === 'rail');
  const met = new Map<string, number>();
  for (const { geometry } of tracks)
    for (const line of geometry)
      for (const p of new Set(line.map(String))) met.set(p, (met.get(p) ?? 0) + 1);
  const sections: Unit[][] = [];
  const at = new Map<string, Unit[][]>();
  for (const { props, geometry } of tracks) {
    if (props.class !== 'tram') continue;
    for (const line of geometry) {
      let from = 0;
      for (let i = 1; i < line.length; i++) {
        if (i < line.length - 1 && met.get(String(line[i]))! < 2) continue;
        const section = line.slice(from, i + 1);
        sections.push(section);
        for (const end of [section[0]!, section.at(-1)!])
          at.set(String(end), [...(at.get(String(end)) ?? []), section]);
        from = i;
      }
    }
  }
  return sections.map((section) => {
    const length = section.reduce(
      (sum, p, i) =>
        i ? sum + Math.hypot(p[0] - section[i - 1]![0], p[1] - section[i - 1]![1]) : 0,
      0,
    );
    const whole =
      length * mPerUnit < transitionM
        ? [section, ...[section[0]!, section.at(-1)!].flatMap((end) => at.get(String(end))!)]
        : [section];
    return whole.flatMap((line) => line.slice(1).map((to, i) => bboxOf([[line[i]!, to]])));
  });
}

const grown = ([west, north, east, south]: Box, by: number): Box => [
  west - by,
  north - by,
  east + by,
  south + by,
];
export const meets = (a: Limits, [west, north, east, south]: Box) =>
  a.maxX >= west && a.minX <= east && a.maxY >= north && a.minY <= south;

/** The ground whose facts a unit reads. */
export interface Region {
  own: Box;
  /** The unit with its margin. */
  near: Box;
  /** Boxes along what crosses its edge and is followed past the margin. */
  along: Box[];
  /** The box round them all. */
  read: Box;
}

/** The ground a unit imports: its own and a margin, and past it what crosses its edge of three kinds:
 * every climbing street and every footbridge (from the junctions it ends at, and through raised ones
 * within `STRUCTURE_M`), so that both units give it the same height there, and the whole of every tram
 * track, so that both give it the same bed. */
export function regionOf(
  { tile, mPerUnit }: TileFrame,
  facts: Pick<TileFacts, keyof Streets>,
  quarter?: number,
): Region {
  const own = boxOfUnit(tile, quarter);
  const near = grown(own, MARGIN_M / mPerUnit);
  const past = FOLLOWED_M / mPerUnit;
  const most = MOST_M / mPerUnit;
  const [cx, cy] = [(tile.x + 0.5) * EXTENT, (tile.y + 0.5) * EXTENT];
  const along: Box[] = [];
  const reach = grown(own, STRUCTURE_M / mPerUnit);
  for (const boxes of [
    ...climbs(facts, reach, isStreet),
    ...climbs(facts, reach, isFootbridge),
    ...tramBoxes(facts.segments, mPerUnit),
  ]) {
    if (!boxes.some((box) => meets(box, own))) continue;
    for (const { minX, minY, maxX, maxY } of boxes) {
      const box = grown([minX, minY, maxX, maxY], past);
      const inside =
        box[0] >= near[0] && box[1] >= near[1] && box[2] <= near[2] && box[3] <= near[3];
      if (!inside)
        along.push([
          Math.max(box[0], cx - most),
          Math.max(box[1], cy - most),
          Math.min(box[2], cx + most),
          Math.min(box[3], cy + most),
        ]);
    }
  }
  const parts = [near, ...along];
  const read: Box = [
    Math.min(...parts.map((box) => box[0])),
    Math.min(...parts.map((box) => box[1])),
    Math.max(...parts.map((box) => box[2])),
    Math.max(...parts.map((box) => box[3])),
  ];
  return { own, near, along, read };
}

/** The box the importer is given for a unit that reads `read`: west, south, east, north, in degrees. It
 * is as wide to either side of the tile's middle, where the importer puts its origin, so the tile and
 * its quarters are all built in the tile's own frame, and the tiles of a row at one scale. At the date line,
 * past which the importer takes no box, it ends there, and its middle lies a little off the tile's. */
export function boundsRound(
  { origin: { lon, lat } }: TileFrame,
  [west, north, east, south]: Box,
): [number, number, number, number] {
  const [from, to] = [unitToLonLat(west, north), unitToLonLat(east, south)];
  const [dLon, dLat] = [
    Math.max(Math.abs(from.lon - lon), Math.abs(to.lon - lon)),
    Math.max(Math.abs(from.lat - lat), Math.abs(to.lat - lat)),
  ];
  return [Math.max(-180, lon - dLon), lat - dLat, Math.min(180, lon + dLon), lat + dLat];
}

/** Where a street is said to be: the point in the middle of its line's points. */
const middleOf = (line: readonly Unit[]) => line[line.length >> 1]!;

/** What a unit imports of the facts round its tile (`factsRound`), and the box round it. */
export function factsOfUnit(
  frame: TileFrame,
  facts: TileFacts,
  quarter?: number,
): { facts: TileFacts; read: Box } {
  const region = regionOf(frame, facts, quarter);
  // Past the margin comes only what tells the height of a street or a footbridge and a tram's bed: the
  // streets, footbridges and tracks they meet and the paths that end on a footbridge, each to its next
  // joint, signs and signals, strips of grass. Car parks and the other paths are most of the work of an
  // import.
  const followed = (box: Limits) =>
    meets(box, region.read) && region.along.some((part) => meets(box, part));
  const goesAlong = ({ type, geometry }: RawFeature) =>
    (type === 1 || (type === 3 && isStrip(geometry, frame.mPerUnit))) && followed(bboxOf(geometry));
  const within = (list: readonly RawFeature[]) =>
    list.filter((feature) => meets(bboxOf(feature.geometry), region.near) || goesAlong(feature));
  const joints = new Set(facts.connectors.map(({ geometry }) => String(geometry[0]?.[0])));
  // The importer puts a joint of a footbridge on the ground if a path on the ground meets it.
  const onFootbridges = new Set(
    facts.segments
      .filter(({ props }) => isFootbridge(props))
      .flatMap(({ geometry }) => geometry.flatMap((line) => line.map(String))),
  );
  const segments = facts.segments.flatMap((segment) => {
    const { geometry, props } = segment;
    const box = bboxOf(geometry);
    if (!meets(box, region.near) && !meets(box, region.read)) return [];
    const wheeled = isStreet(props) || isFootbridge(props) || props.subtype === 'rail';
    const kept = geometry.map((line) => {
      const runs: Unit[][] = [];
      let from = 0,
        open = false;
      for (let i = 1; i < line.length; i++) {
        if (i < line.length - 1 && !joints.has(String(line[i]))) continue;
        const piece = line.slice(from, i + 1);
        const edges = piece.slice(1).map((to, k) => bboxOf([[piece[k]!, to]]));
        const along =
          wheeled || [piece[0]!, piece.at(-1)!].some((end) => onFootbridges.has(String(end)));
        const wanted = edges.some((edge) => meets(edge, region.near) || (along && followed(edge)));
        if (wanted && open) runs.at(-1)!.push(...piece.slice(1));
        else if (wanted) runs.push(piece);
        open = wanted;
        from = i;
      }
      return runs;
    });
    const middles = kept.flatMap((runs, i) => runs.map(() => middleOf(geometry[i]!)));
    return middles.length ? [{ ...segment, geometry: kept.flat(), middles }] : [];
  });
  // Land is the tile's own to its edge; of a quarter, to the quarter's margin.
  const { near } = region,
    whole = boxOfUnit(frame.tile);
  const bounds = {
    min: { x: Math.max(near[0], whole[0]), y: Math.max(near[1], whole[1]) },
    max: { x: Math.min(near[2], whole[2]), y: Math.min(near[3], whole[3]) },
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
      segments,
      connectors: facts.connectors,
      land: land(facts.land),
      landUse: land(facts.landUse),
      water: land(facts.water),
      // The app sets a bridge by the water under it, to 200 m along the structure (heights.ts
      // `structureM`): what lies under one that crosses the edge must be known on both sides.
      waterRound: facts.waterRound?.filter(
        ({ type, geometry }) =>
          type !== 1 &&
          [region.near, ...region.along].some((part) => meets(bboxOf(geometry), part)),
      ),
      infrastructure: land(facts.infrastructure),
      landCover: land(facts.landCover),
    },
    read: region.read,
  };
}

/** The buildings round a tile that its margin reaches, as the tiles that own them make them, in the
 * tile's frame, and what is known of each (assemble.ts `Pick`). `tiles` are the tile, first, and those beside it. */
export function buildingsBeside(
  frame: TileFrame,
  tiles: readonly ({ tile: TileId } & TileBuildings)[],
  region: Region,
  sheets: Sheets,
  patches: readonly PlacedPatch[] = [],
): { features: ContextAreaFeature[]; picks: Picked[] } {
  const near = new Set<string>();
  for (const { buildings } of tiles)
    for (const { id, geometry } of buildings)
      if (meets(bboxOf(geometry), region.near)) near.add(id);
  const some = tiles.map(({ tile, buildings, parts }) => ({
    tile,
    buildings: buildings.filter(({ id }) => near.has(id)),
    parts: parts.filter(({ props }) => near.has(String(props.building_id))),
  }));
  const made = some.slice(1).map((own) =>
    assembleBuildings(
      { ...frame, tile: own.tile },
      own,
      some.filter((other) => other !== own),
      sheets,
      patches,
    ),
  );
  return {
    features: made.flatMap(({ features }) => features),
    picks: made.flatMap(({ picks }) => picks),
  };
}
