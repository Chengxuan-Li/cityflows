import { Color, type BufferGeometry } from 'three';
import { lonLatToLocal } from '../../../geo/projection';
import type { Vec2 } from '../../../geo/vec2';
import { residentialSurface, terrainGroundAreas } from '../../../render3d/context';
import { edgeSide, type EdgeSide } from '../../../render3d/cover-edges';
import type { LayerBuilder, LayerTileContent } from '../types';
import {
  earthworksTile,
  groundFeaturesNear,
  openedTerrain,
  snapped,
  terrainGroundBounds,
  type GroundContext,
} from './build';
import { GROUND_RASTER, predictHeights, type RasterExtra } from './raster-format';

/**
 * Tiled region: the `ground-raster` layer's builder (raster-format.ts says what a tile holds). The
 * classes are the `ground` layer's areas on terrain (context.ts `terrainGroundAreas`, the features
 * within `BLEND_MARGIN_M` of the tile, as `terrainGroundTile` takes them), painted in their draw
 * order at each pixel's middle, the topmost winning as it does in `buildTerrainGround`; the open
 * ground between them is the palette's background (residential's surface, as there). The holes the
 * terrain's mesh has for water and the rail's cuttings (`openedTerrain`'s patches), the outside of
 * a polygon import's boundary and of the terrain ground's box are class 0. Not drawn: the land
 * cover's soft bands (cover-edges.ts; the view roughens the edges instead), the excavation banks
 * round the buildings and their level floors (the buildings stand on the terrain itself), and a
 * steep slope's wooded tint, which the view makes from its normal (each class's `bank`).
 */

/** The class raster's pixel, metres (the tile's side is split into whole pixels near it). At 2 m
 * a forest track of 3 m breaks up close by; its classes are some 60 % of the 1 m ones' bytes
 * (2026-12-22, a Taunus unit: 2.3 against 3.7 MB with the heights). */
export const RASTER_PIXEL_M = 1;

/** How ragged a class's edge is drawn, metres either way (the view's noise moves the edge by up
 * to this where both sides have some): about half the land cover band its kind takes against its
 * neighbours (cover-edges.ts `edgeBand`: 8 m between fields and meadows, 6 m at a wood's edge, 3 m
 * between bare grounds); built land, paving and water none, so they meet everything crisply; a
 * lawn's mown edge and an allotment's tracks a little. Residential land (the open ground) is
 * ragged where greenery meets it. */
const RAGGED_M: Record<EdgeSide, number> = {
  rural: 4,
  woodland: 3,
  open: 3,
  grass: 1,
  managed: 0.4,
  track: 0.3,
  bare: 1.5,
  built: 0,
  water: 0,
};

/** `coverAxis` to a 256th of a half turn: a field's rows keep their direction (half a degree), and
 * neighbouring areas of one kind mostly share a class. Ground solar's axis (its rows' start in its
 * steps, land-cover.ts) is kept as it is. */
const axisClass = (axis: number) =>
  axis < Math.PI ? Math.round((axis / Math.PI) * 256) * (Math.PI / 256) : axis;

/** Calls `span(row, first, last)` for the pixels of an `n` by `n` raster from (`minX`, `minY`),
 * `px` a pixel, whose middles lie inside `rings` (even-odd, each ring closed or not). */
export function scanRings(
  rings: readonly (readonly Vec2[])[],
  minX: number,
  minY: number,
  px: number,
  n: number,
  span: (row: number, first: number, last: number) => void,
) {
  // The edges by the first row whose middle they cross: x at that row, its step a row, its last row.
  const edges: { row: number; last: number; x: number; dx: number }[] = [];
  for (const ring of rings)
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k]!,
        b = ring[(k + 1) % ring.length]!;
      if (a.y === b.y) continue;
      const [lo, hi] = a.y < b.y ? [a, b] : [b, a];
      // Rows whose middle y satisfies lo.y <= y < hi.y.
      const first = Math.max(0, Math.ceil((lo.y - minY) / px - 0.5));
      const last = Math.min(n - 1, Math.ceil((hi.y - minY) / px - 0.5) - 1);
      if (first > last) continue;
      const slope = (hi.x - lo.x) / (hi.y - lo.y);
      const y = minY + (first + 0.5) * px;
      edges.push({ row: first, last, x: lo.x + (y - lo.y) * slope, dx: slope * px });
    }
  if (!edges.length) return;
  edges.sort((a, b) => a.row - b.row);
  let next = 0;
  let active: typeof edges = [];
  const xs: number[] = [];
  for (let row = edges[0]!.row; row < n && (next < edges.length || active.length); row++) {
    while (next < edges.length && edges[next]!.row === row) active.push(edges[next++]!);
    active = active.filter((e) => e.last >= row);
    xs.length = 0;
    for (const e of active) xs.push(e.x);
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      // Pixels whose middle x satisfies xs[k] <= x < xs[k + 1].
      const first = Math.max(0, Math.ceil((xs[k]! - minX) / px - 0.5));
      const last = Math.min(n - 1, Math.ceil((xs[k + 1]! - minX) / px - 0.5) - 1);
      if (first <= last) span(row, first, last);
    }
    for (const e of active) e.x += e.dx;
  }
}

/** The raster ground of the square from (`minX`, `minY`), `sizeM` a side, `n` pixels a side: its
 * classes (0: none) and their table, or null where it has no ground. */
