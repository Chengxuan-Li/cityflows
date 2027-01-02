/** A tile of the town round the full piece, plain: the app's own ground and buildings, its streets as
 * flat bands and its trees, without a network, markings or kerbs. No DOM, no network: it runs in a worker
 * (plain.worker.ts). In the tile's frame: x east, y up, z south, metres from its middle. */
import { BufferAttribute, Color, Matrix4, type InstancedMesh, type Mesh } from 'three';
import { distance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { createGeoReference, lonLatToLocal } from '../../geo/projection';
import { importContext } from '../../importers/osm/context';
import type { OsmData } from '../../importers/osm/parse';
import {
  firstVisual,
  foliageSeason,
  mixWeights,
  treeKits,
  type VisualSettings,
} from '../../render/lighting';
import { landCoverOf } from '../../render/land-cover';
import { placeTrees, plantAt, type Tree } from '../../render/vegetation';
import { createRandom } from '../../geo/random';
import { treeContext } from '../../render/street';
import { mapPalettes, overWater } from '../../render/style';
import { lookOf } from '../../render3d/building-look';
import { builtDensity } from '../../render3d/built-density';
import { buildContext, type SourceRange } from '../../render3d/context';
import { FLOOD_ATTRIBUTE } from '../../render3d/church-lights';
import { smoothFacadeNormals } from '../../render3d/facade-normals';
import { roofRegion } from '../../render3d/roof-finish';
import { pitchMarkings } from '../../render3d/pitches';
import {
  createTerrain,
  drape,
  terrainHeights,
  triangulate,
  type Terrain,
} from '../../render3d/terrain';
import { buildVegetation } from '../../render3d/vegetation';
import { modelShrub, valueNoise } from '../../render3d/ground-cover';
import { waterBodies, waterLevels } from '../../render3d/water';
import {
  buildWaterPlants,
  waterPlantSpots,
  type WaterPlantSpots,
} from '../../render3d/water-plants';
import type { ContextAreaFeature, ContextFeature } from '../../schema/city';
import type { Rules, TileFeatures, TileId } from '../contract';
import { ruledBuildings } from '../rules/apply';
import { arraysOf, buffersIn, packed, type Arrays } from './arrays';
import { deckMesh, decksOf, type DeckMesh, type Way } from './decks';
import { bareGround, laid, sloped } from './laid';
import { rangeOf, type Grid } from './land';
import { grovesOf, junctionsOf, nowhere, openIn } from './planting';
import {
  joinedArrays,
  middlesOf,
  roofBuffers,
  roofsOf,
  type RoofDetails,
  type Stretches,
} from './roofs';
import { ROUND_M, shoresOf, shoreTerrain, wetIn, type Shores } from './shores';
import { shapeOf, treePlace, type Planting } from './trees';
import type { WaterGrid } from './water-level';

export interface PlainTile {
  tile: TileId;
  /** The areas of land, water and the lines of rails, coloured by corner. */
  ground: Arrays;
  /** The water over it, and on ground with heights its banks, its piers and weirs. */
  water: Shores['water'];
  banks?: Arrays;
  docks?: Arrays;
  /** What the app paves in its two tones: footways with the pavements beside streets, and streets. */
  walks: Float32Array;
  roads: Float32Array;
  /** The mown stripes and the lines of sports pitches. */
  pitches?: Arrays;
  /** The buildings with their roofs. */
  buildings: Arrays;
  /** So many of their corners, the first, are of what is mapped; the rest are the roofs the app guesses,
   * which only some styles have. */
  walls: number;
  stretches: Stretches;
  roofs: RoofDetails;
  /** Trees and the shrubs of the banks, by kit. */
  trees: Planting[];
  /** How built up the ground is, a byte a cell, and where the cells lie (built-density.ts). */
  built?: {
    bytes: Uint8Array;
    width: number;
    height: number;
    rect: [number, number, number, number];
  };
  /** On ground with heights: its grid, its lowest and highest place, the bare ground, and what is paved in
   * place of `walks` and `roads`. All the rest then stands at its height. */
  land?: {
    grid: Grid;
    sideM: number;
    range: [low: number, high: number];
    bare: Arrays;
    walks: Arrays;
    roads: Arrays;
  };
  bytes: number;
}

/** The bare ground goes down so far at a tile's edges, metres: the land far off is of coarser points. */
const DOWN_M = 60;

/** The width of a street's carriageway and of the pavement on each side, metres: the app's defaults for
 * its class; what is not here is a path. */
const streets: Record<string, readonly [carriageway: number, pavement: number]> = {
  motorway: [10.5, 0],
  trunk: [10, 0],
  primary: [8, 2.5],
  secondary: [7, 2.5],
  tertiary: [6.5, 2],
  residential: [6, 2],
  unclassified: [5.5, 1.5],
  living_street: [5.5, 0],
  service: [4, 0],
  busway: [6.5, 0],
};
const paths: Record<string, number> = {
  pedestrian: 5,
  footway: 2,
  cycleway: 2.5,
  path: 1.5,
  steps: 2,
  track: 3,
  bridleway: 1.5,
};
/** On a road of two carriageways each has two lanes or more; a two-way street's own are its class's. */
const widthOf = (tag: OsmData['way'][number]['tag'], kind: string) => {
  const mapped = Number(tag.width);
  const [own] = streets[kind]!;
  if (mapped >= 2 && mapped <= 30) return mapped;
  return tag.oneway && !['motorway', 'trunk'].includes(kind) ? Math.min(own, 6) : own;
};

/** What runs along a line: a street with its pavements, a path, or a track, which only has its bridges
 * drawn here. */
interface BandWay extends Way {
  line: Vec2[];
  kind: string;
  wide: number;
  /** Of a street: on each side. */
  pavement: number | undefined;
  rail: boolean;
}
const RAILS = new Set(['rail', 'light_rail', 'tram', 'narrow_gauge', 'subway', 'funicular']);
const TRACK_M = 4;

/** Flat bands along lines, as loose triangles; the bends and ends are round. */
class Bands {
  private readonly out: number[] = [];
  add(line: readonly Vec2[], width: number) {
    const r = width / 2;
    const { out } = this;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!,
        b = line[i]!;
      const long = distance(a, b);
      if (long < 0.01) continue;
      const nx = (-(b.y - a.y) / long) * r,
        ny = ((b.x - a.x) / long) * r;
      out.push(a.x + nx, 0, a.y + ny, b.x + nx, 0, b.y + ny, b.x - nx, 0, b.y - ny);
      out.push(a.x + nx, 0, a.y + ny, b.x - nx, 0, b.y - ny, a.x - nx, 0, a.y - ny);
    }
    for (const p of width < 3 ? line.slice(1, -1) : line)
      for (let i = 1; i < 7; i++)
        out.push(p.x + r, 0, p.y, ...round(p, r, i + 1), ...round(p, r, i));
  }
  done = () => new Float32Array(this.out);
}
const round = (p: Vec2, r: number, i: number) => [
  p.x + r * Math.cos((i * Math.PI) / 4),
  0,
  p.y + r * Math.sin((i * Math.PI) / 4),
];

