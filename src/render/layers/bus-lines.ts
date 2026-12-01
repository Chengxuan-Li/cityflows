import { Graphics } from 'pixi.js';
import type { BusLineShape } from '../bus-lines';

/** A line is this wide on screen, and at least this wide on the map. */
const linePx = 3;
const lineMinM = 1.2;

export const noBusLines = { lines: 0, directions: 0 };

export function drawBusLines(shapes: readonly BusLineShape[]) {
  const graphics = new Graphics();
  graphics.alpha = 0.85;
  let drawn = 0;
  return {
    graphics,
    counts: {
      lines: new Set(shapes.map(({ line }) => line)).size,
      directions: shapes.length,
    },
    update(zoom: number, visible: boolean) {
      graphics.visible = visible;
      const width = Math.max(lineMinM, linePx / zoom);
      if (!visible || width === drawn) return;
      drawn = width;
      graphics.clear();
      for (const { color, points } of shapes) {
        // The two directions of a street lie either side of its middle.
        points.forEach(({ pos, kerb, order }, i) => {
          const away = (order + 0.5) * width * 1.15;
          const x = pos.x + kerb.x * away;
          const y = pos.y + kerb.y * away;
          if (i) graphics.lineTo(x, y);
          else graphics.moveTo(x, y);
        });
        graphics.stroke({ color, width, join: 'round', cap: 'round' });
      }
    },
  };
}