export function groundClasses(
  ctx: GroundContext,
  minX: number,
  minY: number,
  sizeM: number,
  n: number,
): { classes: Uint8Array | Uint16Array; table: number[] } | null {
  const px = sizeM / n;
  const maxX = minX + sizeM,
    maxY = minY + sizeM;
  const raster = new Uint16Array(n * n);
  const table: number[] = [];
  const ids = new Map<string, number>();
  const classOf = (
    color: { r: number; g: number; b: number },
    surface: number,
    axis: number,
    side: EdgeSide,
  ): number => {
    const entry = [
      Math.round(color.r * 255),
      Math.round(color.g * 255),
      Math.round(color.b * 255),
      surface,
      axisClass(axis),
      RAGGED_M[side],
    ];
    const key = entry.join();
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size + 1;
      ids.set(key, id);
      table.push(...entry);
    }
    return id;
  };
  const paint = (rings: readonly (readonly Vec2[])[], id: number) =>
    scanRings(rings, minX, minY, px, n, (row, first, last) =>
      raster.fill(id, row * n + first, row * n + last + 1),
    );
  // The open ground between the areas (`buildTerrainGround`'s last `emit`).
  raster.fill(classOf(new Color(ctx.palette.background), residentialSurface, 0, 'open'));
  const box = { minX, minY, maxX, maxY };
  for (const area of terrainGroundAreas(groundFeaturesNear(ctx, box), ctx.palette))
    paint(area.rings, classOf(area.color, area.surface, area.axis, edgeSide(area.feature)));
  // The terrain's holes: water and the rail's cuttings.
  const terrain = openedTerrain(ctx);
  for (const id of terrain.patchAreas?.near(minX, minY, maxX, maxY) ?? []) {
    const patch = terrain.patches[id]!;
    if (patch.water || patch.open) paint(patch.rings, 0);
  }
  // Past the terrain ground's box, and outside a polygon import's boundary.
  const whole = terrainGroundBounds(ctx);
  const inside = new Uint8Array(n * n);
  const geo = ctx.source.geo;
  const ring = geo?.boundary?.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
  const rect = [
    { x: whole.minX, y: whole.minY },
    { x: whole.maxX, y: whole.minY },
    { x: whole.maxX, y: whole.maxY },
    { x: whole.minX, y: whole.maxY },
  ];
  for (const rings of ring ? [[rect], [ring]] : [[rect]])
    scanRings(rings, minX, minY, px, n, (row, first, last) => {
      for (let i = row * n + first; i <= row * n + last; i++) inside[i]!++;
    });
  const needed = ring ? 2 : 1;
  let any = false;
  for (let i = 0; i < raster.length; i++) {
    if (inside[i] !== needed) raster[i] = 0;
    else if (raster[i]) any = true;
  }
  if (!any) return null;
  return { classes: ids.size < 256 ? Uint8Array.from(raster) : raster, table };
}

/** The graded ground's heights at the terrain grid's nodes round the square (a node more each side
 * than a sample in it reads, so the view's normals there see their neighbours), centimetres. */
export function groundHeights(ctx: GroundContext, minX: number, minY: number, sizeM: number) {
  const terrain = openedTerrain(ctx);
  const grid = terrain.grid!;
  const span = (min: number, origin: number, count: number) => {
    const first = Math.max(0, Math.floor((min - origin) / grid.cellM) - 1);
    const last = Math.min(count - 1, Math.ceil((min + sizeM - origin) / grid.cellM) + 1);
    return [first, last] as const;
  };
  const [c0, c1] = span(minX, grid.originM.x, grid.cols);
  const [r0, r1] = span(minY, grid.originM.y, grid.rows);
  const cols = c1 - c0 + 1,
    rows = r1 - r0 + 1;
  const originM = { x: grid.originM.x + c0 * grid.cellM, y: grid.originM.y + r0 * grid.cellM };
  const metres = new Float64Array(cols * rows);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      metres[r * cols + c] = terrain.surfaceAt(
        originM.x + c * grid.cellM,
        originM.y + r * grid.cellM,
      );
  // The first node's metre, so its residual (from nothing) is small too.
  const baseM = Math.floor(metres[0]!);
  const cm = new Int32Array(cols * rows);
  for (let i = 0; i < cm.length; i++) cm[i] = Math.round((metres[i]! - baseM) * 100);
  return {
    extra: { originM, cellM: grid.cellM, cols, rows, baseM },
    h: predictHeights(cm, cols, rows),
  };
}

export const groundRaster: LayerBuilder = {
  name: GROUND_RASTER,
  grid: 'ground',
  tile(ctx, c, r): LayerTileContent | null {
    if (!ctx.source.terrain) return null;
    const minX = ctx.origin.x + c * ctx.farM,
      minY = ctx.origin.y + r * ctx.farM;
    const n = Math.round(ctx.farM / RASTER_PIXEL_M);
    const ground = groundClasses(ctx, minX, minY, ctx.farM, n);
    if (!ground) return null;
    const heights = groundHeights(ctx, minX, minY, ctx.farM);
    const meshes: Record<string, BufferGeometry> = {};
    const earthworks = earthworksTile(ctx, minX, minY, ctx.farM);
    if (earthworks) meshes.earthworks = earthworks;
    const extra: RasterExtra = { heights: heights.extra, n, table: ground.table };
    return {
      ...(snapped(meshes) ?? {}),
      instances: {
        heights: { h: { array: heights.h, itemSize: 1 } },
        classes: { c: { array: ground.classes, itemSize: 1 } },
      },
      extra,
    };
  },
};

/** The raster ground's builder (bench/tiles-build-layers.ts runs it with `--layers ground-raster`). */
export const builders: LayerBuilder[] = [groundRaster];