/** `look`: what the trees are planted and coloured by. `fine`: with what stands on the roofs. `grid`: how
 * high the ground lies; absent, it is level. `level`: how high the water lies on it, where there is some. */
export function plainTile(
  tile: TileFeatures,
  osm: OsmData,
  rules: Rules,
  look = firstVisual,
  fine = true,
  grid?: Grid,
  level?: WaterGrid,
): PlainTile {
  const { sideM, lon, lat } = tile.frame;
  const terrain = grid && createTerrain(grid);
  const geo = createGeoReference({ lon, lat });
  const positions = new Map(osm.node.map((node) => [node.id, lonLatToLocal(geo, node)]));
  const half = sideM / 2;
  const contextIn = (reach: number) =>
    importContext(osm, positions, {
      min: { x: -reach, y: -reach },
      max: { x: reach, y: reach },
    });
  const land = contextIn(half).filter(({ class: kind }) => kind !== 'building');
  // The water and its banks go on over the edge, so that the next tile has the same.
  const around = grid && level && contextIn(half + ROUND_M);
  /** The ground with the water cut out. */
  const shore = around && shoreTerrain(grid, level, around);
  const buildings = ruledBuildings(
    tile.features.filter(
      (f): f is ContextAreaFeature => f.kind === 'area' && f.class === 'building',
    ),
    rules,
    tile.roofShapeUnmapped,
  );
  const features: ContextFeature[] = [...land, ...buildings];
  const region = roofRegion(tile.country?.toLowerCase(), tile.frame);
  const context = buildContext(
    // The app would lay a bed under the water.
    terrain ? features.filter((f) => f.class !== 'water') : features,
    shore ?? terrain,
    true,
    mapPalettes.light,
    undefined,
    false,
    region,
    false,
    false,
    lookOf(rules),
  );
  const houses = context.detailedBuildings;
  // At sea there is none, and the mesh has no directions.
  if (houses.getAttribute('normal')) smoothFacadeNormals(houses);
  // What lights churches at night.
  houses.deleteAttribute(FLOOD_ATTRIBUTE);
  const middleOf = middlesOf(buildings);
  const walls = arraysOf(houses);
  const { roofs, details } = roofsOf(context.roofs, features, {
    ...{ region, middleOf, fine, terrain },
    south: lat < 0,
  });
  const corners = houses.getAttribute('position')?.count ?? 0;

  const walks = new Bands(),
    roads = new Bands();
  const obstacles: { line: Vec2[]; halfM: number }[] = [];
  const inside = ({ x, y }: Vec2) => Math.abs(x) <= half && Math.abs(y) <= half;
  const ways = osm.way.flatMap((way): BandWay[] => {
    const { tag, nd: nodes } = way;
    const bridge = (tag.bridge ?? 'no') !== 'no';
    const line = nodes.flatMap((id) => positions.get(id) ?? []);
    const rail = RAILS.has(tag.railway ?? '');
    const kind = (tag.highway ?? '').replace(/_link$/, '');
    const wide = streets[kind] ? widthOf(tag, kind) : (paths[kind] ?? (rail ? TRACK_M : 0));
    if (!wide || tag.tunnel === 'yes' || tag.indoor === 'yes' || tag.area === 'yes') return [];
    const pavement = streets[kind]?.[1];
    return [
      {
        ...{ nodes, bridge, line, kind, wide, pavement, rail },
        layer: Number(tag.layer) || 1,
        ...((pavement !== undefined || rail) && { halfM: wide / 2 + (pavement ?? 0) }),
        track: rail,
      },
    ];
  });
  const decks = shore
    ? decksOf(
        ways,
        {
          at: (node) => positions.get(node),
          ground: (p) => shore.surfaceAt(p.x, p.y),
          isWater: wetIn(shore),
        },
        half,
      )
    : [];
  const decked = new Set(decks.map(({ way }) => way));
  const deckWalks: DeckMesh[] = [],
    deckRoads: DeckMesh[] = [];
  for (const { way, line } of decks) {
    const { wide, pavement, rail } = way;
    if (pavement === undefined && !rail) deckWalks.push(deckMesh(line, wide));
    else deckRoads.push(deckMesh(line, wide));
    if (pavement) deckWalks.push(deckMesh(line, wide + 2 * pavement));
  }
  for (const way of ways) {
    const { line, wide, pavement, rail } = way;
    // The rails are the ground's own.
    if (rail) continue;
    // A street over an edge is drawn on both sides of it, each up to one corner past the edge.
    let part: Vec2[] = [];
    const end = () => {
      if (part.length > 1) {
        if (!decked.has(way)) {
          if (pavement === undefined) walks.add(part, wide);
          else {
            if (pavement) walks.add(part, wide + 2 * pavement);
            roads.add(part, wide);
          }
        }
        obstacles.push({ line: part, halfM: wide / 2 + (pavement ?? 0) });
      }
      part = [];
    };
    line.forEach((p, i) => {
      const from = inside(p) ? p : [line[i - 1], line[i + 1]].find((q) => q && inside(q));
      if (from) part.push(terrain ? noFurther(from, p, half + 3 * grid.cellM) : p);
      else end();
    });
    end();
  }

  const { few, woods } = planted(features);
  const { trees } = placeTrees(
    nowhere,
    treeContext({ nodes: {}, places: {}, context: { features: few } }),
  );
  const density = builtDensity(buildings, 8);
  const { width = 0, height = 0, data } = density?.texture.image ?? {};
  const clear = clearOf(obstacles, half);
  const open = openIn(features);
  const free = (p: Vec2, radius: number) => clear(p, radius) && open(p, radius);
  const stand = [
    ...trees.filter(({ pos, crownM }) => clear(pos, crownM / 4)),
    // A wood goes on over its ponds on the map; its trees do not.
    ...woodTrees(woods, tile.tile).filter(({ pos, crownM }) => free(pos, crownM / 4)),
  ];
  const junctions = junctionsOf(osm.way, positions, ({ tag }) => {
    const kind = (tag.highway ?? '').replace(/_link$/, '');
    return !!streets[kind] && kind !== 'service';
  });
  const groves = grovesOf(features, { geo, half }, { clear: free, junctions }, density?.at, stand);
  const ground = packed(arraysOf(context.ground));
  const raised = terrain && {
    ...{ grid, sideM },
    range: rangeOf(terrainHeights(grid).map((h) => grid.baseM + h)),
    bare: bareGround(terrain, sideM, DOWN_M, shore),
    walks: laid(walks.done(), terrain, deckWalks),
    roads: laid(roads.done(), terrain, deckRoads),
  };
  const wet =
    shore && around
      ? shoresOf(shore, [...around, ...buildings], ways, half)
      : { water: waterOf(terrain ? [] : features) };
  const made = {
    tile: tile.tile,
    ground: terrain ? sloped(ground, terrain) : ground,
    ...wet,
    walks: raised ? new Float32Array() : walks.done(),
    roads: raised ? new Float32Array() : roads.done(),
    ...pitchesOf(features, half, terrain),
    buildings: packed(roofs ? joinedArrays(walls, roofs.arrays) : walls),
    walls: corners,
    ...(density && { built: { bytes: data as Uint8Array, width, height, rect: density.rect } }),
    stretches: stretchesOf(
      [
        ...context.sources.detailed,
        ...(roofs?.ranges ?? []).map((range) => ({ ...range, start: range.start + corners })),
      ],
      middleOf,
    ),
    roofs: {
      ...details,
      blocks: details.blocks.map((block) => ({ ...block, arrays: packed(block.arrays) })),
    },
    trees: crownsOf(
      stand,
      groves,
      // As the app plants the banks. A cut at the tile's edge is no bank.
      waterPlantSpots(
        waterLevels(features),
        { x: 0, y: 0 },
        sideM,
        (p, radius) => inside(p) && clear(p, radius),
        () => 0,
        features.flatMap((f) =>
          f.kind === 'area' && (f.class === 'water' || overWater(f))
            ? [{ class: f.class, ...(f.sub && { sub: f.sub }), rings: f.rings }]
            : [],
        ),
        density?.at,
      ),
      { lon, lat },
      look,
    ),
    ...(raised && { land: raised }),
  };
  if (terrain)
    for (const { matrices } of made.trees)
      for (let i = 0; i < matrices.length; i += 16)
        matrices[i + 13]! += terrain.surfaceAt(matrices[i + 12]!, matrices[i + 14]!);
  return { ...made, bytes: buffersOf(made).reduce((sum, { byteLength }) => sum + byteLength, 0) };
}

