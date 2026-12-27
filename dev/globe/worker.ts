// Prototype (not for main): one tile, fetched and generated in a worker. First the buildings on
// simple ground (the first view); then the roads painted on the ground and the trees.
/// <reference lib="webworker" />
import type { BufferAttribute, BufferGeometry } from 'three';
import { buildContext } from '../../src/render3d/context';
import { smoothFacadeNormals } from '../../src/render3d/facade-normals';
import { createTerrain } from '../../src/render3d/terrain';
import { roofRegion } from '../../src/render3d/roof-finish';
import { mapPalettes } from '../../src/render/style';
import { assembleBuildings, neighboursNeeded, type Pick, type TileBuildings } from './assemble';
import { cacheClear, cacheGet, cacheKey, cachePut, cacheStats } from './cache';
import { buildDetail, type DetailLayer, type DetailStats } from './detail';
import {
  GROUND_CELLS,
  groundMesh,
  paintGround,
  paintRegion,
  paintRoads,
  plantTrees,
  terrainGrid,
  type BaseLayers,
} from './ground';
import {
  EXTENT,
  bboxOf,
  decodeLayer,
  readTile,
  tileFrame,
  tileKey,
  type RawFeature,
  type TileId,
} from './overture';
import { sheetKey, type Sheets } from './sheets';

// Sign and surface textures draw on a canvas element; a worker has none.
const scope = globalThis as unknown as { document?: unknown };
scope.document ??= { createElement: () => new OffscreenCanvas(1, 1) };

export interface BuildJob {
  type: 'build';
  id: number;
  tile: TileId;
  /** `near`: walls with windows, a finer ground texture, every tree. `far`: plain blocks. */
  detail: 'near' | 'far';
  sheets: Sheets;
  release: string;
  useCache: boolean;
  texturePx: number;
}

/** The near detail of a tile already drawn: streets, the graded ground, trees and the rest, by
 * the app's own generators (detail.ts). */
export interface DetailJob {
  type: 'detail';
  id: number;
  tile: TileId;
  sheets: Sheets;
  layers: DetailLayer[];
  cells: number;
  landCover: boolean;
  crowns: 'model' | 'kit';
}

export type DetailTimes = DetailStats & {
  /** Waiting for the tiles and the heights, and decoding them. */
  fetchMs: number;
  decodeMs: number;
  assembleMs: number;
};

export interface Packed {
  attributes: Record<string, { array: ArrayBufferView; itemSize: number; normalized: boolean }>;
  index?: ArrayBufferView;
}

export interface TileStats {
  cache: 'hit' | 'miss';
  /** Milliseconds, from the job's start in the worker. */
  firstMs: number;
  completeMs?: number;
  fetchMs: number;
  decodeMs: number;
  assembleMs: number;
  terrainMs: number;
  buildMs: number;
  groundMs: number;
  /** Waiting for the roads' tile after the first view, and decoding and painting it. */
  roadsWaitMs?: number;
  roadsMs?: number;
  treesMs?: number;
  buildings: number;
  parts: number;
  joined: number;
  osm: number;
  other: number;
  datasets: Record<string, number>;
  triangles: number;
  bytes: number;
  segments?: number;
  trees?: number;
}

interface Stored {
  buildings: Packed;
  ground: ReturnType<typeof groundMesh>;
  picks: Pick[];
  trees: Float32Array;
  texture: Blob;
  stats: TileStats;
}

// Tiles of Overture's archives come from the main thread (fetcher.ts), which reads each once.
const waiting = new Map<number, (data: ArrayBuffer | undefined) => void>();
let nextRequest = 1;
const request = (theme: string, tile: TileId) =>
  new Promise<ArrayBuffer | undefined>((resolve) => {
    const id = nextRequest++;
    waiting.set(id, resolve);
    post({ type: 'need', id, theme, tile });
  });

