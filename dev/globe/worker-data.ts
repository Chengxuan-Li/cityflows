// Prototype (not for main): what a worker reads. The tiles of Overture's archives, asked for on the
// main thread, and the height tiles, each decoded once and kept in a small cache.
/// <reference lib="webworker" />
import type { TileBuildings } from './assemble';
import type { BaseLayers } from './ground';
import {
  EXTENT,
  bboxOf,
  decodeLayer,
  readTile,
  tileKey,
  type RawFeature,
  type TileId,
} from './overture';

export const post = (message: unknown, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message, transfer);

// Tiles of Overture's archives come from the main thread (fetcher.ts), which reads each once.
const waiting = new Map<number, (data: ArrayBuffer | undefined) => void>();
let nextRequest = 1;
export const request = (theme: string, tile: TileId) =>
  new Promise<ArrayBuffer | undefined>((resolve) => {
    const id = nextRequest++;
    waiting.set(id, resolve);
    post({ type: 'need', id, theme, tile });
  });

/** The main thread's answer to a request. */
export function answered(id: number, data: ArrayBuffer | undefined) {
  waiting.get(id)?.(data);
  waiting.delete(id);
}

/** Milliseconds this worker has spent decoding tiles. */
let decoded = 0;
export const decodedMs = () => decoded;
const timed = <T>(work: () => T): T => {
  const start = performance.now();
  const result = work();
  decoded += performance.now() - start;
  return result;
};

/** A small cache of decoded tiles: neighbours are asked for again by the next tile. */
function remembered<T>(limit: number) {
  const map = new Map<string, Promise<T>>();
  return (key: string, make: () => Promise<T>) => {
    let value = map.get(key);
    if (value) {
      map.delete(key);
    } else {
      value = make();
      value.catch(() => map.delete(key));
      if (map.size >= limit) map.delete(map.keys().next().value!);
    }
    map.set(key, value);
    return value;
  };
}

const buildingTiles = remembered<TileBuildings>(48);
export const loadBuildings = (tile: TileId) =>
  buildingTiles(tileKey(tile), async () => {
    const data = await request('buildings', tile);
    if (!data) return { buildings: [], parts: [] };
    return timed(() => {
      const tiled = readTile(data);
      return {
        buildings: decodeLayer(tiled, 'building', tile),
        parts: decodeLayer(tiled, 'building_part', tile),
      };
    });
  });

type Base = BaseLayers & { boxes: Map<RawFeature, ReturnType<typeof bboxOf>> };
const baseTiles = remembered<Base>(6);
export const loadBase = (tile: TileId) =>
  baseTiles(tileKey(tile), async () => {
    const data = await request('base', tile);
    const empty: Base = {
      landCover: [],
      land: [],
      landUse: [],
      water: [],
      infrastructure: [],
      boxes: new Map(),
    };
    if (!data) return empty;
    return timed(() => {
      const tiled = readTile(data);
      const base: Base = {
        landCover: decodeLayer(tiled, 'land_cover', tile),
        land: decodeLayer(tiled, 'land', tile),
        landUse: decodeLayer(tiled, 'land_use', tile),
        water: decodeLayer(tiled, 'water', tile),
        infrastructure: decodeLayer(tiled, 'infrastructure', tile),
        boxes: new Map(),
      };
      for (const layer of [
        base.landCover,
        base.land,
        base.landUse,
        base.water,
        base.infrastructure,
      ])
        for (const feature of layer) base.boxes.set(feature, bboxOf(feature.geometry));
      return base;
    });
  });

/** The base layers' features that reach a z14 tile. */
export function baseFor(base: Base, tile: TileId): BaseLayers {
  const x0 = tile.x * EXTENT - 64,
    y0 = tile.y * EXTENT - 64,
    x1 = x0 + EXTENT + 128,
    y1 = y0 + EXTENT + 128;
  const within = (feature: RawFeature) => {
    const box = base.boxes.get(feature)!;
    return box.maxX >= x0 && box.minX <= x1 && box.maxY >= y0 && box.minY <= y1;
  };
  return {
    landCover: base.landCover.filter(within),
    land: base.land.filter(within),
    landUse: base.landUse.filter(within),
    water: base.water.filter(within),
    infrastructure: base.infrastructure.filter(within),
  };
}