/** A place on the way from one to the next, no further out than `reach`. */
function noFurther(from: Vec2, to: Vec2, reach: number): Vec2 {
  const share = (a: number, b: number) =>
    Math.abs(b) > reach ? (Math.sign(b) * reach - a) / (b - a) : 1;
  const t = Math.min(share(from.x, to.x), share(from.y, to.y));
  return t === 1 ? to : { x: from.x + t * (to.x - from.x), y: from.y + t * (to.y - from.y) };
}

/** As the app paints them. One that the tile's edge cuts would have its lines in the wrong places. */
function pitchesOf(
  features: ContextFeature[],
  half: number,
  terrain?: Terrain,
): Pick<PlainTile, 'pitches'> {
  const whole = features.filter(
    (f) =>
      f.kind === 'area' &&
      f.rings[0]?.every(({ x, y }) => Math.abs(x) < half - 1 && Math.abs(y) < half - 1),
  );
  const { group } = pitchMarkings(whole, () => 0, { x: 0, y: 0 }, Infinity);
  const [stripes, lines] = (group.children as Mesh[]).map(({ geometry }) => geometry);
  if (!stripes || !lines) return {};
  const white = new Float32Array(lines.getAttribute('position').array.length).fill(1);
  lines.setAttribute('color', new BufferAttribute(white, 3));
  if (!terrain) return { pitches: packed(joinedArrays(arraysOf(stripes), arraysOf(lines))) };
  // A stripe is longer than the ground is even: laid on it, a little over the grass as the app has them.
  const [below, above] = [drape(stripes, terrain, 0.07), drape(lines, terrain, 0.1)];
  return { pitches: sloped(packed(joinedArrays(arraysOf(below), arraysOf(above))), terrain) };
}

