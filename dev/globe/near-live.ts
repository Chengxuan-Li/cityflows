// Prototype (not for main): what an imported city tells the buildings of its near detail
// (near-summary.ts).
import type { CompiledCity } from '../../src/network';
import { isCliff } from '../../src/render/landforms';
import type { CityGeometry } from '../../src/render/types';
import { liftCanopies } from '../../src/render3d/footbridges';
import type { cityHeights } from '../../src/render3d/heights';
import type { Terrain } from '../../src/render3d/terrain';
import type { ContextFeature } from '../../src/schema/city';
import type { Houses } from './houses';
import { cliffBox } from './near-buildings';
import type { Summary } from './near-summary';
import { boxOf, meets, type Region } from './units';

export type Heights = ReturnType<typeof cityHeights>;

/** A path is an elevator's if it ends this near its outline, or its place, metres: the app asks for 0.3 and
 * for 0.5 (src/render3d/elevators.ts). */
const LIFT_M = 1;

type Boxed = ReturnType<typeof boxOf>;
const holdsIn = ({ minX, minY, maxX, maxY }: Boxed, { x, y }: { x: number; y: number }, by = 0) =>
  x >= minX - by && x <= maxX + by && y >= minY - by && y <= maxY + by;

/** The mapped paths that end at an elevator: a building or a part of one that is mapped as such, or one that
 * is mapped as a place, with the outline of the building it stands in. */
function walksAt(
  city: CompiledCity,
  land: readonly ContextFeature[],
  { all }: Houses,
): Summary['walks'] {
  const lifts = land.flatMap((f) => (f.kind === 'point' && f.class === 'elevator' ? [f.pos] : []));
  const boxes = lifts.map((pos) => boxOf([pos]));
  for (const { sub, rings, parts = [] } of all) {
    const box = boxOf(rings[0]!);
    if (sub === 'elevator' || lifts.some((pos) => holdsIn(box, pos))) boxes.push(box);
    for (const part of parts) if (part.sub === 'elevator') boxes.push(boxOf(part.rings[0]!));
  }
  if (!boxes.length) return [];
  return city.walk.links
    .filter(
      ({ generated, line }) =>
        !generated &&
        boxes.some((box) => [line[0]!, line.at(-1)!].some((end) => holdsIn(box, end, LIFT_M))),
    )
    .map(({ line, layer }) => ({ line, layer }));
}

/** What is cut from the ground near a cliff: its rock leaves that out. The buildings are not here. */
function cutsAt(terrain: Terrain, land: readonly ContextFeature[]): Summary['cuts'] {
  const cliffs = land.flatMap((f) => (isCliff(f) ? [cliffBox(f)] : []));
  if (!cliffs.length) return [];
  return terrain.patches
    .filter(({ building, bounds: { minX, minY, maxX, maxY } }) => {
      return !building && cliffs.some((cliff) => meets(cliff, [minX, minY, maxX, maxY]));
    })
    .map(({ rings }) => rings);
}

/** `source`: the city as it is drawn, `houses` among its features (detail.ts). */
export function summaryOf(
  city: CompiledCity,
  source: CityGeometry,
  heights: Heights,
  region: Region,
  houses: Houses,
): Summary {
  const { origin, scale } = source.geo!;
  const features = source.context?.features ?? [];
  const land = features.filter((f) => !(f.kind === 'area' && f.class === 'building'));
  const canopies = new Map<string, number>();
  liftCanopies(city, source, heights, features).forEach((feature, i) => {
    if (feature === features[i] || feature.kind !== 'area') return;
    if (houses.drawn.has(feature.ref)) canopies.set(feature.ref!, feature.minHeightM!);
  });
  return {
    geo: { origin, scale },
    ...(source.country && { country: source.country }),
    ...{ region, terrain: heights.terrain, land, canopies },
    lines: Object.values(source.roads ?? {}).map(({ centerline }) => centerline),
    walks: walksAt(city, land, houses),
    cuts: cutsAt(heights.terrain, land),
    rail: !!city.rail,
    airport: !!source.airport,
  };
}
