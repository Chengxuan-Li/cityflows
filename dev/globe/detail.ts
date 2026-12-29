// Prototype (not for main): the near detail of one tile, built in a worker by the app's own
// importer and generators. The tile's facts become OSM-shaped data (osm.ts), the importer makes a
// city of them, and the generators that draw a bundled city draw this one: streets, the graded
// ground, water, trees, roofs, rails, an airfield and street furniture. Every stage is timed, and
// what it draws is handed over by layer (pack.ts), each as soon as it is made. Called as
// `Scene3D.buildCity` calls them (src/render3d/scene.ts), without what follows the camera or the
// clock.
//
// A tile is imported with a margin round it (seams.ts) and draws what lies on its own ground, cut at its
// edge. It can also be built in quarters, the nearest first (quarters.ts).
import {
  BoxGeometry,
  BufferGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Mesh,
  MeshLambertMaterial,
  Object3D,
  Vector3,
  type Material,
} from 'three';
import { lonLatToLocal } from '../../src/geo/projection';
import type { Vec2 } from '../../src/geo/vec2';
import { importOsmData } from '../../src/importers/osm';
import { importContext } from '../../src/importers/osm/context';
import { compileDroppingParking } from '../../src/importers/osm/parking';
import { project } from '../../src/importers/osm/project';
import type { CompiledCity } from '../../src/network';
import { compile } from '../../src/network/compile';
import { withAllotmentAreas, allotmentLayouts } from '../../src/render/allotments';
import { withRoundaboutIslands } from '../../src/render/islands';
import { firstVisual, foliageSeason, mixWeights } from '../../src/render/lighting';
import { paintedCity } from '../../src/render/road-paint';
import { placeStreetParts, treeContext } from '../../src/render/street';
import { withoutStructureOutlines } from '../../src/render/structures';
import { mapPalettes, markingThemes, style } from '../../src/render/style';
import { treeCap, vegetationClearance } from '../../src/render/vegetation';
import { AirfieldLights3D } from '../../src/render3d/airfield-lights';
import { buildAllotments } from '../../src/render3d/allotments';
import { Apron3D } from '../../src/render3d/apron';
import { balconies, balconyRadiusM } from '../../src/render3d/balconies';
import { builtDensity } from '../../src/render3d/built-density';
import { buildCatenary } from '../../src/render3d/catenary';
import {
  blendBands,
  buildingMaterial,
  buildTerrainGround,
  groundMaterial,
} from '../../src/render3d/context';
import { crownTwins, treeSeedOwn } from '../../src/render3d/crowns';
import { smoothFacadeNormals } from '../../src/render3d/facade-normals';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { buildingBase } from '../../src/render3d/footing';
import {
  garageDoorRadiusM,
  garageDoors,
  withUnlabelledGarages,
} from '../../src/render3d/garage-doors';
import { buildGeometryParts, buildMapContext } from '../../src/render3d/geometry';
import { greeneryParts } from '../../src/render3d/greenery';
import { groundTier, setGroundTier } from '../../src/render3d/ground-depth';
import { groveDensity, modelShrub } from '../../src/render3d/ground-cover';
import { groveTrees } from '../../src/render3d/groves';
import { guessedRoofs } from '../../src/render3d/guessed-roofs';
import { buildLandforms } from '../../src/render3d/landforms';
import { asMapped, copiedFrom } from '../../src/render3d/mapped-source';
import { buildBeacons, thinPaint } from '../../src/render3d/markings';
import { pitchMarkings } from '../../src/render3d/pitches';
import { buildPower } from '../../src/render3d/power';
import { buildRail } from '../../src/render3d/rail';
import { roofRegion } from '../../src/render3d/roof-finish';
import { rooftopProps } from '../../src/render3d/rooftops';
import { signalMountM, signalRotationY } from '../../src/render3d/signals';
import { slopeTrees } from '../../src/render3d/slopes';
import { lotGeometry } from '../../src/render3d/stalls';
import { buildCurbs, buildStreet } from '../../src/render3d/street';
import { stripGeometry } from '../../src/render3d/strips';
import { buildStructures } from '../../src/render3d/structures';
import { clipGround, groundMesh, openGround } from '../../src/render3d/terrain';
import { trackRise } from '../../src/render3d/track-rise';
import { buildTunnels } from '../../src/render3d/tunnels';
import { buildVegetation, surfaceTexture, type TreeLook } from '../../src/render3d/vegetation';
import { buildWalkParts } from '../../src/render3d/walk';
import { buildWater } from '../../src/render3d/water';
import { worksBuildings } from '../../src/render3d/water-barriers';
import { buildWaterPlants, waterPlantSpots } from '../../src/render3d/water-plants';
import { cityMarkingTheme } from '../../src/schema/marking-theme';
import type { City, ContextAreaFeature, ContextFeature } from '../../src/schema/city';
import { drivingSideAt } from './driving-side';
import type { HeightAt } from './ground';
import type { LaneStreet } from './lanes';
import { eachOnce, tileOsm, type OsmCounts, type TileFacts } from './osm';
import { EXTENT, lonLatToUnit, toLocal, unitToLonLat, type TileFrame } from './overture';
import { Packer, type LayerSize, type PackedLayer } from './pack';
import { treesToEdge } from './past-edge';
import { cutObject, definite, middleOf, quarterAt } from './quarters';
import {
  boundsRound,
  boxOf,
  boxOfUnit,
  factsOfUnit,
  holds,
  meets,
  settled,
  type Box,
} from './seams';
import { lanesAt, type Sheets } from './sheets';
import { withSkirt } from './skirt';

// The scene's origin moves (scene-frame.ts): a tree's leaf colour comes from its place in its tile.
treeSeedOwn.value = 1;

/** The layers of a tile's detail, in the order they are made, sent, listed and switched. */
export const detailLayers = [
  'streets',
  'ground',
  'buildings',
  'water',
  'trees',
  'bridges',
  'rail',
  'greenery',
  'airport',
  'decor',
] as const;
export type DetailLayer = (typeof detailLayers)[number];

export interface DetailOptions {
  layers: readonly DetailLayer[];
  /** Cells of the terrain grid along the tile's side (the app's grid is 10 m). */
  cells: number;
  /** Satellite land cover where OSM maps nothing. */
  landCover: boolean;
  /** The model city's lobed crowns (about 900 triangles a tree), or the plain kits' (about 60). */
  crowns: 'model' | 'kit';
  /** Builds the tile in quarters (`quarterAt`), one after the other in this order; without it, the
   * tile at once. */
  quarters?: readonly number[];
  /** The rules, as they hold at the near detail (`sheetsAt`), for the lanes of the streets: `buildings`
   * are drawn by them already. Without them the world's. */
  sheets?: Sheets;
}

export interface DetailStats {
  ok: boolean;
  /** Why there is no detail, or what a layer failed with. */
  errors: string[];
  /** How many of `errors` say what was left out because the importer stops on these facts: it does so
   * each time, and the near detail is as whole as it can be if all of them do. Counted where they are
   * made, since two errors can read alike and only one of them last. */
  lasting?: number;
  /** Milliseconds a stage, named `layer: what`. Of quarters, the sum. No stage counts what another
   * one within it does, and what is in none is `core: the rest`, so together they are all the work. */
  stages: Record<string, number>;
  sizes: Record<string, LayerSize>;
  totalMs: number;
  osm?: OsmCounts;
  counts: Record<string, number>;
  /** The streets it was built with that a rule gave their lanes, those past the tile's edge too. */
  lanes: LaneStreet[];
}

