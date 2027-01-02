/** The longest steps of the app's scene, done in the piece's worker: its land, buildings and road paint as
 * meshes, and its footways as shapes. As `Scene3D.buildCity` would do them itself. */
import type { CompiledCity } from '../../network';
import { withRoundaboutIslands } from '../../render/islands';
import { paintedCity } from '../../render/road-paint';
import { mapPalettes } from '../../render/style';
import type { CityGeometry } from '../../render/types';
import { walkGeometry } from '../../render/walk-geometry';
import { smoothFacadeNormals } from '../../render3d/facade-normals';
import { withUnlabelledGarages } from '../../render3d/garage-doors';
import { asMapped } from '../../render3d/mapped-source';
import { buildMarkings } from '../../render3d/markings';
import { buildMapContext } from '../../render3d/geometry';
import { cityHeights } from '../../render3d/heights';
import type { City } from '../../schema/city';
import type { Rules, TileFeatures } from '../contract';
import { looksOf } from '../places/ruled';
import { extentOf } from './piece';
import { levelIn, type WaterGrid } from './water-level';
import type { BuiltPiece } from './wire';

/** The city as the scene takes it. `water`: how high its water lies (`Piece`); `edits`: where some of its
 * buildings have rules of their own. */
export const sourceOf = (
  city: City,
  rules: Rules,
  water?: WaterGrid,
  edits?: TileFeatures['edits'],
): CityGeometry => ({
  ...city,
  look: looksOf({ edits }, rules),
  ...(city.terrain && { groundMeets: extentOf(city) }),
  ...(water && { waterAt: levelIn(water) }),
});

export function meshesOf(
  city: City,
  compiled: CompiledCity,
  rules: Rules,
  water?: WaterGrid,
  edits?: TileFeatures['edits'],
): Pick<BuiltPiece, 'made' | 'walks'> {
  compiled = paintedCity(compiled);
  const source = sourceOf(city, rules, water, edits);
  const walks = walkGeometry(compiled, source).map(({ link, ...shape }) => ({
    ...shape,
    link: compiled.walk.links.indexOf(link),
  }));
  const drawn = withRoundaboutIslands(withUnlabelledGarages(source));
  const heights = cityHeights(compiled, drawn);
  const context = buildMapContext(compiled, drawn, heights, !!drawn.terrain, mapPalettes.light);
  const houses = context.detailedBuildings;
  // Where there is none, the mesh has no directions.
  if (houses.getAttribute('normal')) smoothFacadeNormals(houses);
  const markings = buildMarkings(compiled, asMapped(drawn), heights);
  return { made: { context, markings }, walks };
}
