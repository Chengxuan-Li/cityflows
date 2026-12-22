import { decode } from 'fast-png';
import { localToLonLat, lonLatToLocal, type LonLat } from '../geo/projection';
import type { City } from '../schema/city';
import type { ImportResult } from './types';
import { cachedTerrainTile } from './cache';

export const terrainSource =
  'AWS Terrain Tiles (Mapzen, SRTM, GMTED2010, ETOPO1; https://registry.opendata.aws/terrain-tiles/)';
const zoom = 15;
const worldPixels = 256 * 2 ** zoom;

/** Reads (`bytes` absent) or stores raw source bytes under a source-specific key. */
export type TerrainCache = (key: string, bytes?: Uint8Array) => Promise<Uint8Array | undefined>;
export interface TerrainOptions {
  /** Grid spacing in metres; 10 by default for every source. */
  cellM?: number;
  fetch?: typeof fetch;
  cache?: TerrainCache;
  /** Share of grid cells without data that may be filled from neighbours before the fetch
   * fails; each source sets its own default. */
  maxMissing?: number;
  /** Local source files by key, for the sources that read downloaded data
   * (src/importers/terrain-local.ts); undefined where there is no such file. */
  files?: TerrainFiles;
}
/** A store of local source files: the bytes of the file under `key`, or undefined. */
export type TerrainFiles = (key: string) => Promise<Uint8Array | undefined>;
/** Every terrain source has this shape and fills the same `City['terrain']`. */
export type TerrainFetcher = (
  geo: NonNullable<City['geo']>,
  options?: TerrainOptions,
) => Promise<NonNullable<City['terrain']>>;

/** The output grid of a city: north-west cell centre, spacing and size in the local frame. */
export interface TerrainFrame {
  geo: NonNullable<City['geo']>;
  originM: { x: number; y: number };
  cellM: number;
  cols: number;
  rows: number;
}

/** The grid covering the city's geo bbox plus a 100 m margin, aligned to multiples of `cellM`. */
export function terrainFrame(geo: NonNullable<City['geo']>, cellM: number): TerrainFrame {
  const nw = lonLatToLocal(geo, { lon: geo.bbox[0], lat: geo.bbox[3] });
  const se = lonLatToLocal(geo, { lon: geo.bbox[2], lat: geo.bbox[1] });
  const originM = {
    x: Math.floor((nw.x - 100) / cellM) * cellM,
    y: Math.floor((nw.y - 100) / cellM) * cellM,
  };
  const cols = Math.ceil((se.x + 100 - originM.x) / cellM) + 1;
  const rows = Math.ceil((se.y + 100 - originM.y) / cellM) + 1;
  return { geo, originM, cellM, cols, rows };
}

/** The longitude and latitude of a grid cell centre. */
export function frameLonLat(frame: TerrainFrame, col: number, row: number): LonLat {
  return localToLonLat(frame.geo, {
    x: frame.originM.x + col * frame.cellM,
    y: frame.originM.y + row * frame.cellM,
  });
}

/**
 * The one way a height sampler becomes `City['terrain']`, shared by every source so the output
 * cannot drift: samples at the cell centres, NaN for no data. Missing cells take the mean of
 * their filled neighbours, ring by ring; more than `maxMissing` (a share of all cells) fails.
 */
export function encodeTerrain(
  frame: TerrainFrame,
  source: string,
  heightAt: (p: LonLat) => number,
  options: { maxMissing?: number } = {},
): NonNullable<City['terrain']> {
  const { originM, cellM, cols, rows } = frame;
  const samples = new Float64Array(cols * rows);
  let missing = 0;
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const h = heightAt(frameLonLat(frame, col, row));
      samples[row * cols + col] = h;
      if (Number.isNaN(h)) missing++;
    }
  if (missing) fillMissing(samples, cols, rows, missing, source, options.maxMissing ?? 0);
  let min = Infinity,
    max = -Infinity;
  for (const h of samples) {
    min = Math.min(min, h);
    max = Math.max(max, h);
  }
  const baseM = Math.floor((min + max) / 2);
  const bytes = new Uint8Array(cols * rows * 2),
    view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const h = Math.round((samples[i]! - baseM) * 10);
    if (h < -32768 || h > 32767) throw new Error('Terrain exceeds the decimetre Int16 range');
    view.setInt16(i * 2, h, true);
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { source, originM, cellM, cols, rows, baseM, heights: btoa(binary) };
}

