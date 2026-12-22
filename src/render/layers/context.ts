import { BufferImageSource, Container, FillPattern, Graphics, Matrix, Texture } from 'pixi.js';
import { drawnSize, TiledGraphics } from '../tiled-graphics';
import { parallelOffset } from '../../geo/polyline';
import type { ContextFeature } from '../../schema';
import { groundSurface, surfaceGrain, type Surface } from '../vegetation';
import { coverAxisOf, landCoverOf, patternPixels, type Pattern } from '../land-cover';
import {
  areaColour,
  contextDrawOrder,
  contextRank,
  groundFeature,
  mapPalettes,
  style,
  waterwayWidthM,
  type MapPalette,
} from '../style';
import { drawTurbines } from './turbines';
import { drawWaterwork, isWaterwork } from '../waterworks';
import { drawStructures } from './structures';
import { structureOutlines } from '../structures';

export function drawContext(
  features: readonly ContextFeature[],
  palette: MapPalette = mapPalettes.light,
  aerodrome = false,
) {
  const container = new Container();
  container.eventMode = 'none';
  const patterns = new Map<Surface, FillPattern>();
  const pattern = (surface: Surface) => {
    if (!patterns.has(surface)) {
      const texture = new Texture({
        source: new BufferImageSource({
          resource: surfaceGrain(surface),
          width: 64,
          height: 64,
          alphaMode: 'no-premultiply-alpha',
        }),
      });
      const fill = new FillPattern({ texture, repetition: 'repeat' });
      fill.setTransform(new Matrix().scale(0.04, 0.04));
      patterns.set(surface, fill);
    }
    return patterns.get(surface)!;
  };
  // Land cover's patterns (land-cover.ts `patternPixels`), mipmapped so they fade to their mean
  // shade zoomed out rather than shimmer; scaled and turned per area.
  const covers = new Map<string, Texture>();
  const coverTexture = (pattern: Pattern, contrast: number) => {
    const key = `${pattern}:${contrast}`;
    if (!covers.has(key))
      covers.set(
        key,
        new Texture({
          source: new BufferImageSource({
            resource: patternPixels(pattern, contrast),
            width: 64,
            height: 64,
            alphaMode: 'no-premultiply-alpha',
            autoGenerateMipmaps: true,
            addressMode: 'repeat',
          }),
        }),
      );
    return covers.get(key)!;
  };
  container.on('destroyed', () => {
    for (const fill of patterns.values()) fill.destroy();
    for (const texture of covers.values()) texture.destroy(true);
  });
  // TASK-523: drawn by tile, built near the view (`TiledGraphics`).
  const shapes = new TiledGraphics();
  const ties = new TiledGraphics();
  const land = aerodrome ? new TiledGraphics() : shapes;
  const aerodromeTint = aerodrome ? new Graphics() : undefined;
  if (aerodromeTint) container.addChild(land, aerodromeTint);
  container.addChild(shapes, ties);
  // TASK-273: walls are drawn above the place tints (the scene puts this layer there), so a wall
  // through a tinted place still reads; it stays under the roads and the walk on the wall.
  const walls = new TiledGraphics();
  container.on('destroyed', () => walls.destroy());
  // Broad terrain first, then land cover and water, then footprints and lines.
  const rank = contextRank;
  // A round outline its structure's disc draws (render/structures.ts).
  const drawnAsStructure = structureOutlines(features);
  let drawnRank = NaN;
  for (const feature of contextDrawOrder(features)) {
    if (isWaterwork(feature)) drawWaterwork(walls, feature, palette);
    if (!groundFeature(feature)) continue;
    if (feature.kind === 'area' && drawnAsStructure.has(feature)) continue;
    // Each rank draws over the ranks before it, in every tile.
    if (rank(feature) !== drawnRank) {
      drawnRank = rank(feature);
      land.phase();
      shapes.phase();
    }
    if (feature.kind === 'area') {
      const target = rank(feature) < 2 ? land : shapes;
      const color = areaColour(feature, palette);
      const cover = landCoverOf(feature)?.type;
      const surface = groundSurface(feature);
      target.poly(feature.rings[0]!).fill(
        cover && !['plain', 'lawn', 'meadow'].includes(cover.pattern)
          ? {
              texture: coverTexture(cover.pattern, cover.contrast),
              matrix: new Matrix()
                .scale(Math.max(cover.periodM, 2) / 16, Math.max(cover.periodM, 2) / 16)
                .rotate(coverAxisOf(feature)),
              textureSpace: 'global',
              color,
            }
          : surface
            ? {
                texture: pattern(surface).texture,
                matrix: pattern(surface).transform,
                textureSpace: 'global',
                color,
              }
            : color,
      );
      for (const hole of feature.rings.slice(1)) target.poly(hole);
      if (feature.rings.length > 1) target.cut();
      if (feature.class === 'building')
        for (const ring of feature.rings)
          shapes.poly(ring).stroke({ color: palette.context.buildingEdge, width: 0.2 });
    } else if (feature.class === 'city_wall' || feature.class === 'city_gate') {
      // TASK-273: a wall band of the wall's width (an arch's depth), edged; a gate arch is darker.
      const gate = feature.class === 'city_gate';
      const width = feature.widthM ?? (gate ? 3 : 2);
      walls.poly(feature.line, false).stroke({
        color: gate ? palette.context.wallEdge : palette.context.wall,
        width,
        cap: 'butt',
        join: 'miter',
      });
      for (const side of [-1, 1])
        walls.poly(parallelOffset(feature.line, (side * width) / 2), false).stroke({
          color: palette.context.wallEdge,
          width: 0.5,
          join: 'round',
        });
    } else {
      const water = feature.class === 'waterway';
      shapes.poly(feature.line, false).stroke({
        color: feature.class === 'waterway' ? palette.context.water : style.context[feature.class],
        width: water ? waterwayWidthM(feature) : feature.class === 'tram' ? 0.45 : 0.7,
        cap: 'round',
        join: 'round',
      });
      if (feature.class !== 'rail') continue;
      let next = 0;
      for (let i = 1; i < feature.line.length; i++) {
        const a = feature.line[i - 1]!,
          b = feature.line[i]!;
        const dx = b.x - a.x,
          dy = b.y - a.y,
          length = Math.hypot(dx, dy);
        if (!length) continue;
        while (next < length) {
          const x = a.x + (dx * next) / length,
            y = a.y + (dy * next) / length;
          ties
            .moveTo(x - (dy / length) * 1.3, y + (dx / length) * 1.3)
            .lineTo(x + (dy / length) * 1.3, y - (dx / length) * 1.3);
          next += 3;
        }
        next -= length;
      }
    }
  }
  drawStructures(shapes, features, palette);
  ties.stroke({ color: style.context.rail, width: 0.35 });
  drawTurbines(walls, features, palette);

  return {
    container,
    ties,
    walls,
    aerodromeTint,
    size: drawnSize(aerodrome ? container : shapes),
    setVisible(visible: boolean) {
      if (aerodromeTint) land.visible = shapes.visible = visible;
      else container.visible = visible;
      walls.visible = visible;
    },
  };
}
