import { Color, type BufferGeometry } from 'three';
import { lonLatToLocal } from '../../../geo/projection';
import type { Vec2 } from '../../../geo/vec2';
import { residentialSurface, terrainGroundAreas } from '../../../render3d/context';
import { edgeSide, terrainBands, type EdgeSide } from '../../../render3d/cover-edges';
import type { ContextFeature } from '../../../schema';
import type { LayerBuilder, LayerTileContent } from '../types';
import {
  earthworksTile,
  groundFeaturesNear,
  openedTerrain,
  snapped,
  terrainGroundBounds,
  type GroundContext,
} from './build';
import { GROUND_RASTER, predictHeights, RASTER_VERSION, type RasterExtra } from './raster-format';

/**
 * Tiled region: the `ground-raster` layer's builder (raster-format.ts says what a tile holds). The
 * classes are the `ground` layer's areas on terrain (context.ts `terrainGroundAreas`, the features
 * within `BLEND_MARGIN_M` of the tile, as `terrainGroundTile` takes them), painted in their draw
 * order at each pixel's middle, the topmost winning as it does in `buildTerrainGround`; the open
 * ground between them is the palette's background (residential's surface, as there). The holes the
 * terrain's mesh has for water and the rail's cuttings (`openedTerrain`'s patches), the outside of
 * a polygon import's boundary and of the terrain ground's box are class 0. With them (format 2)
 * each pixel's distance to the nearest edge (`edgeDistances`, so the view draws the edges where
 * they lie) and the land cover's soft bands (`bandRaster`, from cover-edges.ts `terrainBands`, as
 * the mesh blends them). Not drawn: the excavation banks round the buildings and their level
 * floors (the buildings stand on the terrain itself, which they hide), and a steep slope's wooded
 * tint, which the view makes from its normal (each class's `bank`).
 */

/** The class raster's pixel, metres (the tile's side is split into whole pixels near it). At 2 m
 * a forest track of 3 m breaks up close by; its classes are some 60 % of the 1 m ones' bytes
 * (2026-12-22, a Taunus unit: 2.3 against 3.7 MB with the heights). */
export const RASTER_PIXEL_M = 1;

/** How ragged a class's edge is drawn in a format 1 tile, metres either way (the view's noise
 * moves the edge by up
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
): {
  classes: Uint8Array | Uint16Array;
  table: number[];
  edges: Uint8Array;
  bands: Uint16Array | null;
} | null {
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
  // Each pixel's area, by its place in the draw order (-1: the open ground; `HOLE`: a hole).
  const level = new Int32Array(n * n).fill(-1);
  /** Every ring painted, with the level of its area, for the edges' distances. */
  const outlines: { rings: readonly (readonly Vec2[])[]; level: number }[] = [];
  const paint = (rings: readonly (readonly Vec2[])[], id: number, at: number) => {
    outlines.push({ rings, level: at });
    scanRings(rings, minX, minY, px, n, (row, first, last) => {
      raster.fill(id, row * n + first, row * n + last + 1);
      level.fill(at, row * n + first, row * n + last + 1);
    });
  };
  // The open ground between the areas (`buildTerrainGround`'s last `emit`).
  raster.fill(classOf(new Color(ctx.palette.background), residentialSurface, 0, 'open'));
  const box = { minX, minY, maxX, maxY };
  const areas = terrainGroundAreas(groundFeaturesNear(ctx, box), ctx.palette);
  const classes = areas.map((area) =>
    classOf(area.color, area.surface, area.axis, edgeSide(area.feature)),
  );
  areas.forEach((area, i) => paint(area.rings, classes[i]!, i));
  // The terrain's holes: water and the rail's cuttings.
  const terrain = openedTerrain(ctx);
  for (const id of terrain.patchAreas?.near(minX, minY, maxX, maxY) ?? []) {
    const patch = terrain.patches[id]!;
    if (patch.water || patch.open) paint(patch.rings, 0, HOLE);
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
  for (const rings of ring ? [[rect], [ring]] : [[rect]]) {
    outlines.push({ rings, level: HOLE });
    scanRings(rings, minX, minY, px, n, (row, first, last) => {
      for (let i = row * n + first; i <= row * n + last; i++) inside[i]!++;
    });
  }
  const needed = ring ? 2 : 1;
  let any = false;
  for (let i = 0; i < raster.length; i++) {
    if (inside[i] !== needed) raster[i] = 0;
    else if (raster[i]) any = true;
  }
  if (!any) return null;
  return {
    classes: ids.size < 256 ? Uint8Array.from(raster) : raster,
    table,
    edges: edgeDistances(outlines, level, raster, minX, minY, px, n),
    bands: bandRaster(areas, classes, level, minX, minY, px, n),
  };
}

/** A hole's level (`groundClasses`): above every area. */
const HOLE = 1 << 30;