/** Milliseconds this worker has spent decoding tiles. */
let decoded = 0;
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
const loadBuildings = (tile: TileId) =>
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
const loadBase = (tile: TileId) =>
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
function baseFor(base: Base, tile: TileId): BaseLayers {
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
const loadStreets = (tile: TileId) =>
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
function heightAt(ux: number, uy: number) {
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

async function loadHeights(tile: TileId) {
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

function pack(geometry: BufferGeometry): Packed {
  const attributes: Packed['attributes'] = {};
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const a = attribute as BufferAttribute;
    attributes[name] = { array: a.array, itemSize: a.itemSize, normalized: a.normalized };
  }
  return { attributes, ...(geometry.index && { index: geometry.index.array }) };
}

const buffersOf = (packed: Packed) => [
  ...Object.values(packed.attributes).map((a) => a.array.buffer as ArrayBuffer),
  ...(packed.index ? [packed.index.buffer as ArrayBuffer] : []),
];

const copyOf = (packed: Packed): Packed => {
  const copy = <T extends ArrayBufferView>(view: T) =>
    new (view.constructor as new (b: ArrayBuffer) => T)((view.buffer as ArrayBuffer).slice(0));
  return {
    attributes: Object.fromEntries(
      Object.entries(packed.attributes).map(([name, a]) => [name, { ...a, array: copy(a.array) }]),
    ),
    ...(packed.index && { index: copy(packed.index) }),
  };
};

const post = (message: unknown, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message, transfer);

async function build(job: BuildJob) {
  const start = performance.now();
  const since = () => performance.now() - start;
  const { tile, sheets, release, detail } = job;
  const frame = tileFrame(tile);
  const key = cacheKey(release, tile, detail, job.texturePx, sheetKey(sheets, tile));
  if (job.useCache) {
    const hit = await cacheGet<Stored>(key);
    if (hit) {
      const bitmap = await createImageBitmap(hit.texture);
      const stats: TileStats = {
        ...hit.stats,
        cache: 'hit',
        firstMs: since(),
        completeMs: since(),
      };
      post(
        {
          type: 'first',
          id: job.id,
          tile,
          buildings: hit.buildings,
          ground: hit.ground,
          bitmap,
          picks: hit.picks,
          stats,
        },
        [bitmap, ...buffersOf(hit.buildings), hit.ground.positions.buffer as ArrayBuffer],
      );
      post({ type: 'complete', id: job.id, tile, trees: hit.trees, stats }, [
        hit.trees.buffer as ArrayBuffer,
      ]);
      return;
    }
  }

  // Everything the tile needs from the network, at once; the roads are used after the first view.
  const parent = { z: 13, x: tile.x >> 1, y: tile.y >> 1 };
  const decodedBefore = decoded;
  const roads = request('transportation', tile);
  const [own, base] = await Promise.all([loadBuildings(tile), loadBase(parent), loadHeights(tile)]);
  const neighbours = await Promise.all(
    neighboursNeeded(tile, own).map(([dx, dy]) =>
      loadBuildings({ z: tile.z, x: tile.x + dx, y: tile.y + dy }).catch((): TileBuildings => ({
        buildings: [],
        parts: [],
      })),
    ),
  );
  const decodeMs = decoded - decodedBefore;
  // Waiting for the network (and for tiles another job is decoding).
  const fetchMs = since() - decodeMs;

  let mark = performance.now();
  const lap = () => {
    const now = performance.now(),
      took = now - mark;
    mark = now;
    return took;
  };
  const assembled = assembleBuildings(frame, own, neighbours, sheets);
  const assembleMs = lap();
  const grid = terrainGrid(frame, heightAt);
  const terrain = createTerrain(grid, []);
  const mesh = groundMesh(frame, terrain.groundAt);
  const terrainMs = lap();
  const context = buildContext(
    assembled.features,
    terrain,
    false,
    mapPalettes.light,
    undefined,
    false,
    roofRegion(undefined, frame.origin),
    false,
  );
  const geometry = detail === 'near' ? context.detailedBuildings : context.buildings;
  (detail === 'near' ? context.buildings : context.detailedBuildings).dispose();
  context.ground.dispose();
  // The Model city look lights curved walls by these (style-pass.ts would add them on the main
  // thread, after the buffers here are released).
  // A tile without buildings has an empty geometry.
  if (geometry.getAttribute('normal')) smoothFacadeNormals(geometry);
  const buildings = pack(geometry);
  const buildMs = lap();

  const k = job.texturePx / EXTENT;
  const canvas = new OffscreenCanvas(job.texturePx, job.texturePx);
  const painter = {
    ctx: canvas.getContext('2d')!,
    k,
    x0: tile.x * EXTENT,
    y0: tile.y * EXTENT,
  };
  const layers = baseFor(base, tile);
  paintGround(painter, frame, layers);
  paintRegion(painter, frame, sheets.region);
  const firstBitmap = await createImageBitmap(canvas);
  const groundMs = lap();

  const bytes = buffersOf(buildings).reduce((sum, buffer) => sum + buffer.byteLength, 0);
  const stats: TileStats = {
    cache: 'miss',
    firstMs: since(),
    fetchMs,
    decodeMs,
    assembleMs,
    terrainMs,
    buildMs,
    groundMs,
    buildings: assembled.counts.buildings,
    parts: assembled.counts.parts,
    joined: assembled.counts.joined,
    osm: assembled.counts.osm,
    other: assembled.counts.other,
    datasets: assembled.datasets,
    triangles: Math.round((geometry.index?.count ?? geometry.getAttribute('position').count) / 3),
    bytes,
  };
  const kept = job.useCache ? copyOf(buildings) : undefined;
  const groundKept = job.useCache
    ? { ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() }
    : undefined;
  post(
    {
      type: 'first',
      id: job.id,
      tile,
      buildings,
      ground: mesh,
      bitmap: firstBitmap,
      picks: assembled.picks,
      stats,
    },
    [
      firstBitmap,
      ...buffersOf(buildings),
      mesh.positions.buffer as ArrayBuffer,
      mesh.normals.buffer as ArrayBuffer,
    ],
  );

  // After the first view: roads on the ground, then trees.
  mark = performance.now();
  const got = await roads.catch(() => undefined);
  stats.roadsWaitMs = lap();
  const segments = got ? decodeLayer(readTile(got), 'segment', tile) : [];
  stats.segments = paintRoads(painter, frame, segments);
  paintRegion(painter, frame, sheets.region);
  const bitmap = await createImageBitmap(canvas);
  stats.roadsMs = lap();

  const maskPx = 512;
  const maskCanvas = new OffscreenCanvas(maskPx, maskPx);
  const mask = {
    ctx: maskCanvas.getContext('2d', { willReadFrequently: true })!,
    k: maskPx / EXTENT,
    x0: painter.x0,
    y0: painter.y0,
  };
  paintGround(mask, frame, layers, true);
  paintRoads(mask, frame, segments, true);
  mask.ctx.fillStyle = '#000';
  const half = frame.sideM / 2,
    toPx = maskPx / frame.sideM;
  for (const feature of assembled.features) {
    mask.ctx.beginPath();
    feature.rings[0]!.forEach((p, i) =>
      i
        ? mask.ctx.lineTo((p.x + half) * toPx, (p.y + half) * toPx)
        : mask.ctx.moveTo((p.x + half) * toPx, (p.y + half) * toPx),
    );
    mask.ctx.fill();
    mask.ctx.lineWidth = 3;
    mask.ctx.strokeStyle = '#000';
    mask.ctx.stroke();
  }
  const planted = plantTrees(
    frame,
    mask.ctx.getImageData(0, 0, maskPx, maskPx).data,
    maskPx,
    layers.land,
    terrain.groundAt,
    detail === 'near' ? 22 : 44,
    detail === 'near' ? 30000 : 9000,
  );
  stats.treesMs = lap();
  stats.trees = planted.trees.length / 5;
  stats.completeMs = since();
  const treesKept = job.useCache ? planted.trees.slice() : undefined;
  post({ type: 'complete', id: job.id, tile, bitmap, trees: planted.trees, stats }, [
    bitmap,
    planted.trees.buffer as ArrayBuffer,
  ]);

  if (job.useCache && kept && groundKept && treesKept) {
    const texture = await canvas.convertToBlob({ type: 'image/webp', quality: 0.92 });
    const stored: Stored = {
      buildings: kept,
      ground: groundKept,
      picks: assembled.picks,
      trees: treesKept,
      texture,
      stats,
    };
    await cachePut(key, stored, bytes + texture.size + treesKept.byteLength + 60000);
  }
}

async function detail(job: DetailJob) {
  const start = performance.now();
  const { tile } = job;
  const frame = tileFrame(tile);
  const parent = { z: 13, x: tile.x >> 1, y: tile.y >> 1 };
  const decodedBefore = decoded;
  const [own, base, streets] = await Promise.all([
    loadBuildings(tile),
    loadBase(parent),
    loadStreets(tile),
    loadHeights(tile),
  ]);
  const neighbours = await Promise.all(
    neighboursNeeded(tile, own).map(([dx, dy]) =>
      loadBuildings({ z: tile.z, x: tile.x + dx, y: tile.y + dy }).catch((): TileBuildings => ({
        buildings: [],
        parts: [],
      })),
    ),
  );
  const decodeMs = decoded - decodedBefore;
  const fetchMs = performance.now() - start - decodeMs;
  const assembling = performance.now();
  const assembled = assembleBuildings(frame, own, neighbours, job.sheets);
  const assembleMs = performance.now() - assembling;
  const layers = baseFor(base, tile);
  const built = buildDetail(
    frame,
    {
      segments: streets.segments,
      connectors: streets.connectors,
      land: layers.land,
      landUse: layers.landUse,
      water: layers.water,
      infrastructure: layers.infrastructure,
      landCover: layers.landCover,
    },
    assembled.features,
    heightAt,
    { layers: job.layers, cells: job.cells, landCover: job.landCover, crowns: job.crowns },
  );
  const stats: DetailTimes = { ...built.stats, fetchMs, decodeMs, assembleMs };
  post(
    {
      type: 'detail',
      id: job.id,
      tile,
      layer: built.layer,
      offset: built.offset,
      density: built.density,
      stats,
    },
    [...built.transfer, ...(built.density ? [built.density.data.buffer as ArrayBuffer] : [])],
  );
}

self.onmessage = async (event: MessageEvent) => {
  const message = event.data as
    | BuildJob
    | DetailJob
    | { type: 'cache'; op: 'clear' | 'stats'; id: number }
    | { type: 'have'; id: number; data?: ArrayBuffer };
  if (message.type === 'have') {
    waiting.get(message.id)?.(message.data);
    waiting.delete(message.id);
    return;
  }
  try {
    if (message.type === 'build') await build(message);
    else if (message.type === 'detail') await detail(message);
    else if (message.op === 'clear') {
      await cacheClear();
      post({ type: 'cache', id: message.id, stats: await cacheStats() });
    } else post({ type: 'cache', id: message.id, stats: await cacheStats() });
  } catch (error) {
    post({ type: 'error', id: message.id, message: String((error as Error)?.stack ?? error) });
  }
};

export { GROUND_CELLS };
