// Prototype (not for main): the half of a near detail that is made where it is looked at: the buildings, and
// all that hangs on them. A house changes what stands or grows beside it, so none of it is hosted. It is
// made of the tile's buildings and of a `Summary` of the rest (near-summary.ts), by the app's own
// generators, which take the city that near-city.ts makes of that.
//
// THERE IS ONE WAY TO MAKE IT: whoever has the city that was imported writes the summary, reads it from its
// bytes, and builds this half by what it reads (detail.ts). So a tile comes out the same whether its other
// half was hosted, was kept from an earlier build, or was made a moment ago. Nothing in here may reach the
// importer or the compiler.
import { DoubleSide, MeshLambertMaterial, type Object3D } from 'three';
import type { Vec2 } from '../../src/geo/vec2';
import { firstVisual, foliageSeason, mixWeights } from '../../src/render/lighting';
import { treeContext, type placeStreet, type StreetLamp } from '../../src/render/street';
import { mapPalettes } from '../../src/render/style';
import { treeCap, vegetationClearance } from '../../src/render/vegetation';
import { AirfieldLights3D } from '../../src/render3d/airfield-lights';
import { buildAllotments } from '../../src/render3d/allotments';
import { Apron3D } from '../../src/render3d/apron';
import { builtDensity } from '../../src/render3d/built-density';
import { crownTwins, treeSeedOwn } from '../../src/render3d/crowns';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { greeneryParts } from '../../src/render3d/greenery';
import { groundTier, setGroundTier } from '../../src/render3d/ground-depth';
import { groveDensity, modelShrub } from '../../src/render3d/ground-cover';
import { groveTrees } from '../../src/render3d/groves';
import { pitchMarkings } from '../../src/render3d/pitches';
import { slopeTrees } from '../../src/render3d/slopes';
import { buildStreet } from '../../src/render3d/street';
import { createTerrain } from '../../src/render3d/terrain';
import { buildVegetation, type TreeLook } from '../../src/render3d/vegetation';
import { buildWater } from '../../src/render3d/water';
import { buildWaterPlants, waterPlantSpots } from '../../src/render3d/water-plants';
import type { ContextAreaFeature } from '../../src/schema/city';
import { housesOf, lampsLeft, type Houses } from './houses';
import { buildingsWork, decorPart, furnished } from './near-buildings';
import { cityOf, laidOutBy, openedOf, plotsWith, withWaters, type LocalCity } from './near-city';
import { beaconMeshes, pavingOf, signalMeshes } from './near-copies';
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
} from './near-part';
import { gridOf, metresOf, type Summary } from './near-summary';
import type { TileFrame } from './overture';
import { treesToEdge } from './past-edge';
import { boxOf, boxOfUnit, holds, settled } from './units';

// The scene's origin moves (scene-frame.ts): a tree's leaf colour comes from its place in its tile.
treeSeedOwn.value = 1;

/** The layers that are of this half, and those of which the second part alone is. */
export const localLayers: readonly DetailLayer[] = [
  ...(['buildings', 'water', 'trees', 'bridges', 'greenery', 'airport', 'decor'] as const),
];
export const localSeconds: readonly DetailLayer[] = ['bridges'];
/** Whether a job makes nothing of the other half. */
export const isLocal = (asked: Asked) =>
  asked.layers.every(
    (name) => localLayers.includes(name) && !(localSeconds.includes(name) && firstOf(asked, name)),
  );

/** What a job asks for of this half, and how its trees are drawn (detail.ts `DetailOptions`). */
export interface LocalOptions extends Asked {
  crowns: 'model' | 'kit';
}

/** The parts of a block that are of this half, with pauses as detail.ts `detailParts`. Of an error in a
 * stage only its layer is made without. */