export interface Density {
  data: Uint8Array;
  width: number;
  height: number;
  /** As `BuiltDensity.rect`, in the part's own frame. */
  rect: [number, number, number, number];
}

/** Where a part's own frame lies in the tile's: the importer centres its own, at the scale of its
 * centre's latitude. */
export interface PartPlace extends Vec2 {
  scale: number;
}

/** A layer of the near detail, made and ready to be sent. It may hold nothing. */
export interface DetailPart {
  name: DetailLayer;
  /** The block it is of, and how many there are: the tile (0 of 1), or a quarter of it (`quarterAt`). */
  block: number;
  blocks: number;
  /** The second part of its layer, which comes besides the first: of the streets, all but the
   * carriageway, its paint and the crossings. */
  rest?: true;
  layer: PackedLayer;
  transfer: Transferable[];
  place: PartPlace;
  /** Bytes it holds on the GPU. */
  bytes: number;
  /** With a block's buildings: it is a picture of where the tile's own stand. */
  density?: Density;
}

// --- The build ----------------------------------------------------------------------------------

/** Cells of the terrain grid past what it is made for. */
const GRID_MARGIN = 3;

/** The app's terrain grid over a box of the tile (its cells: west, north, east, south) and a margin,
 * its nodes on a lattice every tile shares (so two tiles agree along their edge), in the frame at
 * `place`. */
function detailTerrain(
  frame: TileFrame,
  heightAt: HeightAt,
  cells: number,
  place: PartPlace,
  [west, north, east, south]: Box,
): NonNullable<City['terrain']> {
  const margin = GRID_MARGIN;
  const cellU = EXTENT / cells,
    cellM = frame.sideM / cells,
    cols = east - west + 2 * margin + 1,
    rows = south - north + 2 * margin + 1;
  const u0 = frame.cx - EXTENT / 2 + (west - margin) * cellU,
    v0 = frame.cy - EXTENT / 2 + (north - margin) * cellU;
  const metres = new Float32Array(cols * rows);
  let low = Infinity;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const h = heightAt(u0 + c * cellU, v0 + r * cellU);
      metres[r * cols + c] = h;
      if (h < low) low = h;
    }
  const baseM = Math.floor(low);
  const bytes = new Uint8Array(metres.length * 2);
  for (let i = 0; i < metres.length; i++) {
    const v = Math.max(0, Math.min(32767, Math.round((metres[i]! - baseM) * 10)));
    bytes[i * 2] = v & 0xff;
    bytes[i * 2 + 1] = v >> 8;
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {
    source: 'Mapterhorn (prototype)',
    originM: {
      x: (-frame.sideM / 2 + (west - margin) * cellM - place.x) / place.scale,
      y: (-frame.sideM / 2 + (north - margin) * cellM - place.y) / place.scale,
    },
    cellM: cellM / place.scale,
    cols,
    rows,
    baseM,
    heights: btoa(binary),
  };
}

/** The next line of a terrain grid past `at`, to one side of it. `groundMesh` keeps to the grid's own
 * triangles only if its bounds are lines of the grid to the last digit, reckoned back from the place;
 * any other bound makes it drape each cell anew, many times slower and heavier. */
function gridLine(at: number, origin: number, cellM: number, count: number, side: 1 | -1) {
  let n = (side < 0 ? Math.floor : Math.ceil)((at - origin) / cellM) + side;
  while (n > 0 && n < count - 1 && !Number.isInteger((origin + n * cellM - origin) / cellM))
    n += side;
  return origin + Math.min(count - 1, Math.max(0, n)) * cellM;
}

/** What is drawn of a kerb lies within this of its line, metres. */
const KERB_M = 10;
const PIER_COLOUR = 0x95a29c;
const KERB_COLOUR = 0xc9c9bb;

/** Takes out the places the importer makes up for the simulation's demand (`addBuildings`), of land use
 * and of building outlines alike, each for a street block or a group of buildings, and the garages it
 * makes up for them. A mapped car park that one of them owns stays, as nobody's. */
export function dropDemandPlaces(city: City) {
  const gone = new Set<string>();
  for (const { id, provenance } of Object.values(city.places))
    if (provenance.inferred?.includes('blockAggregation')) {
      delete city.places[id];
      gone.add(id);
    }
  for (const facility of Object.values(city.parking ?? {})) {
    if (facility.placeId === null || !gone.has(facility.placeId)) continue;
    if (facility.provenance.inferred?.includes('implicitGarage')) delete city.parking![facility.id];
    else facility.placeId = null;
  }
}

type Imported = ReturnType<typeof importOsmData> & {
  /** It ran out of room, and did not stop on something in the facts. */
  full?: boolean;
};
const problemOf = (result: Imported) =>
  result.ok ? undefined : result.diagnostics.findLast((d) => d.severity === 'error');
const brief = (result: Imported) => {
  const problem = problemOf(result);
  return `${problem?.code}: ${problem?.message.split('\n').slice(0, 2).join(' ').slice(0, 260)}`;
};
/** Whether an error is of a memory or a stack that is full. Firefox has a kind of its own for some. */
const isFull = (error: unknown) =>
  error instanceof RangeError || (error as Error | undefined)?.name === 'InternalError';

// --- Facts to a city ----------------------------------------------------------------------------

/** What there is to say of an import, also of one that came to nothing. */
interface Notes {
  /** The streets that a rule gave their lanes. */
  streets: LaneStreet[];
  osm: OsmCounts;
  /** What was left out, as `DetailStats` has it. */
  errors: string[];
  lasting: number;
  counts: Record<string, number>;
}

/** What the stages after `core: network compile` take of a block's import and compile. The facts, and the
 * lanes that the sheets give the streets, make it, with where the buildings stand: not how those are
 * drawn, nor the heights, which each build puts in (`furnish`). So it can be kept for the next build of
 * the block (kept.ts), if it fits (`coreFits`); nothing that a build does changes it. */
export interface Core extends Notes {
  /** The ground that was read. */
  read: Box;
  /** The imported city, without the buildings and the heights. */
  city: City;
  compiled: CompiledCity;
  /** The water round the block. */
  waters: ContextFeature[];
  /** What was read of the buildings (`outlinesOf`). */
  outlines: Float64Array;
}

/** The cores of a tile, by block: those that a build is to take, and what it does with those it makes. */
export interface Cores {
  kept?: ReadonlyMap<number, Core>;
  keep?(block: number, core: Core): void;
}

/** The buildings on the ground that a block reads. */
const housesOn = (
  frame: TileFrame,
  read: Box,
  ...lists: readonly (readonly ContextAreaFeature[])[]
) => {
  const from = toLocal(frame, [read[0], read[1]]),
    to = toLocal(frame, [read[2], read[3]]);
  return lists.flat().filter((feature) => {
    const box = boxOf(feature.rings[0]!);
    return box.maxX >= from.x && box.minX <= to.x && box.maxY >= from.y && box.minY <= to.y;
  });
};

