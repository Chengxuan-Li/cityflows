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
//   dgm1-bayern/<e km>_<n km>   Bavaria's (geodaten.bayern.de)
//   glo30/N50_E008              the GLO-30 tile from 50° N, 8° E
//   dgm1-hessen/outline         the state's outline, GeoJSON in lon/lat (and the others')
// so a grid reads only the tiles its extent touches. The DGM1 tiles are resampled as the Hesse
// WCS source resamples its chunks (block means of the 1 m cells, sampled bilinearly), on the
// same 1 m cells, so both give the same heights from the same data.

// The source texts are the notices the licences ask for, word for word (checked 2026-12-22): Hesse's
// data are dl-de/zero-2-0 and ask for none, so its line names the provider and the licence; Rhineland-
// Palatinate's dl-de/by-2-0 terms ask for "©GeoBasis-DE / LVermGeoRP<year of retrieval>, dl-de/by-2-0,
// www.lvermgeo.rlp.de [Daten bearbeitet]" (retrieved 2026; resampled, so "bearbeitet"); the
// Copernicus WorldDEM-30 licence (Article 6 b) asks for its "produced using" notice where the data
// were adapted, as a resampled grid is.
export const dgmLocalSources = {
  'dgm1-hessen':
    'DGM1: Hessische Verwaltung für Bodenmanagement und Geoinformation (HVBG), dl-de/zero-2-0',
  'dgm1-rlp': '©GeoBasis-DE / LVermGeoRP2026, dl-de/by-2-0, www.lvermgeo.rlp.de [Daten bearbeitet]',
  // CC BY 4.0; the Bavarian OpenData terms name the holder as "Bayerische Vermessungsverwaltung –
  // www.geodaten.bayern.de", and CC BY asks for the licence and whether the data were changed.
  'dgm1-bayern':
    'DGM1: Bayerische Vermessungsverwaltung – www.geodaten.bayern.de, CC BY 4.0, Daten bearbeitet',
} as const;
export const glo30Source =
  'produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved';

type State = keyof typeof dgmLocalSources;
const STATES = Object.keys(dgmLocalSources) as State[];

function filesOf(options: { files?: TerrainFiles }): TerrainFiles {
  if (!options.files) throw new Error('The local terrain sources need `files`');
  return options.files;
}

/**
 * A state's 1 km tile as a raster for the mosaic: the 1000 × 1000 cells of 1 m centred on half
 * metres that its name promises, rows from the north, no data as NaN. The placement is the
 * file's own (ModelTiepoint and ModelPixelScale; the CRS is EPSG:25832 by the source, so a file
 * without GeoKeys, as 78 of Hesse's 216 zips hold, reads the same), checked against the name.
 * No data is the product's -9999 whether or not the file names it (Hesse's often do not), or
 * the file's own value (-1e10 in a few of Rhineland-Palatinate's). Nine of Rhineland-Palatinate's
 * tiles are 1001 × 1001 cells centred on whole metres, from the corner to the corner: each half-
 * metre cell is then the mean of the four whole-metre cells round it (those with data).
 */
export function dgmTile(bytes: Uint8Array, key: string, e: number, n: number) {
  const tiff = readGeoTiff(bytes);
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  const unit = near(tiff.dx, 1) && near(tiff.dy, -1);
  const halfMetres =
    unit &&
    tiff.width === 1000 &&
    tiff.height === 1000 &&
    near(tiff.x0, e + 0.5) &&
    near(tiff.y0, n + 999.5);
  const wholeMetres =
    unit &&
    tiff.width === 1001 &&
    tiff.height === 1001 &&
    near(tiff.x0, e) &&
    near(tiff.y0, n + 1000);
  if (!halfMetres && !wholeMetres)
    throw new Error(
      `${key}: expected 1000 × 1000 cells of 1 m from ${e + 0.5},${n + 999.5} (or 1001 × 1001 from ` +
        `${e},${n + 1000}), got ${tiff.width} × ${tiff.height} of ${tiff.dx} × ${tiff.dy} m from ` +
        `${tiff.x0},${tiff.y0}`,
    );
  const source = tiff.values;
  for (let i = 0; i < source.length; i++)
    if (isNoData(source[i]!) || source[i] === tiff.noData) source[i] = NaN;
  let values = source;
  if (wholeMetres) {
    values = new Float32Array(1e6);
    for (let r = 0; r < 1000; r++)
      for (let c = 0; c < 1000; c++) {
        let sum = 0,
          count = 0;
        for (const k of [
          r * 1001 + c,
          r * 1001 + c + 1,
          (r + 1) * 1001 + c,
          (r + 1) * 1001 + c + 1,
        ]) {
          const h = source[k]!;
          if (Number.isNaN(h)) continue;
          sum += h;
          count++;
        }
        values[r * 1000 + c] = count ? sum / count : NaN;
      }
  }
  return { nx: 1000, ny: 1000, x0: e + 0.5, y0: n + 999.5, dx: 1, dy: -1, values };
}

/** A state's outline as edges in UTM 32 metres [e0, n0, e1, n1], from a GeoJSON Feature or
 * geometry (Polygon or MultiPolygon, lon/lat). */
