// Prototype (not for main): the near detail of one tile, built in a worker by the app's own
// importer and generators. The tile's facts become OSM-shaped data (osm.ts), the importer makes a
// city of them, and the generators that draw a bundled city draw this one: streets, the graded
// ground, water, trees, roofs, rails, an airfield and street furniture. Every stage is timed, and
// what it draws is handed over by layer (pack.ts). Called as `Scene3D.buildCity` calls them
// (src/render3d/scene.ts), without what follows the camera or the clock.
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
import { project } from '../../src/importers/osm/project';
import { compile } from '../../src/network/compile';
import { withAllotmentAreas, allotmentLayouts } from '../../src/render/allotments';
import { withRoundaboutIslands } from '../../src/render/islands';
import { firstVisual, foliageSeason, mixWeights } from '../../src/render/lighting';
import { paintedCity } from '../../src/render/road-paint';
import { placeStreetParts, treeContext } from '../../src/render/street';
import { withoutStructureOutlines } from '../../src/render/structures';
import { mapPalettes, markingThemes, style } from '../../src/render/style';
import { placeTreesParts, treeCap, vegetationClearance } from '../../src/render/vegetation';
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
import { buildGeometryParts } from '../../src/render3d/geometry';
import { greeneryParts } from '../../src/render3d/greenery';
import { groundTier, setGroundTier } from '../../src/render3d/ground-depth';
import { groveDensity, modelShrub } from '../../src/render3d/ground-cover';
import { groveTrees } from '../../src/render3d/groves';
import { guessedRoofs } from '../../src/render3d/guessed-roofs';
import { buildLandforms } from '../../src/render3d/landforms';
import { asMapped } from '../../src/render3d/mapped-source';
import { buildBeacons, thinPaint } from '../../src/render3d/markings';
import { pitchMarkings } from '../../src/render3d/pitches';
import { buildPower } from '../../src/render3d/power';
import { buildRail } from '../../src/render3d/rail';
import { roofRegion } from '../../src/render3d/roof-finish';
import { rooftopProps } from '../../src/render3d/rooftops';
import { signalMountM, signalRotationY } from '../../src/render3d/signals';
import { slopeTrees } from '../../src/render3d/slopes';
import { lotGeometry } from '../../src/render3d/stalls';
import { buildStreet } from '../../src/render3d/street';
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
import type { City, ContextAreaFeature } from '../../src/schema/city';
import type { HeightAt } from './ground';
import { tileOsm, tileRing, type OsmCounts, type TileFacts } from './osm';
import { EXTENT, lonLatToUnit, toLocal, type TileFrame } from './overture';
import { Packer, type LayerSize, type PackedLayer } from './pack';
import { withSkirt } from './skirt';

// The scene's origin moves (scene-frame.ts): a tree's leaf colour comes from its place in its tile.
treeSeedOwn.value = 1;

/** The layers of a tile's detail, in the order they are listed and switched. */
export const detailLayers = [
  'streets',
  'ground',
  'buildings',
  'trees',
  'greenery',
  'water',
  'bridges',
  'rail',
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
}

export interface DetailStats {
  ok: boolean;
  /** Why there is no detail, or what a layer failed with. */
  errors: string[];
  /** Milliseconds a stage, named `layer: what`. */
  stages: Record<string, number>;
  sizes: Record<string, LayerSize>;
  totalMs: number;
  osm?: OsmCounts;
  counts: Record<string, number>;
}

export interface Density {
  data: Uint8Array;
  width: number;
  height: number;
  /** As `BuiltDensity.rect`, in the detail's frame. */
  rect: [number, number, number, number];
}

export interface Detail {
  layer?: PackedLayer;
  transfer: Transferable[];
  stats: DetailStats;
  /** Where the detail's frame starts in the tile's: the importer centres its own. */
  offset: Vec2;
  density?: Density;
}

const run = <T>(parts: Generator<unknown, T>): T => {
  for (;;) {
    const next = parts.next();
    if (next.done) return next.value;
  }
};