/** The water, piers and beaches cut out, and the wind's way over it as the app takes it. */
function waterOf(features: readonly ContextFeature[]): PlainTile['water'] {
  const corners: number[] = [],
    fetch: number[] = [];
  for (const { outer, holes, widthM } of waterBodies(features)) {
    const body: number[] = [];
    for (const [a, b, c] of triangulate([outer, ...holes])) {
      const up = (b!.x - a!.x) * (c!.y - a!.y) < (b!.y - a!.y) * (c!.x - a!.x);
      for (const p of up ? [a!, b!, c!] : [a!, c!, b!]) body.push(p.x, 0, p.y);
    }
    for (const at of body) corners.push(at);
    while (fetch.length < corners.length / 3) fetch.push(2 * widthM);
  }
  return { corners: new Float32Array(corners), fetch: new Float32Array(fetch) };
}

/** The areas the app plants by its own code, and the woods, for whose many trees that takes seconds.
 * Vines and hops are left to the ground's rows. */
function planted(features: readonly ContextFeature[]) {
  const few: ContextFeature[] = [],
    woods: ContextAreaFeature[] = [];
  for (const feature of features) {
    const type = feature.kind === 'area' ? landCoverOf(feature)?.type : undefined;
    if (type?.cover?.kind === 'rows') continue;
    if (type?.edge && feature.kind === 'area') woods.push(feature);
    else few.push(feature);
  }
  return { few, woods };
}