function outlineEdges(bytes: Uint8Array): Float64Array {
  type Geometry = { type: string; coordinates: unknown };
  const json = JSON.parse(new TextDecoder().decode(bytes)) as Geometry & { geometry?: Geometry };
  const geometry = json.type === 'Feature' ? json.geometry! : json;
  const polygons = (
    geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
  ) as [number, number][][][];
  const edges: number[] = [];
  for (const polygon of polygons)
    for (const ring of polygon) {
      const points = ring.map(([lon, lat]) => lonLatToUtm({ lon, lat }, 32));
      for (let i = 1; i < points.length; i++)
        edges.push(points[i - 1]!.e, points[i - 1]!.n, points[i]!.e, points[i]!.n);
    }
  return Float64Array.from(edges);
}

/** Which of a kilometre's 1 m cells (rows from the north, as the tiles) lie inside an outline:
 * true or false for all of them, or one flag a cell. Each row is read along its centre line by
 * the crossings of the outline's edges (even-odd). */
function insideOutline(edges: Float64Array, e: number, n: number): boolean | Uint8Array {
  const band: number[] = [];
  let touches = false;
  for (let k = 0; k < edges.length; k += 4) {
    const [ax, ay, bx, by] = [edges[k]!, edges[k + 1]!, edges[k + 2]!, edges[k + 3]!];
    if (Math.max(ay, by) < n || Math.min(ay, by) > n + 1000) continue;
    band.push(ax, ay, bx, by);
    if (Math.max(ax, bx) >= e && Math.min(ax, bx) <= e + 1000) touches = true;
  }
  const crossings = (y: number) => {
    const xs: number[] = [];
    for (let k = 0; k < band.length; k += 4) {
      const [ax, ay, bx, by] = [band[k]!, band[k + 1]!, band[k + 2]!, band[k + 3]!];
      if (ay > y === by > y) continue;
      xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    }
    return xs.sort((a, b) => a - b);
  };
  const inside = (xs: number[], x: number) => xs.filter((c) => c < x).length % 2 === 1;
  if (!touches) return inside(crossings(n + 500.5), e + 500.5);
  const mask = new Uint8Array(1e6);
  for (let r = 0; r < 1000; r++) {
    const xs = crossings(n + 999.5 - r);
    let at = 0;
    while (at < xs.length && xs[at]! < e + 0.5) at++;
    for (let c = 0; c < 1000; c++) {
      while (at < xs.length && xs[at]! < e + c + 0.5) at++;
      mask[r * 1000 + c] = at % 2;
    }
  }
  return mask;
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
 * The states' DGM1 from local tiles (Hesse, Rhineland-Palatinate, Bavaria), resampled onto the
 * city's terrain grid as `fetchDgmHessen` resamples the WCS: block means of the 1 m cells over
 * the grid spacing, sampled bilinearly. Each state delivers whole kilometres across its border,
 * which mostly agree with the other's to a decimetre but by metres where the ground changed
 * between their surveys (a flooded pit at Hesse's 427_5583, 9 to 20 m; bench/terrain-local.ts).
 * So with the states' outlines each 1 m cell is read from the state it lies in, its own survey;
 * from the other where that state's tile has no
 * height there (or is not downloaded); from neither outside both (GLO-30 fills it). Without
 * outlines, Hesse's tile is read first and the other's fills only cells it lacks. Inside Hesse the
 * heights are those of `fetchDgmHessen`. Grid cells no state covers take GLO-30. The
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
  const outlines: (Float64Array | undefined)[] = [];
  for (const state of STATES) {
    const bytes = await files(`${state}/outline`);
    outlines.push(bytes && outlineEdges(bytes));
  }
  for (let n = n0; n < n1; n += 1000)
    for (let e = e0; e < e1; e += 1000) {
      const tiles: (ReturnType<typeof dgmTile> | undefined)[] = [];
      for (const state of STATES) {
        const key = `${state}/${e / 1000}_${n / 1000}`;
        const bytes = await files(key);
        tiles.push(bytes && dgmTile(bytes, key, e, n));
      }
      const present = tiles.filter((t) => t !== undefined);
      if (!present.length) continue;
      const out = present[0]!;
      const taken = STATES.map(() => false);
      if (outlines.some((o) => o !== undefined)) {
        // Each cell from the state it lies in; a cell in a state whose tile has no height there
        // from another's; a cell in none from none (GLO-30 fills it). A state without its outline
        // only fills in for another.
        const inside = outlines.map((o) => (o ? insideOutline(o, e, n) : false));
        const values = new Float32Array(1e6);
        for (let i = 0; i < 1e6; i++) {
          let v = NaN,
            owned = false;
          for (let s = 0; s < STATES.length && Number.isNaN(v); s++) {
            const mask = inside[s]!;
            if (!(mask === true || (mask !== false && mask[i]))) continue;
            owned = true;
            const h = tiles[s]?.values[i] ?? NaN;
            if (!Number.isNaN(h)) [v, taken[s]] = [h, true];
          }
          for (let s = 0; owned && s < STATES.length && Number.isNaN(v); s++) {
            const h = tiles[s]?.values[i] ?? NaN;
            if (!Number.isNaN(h)) [v, taken[s]] = [h, true];
          }
          values[i] = v;
        }
        out.values = values;
      } else {
        // Without outlines: the first state's tile, its cells without data from the next one's.
        for (let s = 0; s < STATES.length; s++) {
          const tile = tiles[s];
          if (!tile) continue;
          if (tile !== out)
            for (let i = 0; i < 1e6; i++)
              if (Number.isNaN(out.values[i]!)) out.values[i] = tile.values[i]!;
          taken[s] = true;
          if (!out.values.some(Number.isNaN)) break;
        }
      }
      STATES.forEach((state, s) => taken[s] && used.add(state));
      mosaic.add(out);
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
