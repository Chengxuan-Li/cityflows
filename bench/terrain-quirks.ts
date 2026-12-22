import { dgmTile } from '../src/importers/terrain-local';
import { geoTiffHeader } from '../src/importers/terrain-tiff';
import { localTerrainFiles } from './terrain-files';

// The downloaded DGM1 tiles as delivered (E:/cityflows-data/manifest.json notes), read as
// src/importers/terrain-local.ts reads them:
// 1. Every tile's placement against its name, and which carry GeoKeys (an embedded CRS) and a
//    NoData tag.
// 2. Hesse's tiles without GeoKeys beside one with them: the step across their shared edge
//    against the step between the next two cells in (the ground's own slope).
// 3. Rhineland-Palatinate's 1001 × 1001 tiles (cells on whole metres, NoData -1e10): the same
//    edge steps against each neighbour, and their lowest height (no -1e10 let through).
//   node --experimental-strip-types --import ./bench/register.ts bench/terrain-quirks.ts

const local = localTerrainFiles();
const tiles = local.keys.filter((k) => /^dgm1-[a-z]+\/\d+_\d+$/.test(k));

/** The first image's tag numbers. */
function tagsOf(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ifd = view.getUint32(4, true);
  return new Set(
    Array.from({ length: view.getUint16(ifd, true) }, (_, i) =>
      view.getUint16(ifd + 2 + i * 12, true),
    ),
  );
}

// 1. Placement and tags.
const kinds: Record<string, number> = {};
const keys = new Map<string, boolean>();
const misplaced: string[] = [];
const odd: string[] = [];
for (const key of tiles) {
  const bytes = (await local.files(key))!;
  const [e, n] = key
    .split('/')[1]!
    .split('_')
    .map((v) => Number(v) * 1000) as [number, number];
  const h = geoTiffHeader(bytes);
  const tags = tagsOf(bytes);
  const kind = `${key.split('/')[0]} ${h.width}x${h.height} ${tags.has(34735) ? 'crs' : 'no-crs'} ${tags.has(42113) ? `nodata ${h.noData}` : 'no-nodata'}`;
  kinds[kind] = (kinds[kind] ?? 0) + 1;
  keys.set(key, tags.has(34735));
  const standard = h.width === 1000 && h.x0 === e + 0.5 && h.y0 === n + 999.5;
  const whole = h.width === 1001 && h.x0 === e && h.y0 === n + 1000;
  if (!standard && !whole) misplaced.push(`${key} ${h.width} ${h.x0},${h.y0}`);
  if (whole) odd.push(key);
}
console.info(JSON.stringify({ tiles: tiles.length, kinds, misplaced, wholeMetres: odd }));

/** The steps across the edge between tile `a` and its neighbour `b` (east or north of it), and
 * between the two cells next to the edge inside `a`. */
async function edge(a: string, b: string) {
  const [ae, an] = a.split('/')[1]!.split('_').map(Number) as [number, number];
  const [be, bn] = b.split('/')[1]!.split('_').map(Number) as [number, number];
  const ta = dgmTile((await local.files(a))!, a, ae * 1000, an * 1000).values;
  const tb = dgmTile((await local.files(b))!, b, be * 1000, bn * 1000).values;
  const at = (t: Float32Array, c: number, r: number) => t[r * 1000 + c]!;
  const across: number[] = [],
    inside: number[] = [];
  let lowest = Infinity;
  for (const v of ta) if (!Number.isNaN(v)) lowest = Math.min(lowest, v);
  for (let s = 0; s < 1000; s++) {
    const [edgeA, inA, edgeB] =
      be > ae
        ? [at(ta, 999, s), at(ta, 998, s), at(tb, 0, s)]
        : [at(ta, s, 0), at(ta, s, 1), at(tb, s, 999)];
    if ([edgeA, inA, edgeB].some(Number.isNaN)) continue;
    across.push(Math.abs(edgeB - edgeA));
    inside.push(Math.abs(edgeA - inA));
  }
  const median = (v: number[]) => +[...v].sort((x, y) => x - y)[v.length >> 1]!.toFixed(3);
  return {
    pair: `${a}|${b}`,
    cells: across.length,
    acrossMedianM: median(across),
    insideMedianM: median(inside),
    acrossMaxM: +Math.max(...across).toFixed(2),
    lowestM: +lowest.toFixed(2),
  };
}
const neighbours = (key: string) => {
  const [state, rest] = key.split('/') as [string, string];
  const [e, n] = rest.split('_').map(Number) as [number, number];
  return [`${state}/${e + 1}_${n}`, `${state}/${e}_${n + 1}`];
};

// 2. Hesse without GeoKeys beside Hesse with them.
const mixed: Awaited<ReturnType<typeof edge>>[] = [];
for (const [key, crs] of keys) {
  if (mixed.length >= 12 || !key.startsWith('dgm1-hessen/') || crs) continue;
  for (const other of neighbours(key))
    if (keys.get(other) === true && mixed.length < 12) mixed.push(await edge(key, other));
}
console.info(JSON.stringify({ hesseWithoutCrsBesideWithCrs: mixed }));

// 3. The whole-metre tiles beside their neighbours (of either state).
const shifted: Awaited<ReturnType<typeof edge>>[] = [];
for (const key of odd)
  for (const other of [
    ...neighbours(key),
    ...neighbours(key).map((k) => k.replace('dgm1-rlp', 'dgm1-hessen')),
  ])
    if (keys.has(other)) shifted.push(await edge(key, other));
console.info(JSON.stringify({ rlpWholeMetres: shifted }));
