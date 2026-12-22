import type { LonLat } from '../geo/projection';
import {
  encodeTerrain,
  frameLonLat,
  terrainFrame,
  type TerrainFetcher,
  type TerrainFiles,
  type TerrainFrame,
} from './terrain';
import { dgmBlockM, dgmChunkRange } from './terrain-dgm-hessen';
import { BlockMosaic, isNoData } from './terrain-raster';
import { geoTiffHeader, readGeoTiff, type GeoTiffRaster } from './terrain-tiff';
import { lonLatToUtm } from './terrain-utm';

// Terrain from downloaded files (the pilot's inputs, handoff step 5): the states' bare-ground
// DGM1 as 1 km GeoTIFF tiles in ETRS89 / UTM 32N, and Copernicus GLO-30 degree tiles where no
// state model covers the ground. The files come through `options.files` by key:
//   dgm1-hessen/<e km>_<n km>   Hesse's tile with the south-west corner (e, n) km (gds.hessen.de)
//   dgm1-rlp/<e km>_<n km>      Rhineland-Palatinate's (geobasis-rlp.de)
//   glo30/N50_E008              the GLO-30 tile from 50° N, 8° E
// so a grid reads only the tiles its extent touches. The DGM1 tiles are resampled as the Hesse
// WCS source resamples its chunks (block means of the 1 m cells, sampled bilinearly), on the
// same 1 m cells, so both give the same heights from the same data.

export const dgmLocalSources = {
  'dgm1-hessen': 'Hessian DGM1 (HVBG, dl-de/zero-2-0, https://gds.hessen.de)',
  'dgm1-rlp':
    'DGM1 Rheinland-Pfalz (©GeoBasis-DE / LVermGeoRP 2026, dl-de/by-2-0, www.lvermgeo.rlp.de, data modified)',
} as const;
export const glo30Source =
  'Copernicus DEM GLO-30 (© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA, all rights reserved)';

type State = keyof typeof dgmLocalSources;
const STATES = Object.keys(dgmLocalSources) as State[];

function filesOf(options: { files?: TerrainFiles }): TerrainFiles {
  if (!options.files) throw new Error('The local terrain sources need `files`');
  return options.files;
}

/** A state's 1 km tile as a raster for the mosaic; it must be the 1000 × 1000 cells of 1 m
 * centred on half metres that its name promises. */
function dgmTile(bytes: Uint8Array, key: string, e: number, n: number) {
  const tiff = readGeoTiff(bytes);
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  if (
    tiff.width !== 1000 ||
    tiff.height !== 1000 ||
    !near(tiff.dx, 1) ||
    !near(tiff.dy, -1) ||
    !near(tiff.x0, e + 0.5) ||
    !near(tiff.y0, n + 999.5)
  )
    throw new Error(
      `${key}: expected 1000 × 1000 cells of 1 m from ${e + 0.5},${n + 999.5}, got ` +
        `${tiff.width} × ${tiff.height} of ${tiff.dx} × ${tiff.dy} m from ${tiff.x0},${tiff.y0}`,
    );
  const values = tiff.values;
  for (let i = 0; i < values.length; i++)
    if (isNoData(values[i]!) || values[i] === tiff.noData) values[i] = NaN;
  return { nx: 1000, ny: 1000, x0: tiff.x0, y0: tiff.y0, dx: 1, dy: -1, values };
}

/** The grid's longitude and latitude range, its edges walked (they curve in no projection here,
 * but the walk keeps this independent of that). */
function lonLatRange(frame: TerrainFrame) {
  let w = Infinity,
    s = Infinity,
    e = -Infinity,
    n = -Infinity;
  const edge = (col: number, row: number) => {
    const p = frameLonLat(frame, col, row);
    w = Math.min(w, p.lon);
    e = Math.max(e, p.lon);
    s = Math.min(s, p.lat);
    n = Math.max(n, p.lat);
  };
  for (let col = 0; col < frame.cols; col++) {
    edge(col, 0);
    edge(col, frame.rows - 1);
  }
  for (let row = 0; row < frame.rows; row++) {
    edge(0, row);
    edge(frame.cols - 1, row);
  }
  return { w, s, e, n };
}

/** The GLO-30 heights round a grid: the part of each degree tile it touches, plus two pixels.
 * Sampled bilinearly inside a tile; between two tiles (whose pixel spacings may differ), from the
 * nearest pixel of the tile the point falls in. */
