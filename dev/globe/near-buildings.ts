// Prototype (not for main): the half of the work on a near detail that a building's height, roof and colour
// decide: the buildings themselves, the map of how built up the tile is, and of the decor what may stand
// on a roof or stands by no street. It is made of the tile's buildings and of a `Summary` of the rest
// (near-summary.ts), by the app's own generators.
import { DoubleSide, type Object3D } from 'three';
import type { Vec2 } from '../../src/geo/vec2';
import type { WalkGraph } from '../../src/network/walk';
import { isCliff } from '../../src/render/landforms';
import { withoutStructureOutlines } from '../../src/render/structures';
import { mapPalettes } from '../../src/render/style';
import { balconies, balconyRadiusM } from '../../src/render3d/balconies';
import { builtDensity } from '../../src/render3d/built-density';
import { buildContext, buildingMaterial } from '../../src/render3d/context';
import { smoothFacadeNormals } from '../../src/render3d/facade-normals';
import { buildingBase } from '../../src/render3d/footing';
import { garageDoorRadiusM, garageDoors, unlabelledGarages } from '../../src/render3d/garage-doors';
import { guessedRoofs } from '../../src/render3d/guessed-roofs';
import { buildLandforms } from '../../src/render3d/landforms';
import { buildPower } from '../../src/render3d/power';
import { roofRegion } from '../../src/render3d/roof-finish';
import { rooftopProps } from '../../src/render3d/rooftops';
import { buildStructures } from '../../src/render3d/structures';
import { prepareAreas, type Terrain } from '../../src/render3d/terrain';
import { worksBuildings } from '../../src/render3d/water-barriers';
import type { ContextAreaFeature, ContextFeature } from '../../src/schema/city';
import { housesOf, type Houses } from './houses';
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
  type Density,
  type DetailLayer,
  type DetailPart,
  type DetailStats,
} from './near-part';
import type { Summary } from './near-summary';
import type { TileFrame } from './overture';
import { boxOf, meets } from './units';

/** The layers that hold something of this half: the one, and the second part of the other. */
export const localLayers: readonly DetailLayer[] = ['buildings', 'decor'];
/** Whether a job makes nothing of the other half. */
export const isLocal = (asked: Asked) =>
  asked.layers.every((name) => name === 'buildings' || (name === 'decor' && !firstOf(asked, name)));

/** The ground at which a cliff's rock may end, metres round its line (landforms.ts: 8, or a twelfth of its
 * height). */
const CLIFF_M = 60;
export const cliffBox = ({ line }: { line: readonly Vec2[] }) => {
  const { minX, minY, maxX, maxY } = boxOf(line);
  return {
    ...{ minX: minX - CLIFF_M, minY: minY - CLIFF_M },
    ...{ maxX: maxX + CLIFF_M, maxY: maxY + CLIFF_M },
  };
};
/** A cliff's rock is left out where the ground is cut: under buildings, and at the summary's `cuts`. */
function buildCliffs(
  features: readonly ContextFeature[],
  { grid, groundAt, surfaceAt }: Terrain,
  cuts: Summary['cuts'],
) {
  const cliffs = features.flatMap((f) => (isCliff(f) ? [cliffBox(f)] : []));
  const under = features.flatMap((f) => {
    if (f.kind !== 'area' || f.class !== 'building' || !cliffs.length) return [];
    const { minX, minY, maxX, maxY } = boxOf(f.rings[0]!);
    return cliffs.some((cliff) => meets(cliff, [minX, minY, maxX, maxY])) ? [f.rings] : [];
  });
  const areas = [...under, ...cuts].map((rings) => rings.map((ring) => [...ring]));
  const patchAreas = areas.length ? { patchAreas: prepareAreas(areas) } : {};
  const terrain: Terrain = { grid, groundAt, surfaceAt, patches: [], ...patchAreas };
  return buildLandforms(features, terrain, mapPalettes.light);
}
/** What makes the second part of the decor, by the names of its stages. */
export const decorBuilders = {
  'masts, tanks and towers': buildStructures,
  'cliffs and boulders': buildCliffs,
  'power lines': (features, { groundAt }) => buildPower(features, groundAt),
} satisfies Record<
  string,
  (
    features: readonly ContextFeature[],
    terrain: Terrain,
    cuts: Summary['cuts'],
  ) => { group: Object3D } | undefined
>;

/** The land and the houses, a garage that the map does not call one taken for what it is (the app's
 * `withUnlabelledGarages`). */
function furnished({ land, lines, country, geo }: Summary, houses: Houses): ContextFeature[] {
  const features = [...land, ...houses.all];
  const garages = unlabelledGarages(features, lines, roofRegion(country, geo.origin));
  if (!garages.size) return features;
  return features.map((f) => {
    const sub = f.kind === 'area' && garages.get(f);
    return sub ? { ...f, sub } : f;
  });
}

/** Where the tile's own buildings stand. */
function densityOf(houses: Houses): Density | undefined {
  const made = builtDensity(houses.all.filter(({ ref }) => !houses.beside.has(ref)));
  if (!made) return undefined;
  const { data, width, height } = made.texture.image as Omit<Density, 'rect'>;
  return { data: data.slice(), width, height, rect: made.rect };
}