/** The share of conifers the app plants in a wood of this kind. */
function needleOf(wood: ContextAreaFeature) {
  const cover = landCoverOf(wood)?.type.cover;
  return cover?.kind === 'scatter' ? cover.plant.needle : 0;
}

/** Trees of the woods of a tile, at most. */
const WOOD_TREES = 14_000;
/** Between two of them, metres: the crowns meet, though there are fewer than the app plants. */
const WOOD_STEP_M = 8;
function woodTrees(woods: readonly ContextAreaFeature[], { x, y }: TileId): Tree[] {
  const areas = woods.map((wood) => ({
    rings: wood.rings,
    needle: needleOf(wood),
    minX: Math.min(...wood.rings[0]!.map((p) => p.x)),
    maxX: Math.max(...wood.rings[0]!.map((p) => p.x)),
    minY: Math.min(...wood.rings[0]!.map((p) => p.y)),
    maxY: Math.max(...wood.rings[0]!.map((p) => p.y)),
  }));
  const m2 = areas.reduce(
    (sum, { rings }) => sum + Math.abs(rings.reduce((a, r) => a + areaM2(r), 0)),
    0,
  );
  const step = Math.max(WOOD_STEP_M, Math.sqrt(m2 / WOOD_TREES));
  const trees: Tree[] = [];
  const random = createRandom((x * 73856093) ^ (y * 19349663));
  for (const { rings, needle, minX, maxX, minY, maxY } of areas)
    for (let v = Math.ceil(minY / step) * step; v < maxY; v += step) {
      // Where the row crosses the outline and its holes: between two crossings it is inside.
      const cuts = rings
        .flatMap((ring) =>
          ring.flatMap((a, i) => {
            const b = ring[(i + 1) % ring.length]!;
            return a.y > v === b.y > v ? [] : [a.x + ((v - a.y) / (b.y - a.y)) * (b.x - a.x)];
          }),
        )
        .sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i += 2)
        for (let u = Math.ceil(cuts[i]! / step) * step; u < Math.min(cuts[i + 1]!, maxX); u += step)
          if (u > minX)
            trees.push(
              plantAt(
                {
                  x: u + random.uniform(-0.35, 0.35) * step,
                  y: v + random.uniform(-0.35, 0.35) * step,
                },
                {
                  needle,
                  heightM: [9, 15],
                  crownM: [step * 0.95, step * 1.3],
                  source: 'wood',
                },
                random,
              ),
            );
    }
  return trees;
}
const areaM2 = (ring: readonly Vec2[]) =>
  ring.reduce((sum, a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return sum + (a.x * b.y - b.x * a.y) / 2;
  }, 0);

/** The trees and then the groves and the plants of the banks, in the kits and colours of the place and the
 * season. */
