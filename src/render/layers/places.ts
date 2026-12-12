import { Graphics } from 'pixi.js';
import type { Pen } from '../tiled-graphics';
import type { CompiledCity } from '../../network';
import type { Place } from '../../schema';
import { connectorPosition } from '../picking';
import { placeColors, style } from '../style';

export function placePath<T extends Pen>(
  graphics: T,
  shape: Place['shape'],
  kind: Place['kind'],
  zoom = 1,
): T {
  if (shape.kind === 'polygon') return graphics.poly(shape.ring);
  const { x, y } = shape.pos;
  const radius = Math.max(style.pointRadiusM, 8 / zoom);
  if (kind === 'residential') return graphics.circle(x, y, radius);
  const half = radius * 0.76;
  return graphics.roundRect(x - half, y - half, 2 * half, 2 * half, half * 0.3);
}

export function drawPlaces(
  graphics: Graphics,
  city: CompiledCity,
  shapes: readonly Place['shape'][],
  connectorGraphics: Pen = graphics,
  fillGraphics: Pen = graphics,
  placeBase?: number,
  aerodromeTint?: Pen,
): (zoom: number) => void {
  for (const connector of city.connectors) {
    const { centroid } =
      connector.parking === undefined
        ? city.places[connector.place]!
        : city.parking[connector.parking]!;
    const end = connectorPosition(city, connector);
    connectorGraphics
      .moveTo(centroid.x, centroid.y)
      .lineTo(end.x, end.y)
      .stroke({ width: 0.32, color: style.connector, alpha: 0.55 });
    connectorGraphics.circle(end.x, end.y, style.connectorRadiusM).fill(style.connector);
  }
  const points: Graphics[] = [];
  for (const { idx, id, kind } of city.places) {
    if (kind === 'station' && city.rail?.platforms.some((p) => p.station === id)) continue;
    const shape = shapes[idx]!;
    let target: Pen =
      shape.kind === 'polygon' && kind !== 'parking'
        ? kind === 'airport' && aerodromeTint
          ? aerodromeTint
          : fillGraphics
        : graphics;
    let local = shape;
    if (shape.kind === 'point') {
      const point = new Graphics();
      point.position.set(shape.pos.x, shape.pos.y);
      graphics.addChild(point);
      points.push(point);
      target = point;
      local = { kind: 'point', pos: { x: 0, y: 0 } };
    }
    const { fill, edge } = placeColors(kind, placeBase);
    // A parking area's place is its outline: the lot's aisles and stalls (TASK-104) lie inside.
    if (kind === 'parking' && local.kind === 'polygon')
      placePath(target, local, kind, Infinity).stroke({ color: edge, width: 1.2 });
    // TASK-162: a quiet tint over the surroundings, so buildings still show, with a thin edge.
    else
      placePath(target, local, kind, Infinity)
        .fill({ color: fill, alpha: local.kind === 'polygon' ? style.placeAlpha : 1 })
        .stroke({ color: edge, width: 0.6 });
  }
  return (zoom) => {
    for (const point of points) point.scale.set(Math.max(1, 8 / (zoom * style.pointRadiusM)));
  };
}
