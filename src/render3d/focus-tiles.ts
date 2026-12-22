import { DataTexture, NearestFilter, RedFormat, UnsignedByteType, Vector4 } from 'three';
import type { Box } from '../render/focus';

/** TASK-523 (tiles): which tiles of the focus are built, for the far layer (far.ts) and the far
 * water (water.ts), which give way to the focus only there: one texel a tile over `focusTilesBox`,
 * 255 where the tile's streets and buildings are in. Without tiles (one texel, an endless box)
 * everywhere counts as built, and the focus's box alone decides. */
const texture = new DataTexture(new Uint8Array([255]), 1, 1, RedFormat, UnsignedByteType);
texture.magFilter = texture.minFilter = NearestFilter;
texture.needsUpdate = true;

export const focusTilesUniforms = {
  focusTiles: { value: texture },
  focusTilesBox: { value: new Vector4(-1e9, -1e9, 1e9, 1e9) },
};

/** GLSL: `cfTileIn(p)`, 1 where the tile at ground point `p` (x east, y south) is built, else 0. */
export const focusTilesGlsl = `uniform sampler2D focusTiles; uniform vec4 focusTilesBox;
float cfTileIn(vec2 p) {
  vec2 uv = (p - focusTilesBox.xy) / (focusTilesBox.zw - focusTilesBox.xy);
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) return 0.0;
  return step(0.5, texture2D(focusTiles, uv).r);
}
`;

/** Sets the built tiles: `box` covers `columns` × `rows` tiles, and `built(i, j)` says whether the
 * tile in column `i` and row `j` from its corner (min x, min y) is built. */
export function setFocusTiles(
  box: Box,
  columns: number,
  rows: number,
  built: (i: number, j: number) => boolean,
) {
  const image = texture.image as { data: Uint8Array; width: number; height: number };
  let data = image.data;
  if (image.width !== columns || image.height !== rows) {
    texture.dispose();
    data = new Uint8Array(columns * rows);
    image.data = data;
    image.width = columns;
    image.height = rows;
  }
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < columns; i++) data[j * columns + i] = built(i, j) ? 255 : 0;
  texture.needsUpdate = true;
  focusTilesUniforms.focusTilesBox.value.set(box.minX, box.minY, box.maxX, box.maxY);
}

/** Back to no tiles: the focus's box alone decides (a place built whole, or the next city). */
export function clearFocusTiles() {
  setFocusTiles({ minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 }, 1, 1, () => true);
}
