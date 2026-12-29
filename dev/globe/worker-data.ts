// Prototype (not for main): what a worker reads. The tiles of Overture's archives, asked for on the
// main thread, and the height tiles, each decoded once and kept in a small cache.
/// <reference lib="webworker" />
import type { TileBuildings } from './assemble';
import {
  RASTER,
  betweenPixels,
  coarseLevels,
  decodeCoarse,
  decodeSegments,
  heightField,
  pixelU,
  rasterZoomOf,
  rastersFor,
  segmentKeys,
  type CoarseLevel,
} from './coarse';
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
const waiting = new Map<
  number,
  { resolve: (data: ArrayBuffer | undefined) => void; reject: (error: Error) => void }
>();
let nextRequest = 1;
/** Asks for a tile of an archive on behalf of a job. Nothing where the archive has none; fails where
 * the main thread refuses, since the job is no longer wanted or the fetch failed. */
export const request = (job: number, theme: string, tile: TileId) =>
  new Promise<ArrayBuffer | undefined>((resolve, reject) => {
    const id = nextRequest++;
    waiting.set(id, { resolve, reject });
    post({ type: 'need', id, job, theme, tile } satisfies NeedMessage);
  });

/** From a worker: job `job` reads a tile of an archive. */
export interface NeedMessage {
  type: 'need';
  id: number;
  job: number;
  theme: string;
  tile: TileId;
}
/** To a worker: the answer. `refused` says why there is none; without it and without data, the
 * archive has nothing there. The two must not be mixed up: an empty tile is remembered. */
export interface HaveMessage {
  type: 'have';
  id: number;
  data?: ArrayBuffer;
  refused?: string;
  /** Refused for good: the archive is not there any more. */
  gone?: boolean;
}

/** A tile did not come: its fetch failed, or it is no longer wanted; or never will (`gone`). */
export class Refused extends Error {
  constructor(
    why: string,
    readonly gone = false,
  ) {
    super(why);
  }
}

/** The main thread's answer to a request. */
export function answered({ id, data, refused, gone }: HaveMessage) {
  const asked = waiting.get(id);
  waiting.delete(id);
  if (refused === undefined) asked?.resolve(data);
  else asked?.reject(new Refused(refused, gone));
}

/** Milliseconds this worker has spent decoding tiles, and the bytes of those tiles, unpacked. */
let decoded = 0,
  bytes = 0;
export const decodedMs = () => decoded;
export const decodedBytes = () => bytes;
const timed = <T>(data: ArrayBuffer, work: () => T): T => {
  const start = performance.now();
  const result = work();
  decoded += performance.now() - start;
  bytes += data.byteLength;
  return result;
};

/** What `forgetTiles` empties. */
const memories: Map<string, unknown>[] = [];
/** Lets go of every decoded tile: the end of a job does (worker.ts). At Shinjuku a tile of buildings
 * takes 12 to 30 MB of the JavaScript heap, which all threads of a page share, and 13 to 31 ms to
 * decode again; the page has it at hand still. A job under way keeps what it has read. */
export const forgetTiles = () => {
  for (const memory of memories) memory.clear();
};

/** A small cache, of decoded tiles or, with `forJob` false, of what is outside the JavaScript heap and
 * stays from one job to the next. */
function remembered<T>(limit: number, forJob = true) {
  const map = new Map<string, Promise<T>>();
  if (forJob) memories.push(map);
  return (key: string, make: () => Promise<T>) => {
    let value = map.get(key);
    if (value) {
      map.delete(key);
    } else {
      const made = make();
      made.catch(() => map.get(key) === made && map.delete(key));
      value = made;
      if (map.size >= limit) map.delete(map.keys().next().value!);
    }
    map.set(key, value);
    return value;
  };
}

/** A tile and those beside it. */
const ROUND = 9;
const buildingTiles = remembered<TileBuildings>(ROUND);
export const loadBuildings = (job: number, tile: TileId) =>
  buildingTiles(tileKey(tile), async () => {
    const data = await request(job, 'buildings', tile);
    if (!data) return { buildings: [], parts: [] };
    return timed(data, () => {
      const tiled = readTile(data);
      return {
        buildings: decodeLayer(tiled, 'building', tile),
        parts: decodeLayer(tiled, 'building_part', tile),
      };
    });
  });

