/** The preview map's camera as the app's scene takes it. No DOM. */
import { lonLatToLocal, type GeoReference } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import type { View } from '../page/address';

/** The scene's camera opens this far, degrees; the map's by itself less. */
export const SCENE_FOV = 45;
const MAP_FOV = 36.87;

/** How far the map's camera opens at a zoom: as itself round the globe, as the scene over a town. */
export function fovAt(zoom: number) {
  const t = Math.min(1, Math.max(0, (zoom - 6) / 6));
  return MAP_FOV + (SCENE_FOV - MAP_FOV) * t * t * (3 - 2 * t);
}

/** How far the camera stands over the ground under it at least, metres; nearer the streets, half as high as
 * over what it looks at. */
const CLEAR_M = 20;
/** How far off the scene's camera stands from what it looks at, metres. */
export const awayOf = (zoom: number, heightPx: number) =>
  heightPx / (2 * Math.tan((SCENE_FOV * Math.PI) / 360) * zoom);
/** The height of the camera over the horizon so that a slope behind it does not swallow it: what was
 * wanted, or as much more as it takes, degrees. */
export function overTheGround(
  { centre, zoom, pitch, bearing }: ReturnType<typeof sceneView>,
  heightPx: number,
  heightM: number,
  heightAt: (p: Vec2) => number,
) {
  const away = awayOf(zoom, heightPx);
  const turn = (bearing * Math.PI) / 180;
  const clear = (degrees: number) => {
    const angle = (degrees * Math.PI) / 180;
    const [up, out] = [away * Math.sin(angle), away * Math.cos(angle)];
    const under = { x: centre.x + out * Math.sin(turn), y: centre.y + out * Math.cos(turn) };
    return heightM + up - heightAt(under) >= Math.min(CLEAR_M, up / 2);
  };
  if (clear(pitch)) return pitch;
  let [low, high] = [pitch, pitch];
  while (high < 90 && !clear(high)) [low, high] = [high, Math.min(90, high + 3)];
  for (let i = 0; i < 6; i++) {
    const middle = (low + high) / 2;
    if (clear(middle)) high = middle;
    else low = middle;
  }
  return high;
}

/** The same view for `Scene3D.setView`: the centre in the city's metres, pixels to a metre, the
 * height of the camera over the horizon and its bearing the other way round. */
export function sceneView(geo: GeoReference, view: View) {
  const centre = lonLatToLocal(geo, view);
  const step = 0.01;
  const metres = lonLatToLocal(geo, { ...view, lon: view.lon + step }).x - centre.x;
  const pixels = (512 * 2 ** view.zoom * step) / 360;
  return { centre, zoom: pixels / metres, pitch: 90 - view.pitch, bearing: -view.bearing };
}