/** Makes the parts of a block that are of this half, with pauses as detail.ts `detailParts`. */
export function* buildingsWork(
  bench: Bench,
  houses: Houses,
  summary: Summary,
  asked: Asked,
): Generator<DetailPart | undefined> {
  if (!localLayers.some((name) => secondOf(asked, name))) return;
  const features = bench.stage('buildings: unlabelled garages', () => furnished(summary, houses));
  if (firstOf(asked, 'buildings')) yield* wallsAndRoofs(bench, houses, summary, features);
  yield;
  if (secondOf(asked, 'decor')) {
    const packer = bench.packing();
    for (const [name, make] of Object.entries(decorBuilders)) {
      const made = bench.attempt(`decor: ${name}`, () =>
        make(features, summary.terrain, summary.cuts),
      );
      if (made) packer.add('decor', bench.cut(made.group), undefined, 'furniture');
      if (make === buildStructures) bench.count('structures', made ? 1 : 0);
    }
    yield { ...bench.part('decor', packer), rest: true };
  }
}

/** Whether a block draws a feature: a building that is its own, and of what else makes walls (a city wall)
 * what has its middle in it, which it draws whole. */
export const drawsOf =
  ({ inBlock }: Pick<Bench, 'inBlock'>, houses: Houses) =>
  (f: ContextFeature) => {
    if (f.kind === 'area' && f.class === 'building') return houses.drawn.has(f.ref);
    const { minX, minY, maxX, maxY } = boxOf(
      f.kind === 'point' ? [f.pos] : f.kind === 'area' ? f.rings[0]! : f.line,
    );
    return inBlock({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
  };

/** The buildings of a block, and where they stand. */
function* wallsAndRoofs(
  bench: Bench,
  houses: Houses,
  summary: Summary,
  features: readonly ContextFeature[],
): Generator<DetailPart | undefined> {
  const { attempt, packing, part, centre, extent } = bench;
  const { terrain, canopies, country, geo } = summary;
  const palette = mapPalettes.light;
  const isDrawn = drawsOf(bench, houses);

  // The model city's near detail (Scene3D.styleExtrasParts), here for the whole block.
  const region = roofRegion(country, geo.origin);
  const sun = geo.origin.lat < 0 ? -1 : 1;
  const packer = packing();
  const context =
    houses.count > 0 &&
    attempt('buildings: walls and roofs on graded ground', () => {
      // As the app's `buildMapContext`, which would work out every footbridge for a few canopies.
      const drawn = features.filter(isDrawn).flatMap((f): ContextFeature[] => {
        if (summary.rail && (f.class === 'rail' || f.class === 'tram')) return [];
        if (f.kind !== 'area' || f.class !== 'building') return [f];
        const minHeightM = canopies.get(f.ref ?? '');
        return [minHeightM === undefined ? f : { ...f, minHeightM }];
      });
      const walk = { nodes: [], links: summary.walks } as unknown as WalkGraph;
      const made = buildContext(drawn, terrain, false, palette, walk, summary.airport, region);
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
      const walled = meshOf(walls, material, true);
      // Only the tile's buildings carry their source's ref: a city wall's comes from an id made
      // for the importer (osm.ts), and an elevator shaft has none.
      walled.userData.sources = context.sources.detailed.map(({ ref, start, count }) =>
        houses.drawn.has(ref) ? { ref, start, count } : { start, count },
      );
      packer.add('buildings', walled, undefined, 'building');
    }
    const works = worksBuildings(features).filter(isDrawn);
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
          ...summary.lines,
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
  const density = attempt('buildings: built density', () => densityOf(houses));
  if (context !== undefined) yield { ...part('buildings', packer), ...(density && { density }) };
}

/** A block of this half alone, from what is `given` of the other. */
export function* givenBlock(
  frame: TileFrame,
  given: Summary,
  buildings: readonly ContextAreaFeature[],
  beside: readonly ContextAreaFeature[],
  asked: Asked,
  quarter: number | undefined,
  stats: DetailStats,
): Generator<DetailPart | undefined, boolean> {
  const place = placeOf(frame, given.geo);
  const bench = benchOf(frame, quarter, place, stats, timer(stats));
  const houses = housesOf(frame, given.region.read, place, buildings, beside, quarter);
  yield* buildingsWork(bench, houses, given, asked);
  bench.count('buildings', houses.count);
  return true;
}

/** The parts of a block that are of this half, a part at a time as detail.ts `detailParts` yields them: for
 * a job that has a summary, and neither the importer nor the compiler. `buildings` are the tile's own, and
 * those `beside` it, both in the tile's frame (assemble.ts, seams.ts `buildingsBeside` with the
 * summary's region). */
export function* buildingParts(
  frame: TileFrame,
  given: Summary,
  buildings: readonly ContextAreaFeature[],
  beside: readonly ContextAreaFeature[],
  { layers = localLayers, quarter }: { layers?: readonly DetailLayer[]; quarter?: number } = {},
): Generator<DetailPart | undefined, DetailStats> {
  const started = performance.now();
  const stats = newStats();
  stats.ok = yield* counted(
    stats,
    givenBlock(frame, given, buildings, beside, { layers, seconds: ['decor'] }, quarter, stats),
  );
  stats.totalMs = performance.now() - started;
  return stats;
}
