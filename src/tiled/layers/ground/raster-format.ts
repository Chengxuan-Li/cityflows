/**
 * Tiled region, the raster ground (layer `ground-raster`, on the `ground` grid, off by default):
 * the terrain's ground of a tile as two small rasters and a table, drawn by one shared grid mesh
 * that the vertex shader lifts to the heights and the fragment shader colours by class
 * (raster-view.ts), instead of the `ground` layer's mesh cut by every land use edge (build.ts).
 *
 * A tile holds:
 * - `heights` (instance set, `h`: Int16): the graded ground's heights (heights.ts `cityHeights`, as
 *   the `ground` layer's mesh has them, not the bare `terrain-heights`) at the terrain grid's nodes
 *   round the tile's square, centimetres above `heights.baseM`, each as its difference from the
 *   plane through its left, upper and upper-left neighbours (`predictHeights`): smooth ground is a
 *   run of small numbers, which gzip takes to under half;
 * - `classes` (instance set, `c`: Uint8, or Uint16 past 255 classes): the square in `n` by `n`
 *   pixels, row by row from its corner (x across, z down), each the class of the ground at the
 *   pixel's middle, 0 where there is none (water, a rail cutting, past the place's ground);
 * - `extra.table`: each class from 1, six numbers: its colour (the vertex colour the mesh would
 *   carry, 0 to 255 of the linear value), `surfaceIndex` and `coverAxis` (context.ts), and how
 *   ragged its edges are drawn, metres (raster.ts `RAGGED_M`), in order;
 * - mesh `earthworks`: the rail's earthwork slopes, as the `ground` layer carries them.
 *
 * Version 2 (`extra.version`; none is version 1) adds, so that the edges are drawn where they lie
 * and not along the pixels:
 * - `classes.d` (Uint8, one a pixel): the distance from the pixel's middle to the nearest edge
 *   of an area, a hole or the ground's bounds there, in 15ths of `extra.edgePx` pixels (the most
 *   kept); the view finds an edge between pixels of two classes where these distances, signed by
 *   class, cross zero (raster.ts `edgeDistances`);
 * - `bands.b` (instance set, Uint16; only where there are any): the land cover's soft bands, as
 *   the `ground` layer's mesh blends them, every second pixel (`extra.bandN` a side): the class
 *   of the area whose band lies there (low 12 bits; 0 none) and the `coverEdge` across it, 1 to 2
 *   in 15ths (high 4 bits) (raster.ts `bandRaster`).
 * A page that knows only version 1 draws a version 2 tile as before (it reads neither); this
 * page draws a version 1 tile as before, and none of a later version.
 */

/** The format's version this builds and the view reads (`RasterExtra.version`). */
export const RASTER_VERSION = 2;

export const GROUND_RASTER = 'ground-raster';

/** Numbers a class takes in `RasterExtra.table`. */
export const CLASS_STRIDE = 6;

export interface RasterExtra {
  /** The block of the terrain grid's nodes the heights hold: its first node, its cell, its size in
   * nodes, and the centimetres' base. */
  heights: {
    originM: { x: number; y: number };
    cellM: number;
    cols: number;
    rows: number;
    baseM: number;
  };
  /** Pixels a side of the class raster over the tile's square. */
  n: number;
  table: number[];
  /** Version 2 on: the format's version (none: 1). */
  version?: number;
  /** Version 2 on: the edges' distances' range, pixels (`classes.d` 15 is this or more). */
  edgePx?: number;
  /** Version 2 on, where the tile has soft bands: texels a side of `bands.b`. */
  bandN?: number;
}

/** `h` (cols by rows, row by row) as the residuals from the plane of its left, upper and
 * upper-left neighbours (the left or upper one alone on the first row and column). */
export function predictHeights(h: Int32Array, cols: number, rows: number): Int16Array {
  const out = new Int16Array(cols * rows);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const left = c ? h[i - 1]! : 0,
        up = r ? h[i - cols]! : 0;
      const guess = c && r ? left + up - h[i - cols - 1]! : c ? left : up;
      const d = h[i]! - guess;
      if (d < -32768 || d > 32767) throw new Error(`ground-raster: a residual of ${d} cm`);
      out[i] = d;
    }
  return out;
}

/** `predictHeights` undone: the heights, metres (Float32, for the vertex shader's texture). */
export function unpredictHeights(
  residuals: ArrayLike<number>,
  cols: number,
  rows: number,
  baseM: number,
): Float32Array {
  const h = new Int32Array(cols * rows);
  const out = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const left = c ? h[i - 1]! : 0,
        up = r ? h[i - cols]! : 0;
      h[i] = residuals[i]! + (c && r ? left + up - h[i - cols - 1]! : c ? left : up);
      out[i] = baseM + h[i]! / 100;
    }
  return out;
}

/** TASK-733: in the `lod` mode, the mesh ground draws only where the far tier's error on screen is
 * over this share of the threshold (lod.ts; the near tier is where it is over 1), the raster
 * ground in the rest: where a metre is 1.6 px or more on the screen at a square's nearest point,
 * some 700 m from the camera, so the ground's thinnest ribbons (0.45 and 0.7 m, narrower than a
 * raster pixel) stay the mesh's close up. With the raster's tiles boxed (raster.ts `rasterBox`)
 * the two draw the same: Frankfurt's poses from 0.12 to 20 px a metre drawn both ways differ in
 * 0.2 % of the pixels or less, at the hand-over too (2 and 8 drew alike). From 1.2 px a metre at
 * 55° no mesh tile is left (seven before, some 12 MB). */
export const MESH_GROUND_SHARE = 4;

/** How the page draws the ground on terrain (URL `&ground=`): by the levels of detail (`lod`, the
 * default: the `ground` layer's mesh where the far tier's error is over `MESH_GROUND_SHARE` of the
 * threshold, lod.ts, or `lod:<share>`, and the raster ground in the rest of the far tier), the
 * mesh everywhere (`mesh`), the raster ground everywhere (`raster`), or the mesh for the ground
 * tiles within `meshM` of the camera's target and the raster beyond (`hybrid`, `hybrid:<metres>`,
 * 1,000 m by default). A release without the `ground-raster` layer draws the mesh whatever this
 * says, and one with it where a pack has no raster tile (view3d.ts). */
export function groundMode(search = globalThis.location?.search ?? ''): {
  mode: 'lod' | 'mesh' | 'raster' | 'hybrid';
  meshM: number;
  share: number;
} {
  const value = new URLSearchParams(search).get('ground') ?? '';
  const share = MESH_GROUND_SHARE;
  if (value === 'raster') return { mode: 'raster', meshM: -1, share };
  if (value === 'mesh') return { mode: 'mesh', meshM: Infinity, share };
  const hybrid = /^hybrid(?::(\d+))?$/.exec(value);
  if (hybrid) return { mode: 'hybrid', meshM: hybrid[1] ? Number(hybrid[1]) : 1000, share };
  const lod = /^lod:(\d+(?:\.\d+)?)$/.exec(value);
  return { mode: 'lod', meshM: Number.NaN, share: lod ? Number(lod[1]) : share };
}