async function glo30Over(frame: TerrainFrame, files: TerrainFiles) {
  const { w, s, e, n } = lonLatRange(frame);
  const rasters: GeoTiffRaster[] = [];
  for (let lat = Math.floor(s); lat <= Math.floor(n); lat++)
    for (let lon = Math.floor(w); lon <= Math.floor(e); lon++) {
      const name = `glo30/${lat < 0 ? 'S' : 'N'}${String(Math.abs(lat)).padStart(2, '0')}_${lon < 0 ? 'W' : 'E'}${String(Math.abs(lon)).padStart(3, '0')}`;
      const bytes = await files(name);
      if (!bytes) continue;
      const whole = geoTiffHeader(bytes);
      const col = (x: number) => (x - whole.x0) / whole.dx,
        row = (y: number) => (y - whole.y0) / whole.dy;
      rasters.push(
        readGeoTiff(bytes, {
          col0: Math.floor(col(w)) - 2,
          col1: Math.ceil(col(e)) + 3,
          row0: Math.floor(row(n)) - 2,
          row1: Math.ceil(row(s)) + 3,
        }),
      );
    }
  if (!rasters.length) return null;
  return (p: LonLat): number => {
    for (const r of rasters) {
      const x = (p.lon - r.x0) / r.dx,
        y = (p.lat - r.y0) / r.dy;
      if (x < -0.5 || y < -0.5 || x > r.width - 0.5 || y > r.height - 0.5) continue;
      const at = (c: number, k: number) =>
        r.values[
          Math.min(r.height - 1, Math.max(0, k)) * r.width + Math.min(r.width - 1, Math.max(0, c))
        ]!;
      const c = Math.floor(x),
        k = Math.floor(y),
        fx = x - c,
        fy = y - k;
      if (c < 0 || k < 0 || c + 1 >= r.width || k + 1 >= r.height)
        return at(Math.round(x), Math.round(y));
      return (
        (at(c, k) * (1 - fx) + at(c + 1, k) * fx) * (1 - fy) +
        (at(c, k + 1) * (1 - fx) + at(c + 1, k + 1) * fx) * fy
      );
    }
    return NaN;
  };
}

/**
 * The states' DGM1 from local tiles (Hesse, then Rhineland-Palatinate), resampled onto the
 * city's terrain grid as `fetchDgmHessen` resamples the WCS: block means of the 1 m cells over
 * the grid spacing, sampled bilinearly. Each state delivers whole kilometres across its border,
 * and the two agree there to a decimetre or so (bench/terrain-local.ts); a kilometre both have
 * is read from Hesse's tile, the other's filling only cells it lacks, so wherever Hesse has data
 * the heights are those of `fetchDgmHessen`. Grid cells no state covers take GLO-30. The
 * source names every model that gave a height. Cells still without data are filled from their
 * neighbours up to `maxMissing` (default 1%).
 */
export const fetchDgmLocal: TerrainFetcher = async (geo, options = {}) => {
  const files = filesOf(options);
  const frame = terrainFrame(geo, options.cellM ?? 10);
  const blockM = dgmBlockM(frame.cellM);
  const { e0, n0, e1, n1 } = dgmChunkRange(frame, blockM);
  const mosaic = new BlockMosaic(e0, n0, e1, n1, blockM);
  const used = new Set<string>();
  for (let n = n0; n < n1; n += 1000)
    for (let e = e0; e < e1; e += 1000) {
      // The first state's tile, its cells without data taken from the next state's.
      let tile: ReturnType<typeof dgmTile> | undefined;
      for (const state of STATES) {
        if (tile && !tile.values.some(Number.isNaN)) break;
        const key = `${state}/${e / 1000}_${n / 1000}`;
        const bytes = await files(key);
        if (!bytes) continue;
        const next = dgmTile(bytes, key, e, n);
        if (!tile) tile = next;
        else
          for (let i = 0; i < tile.values.length; i++)
            if (Number.isNaN(tile.values[i]!)) tile.values[i] = next.values[i]!;
        used.add(state);
      }
      if (tile) mosaic.add(tile);
    }
  const dgm = (p: LonLat) => {
    const u = lonLatToUtm(p, 32);
    return mosaic.sample(u.e, u.n);
  };
  let gaps = 0;
  for (let row = 0; row < frame.rows; row++)
    for (let col = 0; col < frame.cols; col++)
      if (Number.isNaN(dgm(frameLonLat(frame, col, row)))) gaps++;
  const glo = gaps ? await glo30Over(frame, files) : null;
  const source = () =>
    [
      ...STATES.filter((s) => used.has(s)).map((s) => dgmLocalSources[s]),
      ...(glo ? [glo30Source] : []),
    ].join('; ') || 'DGM1 (local files)';
  const terrain = encodeTerrain(
    frame,
    source(),
    (p) => {
      const h = dgm(p);
      return Number.isNaN(h) && glo ? glo(p) : h;
    },
    { maxMissing: options.maxMissing ?? 0.01 },
  );
  return terrain;
};

/** Copernicus GLO-30 alone from local degree tiles, sampled bilinearly (a surface model: tree
 * and roof tops where the states' DGM1 has the ground). */
export const fetchGlo30Local: TerrainFetcher = async (geo, options = {}) => {
  const frame = terrainFrame(geo, options.cellM ?? 10);
  const glo = await glo30Over(frame, filesOf(options));
  if (!glo) throw new Error(`${glo30Source} has no tile under this area`);
  return encodeTerrain(frame, glo30Source, glo, { maxMissing: options.maxMissing ?? 0 });
};
