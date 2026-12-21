import { Container, Graphics, GraphicsContext } from 'pixi.js';
import type { ContextFeature } from '../../schema';
import {
  boulderSize,
  cliffBand,
  cliffSamples,
  cliffWidthM,
  cliffHeightM,
  isCliff,
  isLandformPoint,
} from '../landforms';
import { mixColor, type MapPalette } from '../style';

/** A summit's triangle is this wide on screen, a saddle's mark this wide. */
const summitPx = 8;
const saddlePx = 6;
/** Zooms (pixels per metre): a named summit or saddle shows with its label, an unnamed one, a
 * rock and a stone from closer in, and a cliff's hachures closer still. */
const namedZoom = 0.15;
const detailZoom = 0.5;
const hachureZoom = 0.8;
/** A rock is at least this wide on screen. */
const rockMinPx = 1.5;
const summitColour = 0x6b645a;
const volcanoColour = 0x8a4b3a;

/** One unit wide, centred: a summit's triangle, a volcano's with a crater notched from its top, a
 * saddle's two facing arcs. */
function summitShape(volcano: boolean) {
  const context = new GraphicsContext();
  const outline = volcano
    ? [-0.5, 0.35, 0.5, 0.35, 0.155, -0.25, 0, -0.12, -0.155, -0.25]
    : [-0.5, 0.35, 0.5, 0.35, 0, -0.52];
  return context
    .poly(outline)
    .fill(volcano ? volcanoColour : summitColour)
    .stroke({ color: 0xffffff, width: 0.12, alignment: 0 });
}
function saddleShape() {
  const context = new GraphicsContext();
  for (const side of [-1, 1]) {
    const start = side < 0 ? -0.9 : Math.PI - 0.9;
    context.arc(side * 0.62, 0, 0.45, start, start + 1.8).stroke({
      color: summitColour,
      width: 0.16,
      cap: 'round',
    });
  }
  return context;
}

/**
 * Landforms in 2D (render/landforms.ts): each cliff a band of rock on its low side, its top edge
 * drawn darker and hachures pointing down it; summits, volcanoes and saddles as screen-sized
 * symbols; rocks and stones as discs of their width. `ground` lies with the walls over the place
 * tints; `markers` above the places. Both follow the context layer's switch. Undefined where
 * there are none.
 */
export function drawLandforms(features: readonly ContextFeature[], palette: MapPalette) {
  if (!features.some((f) => isCliff(f) || isLandformPoint(f))) return;
  const rock = palette.context.cover.rock!;
  const ink = mixColor(rock, 0x000000, 0.4);
  const ground = new Container();
  const bands = new Graphics();
  const hachures = new Graphics();
  const markers = new Container();
  ground.addChild(bands, hachures);
  ground.eventMode = markers.eventMode = 'none';
  const summit = summitShape(false),
    volcano = summitShape(true),
    saddle = saddleShape();
  const disc = new GraphicsContext()
    .circle(0, 0, 1)
    .fill(rock)
    .stroke({ color: mixColor(rock, 0x000000, 0.3), width: 0.12 });
  const scaled: { graphics: Graphics; sizePx?: number; sizeM?: number; minZoom: number }[] = [];
  let count = 0;
  for (const f of features) {
    if (isCliff(f)) {
      count++;
      const widthM = cliffWidthM(cliffHeightM(f));
      bands.poly(cliffBand(f, widthM)).fill({ color: rock, alpha: 0.8 });
      bands.poly(f.line, false).stroke({ color: ink, width: 0.6, join: 'round' });
      // Ticks from the top toward the low side, tapering, every 2.5 m.
      const tick = Math.min(widthM, 4);
      for (const { p, n } of cliffSamples(f.line)) {
        const tx = -n.y * 0.175,
          ty = n.x * 0.175;
        hachures
          .poly([p.x - tx, p.y - ty, p.x + tx, p.y + ty, p.x + n.x * tick, p.y + n.y * tick])
          .fill(ink);
      }
    } else if (isLandformPoint(f)) {
      count++;
      const rocky = f.sub === 'rock' || f.sub === 'stone';
      const graphics = new Graphics(
        rocky ? disc : f.sub === 'saddle' ? saddle : f.sub === 'volcano' ? volcano : summit,
      );
      graphics.position.set(f.pos.x, f.pos.y);
      // A wood's rocks run to hundreds: off screen, skipped.
      graphics.cullable = true;
      markers.addChild(graphics);
      scaled.push(
        rocky
          ? { graphics, sizeM: boulderSize(f).widthM / 2, minZoom: detailZoom }
          : {
              graphics,
              sizePx: f.sub === 'saddle' ? saddlePx : summitPx,
              minZoom: f.name ? namedZoom : detailZoom,
            },
      );
    }
  }
  return {
    ground,
    markers,
    count,
    update(zoom: number, visible: boolean) {
      ground.visible = markers.visible = visible;
      hachures.visible = zoom >= hachureZoom;
      if (!visible) return;
      for (const { graphics, sizePx, sizeM, minZoom } of scaled) {
        graphics.visible = zoom >= minZoom;
        if (graphics.visible)
          graphics.scale.set(
            sizePx === undefined ? Math.max(sizeM!, rockMinPx / 2 / zoom) : sizePx / zoom,
          );
      }
    },
    destroy() {
      // The bands and hachures own their contexts; the markers share theirs, destroyed below.
      bands.destroy({ context: true });
      hachures.destroy({ context: true });
      ground.destroy();
      markers.destroy({ children: true });
      for (const context of [summit, volcano, saddle, disc]) context.destroy();
    },
  };
}