type Base = BaseLayers & { boxes: Map<RawFeature, ReturnType<typeof bboxOf>> };
/** Four are over a tile and the eight beside it. */
const baseTiles = remembered<Base>(4);
export const loadBase = (job: number, tile: TileId) =>
  baseTiles(tileKey(tile), async () => {
    const data = await request(job, 'base', tile);
    const empty: Base = {
      landCover: [],
      land: [],
      landUse: [],
      water: [],
      infrastructure: [],
      boxes: new Map(),
    };
    if (!data) return empty;
    return timed(data, () => {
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
const streetTiles = remembered<Streets>(ROUND);
export const loadStreets = (job: number, tile: TileId) =>
  streetTiles(tileKey(tile), async () => {
    const data = await request(job, 'transportation', tile);
    if (!data) return { segments: [], connectors: [] };
    return timed(data, () => {
      const tiled = readTile(data);
      return {
        segments: decodeLayer(tiled, 'segment', tile),
        connectors: decodeLayer(tiled, 'connector', tile),
      };
    });
  });

// The coarse levels (coarse.ts): tiles at other zooms, only what a level draws of each.

/** Whether a coarse tile draws a feature of a base layer: areas, and the lines of the rivers, that say
 * what they are. `type`: of its geometry, as vector tiles number them. */
export const isCoarseBase = (layer: string, type: number, props: RawFeature['props']) =>
  (type === 3 || (type === 2 && layer === 'water')) &&
  (props.class !== undefined || props.subtype !== undefined);

/** The base layers of a coarse tile, without what is smaller than a pixel of its picture or does
 * not say what it is. */
const coarseBases = remembered<BaseLayers & { kept: number; skipped: number }>(1);
export const loadCoarseBase = (job: number, tile: TileId, level: CoarseLevel) =>
  coarseBases(tileKey(tile), async () => {
    const base = {
      landCover: [] as RawFeature[],
      land: [] as RawFeature[],
      landUse: [] as RawFeature[],
      water: [] as RawFeature[],
      infrastructure: [] as RawFeature[],
      kept: 0,
      skipped: 0,
    };
    const data = await request(job, 'base', tile);
    if (!data) return base;
    return timed(data, () => {
      const tiled = readTile(data);
      const into = {
        land_cover: 'landCover',
        land: 'land',
        land_use: 'landUse',
        water: 'water',
      } as const;
      for (const name of coarseLevels[level].base) {
        const layer = tiled.layers[name];
        if (!layer) continue;
        const { features, skipped } = decodeCoarse(
          layer,
          tile,
          (type, props) => isCoarseBase(name, type, props),
          pixelU(tile),
        );
        base[into[name]] = features;
        base.kept += features.length;
        base.skipped += skipped;
      }
      return base;
    });
  });

/** The building footprints of a coarse tile, from a pixel of its picture up. */
const footprintTiles = remembered<{ features: RawFeature[]; skipped: number }>(1);
export const loadFootprints = (job: number, tile: TileId) =>
  footprintTiles(tileKey(tile), async () => {
    const data = await request(job, 'buildings', tile);
    if (!data) return { features: [], skipped: 0 };
    return timed(data, () => {
      const layer = readTile(data).layers.building;
      return layer
        ? decodeCoarse(layer, tile, (type) => type === 3, pixelU(tile))
        : { features: [], skipped: 0 };
    });
  });

/** The ancestor of a tile at a zoom. */
const ancestor = ({ z, x, y }: TileId, zoom: number): TileId => ({
  z: zoom,
  x: x >> (z - zoom),
  y: y >> (z - zoom),
});

type SegmentLayer = Parameters<typeof segmentKeys>[0];
const segmentTiles = remembered<ReturnType<typeof decodeSegments>>(1);
const keyTiles = remembered<ReturnType<typeof segmentKeys>>(6);
/** What `linesFor` reads for a tile: the segments, and the numbers of those in the coarser tiles
 * that tell their class. */
export async function loadLines(job: number, tile: TileId, level: CoarseLevel) {
  const { thinning } = coarseLevels[level];
  /** The segments of the tile over it at a zoom, as `take` gives them; `none` where there are none. */
  const read = async <T>(home: TileId, none: T, take: (layer: SegmentLayer) => T) => {
    const data = await request(job, 'transportation', home);
    if (!data) return none;
    return timed(data, () => {
      const layer = readTile(data).layers.segment;
      return layer ? take(layer) : none;
    });
  };
  const home = ancestor(tile, thinning.at(-1)!.zoom);
  const [segments, ...seen] = await Promise.all([
    segmentTiles(tileKey(home), () => read(home, [], (layer) => decodeSegments(layer, home))),
    ...thinning.slice(0, -1).map(({ zoom }) => {
      const over = ancestor(tile, zoom);
      return keyTiles(tileKey(over), () => read(over, new Set<number>(), segmentKeys));
    }),
  ]);
  return { segments, seen };
}

// Heights: Mapterhorn's tiles, 512 pixels a side, Terrarium-encoded.
/** A height tile is waited for no longer than this, milliseconds: the page hears nothing meanwhile,
 * and ends a worker that is silent for a minute (tile-plan.ts `STUCK_MS`). */
const RASTER_MS = 20_000;
/** The network gave no answer that can be used: too late, cut off, or a server's error. The same job
 * may well succeed later, so it is worth another try (tile-plan.ts `fail`). */
export class NetworkFailure extends Error {}
/** Whether a job failed for the network alone, and may succeed later. */
export const isLate = (error: unknown) =>
  error instanceof NetworkFailure || (error instanceof Refused && !error.gone);

/** The bytes of a height tile, or null where there is none. */
async function fetchRaster(z: number, x: number, y: number) {
  try {
    const response = await fetch(`https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`, {
      signal: AbortSignal.timeout(RASTER_MS),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`status ${response.status}`);
    return await response.blob();
  } catch (cause) {
    throw new NetworkFailure(`height tile ${z}/${x}/${y}: ${String(cause)}`, { cause });
  }
}

/** A height tile, or null where there is none (the open sea). */
async function readRaster(z: number, x: number, y: number) {
  const blob = await fetchRaster(z, x, y);
  if (!blob) return null;
  const bitmap = await createImageBitmap(blob, {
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
  return heights;
}

const coarseRasters = remembered<{ heights: Float32Array | null }>(12, false);
/** The heights a coarse tile's corners read, a pixel to a cell. They are the caller's to keep: no
 * other tile's heights can push them out while it works. */
export async function loadCoarseHeights(tile: TileId) {
  const z = rasterZoomOf(tile);
  const rasters = await Promise.all(
    rastersFor(tile).map(async ({ x, y }) => {
      const key = `${x}/${y}`;
      const { heights } = await coarseRasters(`${z}/${key}`, async () => ({
        heights: await readRaster(z, x, y),
      }));
      return [key, heights] as const;
    }),
  );
  return heightField(z, new Map(rasters));
}

// The near levels read zoom 12, whose pixels are 32 units.
const PIXEL_U = (EXTENT * 4) / RASTER;
/** Of them round the Earth. */
const RASTERS = 2 ** 12;
const rasters = new Map<string, Float32Array | null>();
const rasterLoads = new Map<string, Promise<void>>();
/** Beside the date line `x` is past the end: the tile is that of the other side, under the place it is
 * read at. */
function loadRaster(x: number, y: number) {
  const key = `${x}/${y}`;
  let load = rasterLoads.get(key);
  if (!load) {
    load = (async () => {
      try {
        const isPastPole = y < 0 || y >= RASTERS;
        rasters.set(key, isPastPole ? null : await readRaster(12, (x + RASTERS) % RASTERS, y));
      } catch (error) {
        // Not the sea: the tile fails and is asked for again, rather than being built at height 0.
        rasterLoads.delete(key);
        throw error;
      }
      if (rasters.size > 12) {
        const oldest = rasters.keys().next().value!;
        rasters.delete(oldest);
        rasterLoads.delete(oldest);
      }
    })();
    rasterLoads.set(key, load);
  } else if (rasters.has(key)) {
    // The last used stays longest: the job that asks reads it after the others have come.
    const heights = rasters.get(key)!;
    rasters.delete(key);
    rasters.set(key, heights);
  }
  return load;
}

const pixel = (px: number, py: number) => {
  const raster = rasters.get(`${Math.floor(px / RASTER)}/${Math.floor(py / RASTER)}`);
  return raster ? raster[(py & (RASTER - 1)) * RASTER + (px & (RASTER - 1))]! : 0;
};

/** The ground's height at a unit: bilinear between pixel centres, across height tiles. */
export const heightAt = (ux: number, uy: number) => betweenPixels(pixel, PIXEL_U, ux, uy);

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
