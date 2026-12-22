import { createGeoReference, lonLatToLocal, localToLonLat } from '../src/geo/projection';
import { frameLonLat, terrainFrame } from '../src/importers/terrain';
import { parseGsbg } from '../src/importers/terrain-raster';
import { fetchTerrainFrom } from '../src/importers/terrain-sources';
import { readGeoTiff } from '../src/importers/terrain-tiff';
import { lonLatToUtm } from '../src/importers/terrain-utm';
import type { City } from '../src/schema';
import { fileTerrainCache, galleryFetch } from './terrain-cache';
import { localTerrainFiles } from './terrain-files';

// The local terrain sources (src/importers/terrain-local.ts) checked against the network ones:
// 1. The Großer Feldberg square (as bench/terrain-dgm-hessen.ts): `dgm1-local` from the
//    downloaded Hesse zips against `dgm1-hessen` from the state's WCS, on the same 10 m grid
//    (and one 1 km tile against its WCS chunk, cell by cell).
// 2. Mainz across the Rhine, where Hesse meets Rhineland-Palatinate: `dgm1-local` (both states'
//    tiles) on a line of grid points across the border, beside each state alone and GLO-30.
// 3. Every kilometre both states deliver (so far downloaded): the two models cell by cell.
// The WCS chunks are cached under dist-tiles/gallery/terrain-cache/.
//   node --experimental-strip-types --import ./bench/register.ts bench/terrain-local.ts

const geoAround = (
  centre: { lon: number; lat: number },
  halfM: number,
): NonNullable<City['geo']> => {
  const half = {
    lon: halfM / (111320 * Math.cos((centre.lat * Math.PI) / 180)),
    lat: halfM / 111200,
  };
  return {
    ...createGeoReference(centre),
    bbox: [
      centre.lon - half.lon,
      centre.lat - half.lat,
      centre.lon + half.lon,
      centre.lat + half.lat,
    ],
    source: {
      kind: 'file',
      snapshotDate: null,
      attribution: 'bench',
      importerVersion: 'bench',
      inferredCount: 0,
    },
  };
};
const grid = (t: NonNullable<City['terrain']>) => {
  const bytes = Buffer.from(t.heights, 'base64');
  return (col: number, row: number) => t.baseM + bytes.readInt16LE((row * t.cols + col) * 2) / 10;
};
const short = (source: string) =>
  source
    .split('; ')
    .map((s) => s.split(' (')[0])
    .join(' + ');

const local = localTerrainFiles();
console.info(JSON.stringify({ index: local.counts }));

// 1. The Feldberg square.
const feldberg = geoAround({ lon: 8.4577, lat: 50.2325 }, 1000);
const cache = fileTerrainCache();
let t0 = performance.now();
const wcs = await fetchTerrainFrom('dgm1-hessen', feldberg, { cache, fetch: galleryFetch });
const wcsMs = performance.now() - t0;
t0 = performance.now();
const read0 = local.read.length;
const files = await fetchTerrainFrom('dgm1-local', feldberg, { files: local.files });
const localMs = performance.now() - t0;
const [atWcs, atFiles] = [grid(wcs), grid(files)];
let differ = 0,
  maxAbs = 0;
for (let r = 0; r < wcs.rows; r++)
  for (let c = 0; c < wcs.cols; c++) {
    const d = Math.abs(atFiles(c, r) - atWcs(c, r));
    if (d > 0) differ++;
    maxAbs = Math.max(maxAbs, d);
  }
console.info(
  JSON.stringify({
    feldberg: {
      grid: `${wcs.cols} x ${wcs.rows} at ${wcs.cellM} m`,
      sameFrame:
        wcs.cols === files.cols &&
        wcs.rows === files.rows &&
        wcs.originM.x === files.originM.x &&
        wcs.originM.y === files.originM.y,
      points: wcs.cols * wcs.rows,
      pointsDiffering: differ,
      maxAbsM: +maxAbs.toFixed(3),
      identicalHeights: wcs.heights === files.heights && wcs.baseM === files.baseM,
      tilesRead: local.read.slice(read0),
      localSource: files.source,
      wcsMs: Math.round(wcsMs),
      localMs: Math.round(localMs),
    },
  }),
);
// One tile cell by cell: the summit's kilometre from the zip against the WCS chunk.
{
  const chunk = parseGsbg((await cache('dgm1-hessen/1m/460_5564'))!);
  const tile = readGeoTiff((await local.files('dgm1-hessen/460_5564'))!);
  let maxCell = 0;
  for (let r = 0; r < 1000; r++)
    for (let c = 0; c < 1000; c++) {
      // The chunk's rows run south to north, the tile's north to south.
      const a = chunk.values[r * 1000 + c]!,
        b = tile.values[(999 - r) * 1000 + c]!;
      maxCell = Math.max(maxCell, Math.abs(a - b));
    }
  console.info(JSON.stringify({ tile460_5564: { cells: 1e6, maxAbsDiffM: maxCell } }));
}