interface Streets {
  segments: RawFeature[];
  connectors: RawFeature[];
}
const streetTiles = remembered<Streets>(6);
export const loadStreets = (tile: TileId) =>
  streetTiles(tileKey(tile), async () => {
    const data = await request('transportation', tile);
    if (!data) return { segments: [], connectors: [] };
    return timed(() => {
      const tiled = readTile(data);
      return {
        segments: decodeLayer(tiled, 'segment', tile),
        connectors: decodeLayer(tiled, 'connector', tile),
      };
    });
  });

// Heights: Mapterhorn's z12 tiles, 512 pixels of 32 units, Terrarium-encoded.
const RASTER = 512,
  PIXEL_U = (EXTENT * 4) / RASTER;
const rasters = new Map<string, Float32Array | null>();
const rasterLoads = new Map<string, Promise<void>>();
function loadRaster(x: number, y: number) {
  const key = `${x}/${y}`;
  let load = rasterLoads.get(key);
  if (!load) {
    load = (async () => {
      try {
        const response = await fetch(`https://tiles.mapterhorn.com/12/${x}/${y}.webp`);
        if (!response.ok) throw new Error(String(response.status));
        const bitmap = await createImageBitmap(await response.blob(), {
          premultiplyAlpha: 'none',
          colorSpaceConversion: 'none',
        });
        const canvas = new OffscreenCanvas(RASTER, RASTER);
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(bitmap, 0, 0, RASTER, RASTER);
        bitmap.close();
        const pixels = ctx.getImageData(0, 0, RASTER, RASTER).data;
        const heights = new Float32Array(RASTER * RASTER);
        for (let i = 0; i < heights.length; i++)
          heights[i] = pixels[i * 4]! * 256 + pixels[i * 4 + 1]! + pixels[i * 4 + 2]! / 256 - 32768;
        rasters.set(key, heights);
      } catch {
        rasters.set(key, null);
      }
      if (rasters.size > 12) {
        const oldest = rasters.keys().next().value!;
        rasters.delete(oldest);
        rasterLoads.delete(oldest);
      }
    })();
    rasterLoads.set(key, load);
  }
  return load;
}

const pixel = (px: number, py: number) => {
  const raster = rasters.get(`${Math.floor(px / RASTER)}/${Math.floor(py / RASTER)}`);
  return raster ? raster[(py & (RASTER - 1)) * RASTER + (px & (RASTER - 1))]! : 0;
};

/** The ground's height at a unit: bilinear between pixel centres, across height tiles. */
export function heightAt(ux: number, uy: number) {
  const gx = ux / PIXEL_U - 0.5,
    gy = uy / PIXEL_U - 0.5;
  const ix = Math.floor(gx),
    iy = Math.floor(gy),
    fx = gx - ix,
    fy = gy - iy;
  return (
    (pixel(ix, iy) * (1 - fx) + pixel(ix + 1, iy) * fx) * (1 - fy) +
    (pixel(ix, iy + 1) * (1 - fx) + pixel(ix + 1, iy + 1) * fx) * fy
  );
}

/** Loads the height tiles `heightAt` reads for a tile and a margin round it. */
export async function loadHeights(tile: TileId) {
  const margin = EXTENT / 8;
  const x0 = tile.x * EXTENT - margin,
    y0 = tile.y * EXTENT - margin,
    x1 = x0 + EXTENT + 2 * margin,
    y1 = y0 + EXTENT + 2 * margin;
  const side = RASTER * PIXEL_U;
  const loads: Promise<void>[] = [];
  for (let ty = Math.floor(y0 / side); ty <= Math.floor(y1 / side); ty++)
    for (let tx = Math.floor(x0 / side); tx <= Math.floor(x1 / side); tx++)
      loads.push(loadRaster(tx, ty));
  await Promise.all(loads);
}
