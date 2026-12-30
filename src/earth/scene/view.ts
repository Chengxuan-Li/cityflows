/** The preview map's camera as the app's scene takes it. No DOM. */
import { lonLatToLocal } from '../../geo/projection';
import type { City } from '../../schema/city';
import type { View } from '../page/address';

type Geo = NonNullable<City['geo']>;

/** The scene's camera opens this far, degrees; the map's by itself less. */
export const SCENE_FOV = 45;
const MAP_FOV = 36.87;

/** How far the map's camera opens at a zoom: as itself round the globe, as the scene over a town. */
export function fovAt(zoom: number) {
  const t = Math.min(1, Math.max(0, (zoom - 6) / 6));
  return MAP_FOV + (SCENE_FOV - MAP_FOV) * t * t * (3 - 2 * t);
}

/** The same view for `Scene3D.setView`: the centre in the city's metres, pixels to a metre, the
 * height of the camera over the horizon and its bearing the other way round. */
export function sceneView(geo: Geo, view: View) {
  const centre = lonLatToLocal(geo, view);
  const step = 0.01;
  const metres = lonLatToLocal(geo, { ...view, lon: view.lon + step }).x - centre.x;
  const pixels = (512 * 2 ** view.zoom * step) / 360;
  return { centre, zoom: pixels / metres, pitch: 90 - view.pitch, bearing: -view.bearing };
}