function fillMissing(
  samples: Float64Array,
  cols: number,
  rows: number,
  missing: number,
  source: string,
  maxMissing: number,
): void {
  const share = missing / samples.length;
  if (missing === samples.length || share > maxMissing)
    throw new Error(
      `${source} has no data for ${(share * 100).toFixed(1)}% of the terrain grid` +
        ` (allowed ${(maxMissing * 100).toFixed(1)}%); the area may lie outside its coverage`,
    );
  let ring: number[] = [];
  const isMissing = (i: number) => Number.isNaN(samples[i]!);
  for (let i = 0; i < samples.length; i++) if (isMissing(i)) ring.push(i);
  while (ring.length) {
    const fills: [number, number][] = [],
      rest: number[] = [];
    for (const i of ring) {
      const col = i % cols,
        row = (i - col) / cols;
      let sum = 0,
        count = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const c = col + dx,
            r = row + dy;
          if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
          const h = samples[r * cols + c]!;
          if (!Number.isNaN(h)) {
            sum += h;
            count++;
          }
        }
      if (count) fills.push([i, sum / count]);
      else rest.push(i);
    }
    // Fill a whole ring at once, so the result does not depend on the scan order.
    for (const [i, h] of fills) samples[i] = h;
    ring = rest;
  }
}

/** AWS Terrain Tiles (Terrarium PNG, z15). Pixel coordinates refer to pixel centres, including
 * tile seams. Shared worker/Node decoder. */
export const fetchTerrain: TerrainFetcher = async (geo, options = {}) => {
  const frame = terrainFrame(geo, options.cellM ?? 10);
  const pixel = (p: LonLat) => {
    const lat = (p.lat * Math.PI) / 180;
    return {
      x: ((p.lon + 180) / 360) * worldPixels - 0.5,
      y: ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * worldPixels - 0.5,
    };
  };
  const first = pixel(frameLonLat(frame, 0, 0)),
    last = pixel(frameLonLat(frame, frame.cols - 1, frame.rows - 1));
  const tiles = new Map<string, ReturnType<typeof decode>>();
  const cache = options.cache ?? cachedTerrainTile;
  const jobs: { x: number; y: number }[] = [];
  for (let y = Math.floor(first.y / 256); y <= Math.floor((last.y + 1) / 256); y++)
    for (let x = Math.floor(first.x / 256); x <= Math.floor((last.x + 1) / 256); x++)
      jobs.push({ x, y });
  // Bound the requests; imports are small, but the maximum import can cover many tiles.
  await Promise.all(
    Array.from({ length: Math.min(6, jobs.length) }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const key = `${zoom}/${job.x}/${job.y}`;
        let bytes = await cache(key);
        const downloaded = !bytes;
        if (!bytes) {
          const response = await (options.fetch ?? fetch)(
            `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${key}.png`,
            { signal: AbortSignal.timeout(20_000) },
          );
          if (!response.ok) throw new Error(`Elevation tile ${key}: HTTP ${response.status}`);
          bytes = new Uint8Array(await response.arrayBuffer());
        }
        const tile = decode(bytes);
        if (
          tile.width !== 256 ||
          tile.height !== 256 ||
          tile.depth !== 8 ||
          (tile.channels !== 3 && tile.channels !== 4)
        )
          throw new Error(`Elevation tile ${key}: expected 256 × 256 RGB Terrarium PNG`);
        tiles.set(`${job.x}/${job.y}`, tile);
        if (downloaded) await cache(key, bytes);
      }
    }),
  );
  const at = (x: number, y: number) => {
    const tile = tiles.get(`${Math.floor(x / 256)}/${Math.floor(y / 256)}`)!;
    const i = ((y % 256) * 256 + (x % 256)) * tile.channels;
    return tile.data[i]! * 256 + tile.data[i + 1]! + tile.data[i + 2]! / 256 - 32768;
  };
  return encodeTerrain(
    frame,
    terrainSource,
    (lonLat) => {
      const p = pixel(lonLat);
      const x = Math.floor(p.x),
        y = Math.floor(p.y),
        dx = p.x - x,
        dy = p.y - y;
      return (
        (at(x, y) * (1 - dx) + at(x + 1, y) * dx) * (1 - dy) +
        (at(x, y + 1) * (1 - dx) + at(x + 1, y + 1) * dx) * dy
      );
    },
    { maxMissing: options.maxMissing ?? 0 },
  );
};

/** A failed elevation request must not discard an otherwise usable road import. */
export async function includeTerrain(
  result: ImportResult,
  enabled = true,
  options: TerrainOptions = {},
): Promise<ImportResult> {
  if (!enabled || !result.ok || !result.city.geo) return result;
  try {
    const terrain = await fetchTerrain(result.city.geo, options);
    return { ...result, city: { ...result.city, terrain } };
  } catch (error) {
    return {
      ...result,
      diagnostics: [
        ...result.diagnostics,
        {
          severity: 'warning',
          code: 'terrain_unavailable',
          refs: [],
          message: `Imported without terrain: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
}