/** How far from an edge a pixel's distance is kept, pixels (`EDGE_STEPS` steps from 0). */
export const EDGE_PX = 1.5;
export const EDGE_STEPS = 15;

/** Each pixel's distance from its middle to the nearest edge of the rings painted over it or
 * under it (an area's edge under an area drawn later is hidden, so not taken), in `EDGE_STEPS`
 * steps of `EDGE_PX` (the most). The view takes the edge between two pixels of two classes where
 * their distances, signed by class, cross zero: a straight edge drawn straight between pixels. */
export function edgeDistances(
  outlines: readonly { rings: readonly (readonly Vec2[])[]; level: number }[],
  level: Int32Array,
  classes: ArrayLike<number>,
  minX: number,
  minY: number,
  px: number,
  n: number,
): Uint8Array {
  const far = EDGE_PX;
  const d = new Float32Array(n * n).fill(far);
  for (const { rings, level: at } of outlines)
    for (const ring of rings)
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k]!,
          b = ring[(k + 1) % ring.length]!;
        // In pixels, from the first pixel's middle.
        const ax = (a.x - minX) / px - 0.5,
          ay = (a.y - minY) / px - 0.5,
          bx = (b.x - minX) / px - 0.5,
          by = (b.y - minY) / px - 0.5;
        const i0 = Math.max(0, Math.ceil(Math.min(ax, bx) - far)),
          i1 = Math.min(n - 1, Math.floor(Math.max(ax, bx) + far)),
          j0 = Math.max(0, Math.ceil(Math.min(ay, by) - far)),
          j1 = Math.min(n - 1, Math.floor(Math.max(ay, by) + far));
        if (i0 > i1 || j0 > j1) continue;
        const dx = bx - ax,
          dy = by - ay;
        const len2 = dx * dx + dy * dy;
        for (let j = j0; j <= j1; j++)
          for (let i = i0; i <= i1; i++) {
            const p = j * n + i;
            if (level[p]! > at) continue;
            let t = len2 > 0 ? ((i - ax) * dx + (j - ay) * dy) / len2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const ex = ax + t * dx - i,
              ey = ay + t * dy - j;
            const e = Math.sqrt(ex * ex + ey * ey);
            if (e < d[p]!) d[p] = e;
          }
      }
  const out = new Uint8Array(n * n);
  // Read only where the four pixels round a point are not of one class: a pixel whose eight
  // neighbours are all of its class keeps none (the most), which costs the tile next to nothing.
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const p = j * n + i,
        c = classes[p]!;
      let alone = true;
      for (let b = Math.max(0, j - 1); b <= Math.min(n - 1, j + 1) && alone; b++)
        for (let a = Math.max(0, i - 1); a <= Math.min(n - 1, i + 1); a++)
          if (classes[b * n + a] !== c) {
            alone = false;
            break;
          }
      out[p] = alone ? EDGE_STEPS : Math.round((d[p]! / far) * EDGE_STEPS);
    }
  return out;
}

/** The land cover's soft bands (cover-edges.ts `terrainBands`, as the `ground` layer's mesh
 * blends them) at every second pixel: each texel (2 by 2 pixels, `n` / 2 rounded up a side) the
 * class of the area whose band covers its middle, the topmost over the area there (0: none), and
 * where it lies across the band (`coverEdge` 1 to 2, in `BAND_STEPS` steps), the class's own
 * texels next to its band at 1, so the view's blend runs from the area's edge. Bands narrower than
 * `BAND_LEAST_M` (an allotment's tracks) and mown edges are left to the classes' edges. */
