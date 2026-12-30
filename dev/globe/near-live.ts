// Prototype (not for main): what an imported city tells the page's half of its near detail
// (near-summary.ts). It gets no building, and takes nothing that was made of one.
import Flatbush from 'flatbush';
import { distance, pointAtDistance } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import type { CompiledCity, CRoad } from '../../src/network';
import { crossingEnabled, crossingPlacement } from '../../src/network/crossings';
import { allotmentLayouts, type AllotmentLayout } from '../../src/render/allotments';
import { isCliff } from '../../src/render/landforms';
import { zebraBeacons } from '../../src/render/marking-geometry';
import type { placeStreet } from '../../src/render/street';
import { markingThemes } from '../../src/render/style';
import type { CityGeometry } from '../../src/render/types';
import { isFootbridge } from '../../src/render3d/footbridges';
import type { buildGeometryParts } from '../../src/render3d/geometry';
import {
  gradedGround,
  liftStepM,
  roadSurfaceAt,
  type cityHeights,
} from '../../src/render3d/heights';
import { signalMountM, signalRotationY } from '../../src/render3d/signals';
import { signHeight } from '../../src/render3d/street';
import { createTerrain, terrainHeights, type Terrain } from '../../src/render3d/terrain';
import { cityMarkingTheme } from '../../src/schema/marking-theme';
import type { ContextFeature } from '../../src/schema/city';
import type { Ground, RoadProfile, SummaryRoad, Told, WalkLink, WalkNode } from './near-summary';
import { cliffBox } from './near-buildings';
import { isLand, sound } from './near-summary';
import { toStep } from './near-columns';
import { boxOf, meets, type Region } from './units';

export type Heights = ReturnType<typeof cityHeights>;
type Geometry =
  ReturnType<typeof buildGeometryParts> extends Generator<unknown, infer T> ? T : never;

/** What the streets of a block leave to the stages after them: how things lie, without a house. */
export interface Streets {
  /** The network as it is painted. */
  city: CompiledCity;
  /** The imported city on the tile's ground, as it is drawn. */
  land: CityGeometry;
  /** The water beside the block too, by which the heights go. */
  waters: readonly ContextFeature[];
  heights: Heights;
  /** What is open in the ground: a railway's cutting, and a tunnel's ramp. */
  cuttings: Vec2[][];
  trenches: Vec2[][];
  /** The traffic lights. */
  signals: Pick<Geometry, 'heads' | 'supports'>;
  /** The lamps and signs, as if there were neither houses nor trees; none without a street. */
  placed: ReturnType<typeof placeStreet> | undefined;
}

/** What is cut from the ground near a cliff: its rock leaves that out. */
function cutsAt(terrain: Terrain, land: readonly ContextFeature[]): Told['cuts'] {
  const cliffs = land.flatMap((f) => (isCliff(f) ? [cliffBox(f)] : []));
  if (!cliffs.length) return [];
  return terrain.patches
    .filter(({ bounds: { minX, minY, maxX, maxY } }) =>
      cliffs.some((cliff) => meets(cliff, [minX, minY, maxX, maxY])),
    )
    .map(({ rings }) => rings);
}

/** The terrain does not give its nodes' heights as they are: they are worked out once more. */
function groundOf(city: CompiledCity, { grid }: Terrain): Ground {
  const { cols, rows, cellM, baseM, originM } = grid!;
  const raw = terrainHeights(grid);
  const all = gradedGround(city, createTerrain(grid, [], raw), raw);
  const at = Uint32Array.from(raw.keys()).filter((i) => all[i] !== raw[i]);
  return {
    ...{ cols, rows, cellM, baseM, originM },
    raw: Int16Array.from(raw, (n) => Math.round(n * 10)),
    graded: { at, heights: Float64Array.from(at, (i) => all[i]!) },
  };
}

/** Two paths meet at an elevator that is mapped as a place if they end within this of each other, metres:
 * the app asks for half a metre round it, and round the outline of one for ends that are as near as that
 * (src/render3d/elevators.ts). */
const LIFT_M = 1;

/** The mapped paths of which one end lies by an end of another level: wherever an elevator stands, they are
 * the only ones it can have a door to. */
function liftsOf({ walk }: CompiledCity): Told['lifts'] {
  const links = walk.links.filter(({ generated }) => !generated);
  const ends = links.flatMap(({ line, layer }) =>
    [line[0]!, line.at(-1)!].map((pos) => ({ pos, layer })),
  );
  if (!ends.length) return [];
  const index = new Flatbush(ends.length);
  for (const { pos } of ends) index.add(pos.x, pos.y, pos.x, pos.y);
  index.finish();
  const isLift = ({ pos: { x, y }, layer }: (typeof ends)[number]) =>
    index
      .search(x - LIFT_M, y - LIFT_M, x + LIFT_M, y + LIFT_M)
      .some((i) => ends[i]!.layer !== layer && distance(ends[i]!.pos, { x, y }) < LIFT_M);
  return links
    .filter((_, i) => isLift(ends[2 * i]!) || isLift(ends[2 * i + 1]!))
    .map(({ line, layer }) => ({ line, layer }));
}