export function* localWork(
  bench: Bench,
  houses: Houses,
  summary: Summary,
  options: LocalOptions,
): Generator<DetailPart | undefined> {
  const { stage, attempt, attemptAll, count, packing, part, cut } = bench;
  const { frame, toOwn, toTile, toWorld, inBlock, centre, extent } = bench;
  const { terrain } = summary;
  const wanted = (name: DetailLayer) => firstOf(options, name);
  const inTile = (p: Vec2) => holds(boxOfUnit(frame.tile), settled(toWorld(p)));
  const palette = mapPalettes.light;
  const groundAt = (x: number, y: number) => terrain.groundAt(x, y);
  const elements = new Map<Object3D, string>();

  // A garage is lower than what it was taken for, and what stands beside it goes by that.
  const features = stage('core: unlabelled garages', () => furnished(summary, houses));
  const local = stage('core: the city, from its summary', () => cityOf(summary, features));
  const { city, source } = local;
  /** As the buildings are drawn by their sheets. */
  const mapped = local.withFeatures([...summary.land, ...houses.all]);

  if (wanted('buildings')) yield* buildingsWork(bench, houses, summary, features, local.canopies);
  yield;
  if (secondOf(options, 'decor')) yield decorPart(bench, summary, features);

  let water: ReturnType<typeof buildWater> | undefined;
  if (wanted('water')) {
    water = attempt('water: bodies, banks and surface', () =>
      buildWater(source.roads!, features, palette, Object.values(source.walk!.links), terrain),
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
  const plots = needsTrees
    ? stage('trees: placement', () => plotsWith(summary, houses.all))
    : new Map();
  const planted = needsTrees
    ? yield* attemptAll('trees: placement', () =>
        treesToEdge(city, treeContext(mapped), toTile, toOwn, frame.sideM / 2, inTile, (all) =>
          laidOutBy(plots, all),
        ),
      )
    : undefined;
  const clearance = needsTrees
    ? stage('trees: placement', () => vegetationClearance(city, source, true))
    : () => true;
  const opened = openedOf(summary);
  const clear = (p: Vec2, radius: number, mappedTree = false) =>
    clearance(p, radius, mappedTree) && !opened(p);
  const { origin } = summary.geo;
  const look: TreeLook = {
    weights: mixWeights(firstVisual, origin),
    season: foliageSeason(firstVisual, origin),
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

  if (secondOf(options, 'bridges')) yield footbridgesPart(bench, local);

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
      buildAllotments(plots.values(), groundAt, (p, radius) => clear(p, radius)),
    );
    if (allotments) {
      elements.set(allotments.hedges, 'tree');
      packer.add('greenery', cut(allotments.group), elements, 'furniture');
    }
    yield part('greenery', packer);
  }

  if (wanted('airport')) yield airportPart(bench, summary, local);

  if (wanted('decor')) {
    const packer = packing();
    // Without a street there is no lamp, nor a sign.
    if (planted && summary.theme) {
      const { lamps: all } = streetOf(summary);
      const lamps = stage('decor: lamps, given way', () =>
        lampsLeft(all, houses.all, planted.trees),
      );
      const street = attempt('decor: lamps and signs, meshes', () => streetMeshes(summary, lamps));
      if (street) {
        packer.add('decor', cut(street.group), undefined, 'furniture');
        count('lamps', lamps.length);
      }
      const { supports, heads } = summary;
      const signals = signalMeshes(supports, heads);
      if (signals) packer.add('decor', cut(signals), undefined, 'furniture');
      if (signals) count('signalHeads', heads.length);
    }
    yield part('decor', packer);
  }

  count('features', features.length);
  count('roads', summary.streets.length);
  count('buildings', houses.count);
  count('walkLinks', summary.paths.length);
  count('railTracks', summary.mappedTracks);
}

/** The second part of the bridges: they end at a building that is as high as their deck. */
function footbridgesPart(
  { attempt, count, cut, packing, part }: Bench,
  { city, bridged, heights }: LocalCity,
): DetailPart {
  const packer = packing();
  const footbridges = attempt('bridges: footbridges', () =>
    buildFootbridges(city, bridged, heights),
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

/** An airport: what is paved of it, its terminals' sides and jet bridges, and its lights. */
function airportPart(
  { attempt, count, cut, packing, part }: Bench,
  summary: Summary,
  { city, source }: LocalCity,
): DetailPart {
  const { terrain, land, waters, ground } = summary;
  const { airside } = city;
  const { airport } = source;
  const groundAt = (x: number, y: number) => terrain.groundAt(x, y);
  const packer = packing();
  if (airport) {
    // It is cut where the water lies by which the heights went.
    const paved = attempt('airport: paving', () =>
      pavingOf(airport, createTerrain(gridOf(ground), withWaters(land, waters), metresOf(ground))),
    );
    for (const { kind, geometry: shape } of paved ?? []) {
      const material = new MeshLambertMaterial({
        color: 0xffffff,
        side: DoubleSide,
        vertexColors: true,
      });
      setGroundTier(material, groundTier[kind]);
      packer.add('airport', cut(meshOf(shape, material)), undefined, 'airside');
    }
  }
  if (airside) {
    count('runways', airside.runways.length);
    const runway = airside.runways[0];
    const middle = runway?.line[Math.floor(runway.line.length / 2)];
    const airfieldM = middle ? terrain.groundAt(middle.x, middle.y) : 0;
    if (airport) {
      const apron = attempt(
        'airport: apron and stands',
        () => new Apron3D(airport, airside, source.context, airfieldM, groundAt),
      );
      if (apron) packer.add('airport', cut(apron.group));
      // It reads the heights of buildings (near-rebuild.ts).
      count('aprons', 1);
    }
    const lights = attempt(
      'airport: lights',
      () => new AirfieldLights3D(airside, airport?.approachAids, groundAt),
    );
    if (lights) packer.add('airport', cut(lights.group));
  }
  return part('airport', packer);
}

// --- Along the streets ----------------------------------------------------------------------------

/** The lamps and signs as the app has them: each by a road of its own, which is as high as its foot. */
const streetOf = ({ lamps, signs }: Summary) => ({
  lamps: lamps.map(({ pos, heightM, heading, source }, road) => ({
    ...{ road, pos, heightM, heading, source },
  })),
  signs: signs.map(({ pos, heading, rules }, i) => ({
    ...{ road: lamps.length + i, pos, heading, rules },
  })),
});

/** The lamps that are left, the signs, and the beacons of zebra crossings. */
function streetMeshes(summary: Summary, lamps: StreetLamp[]) {
  const feet = [...summary.lamps, ...summary.signs];
  const roads = feet.map(({ baseM }) => ({ lengthM: 0, surface: () => baseM }));
  // The kerbs went with the streets.
  const street = { ...streetOf(summary), lamps, curbs: [], theme: summary.theme! };
  const made = buildStreet(
    street as unknown as ReturnType<typeof placeStreet>,
    { roads: feet } as unknown as LocalCity['city'],
    { roads, terrain: summary.terrain } as unknown as LocalCity['heights'],
  );
  made.curbs.removeFromParent();
  made.signs.add(beaconMeshes(summary.beacons));
  return made;
}

// --- From a summary that was given ----------------------------------------------------------------

/** How many of the houses that a block draws reach past the ground that its summary has. */
export function pastGround(houses: Houses, { ground }: Pick<Summary, 'ground'>): number {
  const { cols, rows, cellM, originM } = ground;
  const [west, north] = [originM.x, originM.y];
  const [east, south] = [west + (cols - 1) * cellM, north + (rows - 1) * cellM];
  const reaches = ({ minX, minY, maxX, maxY }: ReturnType<typeof boxOf>) =>
    minX < west || maxX > east || minY < north || maxY > south;
  return houses.all.filter(
    ({ ref, rings, parts = [] }) =>
      houses.drawn.has(ref) &&
      reaches(boxOf([rings, ...parts.map((part) => part.rings)].flatMap((all) => all[0]!))),
  ).length;
}

/** The parts of a block from what is `given` of the other half. None, and false, if a house of its own
 * reaches past the ground that is kept: then the tile is to be built whole. Likewise where it ends with an
 * error that costs more than a layer: the summary is a stranger's, and its reader holds its form alone. */
export function* givenBlock(
  frame: TileFrame,
  given: Summary,
  buildings: readonly ContextAreaFeature[],
  beside: readonly ContextAreaFeature[],
  options: LocalOptions,
  quarter: number | undefined,
  stats: DetailStats,
): Generator<DetailPart | undefined, boolean> {
  const place = placeOf(frame, given.geo);
  const bench = benchOf(frame, quarter, place, stats, timer(stats));
  const houses = housesOf(frame, given.region.read, place, buildings, beside, quarter);
  const past = pastGround(houses, given);
  if (past) {
    stats.errors.push(`core: ${past} houses reach past the ground of the summary`);
    return false;
  }
  try {
    yield* localWork(bench, houses, given, options);
    return true;
  } catch (error) {
    bench.failed('core: what is made of the summary', error);
    return false;
  }
}

/** The parts of a block that are of this half, a part at a time as detail.ts `detailParts` yields them: for
 * a job that has a summary, and neither the importer nor the compiler. `buildings` are the tile's own, and
 * those `beside` it, both in the tile's frame (assemble.ts, seams.ts `buildingsBeside` with the
 * summary's region). */
export function* localParts(
  frame: TileFrame,
  given: Summary,
  buildings: readonly ContextAreaFeature[],
  beside: readonly ContextAreaFeature[],
  {
    layers = localLayers,
    seconds = localSeconds,
    crowns = 'model',
    quarter,
  }: Partial<LocalOptions> & { quarter?: number } = {},
): Generator<DetailPart | undefined, DetailStats> {
  const started = performance.now();
  const stats = newStats();
  const options = { layers, seconds, crowns };
  stats.ok = yield* counted(
    stats,
    givenBlock(frame, given, buildings, beside, options, quarter, stats),
  );
  stats.totalMs = performance.now() - started;
  return stats;
}
