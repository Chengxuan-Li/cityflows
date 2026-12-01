import { Container, Graphics } from 'pixi.js';
import { busStopColors, busStopCounts, busStopZoom, type BusStopPlacement } from '../bus-stops';
import { boxCorners } from './stations';

/** A sign is this wide on screen, and at least this wide on the map. */
const signPx = 13;
const signMinM = 1;
/** Zoom (pixels per metre) from which shelters and bays are drawn. */
const detailZoom = 2;

/** A bus from the front on a square, one unit wide. */
function drawSign(graphics: Graphics) {
  const { sign, ink } = busStopColors;
  graphics
    .roundRect(-0.5, -0.5, 1, 1, 0.2)
    .fill(sign)
    .stroke({ color: ink, width: 0.07 })
    .roundRect(-0.29, -0.31, 0.58, 0.52, 0.1)
    .fill(ink)
    .rect(-0.21, -0.2, 0.42, 0.2)
    .fill(sign)
    .rect(-0.24, 0.19, 0.12, 0.13)
    .rect(0.12, 0.19, 0.12, 0.13)
    .fill(ink);
}

export function drawBusStops(placements: readonly BusStopPlacement[]) {
  const grades = new Map<number, { container: Container; detail: Graphics; signs: Container }>();
  const at = (layer: number) => {
    let grade = grades.get(layer);
    if (!grade) {
      const container = new Container(),
        detail = new Graphics(),
        signs = new Container();
      container.addChild(detail, signs);
      grade = { container, detail, signs };
      grades.set(layer, grade);
    }
    return grade;
  };
  for (const p of placements) {
    const { detail, signs } = at(p.layer);
    if (p.bay)
      detail
        .poly(p.bay)
        .fill(busStopColors.bay)
        .stroke({ color: busStopColors.line, width: 0.15, alignment: 0.5 });
    if (p.shelter)
      detail
        .poly(boxCorners(p.shelter))
        .fill({ color: busStopColors.roof, alpha: 0.35 })
        .stroke({ color: busStopColors.roof, width: 0.12 });
    const sign = new Graphics();
    drawSign(sign);
    sign.position.set(p.sign.x, p.sign.y);
    signs.addChild(sign);
  }
  return {
    grades,
    counts: busStopCounts(placements),
    update(zoom: number, visible: boolean) {
      const size = Math.max(signMinM, signPx / zoom);
      for (const { container, detail, signs } of grades.values()) {
        container.visible = visible && zoom >= busStopZoom;
        detail.visible = zoom >= detailZoom;
        if (container.visible) for (const sign of signs.children) sign.scale.set(size);
      }
    },
  };
}