// 2. Mainz: a 3 km square over the Rhine between the Dom and Kastel, and a line of grid points
// from Mainz (RLP) north-east across the river to Kastel (Hesse).
const mainz = geoAround({ lon: 8.2795, lat: 50.004 }, 1500);
const sources = {
  combined: await fetchTerrainFrom('dgm1-local', mainz, { files: local.files }),
  hesse: await fetchTerrainFrom('dgm1-local', mainz, {
    files: (key) => (key.startsWith('dgm1-rlp/') ? Promise.resolve(undefined) : local.files(key)),
  }),
  rlp: await fetchTerrainFrom('dgm1-local', mainz, {
    files: (key) =>
      key.startsWith('dgm1-hessen/') ? Promise.resolve(undefined) : local.files(key),
  }),
  glo30: await fetchTerrainFrom('glo30-local', mainz, { files: local.files }),
};
for (const [name, t] of Object.entries(sources))
  console.info(JSON.stringify({ mainz: name, source: short(t.source) }));
const frame = terrainFrame(mainz, 10);
const from = lonLatToLocal(mainz, { lon: 8.2722, lat: 49.9975 }),
  to = lonLatToLocal(mainz, { lon: 8.2905, lat: 50.0105 });
const at = Object.fromEntries(Object.entries(sources).map(([k, t]) => [k, grid(t)]));
const steps = 24;
let worstJump = 0;
let previous: number | undefined;
for (let k = 0; k <= steps; k++) {
  const x = from.x + ((to.x - from.x) * k) / steps,
    y = from.y + ((to.y - from.y) * k) / steps;
  const col = Math.round((x - frame.originM.x) / frame.cellM),
    row = Math.round((y - frame.originM.y) / frame.cellM);
  const p = frameLonLat(frame, col, row);
  const u = lonLatToUtm(p, 32);
  const heights = Object.fromEntries(
    Object.entries(at).map(([name, h]) => [name, +h(col, row).toFixed(1)]),
  );
  if (previous !== undefined)
    worstJump = Math.max(worstJump, Math.abs(heights.combined! - previous));
  previous = heights.combined;
  console.info(
    JSON.stringify({
      lonLat: [+p.lon.toFixed(5), +p.lat.toFixed(5)],
      utm: [Math.round(u.e), Math.round(u.n)],
      ...heights,
    }),
  );
}
// Continuity over the whole square: the largest step between neighbouring grid points, which
// a seam between the two states' tiles would show as an outlier on the flat river.
const steepest = (t: NonNullable<City['terrain']>) => {
  const h = grid(t);
  let worst = { step: 0, at: [0, 0] as number[] };
  for (let r = 0; r < t.rows; r++)
    for (let c = 0; c + 1 < t.cols; c++) {
      const s = Math.abs(h(c + 1, r) - h(c, r));
      if (s > worst.step) worst = { step: s, at: [c, r] };
    }
  const p = localToLonLat(mainz, {
    x: t.originM.x + worst.at[0]! * t.cellM,
    y: t.originM.y + worst.at[1]! * t.cellM,
  });
  return { stepM: +worst.step.toFixed(1), at: [+p.lon.toFixed(5), +p.lat.toFixed(5)] };
};
console.info(
  JSON.stringify({
    mainzLine: { worstNeighbourStepM: +worstJump.toFixed(1) },
    mainzSquare: { combined: steepest(sources.combined), hesse: steepest(sources.hesse) },
  }),
);

// 3. The kilometres both states deliver.
{
  const both = local.keys
    .filter((k) => k.startsWith('dgm1-rlp/'))
    .map((k) => k.slice('dgm1-rlp/'.length))
    .filter((k) => local.keys.includes(`dgm1-hessen/${k}`));
  const diffs: number[] = [];
  let onlyHesse = 0,
    onlyRlp = 0;
  for (const k of both) {
    const [h, r] = await Promise.all(
      ['dgm1-hessen', 'dgm1-rlp'].map(async (s) => readGeoTiff((await local.files(`${s}/${k}`))!)),
    );
    for (let i = 0; i < 1e6; i++) {
      const a = h!.values[i]!,
        b = r!.values[i]!;
      const va = a > -9999,
        vb = b > -9999;
      if (va && vb) diffs.push(Math.abs(a - b));
      else if (va) onlyHesse++;
      else if (vb) onlyRlp++;
    }
  }
  diffs.sort((a, b) => a - b);
  const q = (f: number) => +(diffs[Math.floor(f * (diffs.length - 1))] ?? NaN).toFixed(3);
  console.info(
    JSON.stringify({
      bothStates: {
        tiles: both.length,
        keys: both,
        cellsBoth: diffs.length,
        cellsOnlyHesse: onlyHesse,
        cellsOnlyRlp: onlyRlp,
        meanAbsM: +(diffs.reduce((s, d) => s + d, 0) / diffs.length).toFixed(3),
        medianAbsM: q(0.5),
        p99AbsM: q(0.99),
        maxAbsM: q(1),
      },
    }),
  );
}