function crownsOf(
  trees: readonly Tree[],
  groves: readonly Tree[],
  banks: WaterPlantSpots,
  at: { lon: number; lat: number },
  look: VisualSettings,
): PlainTile['trees'] {
  const season = foliageSeason(look, at);
  const kitsOf = (some: readonly Tree[]) =>
    buildVegetation(some, undefined, {
      weights: mixWeights(look, at),
      season,
      colour: look.foliageColour,
      variation: look.colourVariation,
      castShadow: false,
      seasonal: look.seasonalTrees,
      placeOf: treePlace(createGeoReference(at)),
    }).group.children.flatMap((part) => part.children[0]!.children as InstancedMesh[]);
  const [own, added] = [kitsOf(trees), kitsOf(groves)];
  // The reeds and the lilies are too small to be seen from where the plain town is.
  const willows = buildWaterPlants({ ...banks, pads: [], reeds: [], shrubs: [] }, season).group
    .children as InstancedMesh[];
  const { shrubs } = banks;
  const matrix = new Matrix4();
  const shrubColours = shrubs.flatMap(({ pos }) =>
    new Color(
      modelShrub(season, valueNoise(pos.x * 0.37 + 1.7, pos.y * 0.41 - 3.3)).colour,
    ).toArray(),
  );
  const shrubMatrices = shrubs.flatMap(({ pos, r }) =>
    matrix
      .makeScale(r * 0.75, r * 1.6, r * 0.75)
      .setPosition(pos.x, 0, pos.y)
      .toArray(),
  );
  const joined = (parts: (ArrayLike<number> | undefined)[]) => {
    const out = new Float32Array(parts.reduce((sum, part) => sum + (part?.length ?? 0), 0));
    let at = 0;
    for (const part of parts) {
      if (part) out.set(part, at);
      at += part?.length ?? 0;
    }
    return out;
  };
  return treeKits.flatMap(({ kit }) => {
    const ofKit = ({ name }: InstancedMesh) => name === `tree-${kit}`;
    const first = own.filter(ofKit);
    const mine = [...first, ...added.filter(ofKit)];
    // What stands on the banks is round.
    const round = kit === 'round';
    if (round) mine.push(...willows);
    const matrices = joined([
      ...mine.map((mesh) => mesh.instanceMatrix.array),
      ...(round ? [shrubMatrices] : []),
    ]);
    if (!matrices.length) return [];
    const colours = joined([
      ...mine.map((mesh) => mesh.instanceColor?.array),
      ...(round ? [shrubColours] : []),
    ]);
    return {
      ...shapeOf(kit, season === 'winter', look.seasonalTrees),
      own: first.reduce((sum, { count }) => sum + count, 0),
      ...{ matrices, colours },
    };
  });
}

/** The arrays of a tile, to transfer. */
export const buffersOf = (tile: Omit<PlainTile, 'bytes'>) => [
  ...buffersIn(tile.ground),
  ...buffersIn(tile.buildings),
  ...[tile.pitches, tile.banks, tile.docks].flatMap((mesh) => buffersIn(mesh ?? {})),
  ...roofBuffers(tile.roofs),
  ...[
    tile.water.corners,
    tile.water.fetch,
    ...[tile.water.flow, tile.water.index].flatMap((list) => list ?? []),
    tile.walks,
    tile.roads,
    tile.stretches,
    ...tile.trees.flatMap(({ matrices, colours }) => [matrices, colours]),
  ].map(({ buffer }) => buffer as ArrayBuffer),
  ...(tile.built ? [tile.built.bytes.buffer as ArrayBuffer] : []),
  ...(tile.land
    ? [...buffersIn(tile.land.bare), ...buffersIn(tile.land.walks), ...buffersIn(tile.land.roads)]
    : []),
];

/** Whether a plant stands clear of the streets. */
function clearOf(obstacles: readonly { line: Vec2[]; halfM: number }[], half: number) {
  const CELL = 32;
  const cells = new Map<number, [Vec2, Vec2, number][]>();
  const cell = (n: number) => Math.floor((n + half) / CELL) + 4;
  for (const { line, halfM } of obstacles)
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!,
        b = line[i]!;
      const r = halfM + 3;
      for (let y = cell(Math.min(a.y, b.y) - r); y <= cell(Math.max(a.y, b.y) + r); y++)
        for (let x = cell(Math.min(a.x, b.x) - r); x <= cell(Math.max(a.x, b.x) + r); x++) {
          const key = y * 4096 + x;
          const here = cells.get(key);
          if (here) here.push([a, b, halfM]);
          else cells.set(key, [[a, b, halfM]]);
        }
    }
  return (p: Vec2, radius: number) =>
    !cells.get(cell(p.y) * 4096 + cell(p.x))?.some(([a, b, halfM]) => {
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const t = Math.max(
        0,
        Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
      );
      return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) < halfM + Math.min(3, radius);
    });
}

const stretchesOf = (ranges: readonly SourceRange[], middleOf: ReturnType<typeof middlesOf>) =>
  new Float64Array(ranges.flatMap(({ ref, start, count }) => [start, count, ...middleOf(ref)]));