/** The buildings' outer lines in one row of numbers, each after how many corners it has. */
const outlinesOf = (houses: readonly ContextAreaFeature[]) =>
  new Float64Array(
    houses.flatMap(({ rings }) => [rings[0]!.length, ...rings[0]!.flatMap(({ x, y }) => [x, y])]),
  );

/** Whether the sheets give every street the lanes that it was imported with. */
export const lanesFit = ({ streets }: Pick<Core, 'streets'>, sheets: Sheets) =>
  streets.every((street) => lanesAt(sheets, street).lanes === street.lanes);

/** Whether an import would give the same core for these sheets and buildings. That the tile, its facts,
 * `landCover` and the block are the same is the caller's to see to. */
export function coreFits(
  frame: TileFrame,
  core: Core,
  sheets: Sheets,
  buildings: readonly ContextAreaFeature[],
  beside: readonly ContextAreaFeature[],
) {
  const { outlines, read } = core;
  const now = outlinesOf(housesOn(frame, read, buildings, beside));
  return (
    now.length === outlines.length &&
    now.every((n, i) => n === outlines[i]) &&
    lanesFit(core, sheets)
  );
}

/** The compiled city as an object of its own for each build. The app keeps by the object what it has
 * worked out of it: that is several times its size, and some of it is of the buildings too (`apronLayout`). */
const viewOf = (compiled: CompiledCity): CompiledCity => {
  const { walk, rail, airside } = compiled;
  return {
    ...compiled,
    walk: { ...walk },
    ...(rail && { rail: { ...rail } }),
    ...(airside && { airside: { ...airside } }),
  };
};

/** Where a city's own frame lies in the tile's. */
const placeOf = (frame: TileFrame, { origin, scale }: NonNullable<City['geo']>): PartPlace => ({
  ...toLocal(frame, lonLatToUnit(origin.lon, origin.lat)),
  scale: frame.scale / scale,
});
const intoOwn =
  ({ x, y, scale }: PartPlace) =>
  (p: Vec2) => ({ x: (p.x - x) / scale, y: (p.y - y) / scale });

const isBuilding = (feature: ContextFeature) =>
  feature.kind === 'area' && feature.class === 'building';

const cornersOf = ([west, north, east, south]: Box): [number, number][] => {
  const nw = unitToLonLat(west, north),
    se = unitToLonLat(east, south);
  return [
    [nw.lon, nw.lat],
    [se.lon, nw.lat],
    [se.lon, se.lat],
    [nw.lon, se.lat],
  ];
};

/** Imports and compiles a block. The notes alone if there is no detail for it. */
function* coreOf(
  frame: TileFrame,
  facts: TileFacts,
  buildings: readonly ContextAreaFeature[],
  beside: readonly ContextAreaFeature[],
  options: DetailOptions,
  quarter: number | undefined,
  stage: <T>(name: string, work: () => T) => T,
): Generator<undefined, Core | Notes> {
  const { facts: near, read } = stage('core: facts with a margin', () =>
    factsOfUnit(frame, facts, quarter),
  );
  const osm = stage('core: facts as OSM data', () =>
    tileOsm(frame, near, { landCover: options.landCover, box: read, sheets: options.sheets }),
  );
  yield;
  // One side for the whole tile, by its middle.
  const drivingSide = drivingSideAt(frame.origin.lon, frame.origin.lat);
  // The block as a box, not a ring: a ring's import removes the minor streets it cuts back to
  // their junctions (TASK-198), which would leave a gap along every tile's edge.
  const importOptions = {
    importerVersion: 'globe-prototype',
    bbox: boundsRound(frame, read),
    terrain: false,
    drivingSide,
    // Only the simulation needs these: bus lines are not drawn, and the city is compiled below.
    busStops: false,
    finalCompile: false,
  };
  const tryImport = (data: typeof osm.data): Imported => {
    try {
      return importOsmData(data, importOptions);
    } catch (error) {
      return {
        ok: false,
        full: isFull(error),
        diagnostics: [
          {
            severity: 'error',
            code: 'import_failed',
            message: String((error as Error)?.stack ?? error),
            refs: [],
          },
        ],
      };
    }
  };
  const houses = housesOn(frame, read, buildings, beside);
  /** An imported city as it is kept: without buildings, which are the caller's. */
  const bare = (city: City): City => {
    city.geo!.source.attribution =
      '© OpenStreetMap contributors, Overture Maps Foundation (https://docs.overturemaps.org/attribution)';
    const features = (city.context?.features ?? []).filter((feature) => !isBuilding(feature));
    return { ...city, context: { ...city.context, features } };
  };
  /** What the compiler gets: of the buildings the outlines alone (`Core.outlines`), and no heights, so
   * that nothing it makes can depend on more than what is compared. */
  const toCompile = (city: City): City => {
    const toOwn = intoOwn(placeOf(frame, city.geo!));
    const outlines = houses.map(({ rings }): ContextAreaFeature => ({
      kind: 'area',
      class: 'building',
      rings: [rings[0]!.map(toOwn)],
    }));
    return {
      ...city,
      context: { ...city.context, features: [...city.context!.features, ...outlines] },
    };
  };
  /** Imported and compiled: or why not. */
  function* cityOf(
    data: typeof osm.data,
  ): Generator<undefined, Imported & { compiled?: CompiledCity }> {
    const imported = stage('core: import', () => tryImport(data));
    yield;
    if (!imported.ok) return imported;
    // They are drawn over street blocks that depend on where the block's edge falls: not alike beside it.
    dropDemandPlaces(imported.city);
    const city = bare(imported.city),
      told = toCompile(city);
    let compiled = stage('core: network compile', () => compile(told));
    if (!compiled.ok) {
      // A car park the compiler rejects is dropped, as the importer's own last compile does: of what the
      // two cities share.
      stage('core: network compile', () => compileDroppingParking(told, []));
      compiled = stage('core: network compile', () => compile(told));
    }
    if (compiled.ok) return { ...imported, city, compiled: compiled.compiled };
    yield;
    return compiled;
  }
  /** The land alone, as the importer reads it, in the frame of a city. */
  const landOf = (data: typeof osm.data, geo: NonNullable<City['geo']>) => {
    const [west, south, east, north] = geo.bbox;
    const ring = cornersOf(read).map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
    const positions = new Map(data.node.map((node) => [node.id, lonLatToLocal(geo, node)]));
    const bounds = {
      min: lonLatToLocal(geo, { lon: west, lat: north }),
      max: lonLatToLocal(geo, { lon: east, lat: south }),
      ring: [...ring, ring[0]!],
    };
    return importContext(data, positions, bounds, [], true);
  };
  const notes: Notes = {
    streets: osm.streets,
    osm: osm.counts,
    errors: [],
    lasting: 0,
    counts: {},
  };
  /** What an import went without, after those that stopped. */
  const leaveOut = (what: string, ...stopped: Imported[]) => {
    notes.errors.push(`import: ${what} left out after ${brief(stopped[0]!)}`);
    if (!stopped.some(({ full }) => full)) notes.lasting++;
  };
  let made = yield* cityOf(osm.data);
  const stopped = [made];
  if (!made.ok && problemOf(made)?.code !== 'osm_no_drivable_ways') {
    // The importer was written for OSM extracts and stops on some tiles. Once more without the
    // car parks (their driveways are the usual cause); failing that, the tile without streets.
    const parking = (tag: Record<string, string | undefined>) =>
      tag.amenity === 'parking' ||
      tag.amenity === 'parking_space' ||
      tag.amenity === 'parking_entrance' ||
      tag.parking !== undefined;
    const again = yield* cityOf({
      ...osm.data,
      node: osm.data.node.map((node) => (parking(node.tag) ? { ...node, tag: {} } : node)),
      way: osm.data.way.filter((way) => !parking(way.tag)),
      relation: osm.data.relation.filter((relation) => !parking(relation.tag)),
    });
    if (again.ok) {
      leaveOut('car parks', made);
      notes.counts.withoutParking = 1;
      made = again;
    } else stopped.push(again);
  }
  let city: City, compiled: CompiledCity;
  if (made.ok) {
    city = made.city;
    compiled = made.compiled!;
  } else {
    if (problemOf(made)?.code !== 'osm_no_drivable_ways') {
      leaveOut('streets and rails', ...stopped);
      notes.counts.streetless = 1;
    }
    // No street in the block: the land alone.
    const geo = project(osm.data, importOptions, []);
    if (typeof geo === 'string') {
      notes.errors.push(`import: ${geo}`);
      return notes;
    }
    city = bare({
      schemaVersion: 3,
      version: 0,
      name: 'Overture tile',
      drivingSide,
      geo,
      markingTheme: 'de',
      nodes: {},
      roads: {},
      places: {},
      nextId: 1,
      context: {
        features: stage('core: import', () => landOf(osm.data, geo)),
      },
    } as City);
    notes.counts.roadless = 1;
    const told = toCompile(city);
    const result = stage('core: network compile', () => compile(told));
    if (!result.ok) {
      const problem = result.diagnostics.find((d) => d.severity === 'error')?.code;
      notes.errors.push(`compile: ${problem}`);
      return notes;
    }
    compiled = result.compiled;
  }
  // The heights of the block's streets need the water beside it, which nothing after them sees.
  const waters = stage('core: water round the block', () => {
    const { waterRound: water = [] } = near;
    // Streets and footbridges: `profileBridges` sets both.
    if (
      !water.length ||
      !(
        compiled.roads.some(({ grade }) => grade > 0) ||
        compiled.walk.links.some(({ layer }) => layer > 0)
      )
    )
      return [];
    const none = { segments: [], connectors: [], land: [], landUse: [], infrastructure: [] };
    const round = tileOsm(
      frame,
      { ...none, landCover: [], water },
      { landCover: false, box: read },
    );
    return landOf(round.data, city.geo!);
  });
  const outlines = outlinesOf(houses);
  return { ...notes, read, city, compiled: viewOf(compiled), waters, outlines };
}