/** What makes a footbridge asks of what lies this near its edges, metres: a floor that it meets, 0.3; what
 * covers it; and a road or track that a pier keeps off, under its own middle (footbridges.ts). A path is
 * drawn 3 m wide at most. */
const BESIDE_M = 10;
/** A flight of stairs that no other path goes on from may land on a road within this, metres (walk.ts
 * `stairEnds`: 2.5). */
const LANDING_M = 3;

/** The boxes of the pieces of some lines, to be asked for those near a thing. */
function piecesOf(lines: readonly Vec2[][]) {
  const boxes = lines.flatMap((line) => line.slice(1).map((b, i) => boxOf([line[i]!, b])));
  const index = new Flatbush(Math.max(1, boxes.length));
  for (const { minX, minY, maxX, maxY } of boxes) index.add(minX, minY, maxX, maxY);
  if (!boxes.length) index.add(Infinity, Infinity, Infinity, Infinity);
  index.finish();
  return (points: readonly Vec2[]) => {
    if (!points.length) return false;
    const { minX, minY, maxX, maxY } = boxOf(points);
    const by = BESIDE_M;
    return index.search(minX - by, minY - by, maxX + by, maxY + by).length > 0;
  };
}

/** A line to the centimetre, which takes a sixth of the bytes, with as many corners. A road's surface is its
 * one side and then its other, and the app tells them apart by their number (src/render/vegetation.ts). */
export const stepped = (points: readonly Vec2[]): Vec2[] =>
  points.map(({ x, y }) => ({ x: toStep(x), y: toStep(y) }));

/** An outline of which nothing goes by the number of its corners, or a line that is gone along: to the
 * centimetre too, and corners that fall together are one. What is too small for that stays as it is. */
export function rounded(points: Vec2[]): Vec2[] {
  const all = stepped(points);
  const kept = all.filter(({ x, y }, i) => !i || x !== all[i - 1]!.x || y !== all[i - 1]!.y);
  return kept.length < Math.min(3, points.length) ? points : kept;
}

/** The paths of which something is made besides their paving (footbridges.ts `model`): those on a bridge,
 * stairs with a handrail, covered ways, and those that dip under a deck or climb to one; with all that they
 * meet, by its place in the city. The paths that go on from what they meet are here too, for how two that
 * meet are joined. */