/** The app's terrain grid over the tile and a margin, its nodes on a lattice every tile shares
 * (so two tiles agree along their edge), in the detail's frame. */
function detailTerrain(
  frame: TileFrame,
  heightAt: HeightAt,
  cells: number,
  offset: Vec2,
): NonNullable<City['terrain']> {
  const margin = 3;
  const cellU = EXTENT / cells,
    cellM = frame.sideM / cells,
    size = cells + 2 * margin + 1;
  const u0 = frame.cx - EXTENT / 2 - margin * cellU,
    v0 = frame.cy - EXTENT / 2 - margin * cellU;
  const metres = new Float32Array(size * size);
  let low = Infinity;
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) {
      const h = heightAt(u0 + c * cellU, v0 + r * cellU);
      metres[r * size + c] = h;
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
  const origin = -frame.sideM / 2 - margin * cellM;
  return {
    source: 'Mapterhorn (prototype)',
    originM: { x: origin - offset.x, y: origin - offset.y },
    cellM,
    cols: size,
    rows: size,
    baseM,
    heights: btoa(binary),
  };
}

const PIER_COLOUR = 0x95a29c;

/** The near detail of a tile. `buildings` are the tile's own (assemble.ts), in the tile's frame:
 * they replace what the importer would read, so a sheet's rules decide them here too. */
