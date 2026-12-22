import { builtDensity } from '../../../render3d/built-density';
import { raisedRoad } from '../../../render3d/heights';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';

/**
 * Tiled region, phase D, the look's data layers (bench/tiles-build-layers.ts runs them), both on
 * the `ground` grid (2 km, every tile in reach):
 *
 * - `road-heights`: the height profile of each raised road (a deck, a ramp or a bridge's lift:
 *   render3d/heights.ts `raisedRoad`), in the tile of its reference line's middle, so the 3D view
 *   stands its cars on decks as the app's vehicles.ts does (`heightAt(heights.roads[road],
 *   station)`). Set `roads`: `id` (Int32), `profile` (Float32: lengthM, deckM, fromM, toM,
 *   fromSlope, toSlope), `lift` (Uint32: first sample in set `lift`, count; 0, 0 for none); set
 *   `lift`: `h` (Float32), the bridge profile's samples (`RoadHeight.lift`).
 * - `built-density`: the model city's built density (render3d/built-density.ts `builtDensity` over
 *   the whole place's footprints, as the scene makes it once a place), cut into the texels whose
 *   centres lie in the tile. Set `texels`: `v` (Uint8, row by row); `extra` the whole grid's size
 *   and rect (as `StylePass.setDensity` takes it) and the block's first column and row and size.
 */

/** A ground tile's square, world metres (x, y = the scene's z). */
function square(ctx: LayerBuildContext, c: number, r: number) {
  const x0 = ctx.origin.x + c * ctx.farM,
    y0 = ctx.origin.y + r * ctx.farM;
  return { x0, y0, x1: x0 + ctx.farM, y1: y0 + ctx.farM };
}

let raised: { place: string; byTile: Map<string, number[]> } | undefined;

const roadHeights: LayerBuilder = {
  name: 'road-heights',
  grid: 'ground',
  prepare(ctx) {
    const byTile = new Map<string, number[]>();
    for (const road of ctx.compiled.roads) {
      const height = ctx.heights.roads[road.idx];
      if (!height || !raisedRoad(height) || !road.reference.length) continue;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of road.reference) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      }
      const c = Math.floor(((minX + maxX) / 2 - ctx.origin.x) / ctx.farM),
        r = Math.floor(((minY + maxY) / 2 - ctx.origin.y) / ctx.farM);
      const key = `${c}-${r}`;
      const list = byTile.get(key);
      if (list) list.push(road.idx);
      else byTile.set(key, [road.idx]);
    }
    raised = { place: ctx.place, byTile };
  },
  tile(ctx, c, r): LayerTileContent | null {
    const ids = raised?.place === ctx.place ? raised.byTile.get(`${c}-${r}`) : undefined;
    if (!ids?.length) return null;
    const id = Int32Array.from(ids);
    const profile = new Float32Array(6 * ids.length);
    const lift = new Uint32Array(2 * ids.length);
    const samples: number[] = [];
    ids.forEach((idx, k) => {
      const h = ctx.heights.roads[idx]!;
      profile.set([h.lengthM, h.deckM, h.fromM, h.toM, h.fromSlope ?? 0, h.toSlope ?? 0], 6 * k);
      if (h.lift) {
        lift[2 * k] = samples.length;
        lift[2 * k + 1] = h.lift.length;
        for (const v of h.lift) samples.push(v);
      }
    });
    return {
      instances: {
        roads: {
          id: { array: id, itemSize: 1 },
          profile: { array: profile, itemSize: 6 },
          lift: { array: lift, itemSize: 2 },
        },
        ...(samples.length && {
          lift: { h: { array: Float32Array.from(samples), itemSize: 1 } },
        }),
      },
    };
  },
};

/** The density grid's block in a tile: what the view puts in its texture. */
export interface DensityBlock {
  /** The whole grid: its size in texels and its rect (x, z of its corner, one over its width and
   * depth in metres), as `builtDensity` gives them. */
  w: number;
  h: number;
  rect: [number, number, number, number];
  /** The block's first column and row, and its size in texels. */
  i0: number;
  j0: number;
  bw: number;
  bh: number;
}

let density:
  | { place: string; bytes: Uint8Array; w: number; h: number; rect: DensityBlock['rect'] }
  | null
  | undefined;

const builtDensityLayer: LayerBuilder = {
  name: 'built-density',
  grid: 'ground',
  prepare(ctx) {
    const built = builtDensity(ctx.source.context?.features ?? []);
    if (!built) {
      density = null;
      return;
    }
    const { image } = built.texture as unknown as {
      image: { data: Uint8Array; width: number; height: number };
    };
    density = {
      place: ctx.place,
      bytes: image.data,
      w: image.width,
      h: image.height,
      rect: built.rect,
    };
  },
  tile(ctx, c, r): LayerTileContent | null {
    if (!density || density.place !== ctx.place) return null;
    const { bytes, w, h, rect } = density;
    // A texel's centre: rect.x + (i + 0.5) * cell; it is the tile's whose square holds it.
    const cellX = 1 / (rect[2] * w),
      cellY = 1 / (rect[3] * h);
    const { x0, y0, x1, y1 } = square(ctx, c, r);
    const first = (v: number, min: number, cell: number, n: number) =>
      Math.min(n, Math.max(0, Math.ceil((v - min) / cell - 0.5)));
    const i0 = first(x0, rect[0], cellX, w),
      i1 = first(x1, rect[0], cellX, w),
      j0 = first(y0, rect[1], cellY, h),
      j1 = first(y1, rect[1], cellY, h);
    const bw = i1 - i0,
      bh = j1 - j0;
    if (bw <= 0 || bh <= 0) return null;
    const v = new Uint8Array(bw * bh);
    let any = false;
    for (let j = 0; j < bh; j++) {
      const row = bytes.subarray((j0 + j) * w + i0, (j0 + j) * w + i1);
      v.set(row, j * bw);
      if (!any) any = row.some((b) => b > 0);
    }
    // Nothing built: the view's texture is zero there already.
    if (!any) return null;
    const extra: DensityBlock = { w, h, rect, i0, j0, bw, bh };
    return { instances: { texels: { v: { array: v, itemSize: 1 } } }, extra };
  },
};

/** Tiled region, phase D: the decks layers' builders (bench/tiles-build-layers.ts runs them). */
export const builders: LayerBuilder[] = [roadHeights, builtDensityLayer];
