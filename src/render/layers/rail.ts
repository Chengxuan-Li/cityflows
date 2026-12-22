import type { Pen } from '../tiled-graphics';
import type { RailShape } from '../rail-geometry';

export function drawRail(graphics: Pen, shape: RailShape) {
  if (!shape.polygons.length) return;
  for (const polygon of shape.polygons) graphics.poly(polygon);
  graphics.fill({ color: shape.color, alpha: shape.alpha });
}