// --- What is drawn of it ------------------------------------------------------------------------

/** The work that is in no stage of its own. */
const REST = 'core: the rest';
const staged = ({ stages }: DetailStats) => Object.values(stages).reduce((sum, ms) => sum + ms, 0);

/** The near detail of a tile, a part at a time: yields each layer once it is made, in the order of
 * `detailLayers`, and nothing in between where the caller may pause; returns what was measured. A
 * layer that failed is left out; of a tile in quarters, it fails the whole (`stats.ok`). A part's buffers may be handed over before the next step.
 * `facts` reach past the tile's edge (seams.ts `factsRound`), as far as they are at hand.
 * `buildings` are the tile's own (assemble.ts), in the tile's frame: they replace what the importer
 * would read, so a sheet's rules decide them here too. Those `beside` the tile, in the same frame,
 * are not drawn: the streets' ground is level round them.
 * `cores`: what an earlier build of the tile left (`Core`); `facts` may be missing if every block has one. */
export function* detailParts(
  frame: TileFrame,
  facts: TileFacts | undefined,
  buildings: readonly ContextAreaFeature[],
  heightAt: HeightAt,
  options: DetailOptions,
  beside: readonly ContextAreaFeature[] = [],
  cores: Cores = {},
): Generator<DetailPart | undefined, DetailStats> {
  const stats: DetailStats = {
    ok: false,
    errors: [],
    stages: {},
    sizes: {},
    totalMs: 0,
    counts: {},
    lanes: [],
  };
  const started = performance.now();
  for (const quarter of options.quarters ?? [undefined]) {
    let made = 0;
    const block = quarter ?? 0;
    const core = {
      kept: cores.kept?.get(block),
      keep: (core: Core) => cores.keep?.(block, core),
    };
    const steps = blockParts(
      frame,
      facts,
      buildings,
      heightAt,
      options,
      beside,
      quarter,
      stats,
      core,
    );
    const next = () => {
      const from = performance.now(),
        before = staged(stats);
      const step = steps.next();
      stats.stages[REST] =
        (stats.stages[REST] ?? 0) + performance.now() - from - (staged(stats) - before);
      return step;
    };
    let step = next();
    for (; !step.done; step = next()) {
      if (step.value && !step.value.rest) made++;
      yield step.value;
    }
    stats.totalMs = performance.now() - started;
    stats.ok = step.value;
    // What the tile draws itself goes for all its quarters at once, so all must have every layer.
    if (quarter !== undefined && made < options.layers.length) {
      stats.errors.push(`quarter ${quarter}: not all of it could be made`);
      stats.ok = false;
    }
    if (!stats.ok) break;
    yield;
  }
  return stats;
}

/** All of it at once. */
export function buildDetail(...args: Parameters<typeof detailParts>): {
  parts: DetailPart[];
  stats: DetailStats;
} {
  const steps = detailParts(...args);
  const parts: DetailPart[] = [];
  for (;;) {
    const next = steps.next();
    if (next.done) return { parts, stats: next.value };
    if (next.value) parts.push(next.value);
  }
}