export const BAND_STEPS = 15;
const BAND_LEAST_M = 2;
export function bandRaster(
  areas: readonly { feature: ContextFeature }[],
  classes: readonly number[],
  level: Int32Array,
  minX: number,
  minY: number,
  px: number,
  n: number,
): Uint16Array | null {
  const bands = terrainBands(areas.map((area) => area.feature));
  if (!bands.any) return null;
  const m = Math.ceil(n / 2),
    tx = 2 * px;
  const owner = new Int32Array(m * m).fill(-1);
  const edge = new Float32Array(m * m);
  // The level under a texel's middle (a corner of four pixels: the one up and left of it).
  const levelAt = (i: number, j: number) =>
    level[Math.min(2 * j, n - 1) * n + Math.min(2 * i, n - 1)]!;
  const cross = (ax: number, ay: number, bx: number, by: number, x: number, y: number) =>
    (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  bands.pieces(minX - tx, minY - tx, minX + m * tx + tx, minY + m * tx + tx, (k, soft, c, at) => {
    if (!soft) return;
    // Its width, from how fast `coverEdge` runs across it (1 over the width).
    const mx = (c[0]! + c[2]! + c[4]! + c[6]!) / 4,
      my = (c[1]! + c[3]! + c[5]! + c[7]!) / 4;
    const e0 = at(mx, my);
    const g = Math.hypot(at(mx + 0.1, my) - e0, at(mx, my + 0.1) - e0) / 0.1;
    if (!(g > 0) || 1 / g < BAND_LEAST_M) return;
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (let v = 0; v < 4; v++) {
      x0 = Math.min(x0, c[2 * v]!);
      x1 = Math.max(x1, c[2 * v]!);
      y0 = Math.min(y0, c[2 * v + 1]!);
      y1 = Math.max(y1, c[2 * v + 1]!);
    }
    // Texels whose middle (minX + (i + 0.5) tx) lies in the box.
    const i0 = Math.max(0, Math.ceil((x0 - minX) / tx - 0.5)),
      i1 = Math.min(m - 1, Math.floor((x1 - minX) / tx - 0.5)),
      j0 = Math.max(0, Math.ceil((y0 - minY) / tx - 0.5)),
      j1 = Math.min(m - 1, Math.floor((y1 - minY) / tx - 0.5));
    const wound = cross(c[0]!, c[1]!, c[2]!, c[3]!, c[4]!, c[5]!) > 0 ? 1 : -1;
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const t = j * m + i;
        if (k <= owner[t]! || k <= levelAt(i, j)) continue;
        const x = minX + (i + 0.5) * tx,
          y = minY + (j + 0.5) * tx;
        let inside = true;
        for (let v = 0; v < 4 && inside; v++) {
          const w = (v + 1) % 4;
          const s = cross(c[2 * v]!, c[2 * v + 1]!, c[2 * w]!, c[2 * w + 1]!, x, y) * wound;
          if (s < -1e-9) inside = false;
        }
        if (!inside) continue;
        owner[t] = k;
        edge[t] = at(x, y);
      }
  });
  const out = new Uint16Array(m * m);
  let any = false;
  for (let t = 0; t < out.length; t++) {
    const k = owner[t]!;
    if (k < 0) continue;
    const q = Math.round(Math.min(1, Math.max(0, edge[t]! - 1)) * BAND_STEPS);
    out[t] = classes[k]! | (q << 12);
    any = true;
  }
  if (!any) return null;
  // The owner's own texels next to its band, at the band's inner edge.
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const t = j * m + i;
      if (owner[t]! >= 0) continue;
      const here = levelAt(i, j);
      if (here < 0 || here >= areas.length) continue;
      let next = false;
      for (let dj = -1; dj <= 1 && !next; dj++)
        for (let di = -1; di <= 1 && !next; di++) {
          const a = i + di,
            b = j + dj;
          if (a >= 0 && b >= 0 && a < m && b < m && owner[b * m + a] === here) next = true;
        }
      if (next) out[t] = classes[here]!;
    }
  return out;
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
    metres,
  };
}

/** TASK-733: the box a raster tile draws in (`LayerTileContent.box`): its square from (`minX`,
 * `minZ`), `sizeM` a side, from the lowest of its heights' nodes to the highest (in metres). Its
 * tile's box was its earthworks' alone where it had any, some 450 of the region's 4,864 tiles: a
 * tile whose earthworks lay off the screen counted as out of view and was not wanted past
 * `OUT_OF_VIEW_FAR_M` of the target (view3d.ts), and the coarse level drew in its place, its water
 * a pale square on the Main by the EZB from the east. */
export function rasterBox(
  minX: number,
  minZ: number,
  sizeM: number,
  metres: ArrayLike<number>,
): { min: [number, number, number]; max: [number, number, number] } {
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < metres.length; i++) {
    low = Math.min(low, metres[i]!);
    high = Math.max(high, metres[i]!);
  }
  return { min: [minX, low, minZ], max: [minX + sizeM, high, minZ + sizeM] };
}

export const groundRaster: LayerBuilder = {
  name: GROUND_RASTER,
  format: RASTER_VERSION,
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
    const extra: RasterExtra = {
      version: RASTER_VERSION,
      heights: heights.extra,
      n,
      table: ground.table,
      edgePx: EDGE_PX,
      ...(ground.bands ? { bandN: Math.ceil(n / 2) } : {}),
    };
    return {
      ...(snapped(meshes) ?? {}),
      instances: {
        heights: { h: { array: heights.h, itemSize: 1 } },
        classes: {
          c: { array: ground.classes, itemSize: 1 },
          d: { array: ground.edges, itemSize: 1 },
        },
        ...(ground.bands ? { bands: { b: { array: ground.bands, itemSize: 1 } } } : {}),
      },
      extra,
      box: rasterBox(minX, minY, ctx.farM, heights.metres),
    };
  },
};

/** The raster ground's builder (bench/tiles-build-layers.ts runs it with `--layers ground-raster`). */
export const builders: LayerBuilder[] = [groundRaster];
