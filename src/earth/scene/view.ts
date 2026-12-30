/** The preview map's camera as the app's scene takes it. No DOM. */
import { lonLatToLocal } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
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

/** A half plane of the window, x to the right and y down: inside where a·x + b·y + c > 0, with
 * (a, b) of length 1, so that the sum is the distance from its edge in pixels. */
export interface Half {
  a: number;
  b: number;
  c: number;
}

/** The sides of a box of ground as they lie in the window: the app's scene ends there. `size` in
 * pixels. Above the horizon a side goes on straight. */
export function sidesInWindow(
  { min, max }: { min: Vec2; max: Vec2 },
  { centre, zoom, pitch, bearing }: ReturnType<typeof sceneView>,
  { width, height }: { width: number; height: number },
): Half[] {
  const p = (pitch * Math.PI) / 180,
    t = (bearing * Math.PI) / 180;
  const focal = height / 2 / Math.tan((SCENE_FOV * Math.PI) / 360);
  const far = focal / zoom;
  // The camera's axes in the ground's x and y (south) and up.
  const back = [Math.cos(p) * Math.sin(t), Math.cos(p) * Math.cos(t), Math.sin(p)] as const;
  const right = [Math.cos(t), -Math.sin(t), 0] as const;
  const up = [-Math.sin(p) * Math.sin(t), -Math.sin(p) * Math.cos(t), Math.cos(p)] as const;
  const eye = [centre.x + far * back[0], centre.y + far * back[1], far * back[2]] as const;
  // A window point looks along r = right·u + up·v − back; it meets the ground at eye + r·(−h / r.z).
  // Under the horizon r.z < 0, so the sign of n·(ground) − d is that of a linear form in u and v.
  const h = eye[2];
  const half = (nx: number, ny: number, d: number): Half => {
    const e = nx * eye[0] + ny * eye[1] - d;
    const of = (r: readonly [number, number, number]) => h * (nx * r[0] + ny * r[1]) - e * r[2];
    const [a, b] = [of(right), -of(up)];
    const c = -of(back) * focal - (a * width) / 2 - (b * height) / 2;
    const length = Math.hypot(a, b);
    return length > 1e-9 * Math.abs(c)
      ? { a: a / length, b: b / length, c: c / length }
      : { a: 1, b: 0, c: Math.sign(c) * 1e6 };
  };
  return [half(1, 0, min.x), half(-1, 0, -max.x), half(0, 1, min.y), half(0, -1, -max.y)];
}

/** The CSS mask that ends a picture of `size` softly along such sides; none where it ends outside
 * the window. */
export function maskOf(
  sides: readonly Half[],
  { width, height }: { width: number; height: number },
  softPx: number,
): string | undefined {
  const masks = sides.flatMap(({ a, b, c }) => {
    const least = Math.min(c, c + a * width, c + b * height, c + a * width + b * height);
    if (least >= softPx) return [];
    // A gradient of a CSS angle runs through the middle of the box; its 50 % lies there.
    const angle = (Math.atan2(a, -b) * 180) / Math.PI;
    const middle = c + (a * width) / 2 + (b * height) / 2;
    const at = (distance: number) => `calc(50% + ${(distance - middle).toFixed(1)}px)`;
    return [`linear-gradient(${angle.toFixed(3)}deg, #0000 ${at(0)}, #000 ${at(softPx)})`];
  });
  return masks.length ? masks.join(', ') : undefined;
}