/** The parts of one block: the tile, or a quarter of it. False if there is no detail for it. */
function* blockParts(
  frame: TileFrame,
  facts: TileFacts | undefined,
  buildings: readonly ContextAreaFeature[],
  heightAt: HeightAt,
  options: DetailOptions,
  beside: readonly ContextAreaFeature[],
  quarter: number | undefined,
  stats: DetailStats,
  cores: { kept: Core | undefined; keep(core: Core): void },
): Generator<DetailPart | undefined, boolean> {
  const { stages, errors, counts } = stats;
  const wanted = new Set<string>(options.layers);
  const count = (name: string, n: number) => (counts[name] = (counts[name] ?? 0) + n);
  /** Milliseconds of the stages that ended within the one that runs. */
  let within = 0;
  const stage = <T>(name: string, work: () => T): T => {
    const start = performance.now(),
      outer = within;
    within = 0;
    try {
      return work();
    } finally {
      const ms = performance.now() - start;
      stages[name] = (stages[name] ?? 0) + ms - within;
      within = outer + ms;
    }
  };
  const failed = (name: string, error: unknown) =>
    void errors.push(`${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  /** A stage whose failure costs its layer only. */
  const attempt = <T>(name: string, work: () => T): T | undefined => {
    try {
      return stage(name, work);
    } catch (error) {
      return failed(name, error);
    }
  };
  /** Likewise for a generator of the app, with a pause wherever it makes one. */
  function* attemptAll<T>(name: string, start: () => Generator<unknown, T>) {
    try {
      const parts = start();
      for (;;) {
        const next = stage(name, () => parts.next());
        if (next.done) return next.value;
        yield;
      }
    } catch (error) {
      return failed(name, error);
    }
  }

  // The block's own ground, and what is read round it.
  const { tile } = frame;
  const [tx, ty] = [tile.x * EXTENT, tile.y * EXTENT];
  const own = boxOfUnit(tile, quarter);

  // Its city: what an earlier build left, or imported now.
  let core: Core | Notes | undefined = cores.kept;
  if (!core) {
    if (!facts) throw new Error('nothing to import the near detail from');
    core = yield* coreOf(frame, facts, buildings, beside, options, quarter, stage);
  }
  errors.push(...core.errors);
  if (core.lasting) stats.lasting = (stats.lasting ?? 0) + core.lasting;
  for (const [name, n] of Object.entries(core.counts)) count(name, n);
  stats.lanes = eachOnce([...stats.lanes, ...core.streets]);
  const sum = stats.osm as unknown as Record<string, number> | undefined;
  if (sum) for (const [name, n] of Object.entries(core.osm)) sum[name]! += n as number;
  else stats.osm = { ...core.osm };
  if (!('city' in core)) return false;
  // One that went without something for want of room may come out whole the next time.
  if (!cores.kept && core.errors.length === core.lasting) cores.keep(core);
  // Not between the compile and this: an edit that stops the build here finds the city.
  yield;
  const { read, waters } = core;

  /** The block's own frame in the tile's, and into the one and the other. */
  const place = placeOf(frame, core.city.geo!);
  const toOwn = intoOwn(place);
  const toTile = (p: Vec2) => ({ x: p.x * place.scale + place.x, y: p.y * place.scale + place.y });
  /** The imported city with the tile's ground and its own buildings, as its sheets drew them. */
  const furnish = (city: City): City => {
    const cellU = EXTENT / options.cells;
    const terrain = stage('core: terrain grid', () =>
      detailTerrain(frame, heightAt, options.cells, place, [
        Math.floor((read[0] - tx) / cellU),
        Math.floor((read[1] - ty) / cellU),
        Math.ceil((read[2] - tx) / cellU),
        Math.ceil((read[3] - ty) / cellU),
      ]),
    );
    const move = (rings: Vec2[][]) => rings.map((ring) => ring.map(toOwn));
    const moved = housesOn(frame, read, buildings, beside).map((feature) => ({
      ...feature,
      rings: move(feature.rings),
      ...(feature.parts && {
        parts: feature.parts.map((part) => ({ ...part, rings: move(part.rings) })),
      }),
    }));
    const { context } = city;
    return {
      ...city,
      terrain,
      context: { ...context, features: [...context!.features, ...moved] },
    };
  };
  let source = furnish(core.city);
  const geo = source.geo!;
  const city = paintedCity(viewOf(core.compiled));
  source = stage('buildings: unlabelled garages', () => withUnlabelledGarages(source));
  const rendered = withRoundaboutIslands(source);
  const features = rendered.context?.features ?? [];
  const palette = mapPalettes.light;

  // What of it this block draws. A place in units, of a point of the block's own frame.
  const toWorld = (p: Vec2) => {
    const { x, y } = toTile(p);
    return { x: frame.cx + x / frame.mPerUnit, y: frame.cy + y / frame.mPerUnit };
  };
  /** What stands at a place belongs to the one block that holds it. */
  const inBlock = (p: Vec2) => holds(own, settled(toWorld(p)));
  const inTile = (p: Vec2) => holds(boxOfUnit(tile), settled(toWorld(p)));
  const drawnBuildings = buildings.filter(
    (feature) => quarter === undefined || quarterAt(middleOf(feature)) === quarter,
  );
  const refs = new Set(drawnBuildings.map((feature) => feature.ref));
  /** The buildings the block draws, and of what else makes walls (a city wall) what has its middle
   * in it. */
  const drawnFeatures = <T extends ContextFeature>(list: readonly T[]) =>
    list.filter((f) => {
      if (f.kind === 'area' && f.class === 'building') return refs.has(f.ref);
      const { minX, minY, maxX, maxY } = boxOf(
        f.kind === 'point' ? [f.pos] : f.kind === 'area' ? f.rings[0]! : f.line,
      );
      return inBlock({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
    });
  const [northWest, southEast] = [
    toOwn(toLocal(frame, [own[0], own[1]])),
    toOwn(toLocal(frame, [own[2], own[3]])),
  ];
  const limits = boxOf([northWest, southEast]);
  /** Surfaces end at the block's own edge, whatever is drawn beyond it. */
  const cut = <T extends Object3D>(object: T): T =>
    stage('core: cut at the edge', () => cutObject(object, limits, inBlock) as T);
  const packing = () => {
    const packer = new Packer();
    const add = packer.add.bind(packer);
    packer.add = (...args) => stage('core: hand-over', () => add(...args));
    return packer;
  };

  // Roads and heights: one generator in the app, timed between its yields (after the heights; then
  // its last five: junctions, places and signals, context, draped surfaces, markings). The heights
  // need the buildings (a house levels its ground); what follows makes walls and roofs of them,
  // which the streets need not wait for: they are made with their own layer.
  // They need the water beside the block as well, which nothing after them sees.
  const known = new Set(waters.map(({ ref }) => ref));
  const early = {
    ...rendered,
    context: {
      ...rendered.context,
      features: [...features.filter(({ ref }) => !known.has(ref)), ...waters],
    },
  };
  copiedFrom(early, asMapped(rendered));
  const parts = buildGeometryParts(city, early, true, palette);
  const took: number[] = [];
  let geometry;
  for (;;) {
    const start = performance.now();
    const next = parts.next();
    took.push(performance.now() - start);
    if (next.done) {
      geometry = next.value;
      break;
    }
    early.context = { ...rendered.context, features: [] };
    yield;
  }
  const last = took.length - 1;
  const add = (name: string, ms: number) => (stages[name] = (stages[name] ?? 0) + ms);
  add('core: heights and graded ground', took[0]!);
  add(
    'streets: road and junction surfaces',
    took.slice(1, last - 4).reduce((all, ms) => all + ms, 0),
  );
  add('streets: places and signals', took[last - 4]! + took[last - 3]!);
  add('streets: surfaces draped on terrain', took[last - 2]!);
  add('streets: markings', took[last - 1]! + took[last]!);
  const heights = geometry.heights,
    terrain = heights.terrain;
  const groundAt = (x: number, y: number) => terrain.groundAt(x, y);

  const elements = new Map<Object3D, string>();
  const lambert = (colour: number) => new MeshLambertMaterial({ color: colour, side: DoubleSide });
  const mesh = (shape: BufferGeometry, material: Material, shadow = false) => {
    const made = new Mesh(shape, material);
    made.receiveShadow = true;
    made.castShadow = shadow;
    return made;
  };
  // Of the tile's own buildings: it is a picture of the tile's ground. Low plants keep off it too.
  const others = new Set(beside.map(({ ref }) => ref));
  const density =
    wanted.has('buildings') || wanted.has('greenery')
      ? attempt('greenery: built density', () =>
          builtDensity(features.filter((f) => !(f.kind === 'area' && others.has(f.ref)))),
        )
      : undefined;
  /** A layer that is made. */
  const part = (name: DetailLayer, packer: Packer): DetailPart => {
    const { layer, transfer } = stage('core: hand-over', () => packer.done());
    const size = layer.sizes[name];
    const total = (stats.sizes[name] ??= { objects: 0, triangles: 0, bytes: 0, skipped: 0 });
    if (size) for (const key of Object.keys(total) as (keyof LayerSize)[]) total[key] += size[key];
    if (!total.objects && !total.skipped) delete stats.sizes[name];
    return {
      name,
      block: quarter ?? 0,
      blocks: quarter === undefined ? 1 : 4,
      layer,
      transfer,
      place,
      bytes: size?.bytes ?? 0,
    };
  };
  const pictureOf = ({ texture, rect }: NonNullable<typeof density>): Density => {
    const { data, width, height } = texture.image as Omit<Density, 'rect'>;
    return { data: data.slice(), width, height, rect };
  };

  // What is driven on is ready, and goes ahead of what takes longer.
  if (wanted.has('streets')) {
    const packer = packing();
    const asphalt = lambert(style.asphalt);
    asphalt.map = surfaceTexture('asphalt');
    packer.add('streets', cut(mesh(geometry.surfaces, asphalt)));
    const paint = new MeshLambertMaterial({
      color: 0xffffff,
      side: DoubleSide,
      vertexColors: true,
    });
    thinPaint(paint);
    packer.add('streets', cut(mesh(definite(geometry.markings), paint)));
    packer.add(
      'streets',
      cut(mesh(geometry.crossings, lambert(markingThemes[cityMarkingTheme(source)].colors.stop))),
    );
    const places = mesh(
      geometry.places,
      new MeshLambertMaterial({ color: 0xffffff, side: DoubleSide, vertexColors: true }),
    );
    places.name = 'places';
    setGroundTier(places.material, groundTier.places);
    packer.add('streets', cut(places), undefined, 'place');
    yield part('streets', packer);
  }

  // Rail and tunnels are made before the rest: they open the ground.
  // A track goes on past the edge, maybe to a bridge far off: it is fine only where it rises.
  const rail = stage('rail: tracks and structures', () =>
    buildRail(city, rendered, heights, { wholeWhereLevel: true }),
  );
  openGround(terrain, rail.openedGround);
  yield;
  const tunnels = stage('bridges: tunnels', () => buildTunnels(city, heights, rail.heights));
  const mapped = asMapped(source);
  const hasRoads = Object.keys(source.roads ?? {}).length > 0;
  yield;

  if (wanted.has('streets')) {
    const packer = packing();
    const walk = yield* attemptAll('streets: footpaths', () =>
      buildWalkParts(city, rendered, heights, tunnels.rings),
    );
    const { walk: tones } = palette;
    for (const [shape, colour] of walk
      ? ([
          [walk.sidewalks, tones.sidewalk],
          [walk.footways, tones.footway],
          [walk.steps, tones.steps],
        ] as const)
      : [])
      packer.add('streets', cut(mesh(shape, lambert(colour))), undefined, 'walk');
    const lots = attempt('streets: parking', () => lotGeometry(city, rendered, terrain));
    const strips = attempt('streets: parking', () => stripGeometry(city, rendered, heights));
    if (lots)
      packer.add(
        'streets',
        cut(mesh(lots.surface, lambert(palette.context.parking))),
        undefined,
        'lot',
      );
    if (strips) {
      packer.add(
        'streets',
        cut(mesh(strips.surface, lambert(style.context.parking))),
        undefined,
        'lot',
      );
      packer.add('streets', cut(mesh(strips.paint, lambert(style.stall))));
    }
    yield;
    if (hasRoads) {
      // The kerbs are the street's surface. They come with the lamps, which give way to the trees;
      // the kerbs do not, so they need not wait for them.
      const kerbs = yield* attemptAll('streets: kerbs', () => placeStreetParts(city, mapped, []));
      if (kerbs)
        attempt('streets: kerbs', () => {
          const { minX, minY, maxX, maxY } = limits;
          const round: Box = [minX - KERB_M, minY - KERB_M, maxX + KERB_M, maxY + KERB_M];
          const near = kerbs.curbs.filter(({ points }) => meets(boxOf(points), round));
          const shape = buildCurbs(near, city, heights);
          // As `buildStreet` makes them: without the shadows on them.
          packer.add('streets', cut(new Mesh(shape, lambertOneSided(KERB_COLOUR))));
        });
    }
    yield { ...part('streets', packer), rest: true };
  }

  // The ground: the terrain mesh cut to the block, with the land cover cut into it.
  if (wanted.has('ground')) {
    const ring = cornersOf(own).map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
    const grid = rendered.terrain!;
    const bounds = {
      minX: gridLine(limits.minX, grid.originM.x, grid.cellM, grid.cols, -1),
      minY: gridLine(limits.minY, grid.originM.y, grid.cellM, grid.rows, -1),
      maxX: gridLine(limits.maxX, grid.originM.x, grid.cellM, grid.cols, 1),
      maxY: gridLine(limits.maxY, grid.originM.y, grid.cellM, grid.rows, 1),
    };
    const ground = attempt('ground: mesh, cut to the tile', () =>
      clipGround(groundMesh(terrain, bounds, -0.04), ring),
    );
    yield;
    const cover =
      ground &&
      attempt('ground: land cover cut into the mesh', () => {
        const surface = ground.clone().translate(0, 0.015, 0);
        return buildTerrainGround(surface, withAllotmentAreas(features, rendered), palette);
      });
    if (cover) {
      const material = groundMaterial();
      material.forceSinglePass = true;
      blendBands(material);
      material.transparent = false;
      material.depthWrite = true;
      const surroundings = mesh(withSkirt(cover.opaque, ring), material);
      surroundings.renderOrder = 3;
      yield part('ground', packing().add('ground', surroundings, undefined, 'surroundings'));
    }
  }

  // The model city's near detail (Scene3D.styleExtrasParts), here for the whole block.
  const origin = geo.origin;
  const centre = toOwn(toLocal(frame, [(own[0] + own[2]) / 2, (own[1] + own[3]) / 2]));
  const extent = (own[2] - own[0]) * frame.mPerUnit;
  const region = roofRegion(source.country, origin);
  const sun = origin.lat < 0 ? -1 : 1;
  if (wanted.has('buildings')) {
    const packer = packing();
    const context =
      drawnBuildings.length > 0 &&
      attempt('buildings: walls and roofs on graded ground', () => {
        const context = { ...rendered.context, features: [...drawnFeatures(features)] };
        const drawn = { ...rendered, context };
        // Else the footpaths, 120 MB at Shinjuku, are computed again, and the first ones kept.
        copiedFrom(drawn, asMapped(rendered));
        const made = buildMapContext(city, drawn, heights, true, palette);
        if (made.detailedBuildings.getAttribute('normal'))
          smoothFacadeNormals(made.detailedBuildings);
        return made;
      });
    yield;
    if (context) {
      const material = buildingMaterial(palette.buildings.window);
      material.side = DoubleSide;
      const walls = context.detailedBuildings;
      if (walls.getAttribute('normal')) {
        const walled = mesh(walls, material, true);
        // Only the tile's buildings carry their source's ref: a city wall's comes from an id made
        // for the importer (osm.ts), and an elevator shaft has none.
        walled.userData.sources = context.sources.detailed.map(({ ref, start, count }) =>
          refs.has(ref) ? { ref, start, count } : { start, count },
        );
        packer.add('buildings', walled, undefined, 'building');
      }
      const works = [...drawnFeatures(worksBuildings(features))];
      const guessed = attempt('buildings: guessed roofs and accessories', () =>
        guessedRoofs(context.roofs, works, centre, extent, material, region, sun),
      );
      if (guessed) packer.add('buildings', guessed.group, undefined, 'building');
      yield;
      const props = attempt('buildings: rooftop props', () =>
        rooftopProps(
          withoutStructureOutlines(guessed?.kept ?? works, features),
          (rings) => buildingBase(rings, terrain),
          centre,
          extent,
          false,
          { region, sun, ...(guessed && { roofs: guessed.roofInfo }) },
        ),
      );
      if (props) packer.add('buildings', props.group);
      yield;
      const balconyParts = attempt('buildings: balconies', () =>
        balconies(context.roofs, centre, Math.max(extent, balconyRadiusM), region, sun),
      );
      if (balconyParts) packer.add('buildings', balconyParts.group);
      const doors = attempt('buildings: garage doors', () =>
        garageDoors(
          context.roofs,
          [
            ...Object.values(source.roads ?? {}).map((road) => road.centerline),
            ...features.flatMap((f) =>
              f.kind === 'area' && f.class === 'parking' ? [[...f.rings[0]!, f.rings[0]![0]!]] : [],
            ),
          ],
          centre,
          Math.max(extent, garageDoorRadiusM),
          region,
        ),
      );
      if (doors) packer.add('buildings', doors.group);
    }
    if (context !== undefined)
      yield {
        ...part('buildings', packer),
        ...(density && { density: pictureOf(density) }),
      };
  }

  let water: ReturnType<typeof buildWater> | undefined;
  if (wanted.has('water')) {
    water = attempt('water: bodies, banks and surface', () =>
      buildWater(
        source.roads ?? {},
        features,
        palette,
        Object.values(source.walk?.links ?? {}),
        terrain,
      ),
    );
    const packer = packing();
    if (water && !water.empty) {
      elements.set(water.body, 'surroundings');
      elements.set(water.surface, 'water');
      for (const child of water.surface.children) elements.set(child, 'other');
      for (const child of water.body.children)
        elements.set(
          child,
          child.name === 'works gates'
            ? 'furniture'
            : child.name === 'water falls' || child.name === 'works foam'
              ? 'marking'
              : 'deck',
        );
      packer.add('water', cut(water.body), elements);
      packer.add('water', cut(water.surface), elements);
    }
    if (water) yield part('water', packer);
  }

  // Trees and street furniture are placed together: a lamp gives way to a tree.
  const needsTrees = wanted.has('trees') || wanted.has('greenery') || wanted.has('decor');
  const placed = needsTrees
    ? yield* attemptAll('trees: placement', () =>
        treesToEdge(city, treeContext(mapped), toTile, toOwn, frame.sideM / 2, inTile),
      )
    : undefined;
  const clearance = needsTrees
    ? stage('trees: placement', () => vegetationClearance(city, source, true))
    : () => true;
  const clear = (p: Vec2, radius: number, mappedTree = false) =>
    clearance(p, radius, mappedTree) && !rail.inCutting(p) && !tunnels.open(p);
  const look: TreeLook = {
    weights: mixWeights(firstVisual, origin),
    season: foliageSeason(firstVisual, origin),
    colour: firstVisual.foliageColour,
    variation: firstVisual.colourVariation,
    castShadow: true,
    seasonal: firstVisual.seasonalTrees,
  };
  const season = look.season;
  let trees: NonNullable<typeof placed>['trees'] = [];
  if (placed) {
    yield;
    const kept = placed.trees.filter((t) =>
      clear(t.pos, t.crownM / 2, t.source === 'osm' || t.source === 'row'),
    );
    // The banks get what the block itself leaves of the app's most trees, and are planted in it alone:
    // those of its margin would take it all in steep country.
    const planted = placed.trees.filter((t) => t.source !== 'osm' && inBlock(t.pos)).length;
    const banks =
      attempt('trees: placement', () =>
        slopeTrees(
          terrain,
          features,
          (p, radius) => inBlock(p) && clear(p, radius),
          kept,
          Math.max(0, treeCap - planted),
        ),
      ) ?? [];
    // Only the block's own: what stands past its edge is the next one's to plant.
    trees = kept.concat(banks).filter((tree) => inBlock(tree.pos));
    count('trees', trees.length);
    yield;
  }
  if (wanted.has('trees') && placed) {
    const packer = packing();
    const vegetation = trees.length
      ? attempt('trees: meshes', () =>
          buildVegetation(trees, (p) => terrain.groundAt(p.x, p.y), look),
        )
      : undefined;
    if (vegetation) {
      // The model city's crowns in place of the kits' (the branched trees near the camera follow
      // it frame by frame in the app and are left out here).
      if (options.crowns === 'model')
        attempt('trees: crowns', () =>
          crownTwins(vegetation.group, season === 'winter').show(true),
        );
      packer.add('trees', vegetation.group, undefined, 'tree');
    }
    if (vegetation || !trees.length) yield part('trees', packer);
  }

  if (wanted.has('bridges')) {
    const packer = packing();
    elements.set(tunnels.group, 'deck');
    elements.set(tunnels.mouths, 'other');
    packer.add('bridges', cut(tunnels.group), elements);
    packer.add('bridges', cut(mesh(geometry.slabs, lambert(0x899b99), true)));
    const standing = geometry.piers.filter(inBlock);
    if (standing.length) {
      const transform = new Object3D();
      const piers = new InstancedMesh(
        new BoxGeometry(1.2, 1, 1.2),
        new MeshLambertMaterial({ color: PIER_COLOUR }),
        standing.length,
      );
      standing.forEach((pier, i) => {
        transform.position.set(pier.x, pier.base + pier.height / 2, pier.y);
        transform.scale.set(1, pier.height, 1);
        transform.updateMatrix();
        piers.setMatrixAt(i, transform.matrix);
      });
      piers.castShadow = piers.receiveShadow = true;
      packer.add('bridges', piers);
    }
    const footbridges = attempt('bridges: footbridges', () =>
      buildFootbridges(city, rendered, heights),
    );
    if (footbridges) packer.add('bridges', cut(footbridges.group), undefined, 'deck');
    count('piers', standing.length);
    const {
      links = 0,
      coveredLinks = 0,
      rampLinks = 0,
      handrailLinks = 0,
    } = footbridges?.counts ?? {};
    count('footbridges', links + coveredLinks + rampLinks + handrailLinks);
    yield part('bridges', packer);
  }

  if (wanted.has('rail')) {
    const packer = packing();
    elements.set(rail.group, 'rail');
    packer.add('rail', cut(rail.group), elements);
    if (rail.heights) {
      const catenary = attempt('rail: overhead wires', () =>
        buildCatenary(city, heights, rail.heights, trackRise(city, rail.heights!)),
      );
      if (catenary) packer.add('rail', cut(catenary.group), elements, 'rail');
    }
    yield part('rail', packer);
  }

  if (wanted.has('greenery')) {
    const packer = packing();
    const plants = yield* attemptAll('greenery: shrubs, hedges and beds', () =>
      greeneryParts(features, groundAt, centre, extent, season, {
        clear,
        shrub: (u: number) => modelShrub(season, u),
        hub: (p: Vec2) => Math.abs(groveDensity(p.x, p.y) - 0.55) < 0.1,
        leafy: true,
      }),
    );
    if (plants) {
      for (const child of plants.group.children)
        if (child.name.startsWith('shrub-')) elements.set(child, 'tree');
      packer.add('greenery', cut(plants.group), elements);
    }
    const groves = attempt('greenery: groves', () => {
      const grown = groveTrees(features, centre, extent, clear, density?.at, trees).filter((tree) =>
        inBlock(tree.pos),
      );
      count('groveTrees', grown.length);
      const vegetation = buildVegetation(grown, (p) => terrain.groundAt(p.x, p.y), look);
      if (options.crowns === 'model') crownTwins(vegetation.group, season === 'winter').show(true);
      return vegetation;
    });
    if (groves) packer.add('greenery', groves.group, undefined, 'tree');
    yield;
    if (water && !water.empty) {
      const levels = water.levels;
      const waterPlants = attempt('greenery: water plants', () =>
        buildWaterPlants(
          waterPlantSpots(
            levels,
            centre,
            extent,
            clear,
            groundAt,
            features.flatMap((f) =>
              f.kind === 'area' && (f.class === 'water' || f.sub === 'pier')
                ? [{ class: f.class, sub: f.sub, rings: f.rings }]
                : [],
            ),
            density?.at,
          ),
          season,
        ),
      );
      if (waterPlants) packer.add('greenery', cut(waterPlants.group), undefined, 'tree');
    }
    const pitches = attempt('greenery: pitch lines', () =>
      pitchMarkings(features, groundAt, centre, extent),
    );
    if (pitches) packer.add('greenery', cut(pitches.group), undefined, 'marking');
    const allotments = attempt('greenery: allotments', () =>
      buildAllotments(allotmentLayouts(mapped).values(), groundAt, (p, radius) => clear(p, radius)),
    );
    if (allotments) {
      elements.set(allotments.hedges, 'tree');
      packer.add('greenery', cut(allotments.group), elements, 'furniture');
    }
    yield part('greenery', packer);
  }

  if (wanted.has('airport')) {
    const packer = packing();
    for (const { kind, geometry: shape } of geometry.airside ?? []) {
      const material = new MeshLambertMaterial({
        color: 0xffffff,
        side: DoubleSide,
        vertexColors: true,
      });
      setGroundTier(material, groundTier[kind]);
      packer.add('airport', cut(mesh(shape, material)), undefined, 'airside');
    }
    const airside = city.airside;
    if (airside) {
      count('runways', airside.runways.length);
      const runway = airside.runways[0];
      const middle = runway?.line[Math.floor(runway.line.length / 2)];
      const airfieldM = middle ? terrain.groundAt(middle.x, middle.y) : 0;
      if (source.airport) {
        const airport = source.airport;
        const apron = attempt(
          'airport: apron and stands',
          () => new Apron3D(airport, airside, rendered.context, airfieldM, groundAt),
        );
        if (apron) packer.add('airport', cut(apron.group));
        // It reads the heights of buildings (near-rebuild.ts).
        count('aprons', 1);
      }
      const lights = attempt(
        'airport: lights',
        () => new AirfieldLights3D(airside, source.airport?.approachAids, groundAt),
      );
      if (lights) packer.add('airport', cut(lights.group));
    }
    yield part('airport', packer);
  }

  if (wanted.has('decor')) {
    const packer = packing();
    const furniture =
      placed && hasRoads
        ? yield* attemptAll('decor: lamps and signs, placement', () =>
            placeStreetParts(city, mapped, placed.trees),
          )
        : undefined;
    if (furniture) {
      const street = attempt('decor: lamps and signs, meshes', () => {
        // The kerbs went with the streets.
        const made = buildStreet({ ...furniture, curbs: [] }, city, heights);
        made.curbs.removeFromParent();
        made.signs.add(buildBeacons(city, rendered, heights));
        return made;
      });
      if (street) {
        packer.add('decor', cut(street.group), undefined, 'furniture');
        count('lamps', furniture.lamps.length);
      }
      const signals = signalMeshes(geometry.supports, geometry.heads);
      if (signals) packer.add('decor', cut(signals), undefined, 'furniture');
      if (signals) count('signalHeads', geometry.heads.length);
    }
    yield;
    const structures = attempt('decor: masts, tanks and towers', () =>
      buildStructures(features, terrain),
    );
    if (structures) packer.add('decor', cut(structures.group), undefined, 'furniture');
    count('structures', structures ? 1 : 0);
    const landforms = attempt('decor: cliffs and boulders', () =>
      buildLandforms(features, terrain, palette),
    );
    if (landforms) packer.add('decor', cut(landforms.group), undefined, 'furniture');
    const power = attempt('decor: power lines', () => buildPower(features, groundAt));
    if (power) packer.add('decor', cut(power.group), undefined, 'furniture');
    yield part('decor', packer);
  }

  count('features', features.length);
  count('roads', Object.keys(source.roads ?? {}).length);
  count('buildings', drawnBuildings.length);
  count('walkLinks', Object.keys(source.walk?.links ?? {}).length);
  count('railTracks', Object.keys(source.rail?.tracks ?? {}).length);
  return true;
}

const lambertOneSided = (color: number) => new MeshLambertMaterial({ color });

type Geometry =
  ReturnType<typeof buildGeometryParts> extends Generator<unknown, infer T> ? T : never;

/** The posts, arms and heads of the traffic lights. */
function signalMeshes(supports: Geometry['supports'], heads: Geometry['heads']) {
  if (!heads.length) return undefined;
  const transform = new Object3D();
  const poles = new InstancedMesh(
    new BoxGeometry(0.15, 6, 0.15),
    new MeshLambertMaterial({ color: 0x637773 }),
    supports.length,
  );
  const arms = new InstancedMesh(
    new BoxGeometry(1, 1, 1),
    new MeshLambertMaterial({ color: 0x637773 }),
    supports.length,
  );
  const boxes = new InstancedMesh(
    new BoxGeometry(0.55, 0.95, 0.4),
    new MeshLambertMaterial({ color: 0x344843 }),
    heads.length,
  );
  supports.forEach((support, i) => {
    transform.position.set(support.x, support.height + support.clearanceM / 2, support.y);
    transform.updateMatrix();
    poles.setMatrixAt(i, transform.matrix);
    const from = new Vector3(support.x, support.height + support.clearanceM, support.y);
    const to = new Vector3(support.end.x, support.end.height + support.clearanceM, support.end.y);
    const direction = to.clone().sub(from);
    transform.position.copy(from).add(to).multiplyScalar(0.5);
    transform.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction.clone().normalize());
    transform.scale.set(0.12, direction.length(), 0.12);
    transform.updateMatrix();
    arms.setMatrixAt(i, transform.matrix);
    transform.rotation.set(0, 0, 0);
    transform.scale.setScalar(1);
  });
  heads.forEach((head, i) => {
    transform.position.set(head.x, head.height + signalMountM, head.y);
    transform.rotation.set(0, signalRotationY(head.heading), 0);
    transform.updateMatrix();
    boxes.setMatrixAt(i, transform.matrix);
  });
  poles.castShadow = arms.castShadow = boxes.castShadow = true;
  return new Group().add(poles, arms, boxes);
}
