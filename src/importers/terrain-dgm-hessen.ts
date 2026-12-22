import type { LonLat } from '../geo/projection';
import {
  encodeTerrain,
  frameLonLat,
  terrainFrame,
  type TerrainFetcher,
  type TerrainFrame,
} from './terrain';
import { BlockMosaic, parseGsbg, type MetreRaster } from './terrain-raster';
import { lonLatToUtm } from './terrain-utm';

// Hesse's bare-ground model DGM1 (1 m cells, heights in DHHN2016 metres) from the state's WCS 2.0.1,
// coverage he_dgm1 in ETRS89 / UTM 32N (EPSG:25832). The service's cell centres sit on half metres
// (origin 411000.5, 5723999.5). A subset E(e0,e1) returns the cells whose centres lie in [e0, e1),
// so a 1 km subset on whole kilometres is exactly 1000 × 1000 cells.
//
// The clip is fetched at the native 1 m and averaged here, not scaled by the server: with
// SCALEFACTOR the service picks single 1 m cells (no averaging) and, on the northing axis, rows
// up to 1.3 m from the positions its own header states, with an extra row (2026-12-21: 10 rows
// at 0.5 gave 6). Native 1 km chunks also cache well across neighbouring areas: 4 MB each.
// Cross-origin requests (any Origin header) are refused with 403, so this source serves Node
// and bulk builds, not the browser importer.

export const dgmHessenSource =
  'Hessian DGM1 (HVBG, dl-de/zero-2-0; https://inspire-hessen.de/raster/dgm1/ows)';
const service = 'https://inspire-hessen.de/raster/dgm1/ows';
/** The coverage envelope (cell edges), in metres of EPSG:25832. */
export const dgmHessenExtent = { e0: 411000, n0: 5471000, e1: 587000, n1: 5724000 };
const chunkM = 1000;

/** The block size of the average: the grid spacing, rounded down to a divisor of 1 km. */
export function dgmBlockM(cellM: number): number {
  for (let b = Math.min(chunkM, Math.floor(cellM)); b > 1; b--) if (chunkM % b === 0) return b;
  return 1;
}

/** The GetCoverage URL of the 1 km chunk whose south-west corner is (e, n). */
export function dgmHessenChunkUrl(e: number, n: number): string {
  return (
    `${service}?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage&COVERAGEID=he_dgm1` +
    `&SUBSET=E(${e},${e + chunkM})&SUBSET=N(${n},${n + chunkM})&FORMAT=application/x-ogc-gsbg`
  );
}

/** A chunk must be exactly the requested 1 m cells; anything else means the service changed. */
function checkChunk(raster: MetreRaster, e: number, n: number): void {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  if (
    raster.nx !== chunkM ||
    raster.ny !== chunkM ||
    !near(raster.dx, 1) ||
    !near(raster.dy, 1) ||
    !near(raster.x0, e + 0.5) ||
    !near(raster.y0, n + 0.5)
  )
    throw new Error(
      `DGM1 Hessen chunk ${e},${n}: expected 1000 × 1000 cells of 1 m from ${e + 0.5},${n + 0.5}` +
        `, got ${raster.nx} × ${raster.ny} of ${raster.dx} × ${raster.dy} m from ${raster.x0},${raster.y0}`,
    );
}

async function serviceError(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  return /<ows:ExceptionText>([^<]*)</.exec(text)?.[1] ?? `HTTP ${response.status}`;
}

/**
 * Hesse's DGM1 resampled onto the city's terrain grid: the 1 km chunks covering the grid (plus a
 * block) are fetched at 1 m, averaged into `cellM` blocks and sampled bilinearly. Cells outside
 * the state's data are filled from their neighbours up to `maxMissing` of the grid (default 1%),
 * beyond which the fetch fails. Cache keys: `dgm1-hessen/1m/<e km>_<n km>`.
 */
/** The whole kilometres of EPSG:25832 that cover a terrain grid plus one block, [e0, e1) ×
 * [n0, n1). */
export function dgmChunkRange(frame: TerrainFrame, blockM: number) {
  // The grid is a Mercator rectangle; its edges are slightly curved in UTM, so walk them all.
  let minE = Infinity,
    minN = Infinity,
    maxE = -Infinity,
    maxN = -Infinity;
  const edge = (col: number, row: number) => {
    const p = lonLatToUtm(frameLonLat(frame, col, row), 32);
    minE = Math.min(minE, p.e);
    maxE = Math.max(maxE, p.e);
    minN = Math.min(minN, p.n);
    maxN = Math.max(maxN, p.n);
  };
  for (let col = 0; col < frame.cols; col++) {
    edge(col, 0);
    edge(col, frame.rows - 1);
  }
  for (let row = 0; row < frame.rows; row++) {
    edge(0, row);
    edge(frame.cols - 1, row);
  }
  const floorTo = (v: number, step: number) => Math.floor(v / step) * step;
  return {
    e0: floorTo(minE - blockM, chunkM),
    n0: floorTo(minN - blockM, chunkM),
    e1: floorTo(maxE + blockM, chunkM) + chunkM,
    n1: floorTo(maxN + blockM, chunkM) + chunkM,
  };
}

export const fetchDgmHessen: TerrainFetcher = async (geo, options = {}) => {
  const frame = terrainFrame(geo, options.cellM ?? 10);
  const blockM = dgmBlockM(frame.cellM);
  const utm = (p: LonLat) => lonLatToUtm(p, 32);
  const { e0, n0, e1, n1 } = dgmChunkRange(frame, blockM);
  const mosaic = new BlockMosaic(e0, n0, e1, n1, blockM);
  const jobs: { e: number; n: number }[] = [];
  for (let n = n0; n < n1; n += chunkM)
    for (let e = e0; e < e1; e += chunkM)
      if (
        e >= dgmHessenExtent.e0 &&
        e + chunkM <= dgmHessenExtent.e1 &&
        n >= dgmHessenExtent.n0 &&
        n + chunkM <= dgmHessenExtent.n1
      )
        jobs.push({ e, n });
  const cache = options.cache ?? (async () => undefined);
  await Promise.all(
    Array.from({ length: Math.min(4, jobs.length) }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const key = `dgm1-hessen/1m/${job.e / 1000}_${job.n / 1000}`;
        let bytes = await cache(key);
        const downloaded = !bytes;
        if (!bytes) {
          const response = await (options.fetch ?? fetch)(dgmHessenChunkUrl(job.e, job.n), {
            signal: AbortSignal.timeout(120_000),
          });
          if (!response.ok)
            throw new Error(`DGM1 Hessen chunk ${key}: ${await serviceError(response)}`);
          bytes = new Uint8Array(await response.arrayBuffer());
        }
        const raster = parseGsbg(bytes);
        checkChunk(raster, job.e, job.n);
        mosaic.add(raster);
        if (downloaded) await cache(key, bytes);
      }
    }),
  );
  return encodeTerrain(
    frame,
    dgmHessenSource,
    (p) => {
      const u = utm(p);
      return mosaic.sample(u.e, u.n);
    },
    { maxMissing: options.maxMissing ?? 0.01 },
  );
};