function pathsRound(city: CompiledCity, source: CityGeometry, heights: Heights) {
  const { nodes, links } = city.walk;
  const mappedOf = ({ id, generated }: (typeof links)[number]) =>
    generated ? undefined : source.walk?.links[id.split('/')[0]!];
  const made = links.filter((link) => {
    const { handrail, covered } = mappedOf(link) ?? {};
    return (
      isFootbridge(city, link) ||
      !!handrail ||
      covered === true ||
      heights.bankDips.has(link.idx) ||
      heights.rampLinks.has(link.idx)
    );
  });
  const isNear = piecesOf(made.map(({ line }) => line));
  const beside = links.filter(({ line }) => line.some((b, i) => i && isNear([line[i - 1]!, b])));
  const kept = new Set(
    beside.flatMap(({ from, to }) => [...nodes[from]!.links, ...nodes[to]!.links]),
  );
  for (const { idx } of made) kept.add(idx);
  const mine = links.filter(({ idx }) => kept.has(idx));
  const ends = [...new Set(mine.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b);
  // The roads whose heights are asked for.
  const landings = mine.flatMap(({ kind, line }) =>
    kind === 'steps' ? [boxOf([line[0]!]), boxOf([line.at(-1)!])] : [],
  );
  const rides = new Set(mine.map(({ road }) => road));
  const isMet = ({ idx, surface }: CRoad) => {
    if (rides.has(idx)) return true;
    if (!surface.length) return false;
    const { minX, minY, maxX, maxY } = boxOf(surface);
    const round = [minX - LANDING_M, minY - LANDING_M, maxX + LANDING_M, maxY + LANDING_M] as const;
    return isNear(surface) || landings.some((landing) => meets(landing, [...round]));
  };

  const nodeAt = new Map(ends.map((idx, i) => [idx, i])),
    linkAt = new Map(mine.map(({ idx }, i) => [idx, i]));
  const walkNodes = ends.map((idx): WalkNode => {
    const { pos, layer, links: all } = nodes[idx]!;
    const groundM = heights.walkNodeGround[idx],
      liftM = heights.walkNodeLift[idx];
    return {
      ...{ pos, layer },
      links: all.flatMap((link) => linkAt.get(link) ?? []),
      ...(groundM !== undefined && { groundM }),
      ...(liftM !== undefined && { liftM }),
    };
  });
  const walkLinks = mine.map((link): WalkLink => {
    const { idx, line, kind, layer, widthM, from, to, generated, road, node, lengthM } = link;
    const { handrail, covered } = mappedOf(link) ?? {};
    const lift = heights.walks[idx],
      span = heights.walkGround[idx];
    return {
      ...{ line, lengthM, kind, layer, widthM, generated: !!generated },
      ...{ from: nodeAt.get(from)!, to: nodeAt.get(to)! },
      ...(road !== undefined && { road }),
      ...(node !== undefined && { node }),
      ...(handrail && { handrail }),
      ...{ covered: covered === true },
      ...{ dips: heights.bankDips.has(idx), climbs: heights.rampLinks.has(idx) },
      ...(lift && { lift }),
      ...(span && { spans: spanOf(span, lengthM) }),
    };
  });
  return { walkNodes, walkLinks, isMet, isBeside: piecesOf(mine.map(({ line }) => line)) };
}

/** The heights that a footbridge's span goes straight between. */
function spanOf(span: (s: number) => number, lengthM: number) {
  const count = Math.max(1, Math.ceil(lengthM / liftStepM));
  return Float64Array.from({ length: count + 1 }, (_, i) => span(i * (lengthM / count)));
}

function profileOf({ reference, stations }: CRoad, heights: Heights['roads'][number]): RoadProfile {
  const { lengthM, fromM, toM, deckM, fromSlope, toSlope, lift, ground } = heights;
  return {
    ...{ along: reference, startM: stations[0]!, lengthM, fromM, toM, deckM },
    ...(fromSlope !== undefined && { fromSlope }),
    ...(toSlope !== undefined && { toSlope }),
    ...(lift && { lift }),
    ...(heights.spans && { spans: { from: ground!(0), to: ground!(lengthM) } }),
  };
}

/** The plots as the ground has them, which is drawn without a house; to the centimetre, and without what the
 * ground alone draws. */
function plotsOf(source: CityGeometry, land: readonly ContextFeature[]): Told['plots'] {
  const sites = [...allotmentLayouts(source)].filter(([site]) => land.includes(site));
  return sites.map(([site, layout]) => {
    const said = JSON.stringify(layout, (name, value: unknown) => {
      if (OF_THE_GROUND.has(name)) return undefined;
      return name === 'x' || name === 'y' ? toStep(value as number) : value;
    });
    return { site: land.indexOf(site), layout: JSON.parse(said) as AllotmentLayout };
  });
}
/** Of a site or a plot. */
const OF_THE_GROUND = new Set(['paths', 'beds', 'crops', 'terraces']);

/** The trees of these classes of street go by the middle of a lane (src/render/vegetation.ts), and by that
 * of the road which has the other way of theirs. */
const planted = new Set(['residential', 'tertiary', 'secondary', 'primary']);

/** `land`: as it is drawn (detail.ts). Whatever an importer gives, its reader takes what is written of it: of
 * the land it has what a summary may have, and `leftOut` hears what else is not of the form (`sound`). */
export function summaryOf(
  { city, land: source, waters, heights, cuttings, trenches, signals, placed }: Streets,
  region: Region,
  leftOut: (what: string) => void = () => undefined,
): Told {
  const { origin, scale } = source.geo!;
  const { terrain } = heights;
  const land = (source.context?.features ?? []).filter(isLand);
  const { walkNodes, walkLinks, isMet, isBeside } = pathsRound(city, source, heights);
  // A path ends where a road begins, and the canopy over a footbridge is a building that goes by both.
  const drawn = (outline: Vec2[], to = rounded) => (isBeside(outline) ? outline : to(outline));
  const streets = Object.values(source.roads ?? {});
  const surfaceAt = (road: number, p: Vec2) =>
    roadSurfaceAt(city.roads[road]!, heights.roads[road]!, p);
  const stripes = city.roads.flatMap((road) =>
    [false, true].flatMap((end) =>
      crossingEnabled(city, road, end, source)
        ? crossingPlacement(city, road, end, source).stripes
        : [],
    ),
  );
  const lots = Object.values(source.parking ?? {}).flatMap((lot) =>
    lot.kind === 'lot' && lot.shape?.kind === 'polygon' ? [lot.shape.ring] : [],
  );
  const { tracks = [], platforms = [], tramStops = [] } = city.rail ?? {};
  const told: Told = {
    geo: { origin, scale },
    ...(source.country && { country: source.country }),
    ...{ region, rail: !!city.rail },
    mappedTracks: Object.keys(source.rail?.tracks ?? {}).length,
    ground: groundOf(city, terrain),
    ...{ land, waters: waters.filter(isLand) },
    nodes: city.nodes.map(({ pos, grade, outline }, i) => ({
      ...{ pos, grade, outline: drawn(outline), heightM: heights.nodes[i]! },
    })),
    roads: city.roads.map((road): SummaryRoad => {
      const { id, idx, roadClass, corridorId, from, to, grade, surface, lanes } = road;
      const goesBy = planted.has(roadClass) || corridorId !== null;
      return {
        ...{ id, class: roadClass, from, to, grade },
        surface: isMet(road) ? surface : drawn(surface, stepped),
        widthM: lanes.reduce((sum, i) => sum + city.lanes[i]!.widthM, 0),
        ...(corridorId !== null && { corridor: corridorId }),
        ...(goesBy && { lane: rounded(city.lanes[lanes[0]!]!.polyline) }),
        ...(isMet(road) && { height: profileOf(road, heights.roads[idx]!) }),
      };
    }),
    streets: streets.map(({ id, from, centerline, lateralOffsetM = 0, lanes = [], provenance }) => {
      const [way] = provenance.osmIds ?? [],
        [node] = source.nodes[from]?.provenance.osmIds ?? [];
      return {
        ...{ id, line: centerline, offsetM: lateralOffsetM },
        widthsM: lanes.map(({ widthM }) => widthM),
        ...(way !== undefined && { way }),
        ...(node !== undefined && { node }),
      };
    }),
    plots: plotsOf(source, land),
    strips: (city.strips ?? []).map(({ polygon }) => rounded(polygon)),
    shut: [...lots, ...stripes].map(rounded),
    entrances: city.connectors.flatMap(({ parking, lane: idx, positionM }) => {
      if (parking !== undefined && city.parking[parking]!.kind === 'roadside') return [];
      const { polyline, cumulative, road } = city.lanes[idx]!;
      return [{ pos: pointAtDistance(polyline, cumulative, positionM), road }];
    }),
    paths: Object.values(source.walk?.links ?? {}).map(({ line, kind }) => ({ line, kind })),
    lifts: liftsOf(city),
    ...{ walkNodes, walkLinks },
    tracks: tracks.map(({ line, layer, kind, service, form, tunnel, bridge, covered }) => ({
      ...{ line, layer, kind, tunnel: !!tunnel, bridge: !!bridge, covered: !!covered },
      ...(service !== undefined && { service }),
      ...(form !== undefined && { form }),
    })),
    platforms: platforms.flatMap(({ layer, shape }): Told['platforms'] => {
      if (shape.kind === 'polygon') return [{ layer, ring: shape.ring }];
      return shape.kind === 'line' ? [{ layer, line: shape.line }] : [];
    }),
    islands: tramStops.flatMap(({ layer, platform }) =>
      platform?.kind === 'generated' ? [{ layer, ring: platform.ring }] : [],
    ),
    ...{ cuttings, trenches, cuts: cutsAt(terrain, land) },
    lamps: (placed?.lamps ?? []).map(({ pos, road, heightM, heading, source }) => ({
      ...{ pos, heightM, heading, source },
      baseM: road === undefined ? terrain.surfaceAt(pos.x, pos.y) : surfaceAt(road, pos),
    })),
    signs: (placed?.signs ?? []).map((sign) => {
      const { pos, heading, rules } = sign;
      return { pos, heading, rules, baseM: signHeight(sign, city, heights) };
    }),
    beacons: placed
      ? zebraBeacons(city, source, markingThemes[cityMarkingTheme(source)]).map(
          ({ pos, road }) => ({ pos, baseM: surfaceAt(road, pos) }),
        )
      : [],
    ...(placed && { theme: placed.theme }),
    supports: signals.supports,
    heads: signals.heads.map(({ x, y, height, heading }) => ({
      pos: { x, y },
      middleM: height + signalMountM,
      turn: signalRotationY(heading),
    })),
    ...(source.airport && { airport: said(source.airport) }),
    ...(city.airside && { airside: said(city.airside) }),
  };
  return sound(told, leftOut);
}

/** What only the import has a use for. */
const NOT_SAID = new Set(['provenance', 'osmId', 'osmIds']);
/** A record as JSON has it: a list of numbers as such, and no index by names (near-local.ts makes that). */
const said = <T extends object>(value: T) =>
  JSON.parse(
    JSON.stringify(value, (name, item: unknown) =>
      NOT_SAID.has(name) || item instanceof Map
        ? undefined
        : ArrayBuffer.isView(item)
          ? [...(item as Float64Array)]
          : item,
    ),
  ) as T;
