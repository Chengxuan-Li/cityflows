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
//
// The stages of a block are of three kinds, by who may make them. Buildings are of mixed licences, so what
// is to be hosted knows none:
// - hosted later, WITHOUT A BUILDING in any of them: the import and the network compile (`coreOf`); and
//   in `streetsWork` the heights and the graded ground, the streets, the ground, the railways, and of the
//   bridges the tunnels, slabs and piers;
// - local later, still from the live network: the footbridges (`footbridgesPart`), an airport
//   (`airportPart`), and in `localWork` the water, the trees, the greenery and the decor along the streets;
// - local: the buildings, where they stand, and the second part of the decor (near-buildings.ts
//   `buildingsWork`), by a summary of the network (near-summary.ts).
// After an edit of a building only the last two kinds run (`editWork`).
import {
  BoxGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Mesh,
  MeshLambertMaterial,
  Object3D,
  Vector3,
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
import type { CityGeometry } from '../../src/render/types';
import { placeStreetParts, treeContext, type placeStreet } from '../../src/render/street';
import { mapPalettes, markingThemes, style } from '../../src/render/style';
import { treeCap, vegetationClearance } from '../../src/render/vegetation';
import { AirfieldLights3D } from '../../src/render3d/airfield-lights';
import { buildAllotments } from '../../src/render3d/allotments';
import { Apron3D } from '../../src/render3d/apron';
import { builtDensity } from '../../src/render3d/built-density';
import { buildCatenary } from '../../src/render3d/catenary';
import { blendBands, buildTerrainGround, groundMaterial } from '../../src/render3d/context';
import { crownTwins, treeSeedOwn } from '../../src/render3d/crowns';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { withUnlabelledGarages } from '../../src/render3d/garage-doors';
import { buildGeometryParts } from '../../src/render3d/geometry';
import { greeneryParts } from '../../src/render3d/greenery';
import { groundTier, setGroundTier } from '../../src/render3d/ground-depth';
import { cityHeights } from '../../src/render3d/heights';
import { groveDensity, modelShrub } from '../../src/render3d/ground-cover';
import { groveTrees } from '../../src/render3d/groves';
import { asMapped, copiedFrom } from '../../src/render3d/mapped-source';
import { buildBeacons, thinPaint } from '../../src/render3d/markings';
import { pitchMarkings } from '../../src/render3d/pitches';
import { buildRail } from '../../src/render3d/rail';
import { signalMountM, signalRotationY } from '../../src/render3d/signals';
import { slopeTrees } from '../../src/render3d/slopes';
import { lotGeometry } from '../../src/render3d/stalls';
import { buildCurbs, buildStreet } from '../../src/render3d/street';
import { stripGeometry } from '../../src/render3d/strips';
import { clipGround, groundMesh, openGround, type Terrain } from '../../src/render3d/terrain';
import { trackRise } from '../../src/render3d/track-rise';
import { buildTunnels } from '../../src/render3d/tunnels';
import { buildVegetation, surfaceTexture, type TreeLook } from '../../src/render3d/vegetation';
import { buildWalkParts } from '../../src/render3d/walk';
import { buildWater } from '../../src/render3d/water';
import { buildWaterPlants, waterPlantSpots } from '../../src/render3d/water-plants';
import { cityMarkingTheme } from '../../src/schema/marking-theme';
import type { City, ContextAreaFeature, ContextFeature } from '../../src/schema/city';
import { drivingSideAt } from './driving-side';
import type { HeightAt } from './ground';
import { housesOf, lampsLeft, type Houses } from './houses';
import type { LaneStreet } from './lanes';
import { eachOnce, tileOsm, type OsmCounts, type TileFacts } from './osm';
import { buildingsWork, givenBlock, isLocal, localLayers } from './near-buildings';
import { cutSummary, summaryOf, type Heights } from './near-live';
import {
  benchOf,
  counted,
  firstOf,
  meshOf,
  newStats,
  placeOf,
  secondOf,
  timer,
  type Asked,
  type Bench,
  type DetailLayer,
  type DetailPart,
  type DetailStats,
  type PartPlace,
  type Timer,
} from './near-part';
import type { CutSummary, Summary } from './near-summary';
import { EXTENT, unitToLonLat, type TileFrame } from './overture';
import { treesToEdge } from './past-edge';
import { definite } from './quarters';
import { boundsRound, factsOfUnit } from './seams';
import { lanesAt, type Sheets } from './sheets';
import { withSkirt } from './skirt';
import { boxOf, boxOfUnit, holds, meets, settled, type Box, type Region } from './units';

export {
  detailLayers,
  type Density,
  type DetailLayer,
  type DetailPart,
  type DetailStats,
  type PartPlace,
} from './near-part';

// The scene's origin moves (scene-frame.ts): a tree's leaf colour comes from its place in its tile.
treeSeedOwn.value = 1;

export interface DetailOptions extends Asked {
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
 * lanes that the sheets give the streets, make it: nothing of the buildings, nor the heights. So it can be
 * kept for the next build of the block (kept.ts), if it fits (`lanesFit`); nothing that a build does
 * changes it. */
export interface Core extends Notes {
  /** The ground that was read. */
  region: Region;
  /** The imported city, without the buildings and the heights. */
  city: City;
  compiled: CompiledCity;
  /** The water round the block. */
  waters: ContextFeature[];
  /** What a build has left, once its streets were done: with it an edit makes none of them. */
  left?: Left;
}

/** What the streets of a block leave to an edit of its buildings (`editWork`). The network itself is not in
 * here: with the heights and all that the app keeps by the painted city it would take as much again as the
 * whole `Core` (Freiburg 95 MB, Shinjuku 330 MB). */
export interface Left {
  /** `DetailOptions.cells`: another grid is another ground. */
  cells: number;
  /** The ground as the heights came. */
  terrain: NonNullable<City['terrain']>;
  /** It knows where the buildings stand, which no edit changes. */
  summary: Summary;
  /** What is paved of an airport, which no building changes. */
  airside: Geometry['airside'];
}

/** The cores of a tile, by block: those that a build is to take, and what it does with those it makes.
 * And likewise what the streets of a block tell its buildings (`Summary`): with that `given`, a build of
 * those alone (`isLocal`) neither imports nor compiles, and needs no core, no facts and no heights. */
export interface Cores {
  kept?: ReadonlyMap<number, Core>;
  keep?(block: number, core: Core): void;
  given?: ReadonlyMap<number, Summary>;
  /** Gets it cut to what lies round the block, so that it can be stored. None comes of a block that had to
   * do without its streets, or without anything for want of room (`DetailStats.errors` says so): a job from
   * it would tell nobody what is missing. If it cannot be cut, that is an error of the job, which goes on
   * without. Nor does one come of an edit that is made of what a block has `left` (`editWork`): a build that
   * must give one takes no core with that, or asks for the streets. What throws in here is one too, and an error costs the near detail its place in the browser's
   * store, and after an edit has the whole tile built again: that is for the baker, whose pack is not whole
   * without its summary. A caller on the page only collects the summary in here, stores it after the job,
   * and catches its own errors. */
  handOver?(block: number, summary: CutSummary): void;
}

/** Whether the sheets give every street the lanes that it was imported with: then an import would give the
 * same core. That the tile, its facts, `landCover` and the block are the same is the caller's to see to; of
 * the buildings a core has nothing. */
export const lanesFit = ({ streets }: Pick<Core, 'streets'>, sheets: Sheets) =>
  streets.every((street) => lanesAt(sheets, street).lanes === street.lanes);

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
  options: DetailOptions,
  quarter: number | undefined,
  stage: Timer['stage'],
): Generator<undefined, Core | Notes> {
  const { facts: near, region } = stage('core: facts with a margin', () =>
    factsOfUnit(frame, facts, quarter),
  );
  const { read } = region;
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
  /** An imported city as it is kept: without buildings, which are the caller's. */
  const bare = (city: City): City => {
    city.geo!.source.attribution =
      '© OpenStreetMap contributors, Overture Maps Foundation (https://docs.overturemaps.org/attribution)';
    const features = (city.context?.features ?? []).filter((feature) => !isBuilding(feature));
    return { ...city, context: { ...city.context, features } };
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
    const city = bare(imported.city);
    let compiled = stage('core: network compile', () => compile(city));
    if (!compiled.ok) {
      // A car park the compiler rejects is dropped, as the importer's own last compile does.
      stage('core: network compile', () => compileDroppingParking(city, []));
      compiled = stage('core: network compile', () => compile(city));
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
    const result = stage('core: network compile', () => compile(city));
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
  return { ...notes, region, city, compiled: viewOf(compiled), waters };
}

// --- What is drawn of it ------------------------------------------------------------------------

/** The near detail of a tile, a part at a time: yields each layer once it is made, and nothing in between
 * where the caller may pause; returns what was measured. In the order of `detailLayers`, but that the first
 * part of the bridges and the rail come before the buildings, as all that is made without one, and the second
 * part of the decor right after them. A layer that failed is left out; of a tile in quarters,
 * it fails the whole (`stats.ok`). A part's buffers may be handed over before the next step.
 * `facts` reach past the tile's edge (seams.ts `factsRound`), as far as they are at hand.
 * `buildings` are the tile's own (assemble.ts), in the tile's frame: they replace what the importer
 * would read, so a sheet's rules decide them here too. Those `beside` the tile, in the same frame,
 * are not drawn: a garage goes by its neighbours, a plant keeps off them. No building shapes the streets, the
 * ground or a track.
 * `cores`: what an earlier build of the tile left (`Core`, `Summary`); `facts` may be missing if every block
 * has one. */
export function* detailParts(
  frame: TileFrame,
  facts: TileFacts | undefined,
  buildings: readonly ContextAreaFeature[],
  heightAt: HeightAt,
  options: DetailOptions,
  beside: readonly ContextAreaFeature[] = [],
  cores: Cores = {},
): Generator<DetailPart | undefined, DetailStats> {
  const stats = newStats();
  const started = performance.now();
  for (const quarter of options.quarters ?? [undefined]) {
    let made = 0;
    const block = quarter ?? 0;
    const given = cores.given?.get(block);
    const steps = counted(
      stats,
      given && isLocal(options)
        ? givenBlock(frame, given, buildings, beside, options, quarter, stats)
        : blockParts(frame, facts, buildings, heightAt, options, beside, quarter, stats, {
            kept: cores.kept?.get(block),
            keep: (core) => cores.keep?.(block, core),
            handOver: cores.handOver && ((summary) => cores.handOver!(block, summary)),
          }),
    );
    let step = steps.next();
    for (; !step.done; step = steps.next()) {
      // Of a layer that is made in two parts the first counts, or the one that is asked for.
      if (step.value && !step.value.rest === firstOf(options, step.value.name)) made++;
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
  cores: {
    kept: Core | undefined;
    keep(core: Core): void;
    handOver: ((summary: CutSummary) => void) | undefined;
  },
): Generator<DetailPart | undefined, boolean> {
  const { errors } = stats;
  const times = timer(stats);
  // The block's city: what an earlier build left, or imported now.
  let core: Core | Notes | undefined = cores.kept;
  if (!core) {
    if (!facts) throw new Error('nothing to import the near detail from');
    core = yield* coreOf(frame, facts, options, quarter, times.stage);
  }
  errors.push(...core.errors);
  if (core.lasting) stats.lasting = (stats.lasting ?? 0) + core.lasting;
  for (const [name, n] of Object.entries(core.counts)) times.count(name, n);
  stats.lanes = eachOnce([...stats.lanes, ...core.streets]);
  const sum = stats.osm as unknown as Record<string, number> | undefined;
  if (sum) for (const [name, n] of Object.entries(core.osm)) sum[name]! += n as number;
  else stats.osm = { ...core.osm };
  if (!('city' in core)) return false;
  // One that went without something for want of room may come out whole the next time.
  const lasts = core.errors.length === core.lasting;
  if (!cores.kept && lasts) cores.keep(core);
  // Not between the compile and this: an edit that stops the build here finds the city.
  yield;
  const place = placeOf(frame, core.city.geo!);
  const bench = benchOf(frame, quarter, place, stats, times);
  const houses = housesOf(frame, core.region.read, place, buildings, beside, quarter);
  if (core.left?.cells === options.cells && isEdit(options)) {
    yield* editWork(bench, houses, core, core.left, options);
    return true;
  }
  const streets = yield* streetsWork(bench, core, heightAt, options);
  yield* localWork(bench, houses, core, streets, options, (summary) => {
    if (!lasts) return;
    const airside = copyOf(streets.drawn.airside);
    const { cells } = options;
    cores.keep({ ...core, left: { cells, terrain: streets.land.terrain!, summary, airside } });
    if (!cores.handOver || core.counts.streetless) return;
    const own = bench.attempt('core: cut summary', () =>
      cutSummary(streets.city, summary, houses, bench),
    );
    if (own) bench.attempt('core: hand over summary', () => cores.handOver!(own));
  });
  return true;
}

/** An airport's paving for a packer, or to keep while a packer has the other: what is packed leaves this
 * thread, and its numbers with it (pack.ts `done`). Of all that is kept (`Left`) this alone is packed as it
 * is: the ground is text, and of the summary only numbers are read. */
const copyOf = (paved: Geometry['airside']): Geometry['airside'] =>
  paved?.map(({ kind, geometry }) => ({ kind, geometry: geometry.clone() }));

/** Whether it asks for no more than an edit of a building does (near-rebuild.ts `nearEdit`). */
const isEdit = (asked: Asked) =>
  asked.layers.every((name) => ['buildings', 'airport'].includes(name) || !firstOf(asked, name));

/** The parts that an edit of a building makes of a block, from what the last build has `left`: no stage of
 * `streetsWork` runs. A footbridge is still made of the live network, and goes by its heights: these are
 * worked out in here, without all that the streets make of them. */
function* editWork(
  bench: Bench,
  houses: Houses,
  core: Core,
  { terrain, summary, airside }: Left,
  options: DetailOptions,
): Generator<DetailPart | undefined> {
  const land: CityGeometry = { ...core.city, terrain };
  yield* buildingsWork(bench, houses, summary, options);
  const drawn = withRoundaboutIslands(land);
  const { source, rendered } = withHouses(bench, land, drawn, houses);
  if (secondOf(options, 'bridges')) {
    yield;
    const city = paintedCity(viewOf(core.compiled));
    const heights = bench.attempt('bridges: footbridges, the heights they go by', () =>
      cityHeights(city, withWaters(drawn, core.waters)),
    );
    yield;
    if (heights) yield footbridgesPart(bench, city, rendered, heights);
  }
  if (firstOf(options, 'airport')) {
    const { airside: field } = viewOf(core.compiled);
    yield airportPart(bench, field, source, rendered, summary.terrain, copyOf(airside));
  }
  countAll(bench, source, rendered, houses);
}

/** A city as it is drawn, with the water beside its block as well: for the heights. */
function withWaters(rendered: CityGeometry, waters: readonly ContextFeature[]): CityGeometry {
  const known = new Set(waters.map(({ ref }) => ref));
  const features = (rendered.context?.features ?? []).filter(({ ref }) => !known.has(ref));
  const made = {
    ...rendered,
    context: { ...rendered.context, features: [...features, ...waters] },
  };
  copiedFrom(made, asMapped(rendered));
  return made;
}

/** The city with its buildings: as it is `mapped`, as its sheets drew them (`source`), and as it is drawn.
 * `drawn`: the land as it is drawn. */
function withHouses({ stage }: Bench, land: CityGeometry, drawn: CityGeometry, houses: Houses) {
  const mapped: CityGeometry = {
    ...land,
    context: { ...land.context, features: [...land.context!.features, ...houses.all] },
  };
  // A garage is lower than what it was taken for, and what stands beside it goes by that.
  const source = stage('core: unlabelled garages', () => withUnlabelledGarages(mapped));
  const rendered = withRoundaboutIslands(source);
  // A footbridge stands on the paths as they are drawn.
  copiedFrom(rendered, drawn);
  return { mapped, source, rendered };
}

/** What is said of a block's city, whatever is made of it. */
function countAll({ count }: Bench, source: CityGeometry, rendered: CityGeometry, houses: Houses) {
  count('features', rendered.context?.features.length ?? 0);
  count('roads', Object.keys(source.roads ?? {}).length);
  count('buildings', houses.count);
  count('walkLinks', Object.keys(source.walk?.links ?? {}).length);
  count('railTracks', Object.keys(source.rail?.tracks ?? {}).length);
}

/** The second part of the bridges: they end at a building that is as high as their deck. */
function footbridgesPart(
  { attempt, count, cut, packing, part }: Bench,
  city: CompiledCity,
  rendered: CityGeometry,
  heights: Heights,
): DetailPart {
  const packer = packing();
  const footbridges = attempt('bridges: footbridges', () =>
    buildFootbridges(city, rendered, heights),
  );
  if (footbridges) packer.add('bridges', cut(footbridges.group), undefined, 'deck');
  const {
    links = 0,
    coveredLinks = 0,
    rampLinks = 0,
    handrailLinks = 0,
  } = footbridges?.counts ?? {};
  count('footbridges', links + coveredLinks + rampLinks + handrailLinks);
  return { ...part('bridges', packer), rest: true };
}

/** An airport: what is `paved` of it, its terminals' sides and jet bridges, and its lights. */
function airportPart(
  { attempt, count, cut, packing, part }: Bench,
  airside: CompiledCity['airside'],
  source: CityGeometry,
  rendered: CityGeometry,
  terrain: Terrain,
  paved: Geometry['airside'],
): DetailPart {
  const groundAt = (x: number, y: number) => terrain.groundAt(x, y);
  const packer = packing();
  for (const { kind, geometry: shape } of paved ?? []) {
    const material = new MeshLambertMaterial({
      color: 0xffffff,
      side: DoubleSide,
      vertexColors: true,
    });
    setGroundTier(material, groundTier[kind]);
    packer.add('airport', cut(meshOf(shape, material)), undefined, 'airside');
  }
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
  return part('airport', packer);
}

/** What the streets of a block leave to the stages after them: how things lie, without a house. */
interface Streets {
  /** The network as it is painted. */
  city: CompiledCity;
  /** The imported city on the tile's ground. */
  land: CityGeometry;
  /** `land` as it is drawn. */
  rendered: CityGeometry;
  heights: Heights;
  /** Where the ground is open: over a railway's cutting, or a tunnel's ramp. */
  opened(p: Vec2): boolean;
  /** The traffic lights, and what is paved of an airport. */
  drawn: Pick<Geometry, 'heads' | 'supports' | 'airside'>;
  /** The lamps and signs, as if there were neither houses nor trees; none without a street. */
  placed: ReturnType<typeof placeStreet> | undefined;
}

/** Makes the parts of a block that will be hosted: the streets, the ground, the railways, and of the bridges
 * the tunnels, slabs and piers. THESE STAGES GET NO BUILDING, nor does the import or the compile before
 * them: buildings are of mixed licences, and nothing that is hosted may be shaped by one. So a street, a
 * path or a kerb goes on through a house that is mapped across it, and the ground lies under a house as it
 * lies beside it. What a house changes is made after them, in `localWork`. */
function* streetsWork(
  bench: Bench,
  core: Core,
  heightAt: HeightAt,
  options: DetailOptions,
): Generator<DetailPart | undefined, Streets> {
  const { stage, spent, attempt, attemptAll, failed, count, packing, part, cut } = bench;
  const { frame, place, own, limits, inBlock } = bench;
  const { waters } = core;
  const wanted = (name: DetailLayer) => firstOf(options, name);

  const { read } = core.region;
  const { tile } = frame;
  const [tx, ty] = [tile.x * EXTENT, tile.y * EXTENT];
  const cellU = EXTENT / options.cells;
  const grid0 = stage('core: terrain grid', () =>
    detailTerrain(frame, heightAt, options.cells, place, [
      Math.floor((read[0] - tx) / cellU),
      Math.floor((read[1] - ty) / cellU),
      Math.ceil((read[2] - tx) / cellU),
      Math.ceil((read[3] - ty) / cellU),
    ]),
  );
  const land: CityGeometry = { ...core.city, terrain: grid0 };
  const geo = core.city.geo!;
  const city = paintedCity(viewOf(core.compiled));
  const rendered = withRoundaboutIslands(land);
  const features = rendered.context?.features ?? [];
  const palette = mapPalettes.light;

  // Roads and heights: one generator in the app, timed between its yields (after the heights; then
  // its last five: junctions, places and signals, context, draped surfaces, markings). The heights
  // need the water beside the block as well, which nothing after them sees, and nothing after them
  // needs the land.
  const early = withWaters(rendered, waters);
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
  spent('core: heights and graded ground', took[0]!);
  spent(
    'streets: road and junction surfaces',
    took.slice(1, last - 4).reduce((all, ms) => all + ms, 0),
  );
  spent('streets: places and signals', took[last - 4]! + took[last - 3]!);
  spent('streets: surfaces draped on terrain', took[last - 2]!);
  spent('streets: markings', took[last - 1]! + took[last]!);
  const heights = geometry.heights,
    terrain = heights.terrain;

  const elements = new Map<Object3D, string>();
  const lambert = (colour: number) => new MeshLambertMaterial({ color: colour, side: DoubleSide });
  // What is driven on is ready, and goes ahead of what takes longer.
  if (wanted('streets')) {
    const packer = packing();
    const asphalt = lambert(style.asphalt);
    asphalt.map = surfaceTexture('asphalt');
    packer.add('streets', cut(meshOf(geometry.surfaces, asphalt)));
    const paint = new MeshLambertMaterial({
      color: 0xffffff,
      side: DoubleSide,
      vertexColors: true,
    });
    thinPaint(paint);
    packer.add('streets', cut(meshOf(definite(geometry.markings), paint)));
    packer.add(
      'streets',
      cut(meshOf(geometry.crossings, lambert(markingThemes[cityMarkingTheme(land)].colors.stop))),
    );
    const places = meshOf(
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
  yield;

  // The kerbs, and the lamps and signs beside them: placed once for both layers.
  const hasRoads = Object.keys(land.roads ?? {}).length > 0;
  const placed =
    hasRoads && (wanted('streets') || wanted('decor'))
      ? yield* attemptAll(
          wanted('streets') ? 'streets: kerbs' : 'decor: lamps and signs, placement',
          () => placeStreetParts(city, land, []),
        )
      : undefined;
  if (hasRoads && !placed && wanted('streets') && wanted('decor'))
    failed('decor', 'lamps and signs, made with the kerbs');
  if (wanted('streets')) {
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
      packer.add('streets', cut(meshOf(shape, lambert(colour))), undefined, 'walk');
    const lots = attempt('streets: parking', () => lotGeometry(city, rendered, terrain));
    const strips = attempt('streets: parking', () => stripGeometry(city, rendered, heights));
    if (lots)
      packer.add(
        'streets',
        cut(meshOf(lots.surface, lambert(palette.context.parking))),
        undefined,
        'lot',
      );
    if (strips) {
      packer.add(
        'streets',
        cut(meshOf(strips.surface, lambert(style.context.parking))),
        undefined,
        'lot',
      );
      packer.add('streets', cut(meshOf(strips.paint, lambert(style.stall))));
    }
    yield;
    if (placed)
      attempt('streets: kerbs', () => {
        const { minX, minY, maxX, maxY } = limits;
        const round: Box = [minX - KERB_M, minY - KERB_M, maxX + KERB_M, maxY + KERB_M];
        const near = placed.curbs.filter(({ points }) => meets(boxOf(points), round));
        const shape = buildCurbs(near, city, heights);
        // As `buildStreet` makes them: without the shadows on them.
        packer.add('streets', cut(new Mesh(shape, lambertOneSided(KERB_COLOUR))));
      });
    yield { ...part('streets', packer), rest: true };
  }

  // The ground: the terrain mesh cut to the block, with the land cover cut into it.
  if (wanted('ground')) {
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
      const surroundings = meshOf(withSkirt(cover.opaque, ring), material);
      surroundings.renderOrder = 3;
      yield part('ground', packing().add('ground', surroundings, undefined, 'surroundings'));
    }
  }

  if (wanted('bridges')) {
    const packer = packing();
    elements.set(tunnels.group, 'deck');
    elements.set(tunnels.mouths, 'other');
    packer.add('bridges', cut(tunnels.group), elements);
    packer.add('bridges', cut(meshOf(geometry.slabs, lambert(0x899b99), true)));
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
    count('piers', standing.length);
    yield part('bridges', packer);
  }
  if (wanted('rail')) {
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

  const { heads, supports, airside } = geometry;
  return {
    ...{ city, land, rendered, heights, placed },
    opened: (p) => rail.inCutting(p) || tunnels.open(p),
    drawn: { heads, supports, airside },
  };
}

/** Makes the parts of a block that hang on its houses: the footbridges, the water, the plants, an airport and
 * the decor, still of the live network, and by a `Summary` of it the buildings and what may stand on them
 * (near-buildings.ts). None of it is hosted. */
function* localWork(
  bench: Bench,
  houses: Houses,
  core: Core,
  streets: Streets,
  options: DetailOptions,
  told: (summary: Summary) => void,
): Generator<DetailPart | undefined> {
  const { stage, attempt, attemptAll, failed, count, packing, part, cut } = bench;
  const { frame, toOwn, toTile, toWorld, inBlock, centre, extent } = bench;
  const { city, land, heights, opened, drawn } = streets;
  const { terrain } = heights;
  const wanted = (name: DetailLayer) => firstOf(options, name);
  const inTile = (p: Vec2) => holds(boxOfUnit(frame.tile), settled(toWorld(p)));
  const geo = land.geo!;
  const palette = mapPalettes.light;
  const groundAt = (x: number, y: number) => terrain.groundAt(x, y);
  const elements = new Map<Object3D, string>();

  const { mapped, source, rendered } = withHouses(bench, land, streets.rendered, houses);
  const features = rendered.context?.features ?? [];

  const names = localLayers.filter((name) => secondOf(options, name));
  const summary = attempt(`${names[0] ?? 'core'}: what it needs of the streets`, () =>
    summaryOf(city, rendered, heights, core.region, houses),
  );
  if (summary) {
    told(summary);
    yield* buildingsWork(bench, houses, summary, options);
  } else for (const name of names.slice(1)) failed(name, 'made of the same');

  let water: ReturnType<typeof buildWater> | undefined;
  if (wanted('water')) {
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

  // Low plants keep off what the tile's own buildings stand on.
  const density = wanted('greenery')
    ? attempt('greenery: built density', () =>
        builtDensity(features.filter((f) => !(f.kind === 'area' && houses.beside.has(f.ref)))),
      )
    : undefined;
  // A lamp gives way to a tree.
  const needsTrees = wanted('trees') || wanted('greenery') || wanted('decor');
  const planted = needsTrees
    ? yield* attemptAll('trees: placement', () =>
        treesToEdge(city, treeContext(mapped), toTile, toOwn, frame.sideM / 2, inTile),
      )
    : undefined;
  const clearance = needsTrees
    ? stage('trees: placement', () => vegetationClearance(city, source, true))
    : () => true;
  const clear = (p: Vec2, radius: number, mappedTree = false) =>
    clearance(p, radius, mappedTree) && !opened(p);
  const look: TreeLook = {
    weights: mixWeights(firstVisual, geo.origin),
    season: foliageSeason(firstVisual, geo.origin),
    colour: firstVisual.foliageColour,
    variation: firstVisual.colourVariation,
    castShadow: true,
    seasonal: firstVisual.seasonalTrees,
  };
  const season = look.season;
  let trees: NonNullable<typeof planted>['trees'] = [];
  if (planted) {
    yield;
    const kept = planted.trees.filter((t) =>
      clear(t.pos, t.crownM / 2, t.source === 'osm' || t.source === 'row'),
    );
    // The banks get what the block itself leaves of the app's most trees, and are planted in it alone:
    // those of its margin would take it all in steep country.
    const own = planted.trees.filter((t) => t.source !== 'osm' && inBlock(t.pos)).length;
    const banks =
      attempt('trees: placement', () =>
        slopeTrees(
          terrain,
          features,
          (p, radius) => inBlock(p) && clear(p, radius),
          kept,
          Math.max(0, treeCap - own),
        ),
      ) ?? [];
    // Only the block's own: what stands past its edge is the next one's to plant.
    trees = kept.concat(banks).filter((tree) => inBlock(tree.pos));
    count('trees', trees.length);
    yield;
  }
  if (wanted('trees') && planted) {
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

  if (secondOf(options, 'bridges')) yield footbridgesPart(bench, city, rendered, heights);

  if (wanted('greenery')) {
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

  if (wanted('airport'))
    yield airportPart(bench, city.airside, source, rendered, terrain, drawn.airside);

  if (wanted('decor')) {
    const packer = packing();
    const furniture = planted && streets.placed;
    if (furniture) {
      const lamps = stage('decor: lamps, given way', () =>
        lampsLeft(furniture.lamps, houses.all, planted.trees),
      );
      const street = attempt('decor: lamps and signs, meshes', () => {
        // The kerbs went with the streets.
        const made = buildStreet({ ...furniture, lamps, curbs: [] }, city, heights);
        made.curbs.removeFromParent();
        made.signs.add(buildBeacons(city, rendered, heights));
        return made;
      });
      if (street) {
        packer.add('decor', cut(street.group), undefined, 'furniture');
        count('lamps', lamps.length);
      }
      const signals = signalMeshes(drawn.supports, drawn.heads);
      if (signals) packer.add('decor', cut(signals), undefined, 'furniture');
      if (signals) count('signalHeads', drawn.heads.length);
    }
    yield part('decor', packer);
  }

  countAll(bench, source, rendered, houses);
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
