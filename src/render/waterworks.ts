import type { Graphics } from 'pixi.js';
import { parallelOffset } from '../geo/polyline';
import type { ContextFeature } from '../schema';
import type { MapPalette } from './style';

export type Waterwork = Extract<ContextFeature, { kind: 'line' }> & {
  class: 'weir' | 'dam' | 'lock_gate';
};
export const isWaterwork = (f: ContextFeature): f is Waterwork =>
  f.kind === 'line' && (f.class === 'weir' || f.class === 'dam' || f.class === 'lock_gate');

/** The widest a tagged `width` is read as the structure's own thickness: on weirs `width` is often
 * the span across the water. */
export const STRUCTURE_WIDTH_MAX_M = 6;
/** A weir's or dam's tagged thickness, or undefined (the caller's default) where none is tagged or
 * it is over `STRUCTURE_WIDTH_MAX_M`. */
export const structureWidth = (f: { widthM?: number }) =>
  f.widthM !== undefined && f.widthM <= STRUCTURE_WIDTH_MAX_M ? f.widthM : undefined;

/** A weir's crest, a dam's crest or a lock gate across the water, seen from above: a band of the
 * coping stone's colour (a weir `widthM` else 1.2 m, a dam 4 m), edged; a lock gate a dark band. */
export function drawWaterwork(g: Graphics, f: Waterwork, palette: MapPalette) {
  if (f.class === 'lock_gate') {
    g.poly(f.line, false).stroke({ color: palette.context.wallEdge, width: 0.8, cap: 'butt' });
    return;
  }
  const width = structureWidth(f) ?? (f.class === 'weir' ? 1.2 : 4);
  g.poly(f.line, false).stroke({
    color: palette.context.waterCoping,
    width,
    cap: 'butt',
    join: 'miter',
  });
  for (const side of [-1, 1])
    g.poly(parallelOffset(f.line, (side * width) / 2), false).stroke({
      color: palette.context.wallEdge,
      width: 0.3,
      join: 'round',
    });
}