export function buildDetail(
  frame: TileFrame,
  facts: TileFacts,
  buildings: readonly ContextAreaFeature[],
  heightAt: HeightAt,
  options: DetailOptions,
): Detail {
  const started = performance.now();
  const stages: Record<string, number> = {};
  const errors: string[] = [];
  const counts: Record<string, number> = {};
  const wanted = new Set<string>(options.layers);
  const stats: DetailStats = { ok: false, errors, stages, sizes: {}, totalMs: 0, counts };
  const stage = <T>(name: string, work: () => T): T => {
    const start = performance.now();
    try {
      return work();
    } finally {
      stages[name] = (stages[name] ?? 0) + performance.now() - start;
    }
  };
  /** A stage whose failure costs its layer only. */
  const attempt = <T>(name: string, work: () => T): T | undefined => {
    try {
      return stage(name, work);
    } catch (error) {
      errors.push(`${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      return undefined;
    }
  };
  const finish = (detail: Omit<Detail, 'stats'>): Detail => {
    stats.totalMs = performance.now() - started;
    return { ...detail, stats };
  };

  // Facts to a city.
  const osm = stage('core: facts as OSM data', () =>
    tileOsm(frame, facts, { landCover: options.landCover }),
  );
  stats.osm = osm.counts;
  // The tile as a box, not a ring: a ring's import removes the minor streets it cuts back to
  // their junctions (TASK-198), which would leave a gap along every tile's edge.
  const corners = tileRing(frame.tile);
  const lons = corners.map((corner) => corner[0]),
    lats = corners.map((corner) => corner[1]);
  const importOptions = {
    importerVersion: 'globe-prototype',
    bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)] as [
      number,
      number,
      number,
      number,
    ],
    terrain: false,
    busStops: true,
  };
  type Imported = ReturnType<typeof importOsmData>;
  const tryImport = (data: typeof osm.data): Imported => {
    try {
      return importOsmData(data, importOptions);
    } catch (error) {
      return {
        ok: false,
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
  const problemOf = (result: Imported) =>
    result.ok ? undefined : result.diagnostics.findLast((d) => d.severity === 'error');
  const brief = (result: Imported) => {
    const problem = problemOf(result);
    return `${problem?.code}: ${problem?.message.split('\n').slice(0, 2).join(' ').slice(0, 260)}`;
  };
  let imported = stage('core: import', () => tryImport(osm.data));
  if (!imported.ok && problemOf(imported)?.code !== 'osm_no_drivable_ways') {
    // The importer was written for OSM extracts and stops on some tiles. Once more without the
    // car parks (their driveways are the usual cause); failing that, the tile without streets.
    const parking = (tag: Record<string, string | undefined>) =>
      tag.amenity === 'parking' ||
      tag.amenity === 'parking_space' ||
      tag.amenity === 'parking_entrance' ||
      tag.parking !== undefined;
    const lean = {
      ...osm.data,
      node: osm.data.node.map((node) => (parking(node.tag) ? { ...node, tag: {} } : node)),
      way: osm.data.way.filter((way) => !parking(way.tag)),
      relation: osm.data.relation.filter((relation) => !parking(relation.tag)),
    };
    const again = stage('core: import', () => tryImport(lean));
    if (again.ok) {
      errors.push(`import: car parks left out after ${brief(imported)}`);
      counts.withoutParking = 1;
      imported = again;
    }
  }
  let source: City;
  if (imported.ok) source = imported.city;
  else {
    if (problemOf(imported)?.code !== 'osm_no_drivable_ways') {
      errors.push(`import: streets and rails left out after ${brief(imported)}`);
      counts.streetless = 1;
    }
    // No street in the tile: the land alone.
    const geo = project(osm.data, importOptions, []);
    if (typeof geo === 'string') {
      errors.push(`import: ${geo}`);
      return finish({ transfer: [], offset: { x: 0, y: 0 } });
    }
    const [west, south, east, north] = geo.bbox;
    const ring = corners.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
    const positions = new Map(osm.data.node.map((node) => [node.id, lonLatToLocal(geo, node)]));
    source = {
      schemaVersion: 3,
      version: 0,
      name: 'Overture tile',
      drivingSide: 'right',
      geo,
      markingTheme: 'de',
      nodes: {},
      roads: {},
      places: {},
      nextId: 1,
      context: {
        features: stage('core: import', () =>
          importContext(
            osm.data,
            positions,
            {
              min: lonLatToLocal(geo, { lon: west, lat: north }),
              max: lonLatToLocal(geo, { lon: east, lat: south }),
              ring: [...ring, ring[0]!],
            },
            [],
            true,
          ),
        ),
      },
    } as City;
    counts.roadless = 1;
  }
  const geo = source.geo!;
  geo.source.attribution =
    '© OpenStreetMap contributors, Overture Maps Foundation (https://docs.overturemaps.org/attribution)';
  const at = lonLatToUnit(geo.origin.lon, geo.origin.lat);
  const offset = toLocal(frame, at);
  source.terrain = stage('core: terrain grid', () =>
    detailTerrain(frame, heightAt, options.cells, offset),
  );
  // The tile's own buildings, as its sheets drew them.
  const moved = buildings.map((feature) => {
    const move = (rings: Vec2[][]) =>
      rings.map((ring) => ring.map((p) => ({ x: p.x - offset.x, y: p.y - offset.y })));
    return {
      ...feature,
      rings: move(feature.rings),
      ...(feature.parts && {
        parts: feature.parts.map((part) => ({ ...part, rings: move(part.rings) })),
      }),
    };
  });
  source.context = {
    ...source.context,
    features: [
      ...(source.context?.features ?? []).filter(
        (f) => !(f.kind === 'area' && f.class === 'building'),
      ),
      ...moved,
    ],
  };
  const compiled = stage('core: network compile', () => compile(source));
  if (!compiled.ok) {
    errors.push(`compile: ${compiled.diagnostics.find((d) => d.severity === 'error')?.code}`);
    return finish({ transfer: [], offset });
  }
  const city = paintedCity(compiled.compiled);
  source = stage('buildings: unlabelled garages', () => withUnlabelledGarages(source));
  const rendered = withRoundaboutIslands(source);
  const features = rendered.context?.features ?? [];
  const palette = mapPalettes.light;

  // Roads, buildings and heights: one generator in the app, timed between its yields (after the
  // heights; then its last five: junctions, places and signals, context, draped surfaces, markings).
  const parts = buildGeometryParts(city, rendered, true, palette);
  const marks = [performance.now()];
  let geometry;
  for (;;) {
    const next = parts.next();
    if (next.done) {
      geometry = next.value;
      break;
    }
    marks.push(performance.now());
  }
  const end = performance.now(),
    last = marks.length - 1;
  stages['core: heights and graded ground'] = marks[1]! - marks[0]!;
  stages['streets: road and junction surfaces'] = marks[last - 4]! - marks[1]!;
  stages['streets: places and signals'] = marks[last - 3]! - marks[last - 4]!;
  stages['buildings: walls and roofs on graded ground'] = marks[last - 2]! - marks[last - 3]!;
  stages['streets: surfaces draped on terrain'] = marks[last - 1]! - marks[last - 2]!;
  stages['streets: markings'] = end - marks[last - 1]!;
  const heights = geometry.heights,
    terrain = heights.terrain;
  const groundAt = (x: number, y: number) => terrain.groundAt(x, y);

  const half = frame.sideM / 2;
  const inTile = (p: Vec2) => Math.abs(p.x + offset.x) <= half && Math.abs(p.y + offset.y) <= half;

  const packer = new Packer();
  const elements = new Map<Object3D, string>();
  const lambert = (colour: number) => new MeshLambertMaterial({ color: colour, side: DoubleSide });
  const mesh = (shape: BufferGeometry, material: Material, shadow = false) => {
    const made = new Mesh(shape, material);
    made.receiveShadow = true;
    made.castShadow = shadow;
    return made;
  };

  // Rail and tunnels come first: they open the ground.
  const rail = stage('rail: tracks and structures', () => buildRail(city, rendered, heights));
  openGround(terrain, rail.openedGround);
  const tunnels = stage('bridges: tunnels', () => buildTunnels(city, heights, rail.heights));
  if (wanted.has('rail')) {
    elements.set(rail.group, 'rail');
    packer.add('rail', rail.group, elements);
    if (rail.heights) {
      const catenary = attempt('rail: overhead wires', () =>
        buildCatenary(city, heights, rail.heights, trackRise(city, rail.heights!)),
      );
      if (catenary) packer.add('rail', catenary.group, elements, 'rail');
    }
  }
  if (wanted.has('bridges')) {
    elements.set(tunnels.group, 'deck');
    elements.set(tunnels.mouths, 'other');
    packer.add('bridges', tunnels.group, elements);
  }

  if (wanted.has('streets')) {
    const asphalt = lambert(style.asphalt);
    asphalt.map = surfaceTexture('asphalt');
    packer.add('streets', mesh(geometry.surfaces, asphalt));
    const paint = new MeshLambertMaterial({
      color: 0xffffff,
      side: DoubleSide,
      vertexColors: true,
    });
    thinPaint(paint);
    packer.add('streets', mesh(geometry.markings, paint));
    packer.add(
      'streets',
      mesh(geometry.crossings, lambert(markingThemes[cityMarkingTheme(source)].colors.stop)),
    );
    const places = mesh(
      geometry.places,
      new MeshLambertMaterial({ color: 0xffffff, side: DoubleSide, vertexColors: true }),
    );
    places.name = 'places';
    setGroundTier(places.material, groundTier.places);
    packer.add('streets', places, undefined, 'place');
    const walk = attempt('streets: footpaths', () =>
      run(buildWalkParts(city, rendered, heights, tunnels.rings)),
    );
    if (walk) {
      packer.add(
        'streets',
        mesh(walk.sidewalks, lambert(palette.walk.sidewalk)),
        undefined,
        'walk',
      );
      packer.add('streets', mesh(walk.footways, lambert(palette.walk.footway)), undefined, 'walk');
      packer.add('streets', mesh(walk.steps, lambert(palette.walk.steps)), undefined, 'walk');
    }
    const lots = attempt('streets: parking', () => lotGeometry(city, rendered, terrain));
    const strips = attempt('streets: parking', () => stripGeometry(city, rendered, heights));
    if (lots)
      packer.add('streets', mesh(lots.surface, lambert(palette.context.parking)), undefined, 'lot');
    if (strips) {
      packer.add('streets', mesh(strips.surface, lambert(style.context.parking)), undefined, 'lot');
      packer.add('streets', mesh(strips.paint, lambert(style.stall)));
    }
  }
  if (wanted.has('bridges')) {
    packer.add('bridges', mesh(geometry.slabs, lambert(0x899b99), true));
    if (geometry.piers.length) {
      const transform = new Object3D();
      const piers = new InstancedMesh(
        new BoxGeometry(1.2, 1, 1.2),
        new MeshLambertMaterial({ color: PIER_COLOUR }),
        geometry.piers.length,
      );
      geometry.piers.forEach((pier, i) => {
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
    if (footbridges) packer.add('bridges', footbridges.group, undefined, 'deck');
    counts.piers = geometry.piers.length;
  }

  // Trees and street furniture are placed together: a lamp gives way to a tree.
  const mapped = asMapped(source);
  const needsTrees = wanted.has('trees') || wanted.has('greenery') || wanted.has('decor');
  const placed = needsTrees
    ? attempt('trees: placement', () => run(placeTreesParts(city, treeContext(mapped))))
    : undefined;
  const furniture =
    placed && wanted.has('decor') && Object.keys(source.roads ?? {}).length
      ? attempt('decor: lamps and signs, placement', () =>
          run(placeStreetParts(city, mapped, placed.trees)),
        )
      : undefined;
  const clearance = stage('trees: placement', () => vegetationClearance(city, source, true));
  const clear = (p: Vec2, radius: number, mappedTree = false) =>
    clearance(p, radius, mappedTree) && !rail.inCutting(p) && !tunnels.open(p);
  const origin = geo.origin;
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
    const kept = placed.trees.filter((t) =>
      clear(t.pos, t.crownM / 2, t.source === 'osm' || t.source === 'row'),
    );
    const banks =
      attempt('trees: placement', () =>
        slopeTrees(
          terrain,
          features,
          clear,
          kept,
          Math.max(0, treeCap - (placed.trees.length - placed.counts.osm)),
        ),
      ) ?? [];
    // Only the tile's own: what stands past its edge is the next tile's to plant.
    trees = kept.concat(banks).filter((tree) => inTile(tree.pos));
    counts.trees = trees.length;
  }
  if (wanted.has('trees') && trees.length) {
    const vegetation = attempt('trees: meshes', () =>
      buildVegetation(trees, (p) => terrain.groundAt(p.x, p.y), look),
    );
    if (vegetation) {
      // The model city's crowns in place of the kits' (the branched trees near the camera follow
      // it frame by frame in the app and are left out here).
      if (options.crowns === 'model')
        attempt('trees: crowns', () =>
          crownTwins(vegetation.group, season === 'winter').show(true),
        );
      packer.add('trees', vegetation.group, undefined, 'tree');
    }
  }
  if (furniture) {
    const street = attempt('decor: lamps and signs, meshes', () => {
      const made = buildStreet(furniture, city, heights);
      made.signs.add(buildBeacons(city, rendered, heights));
      return made;
    });
    if (street) {
      // The kerbs belong to the street's surface.
      street.curbs.removeFromParent();
      if (wanted.has('streets')) packer.add('streets', street.curbs);
      packer.add('decor', street.group, undefined, 'furniture');
      counts.lamps = furniture.lamps.length;
    }
    const transform = new Object3D();
    const supports = geometry.supports,
      heads = geometry.heads;
    if (heads.length) {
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
        const to = new Vector3(
          support.end.x,
          support.end.height + support.clearanceM,
          support.end.y,
        );
        const direction = to.clone().sub(from);
        transform.position.copy(from).add(to).multiplyScalar(0.5);
        transform.quaternion.setFromUnitVectors(
          new Vector3(0, 1, 0),
          direction.clone().normalize(),
        );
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
      packer.add('decor', new Group().add(poles, arms, boxes), undefined, 'furniture');
      counts.signalHeads = heads.length;
    }
  }
  if (wanted.has('decor')) {
    const structures = attempt('decor: masts, tanks and towers', () =>
      buildStructures(features, terrain),
    );
    if (structures) packer.add('decor', structures.group, undefined, 'furniture');
    const landforms = attempt('decor: cliffs and boulders', () =>
      buildLandforms(features, terrain, palette),
    );
    if (landforms) packer.add('decor', landforms.group, undefined, 'furniture');
    const power = attempt('decor: power lines', () => buildPower(features, groundAt));
    if (power) packer.add('decor', power.group, undefined, 'furniture');
  }

  // The ground: the terrain mesh cut to the tile, with the land cover cut into it.
  if (wanted.has('ground')) {
    const ring = corners.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
    const grid = rendered.terrain!;
    const bounds = {
      minX: grid.originM.x,
      minY: grid.originM.y,
      maxX: grid.originM.x + (grid.cols - 1) * grid.cellM,
      maxY: grid.originM.y + (grid.rows - 1) * grid.cellM,
    };
    const ground = attempt('ground: mesh, cut to the tile', () =>
      clipGround(groundMesh(terrain, bounds, -0.04), ring),
    );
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
      packer.add('ground', surroundings, undefined, 'surroundings');
    }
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
      packer.add('water', water.body, elements);
      packer.add('water', water.surface, elements);
    }
  }

  // The model city's near detail (Scene3D.styleExtrasParts), here for the whole tile.
  const centre = { x: -offset.x, y: -offset.y };
  const reach = frame.sideM;
  const region = roofRegion(source.country, origin);
  const sun = origin.lat < 0 ? -1 : 1;
  const density = attempt('greenery: built density', () => builtDensity(features));
  if (wanted.has('buildings') && buildings.length) {
    const material = buildingMaterial(palette.buildings.window);
    material.side = DoubleSide;
    const walls = geometry.context.detailedBuildings;
    if (walls.getAttribute('normal')) {
      stage('buildings: walls and roofs on graded ground', () => smoothFacadeNormals(walls));
      const walled = mesh(walls, material, true);
      // Only the tile's buildings carry their source's ref: a city wall's comes from an id made for
      // the importer (osm.ts), and an elevator shaft has none.
      const refs = new Set(buildings.map((feature) => feature.ref));
      walled.userData.sources = geometry.context.sources.detailed.map(({ ref, start, count }) =>
        refs.has(ref) ? { ref, start, count } : { start, count },
      );
      packer.add('buildings', walled, undefined, 'building');
    }
    const works = worksBuildings(features);
    const guessed = attempt('buildings: guessed roofs and accessories', () =>
      guessedRoofs(geometry.context.roofs, works, centre, reach, material, region, sun),
    );
    if (guessed) packer.add('buildings', guessed.group, undefined, 'building');
    const props = attempt('buildings: rooftop props', () =>
      rooftopProps(
        withoutStructureOutlines(guessed?.kept ?? works, features),
        (rings) => buildingBase(rings, terrain),
        centre,
        reach,
        false,
        { region, sun, ...(guessed && { roofs: guessed.roofInfo }) },
      ),
    );
    if (props) packer.add('buildings', props.group);
    const balconyParts = attempt('buildings: balconies', () =>
      balconies(geometry.context.roofs, centre, Math.max(reach, balconyRadiusM), region, sun),
    );
    if (balconyParts) packer.add('buildings', balconyParts.group);
    const doors = attempt('buildings: garage doors', () =>
      garageDoors(
        geometry.context.roofs,
        [
          ...Object.values(source.roads ?? {}).map((road) => road.centerline),
          ...features.flatMap((f) =>
            f.kind === 'area' && f.class === 'parking' ? [[...f.rings[0]!, f.rings[0]![0]!]] : [],
          ),
        ],
        centre,
        Math.max(reach, garageDoorRadiusM),
        region,
      ),
    );
    if (doors) packer.add('buildings', doors.group);
  }
  if (wanted.has('greenery')) {
    const plants = attempt('greenery: shrubs, hedges and beds', () =>
      run(
        greeneryParts(features, groundAt, centre, reach, season, {
          clear,
          shrub: (u: number) => modelShrub(season, u),
          hub: (p: Vec2) => Math.abs(groveDensity(p.x, p.y) - 0.55) < 0.1,
          leafy: true,
        }),
      ),
    );
    if (plants) {
      for (const child of plants.group.children)
        if (child.name.startsWith('shrub-')) elements.set(child, 'tree');
      packer.add('greenery', plants.group, elements);
    }
    const groves = attempt('greenery: groves', () => {
      const grown = groveTrees(features, centre, reach, clear, density?.at, trees).filter((tree) =>
        inTile(tree.pos),
      );
      counts.groveTrees = grown.length;
      const vegetation = buildVegetation(grown, (p) => terrain.groundAt(p.x, p.y), look);
      if (options.crowns === 'model') crownTwins(vegetation.group, season === 'winter').show(true);
      return vegetation;
    });
    if (groves) packer.add('greenery', groves.group, undefined, 'tree');
    if (water && !water.empty) {
      const levels = water.levels;
      const waterPlants = attempt('greenery: water plants', () =>
        buildWaterPlants(
          waterPlantSpots(
            levels,
            centre,
            reach,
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
      if (waterPlants) packer.add('greenery', waterPlants.group, undefined, 'tree');
    }
    const pitches = attempt('greenery: pitch lines', () =>
      pitchMarkings(features, groundAt, centre, reach),
    );
    if (pitches) packer.add('greenery', pitches.group, undefined, 'marking');
    const allotments = attempt('greenery: allotments', () =>
      buildAllotments(allotmentLayouts(mapped).values(), groundAt, (p, radius) => clear(p, radius)),
    );
    if (allotments) {
      elements.set(allotments.hedges, 'tree');
      packer.add('greenery', allotments.group, elements, 'furniture');
    }
  }

  if (wanted.has('airport') && (geometry.airside?.length || city.airside)) {
    for (const { kind, geometry: shape } of geometry.airside ?? []) {
      const material = new MeshLambertMaterial({
        color: 0xffffff,
        side: DoubleSide,
        vertexColors: true,
      });
      setGroundTier(material, groundTier[kind]);
      packer.add('airport', mesh(shape, material), undefined, 'airside');
    }
    const airside = city.airside;
    if (airside) {
      counts.runways = airside.runways.length;
      const runway = airside.runways[0];
      const middle = runway?.line[Math.floor(runway.line.length / 2)];
      const airfieldM = middle ? terrain.groundAt(middle.x, middle.y) : 0;
      if (source.airport) {
        const airport = source.airport;
        const apron = attempt(
          'airport: apron and stands',
          () => new Apron3D(airport, airside, rendered.context, airfieldM, groundAt),
        );
        if (apron) packer.add('airport', apron.group);
      }
      const lights = attempt(
        'airport: lights',
        () => new AirfieldLights3D(airside, source.airport?.approachAids, groundAt),
      );
      if (lights) packer.add('airport', lights.group);
    }
  }

  counts.features = features.length;
  counts.roads = Object.keys(source.roads ?? {}).length;
  counts.buildings = buildings.length;
  counts.walkLinks = Object.keys(source.walk?.links ?? {}).length;
  counts.railTracks = Object.keys(source.rail?.tracks ?? {}).length;
  const texture = density?.texture.image as
    { data: Uint8Array; width: number; height: number } | undefined;
  const packed = stage('core: hand-over', () => packer.done());
  stats.sizes = packed.layer.sizes;
  stats.ok = true;
  return finish({
    layer: packed.layer,
    transfer: packed.transfer,
    offset,
    ...(density &&
      texture && {
        density: {
          data: texture.data.slice(),
          width: texture.width,
          height: texture.height,
          rect: density.rect,
        },
      }),
  });
}
