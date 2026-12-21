import { createGeoReference, lonLatToLocal } from '../src/geo/projection';
import { fetchTerrainFrom } from '../src/importers/terrain-sources';
import { utmToLonLat } from '../src/importers/terrain-utm';
import type { City } from '../src/schema';
import { fileTerrainCache, galleryFetch } from './terrain-cache';

// Hesse's DGM1 against AWS Terrain Tiles on a 2 km square around the Großer Feldberg summit.
// Prints the DGM1 clip's 1 m minimum, maximum and summit (from the cached chunks), then both
// sources' 10 m grids at a few points and their differences over the square. Network once;
// chunks and tiles are cached under dist-tiles/gallery/terrain-cache/.
//   node --experimental-strip-types --import ./bench/register.ts bench/terrain-dgm-hessen.ts

const summit = { lon: 8.4577, lat: 50.2325 };
const half = { lon: 1000 / (111320 * Math.cos((summit.lat * Math.PI) / 180)), lat: 1000 / 111200 };
const geo: NonNullable<City['geo']> = {
  ...createGeoReference(summit),
  bbox: [
    summit.lon - half.lon,
    summit.lat - half.lat,
    summit.lon + half.lon,
    summit.lat + half.lat,
  ],
  source: {
    kind: 'file',
    snapshotDate: null,
    attribution: 'bench',
    importerVersion: 'bench',
    inferredCount: 0,
  },
};
const cache = fileTerrainCache();
const started = performance.now();
const dgm = await fetchTerrainFrom('dgm1-hessen', geo, { cache, fetch: galleryFetch });
const dgmMs = performance.now() - started;
const aws = await fetchTerrainFrom('aws', geo, { cache, fetch: galleryFetch });

// The 1 m clip itself, from the cached chunks: the lead's 2 km clip E 460322-462322, N 5563622-5565622.
const clip = { e0: 460322, n0: 5563622, e1: 462322, n1: 5565622 };
let low = { h: Infinity, e: 0, n: 0 },
  high = { h: -Infinity, e: 0, n: 0 };
for (let ek = Math.floor(clip.e0 / 1000); ek * 1000 < clip.e1; ek++)
  for (let nk = Math.floor(clip.n0 / 1000); nk * 1000 < clip.n1; nk++) {
    const bytes = (await cache(`dgm1-hessen/1m/${ek}_${nk}`))!;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let r = 0; r < 1000; r++)
      for (let c = 0; c < 1000; c++) {
        const e = ek * 1000 + c + 0.5,
          n = nk * 1000 + r + 0.5;
        if (e < clip.e0 || e >= clip.e1 || n < clip.n0 || n >= clip.n1) continue;
        const h = view.getFloat32(56 + 4 * (r * 1000 + c), true);
        if (h < low.h) low = { h, e, n };
        if (h > high.h) high = { h, e, n };
      }
  }
const top = utmToLonLat(high, 32);
console.info(
  JSON.stringify({
    clip1m: {
      minM: +low.h.toFixed(2),
      maxM: +high.h.toFixed(2),
      summitUtm: [high.e, high.n],
      summitLonLat: [+top.lon.toFixed(6), +top.lat.toFixed(6)],
      summitFromAnchorM: Object.values(lonLatToLocal(geo, top)).map((v) => +v.toFixed(1)),
    },
  }),
);

const grid = (t: NonNullable<City['terrain']>) => {
  const bytes = Buffer.from(t.heights, 'base64');
  return (col: number, row: number) => t.baseM + bytes.readInt16LE((row * t.cols + col) * 2) / 10;
};
const [atDgm, atAws] = [grid(dgm), grid(aws)];
for (const t of [dgm, aws]) {
  const at = grid(t);
  let min = Infinity,
    max = -Infinity;
  for (let r = 0; r < t.rows; r++)
    for (let c = 0; c < t.cols; c++) {
      min = Math.min(min, at(c, r));
      max = Math.max(max, at(c, r));
    }
  console.info(
    JSON.stringify({
      source: t.source.split(' (')[0],
      cols: t.cols,
      rows: t.rows,
      cellM: t.cellM,
      baseM: t.baseM,
      minM: min,
      maxM: max,
    }),
  );
}
const cellOf = (x: number, y: number) => ({
  col: Math.round((x - dgm.originM.x) / dgm.cellM),
  row: Math.round((y - dgm.originM.y) / dgm.cellM),
});
const points: [string, number, number][] = [
  ['summit (anchor)', 0, 0],
  ['500 m north', 0, -500],
  ['500 m south', 0, 500],
  ['500 m east', 500, 0],
  ['500 m west', -500, 0],
  ['900 m north-east', 640, -640],
  ['900 m south-west', -640, 640],
];
for (const [name, x, y] of points) {
  const { col, row } = cellOf(x, y);
  const d = atDgm(col, row),
    a = atAws(col, row);
  console.info(
    JSON.stringify({ point: name, dgmM: d, awsM: a, awsMinusDgmM: +(a - d).toFixed(1) }),
  );
}
let sum = 0,
  sumSq = 0,
  count = 0,
  maxAbs = 0;
for (let r = 0; r < dgm.rows; r++)
  for (let c = 0; c < dgm.cols; c++) {
    const diff = atAws(c, r) - atDgm(c, r);
    sum += diff;
    sumSq += diff * diff;
    maxAbs = Math.max(maxAbs, Math.abs(diff));
    count++;
  }
console.info(
  JSON.stringify({
    awsMinusDgm: {
      meanM: +(sum / count).toFixed(2),
      rmsM: +Math.sqrt(sumSq / count).toFixed(2),
      maxAbsM: +maxAbs.toFixed(1),
    },
    dgmFetchMs: Math.round(dgmMs),
  }),
);
