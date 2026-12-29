// Prototype (not for main): a survey of the world's zoom-14 tiles: how many there are of each kind,
// a sample of them, and from the sample what it takes to build the near detail of them all.
//   node bench/globe-survey.mjs count  <dir>        the bytes of every tile, by stratum and continent
//   node bench/globe-survey.mjs check  <dir>        how bytes relate to segments and buildings
//   node bench/globe-survey.mjs sample <dir>        draws the sample, and looks up the named places
//   node bench/globe-survey.mjs bake   <dir> [--from <file>] [--pause <file>]
//                                                   bakes it, by bench/globe-bake.mjs; stops while the
//                                                   file `pause` is there
//   node bench/globe-survey.mjs pace   <dir> --tiles 14/x/y,...
//                                                   how much longer a tile takes with others beside it
//   node bench/globe-survey.mjs report <dir>        what came of it, and the estimate for the world
// `dir` lies outside the repository. Every step keeps what it has read there and goes on from it.
//
// The counts come from Overture's own archives alone. A PMTiles directory gives the length of every
// tile, so the tiles themselves are not fetched: the directories are 44 MB (transportation) and
// 34 MB (buildings).
//
// The rule of the sample:
// 1. A tile's stratum follows from the bytes it has in the two archives (`strata` below).
// 2. The number drawn from a stratum follows from how many tiles it has and how far they are
//    expected to differ (`allocate`), but is never less than LEAST.
// 3. A stratum's tiles are put in order by continent, and within one along the archive's Hilbert
//    curve. The order is cut into as many equal runs as tiles are wanted, and one tile is drawn from
//    each run with a fixed seed. Every tile of a stratum has the same chance, and each continent
//    gets its share.
// 4. The named places are baked as well, but never enter an estimate for the world.
// Tiles without streets get no pack: the estimate is of the strata with streets, and is given once more
// with the tiles that have buildings only.
// A tile covers less ground towards the poles (by the squared cosine of the latitude). Packs are made
// by the tile, so the counts are right as they stand; "dense" means much in a tile, not in a km2.
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cpus, freemem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { PMTiles, bytesToHeader, tileIdToZxy, zxyToTileId } from 'pmtiles';

const RELEASE = process.env.GLOBE_RELEASE ?? '2026-12-16.0';
const SEED = 20261229;
const ZOOM = 14;
/** The first id of zoom 14, and the number of tiles it has. */
const FIRST = (4 ** ZOOM - 1) / 3;
const TILES = 4 ** ZOOM;
const AT_ONCE = 4;
const PIECE = 4 * 2 ** 20;
const themes = ['transportation', 'buildings'];

/** What a step of the survey, or the baker, wrote to a file: of another release it is not taken. */
export function ofRelease(found, what, release = RELEASE) {
  if (found.release !== release)
    throw new Error(`${what} is of release ${found.release ?? '(none named)'}, not ${release}`);
  return found;
}
/** What another form of a pack's four layers weighs, and the processor time it adds, by tile:
 * `{ release, from, tiles: { '14/x/y': { bytes, cpuSeconds } } }`. The survey does not measure it. */
export function otherForm(found, what, release = RELEASE) {
  const tiles = Object.entries(ofRelease(found, what, release).tiles ?? {});
  if (!tiles.length) throw new Error(`${what} names no tile`);
  for (const [tile, { bytes, cpuSeconds }] of tiles)
    if (!Number.isFinite(bytes) || !Number.isFinite(cpuSeconds))
      throw new Error(`${what}: ${tile} has no \`bytes\` or no \`cpuSeconds\``);
  return found;
}

// ---- Strata -----------------------------------------------------------------------------------

/** `from`: bytes of transportation in the archive, for tiles that have buildings too. The streets decide
 * what a near detail costs, and their bytes go with the number of segments (`check`): about 3 in the
 * middle of the sparse tiles, then 16, 60, 260 and 900. The bounds rise by four, so that a stratum's
 * tiles are alike, and the upper three hold about the same bytes altogether. */
export const strata = [
  { name: 'none' },
  { name: 'buildings only' },
  { name: 'roads only' },
  { name: 'sparse', from: 1 },
  { name: 'rural', from: 2_000 },
  { name: 'suburban', from: 8_000 },
  { name: 'dense', from: 32_000 },
  { name: 'very dense', from: 128_000 },
];
const firstBand = strata.findIndex((s) => s.from !== undefined);

/** The stratum (its place in `strata`) of a tile with so many bytes in the two archives. */
export function stratumOf(roads, buildings) {
  if (!roads) return buildings ? 1 : 0;
  if (!buildings) return 2;
  let at = firstBand;
  while (at + 1 < strata.length && roads >= strata[at + 1].from) at++;
  return at;
}

export const continents = [
  'Africa',
  'Antarctica',
  'Asia',
  'Europe',
  'North America',
  'Oceania',
  'South America',
];
/** The Red Sea and Suez, as latitude and longitude, from the south. */
const redSea = [
  [11, 51.5],
  [12, 44],
  [13, 43],
  [20, 38.5],
  [27, 34.5],
  [29.9, 32.55],
  [32, 32.4],
];
/** The continent by coarse boxes. It only spreads the sample, so a tile on the wrong side of a border
 * does no harm to an estimate. */
export function continentOf(lon, lat) {
  if (lat < -60) return 'Antarctica';
  if (lon < -25 || (lon < -11 && lat > 67)) {
    if (lon < -168.9 && lat > 50) return 'Asia';
    if (lon < -120 && lat < 30 && (lon < -150 || lat < 15)) return 'Oceania';
    const isthmus = lon < -77.3 ? 7.3 : 12.6;
    return lat < isthmus && lon > -95 ? 'South America' : 'North America';
  }
  if (lon > 160 && lat < 50) return 'Oceania';
  if (lon > 141 && lat < 0) return 'Oceania';
  if (lon > 112 && lat < -10.7) return 'Oceania';
  if (lon > 131 && lat < 21 && lat > 0) return 'Oceania';
  if (lat < 0 && lon < 65) return 'Africa';
  if (lat < 37.6 && lon < 52) {
    const north = lon < -1 ? 35.95 : lon < 11.4 ? 37.6 : 34;
    const after = redSea.findIndex(([at]) => at >= lat);
    let east = lat < 11 ? 52 : 32.4;
    if (after > 0) {
      const [[lat0, lon0], [lat1, lon1]] = [redSea[after - 1], redSea[after]];
      east = lon0 + ((lat - lat0) / (lat1 - lat0)) * (lon1 - lon0);
    }
    if (lat < north && lon < east) return 'Africa';
  }
  const asia =
    lon > 60 ||
    (lon > 50 && lat < 50) ||
    (lon > 38 && lat < 43.2) ||
    (lon > 29.05 && lat < 41.3) ||
    (lon > 26.3 && lat < 40.4);
  return asia ? 'Asia' : 'Europe';
}

export function centreOf(z, x, y) {
  const lon = ((x + 0.5) / 2 ** z) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z))) * 180) / Math.PI;
  return { lon, lat };
}
export function tileAt(lon, lat, z = ZOOM) {
  const y = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
  return { z, x: Math.floor(((lon + 180) / 360) * 2 ** z), y: Math.floor(y * 2 ** z) };
}

// ---- Drawing ----------------------------------------------------------------------------------

/** Numbers from 0 to 1 that follow from the seed alone (mulberry32). */
export function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** `n` different ranks below `size`, one from each of `n` equal runs, in order. */
export function drawRanks(size, n, random) {
  const wanted = Math.min(size, n);
  return Array.from({ length: wanted }, (_, i) => {
    const from = Math.floor((i * size) / wanted);
    const to = Math.floor(((i + 1) * size) / wanted);
    return from + Math.floor(random() * (to - from));
  });
}

/** Shares `total` draws among strata by size times expected spread (Neyman), each at least `least`
 * and none more than it has. */
export function allocate(total, groups, least) {
  const given = groups.map(() => 0);
  let open = groups.map((_, i) => i);
  let left = total;
  // Those whose share falls below the least get the least; the rest is shared again.
  for (;;) {
    const weight = open.reduce((sum, i) => sum + groups[i].size * groups[i].spread, 0);
    const share = (i) => (weight ? (left * groups[i].size * groups[i].spread) / weight : 0);
    const fixed = open.filter((i) => share(i) <= least || share(i) >= groups[i].size);
    if (!fixed.length) {
      const exact = open.map((i) => ({ i, share: share(i) }));
      for (const { i, share: s } of exact) given[i] = Math.floor(s);
      let rest = left - open.reduce((sum, i) => sum + given[i], 0);
      exact.sort((a, b) => (b.share % 1) - (a.share % 1) || a.i - b.i);
      for (const { i } of exact) if (rest-- > 0) given[i]++;
      return given;
    }
    for (const i of fixed) {
      given[i] = Math.min(groups[i].size, Math.max(least, Math.floor(share(i))));
      left -= given[i];
    }
    open = open.filter((i) => !fixed.includes(i));
    if (!open.length) return given;
  }
}

// ---- Estimating -------------------------------------------------------------------------------

/** Student's t for a two-sided 95 %, by the degrees of freedom (Cornish-Fisher; within 1 % from 3). */
export function t95(df) {
  if (!Number.isFinite(df)) return 1.96;
  if (df < 1) return Infinity;
  if (df < 3) return [12.706, 4.303][Math.floor(df) - 1];
  const z = 1.959964;
  const g1 = (z ** 3 + z) / 4;
  const g2 = (5 * z ** 5 + 16 * z ** 3 + 3 * z) / 96;
  const g3 = (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / 384;
  return z + g1 / df + g2 / df ** 2 + g3 / df ** 3;
}

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

/** A stratum's total: its tiles times the sample's mean, moved along a line through the sample to the
 * stratum's true mean of bytes, where those are known. */
function totalOf({ size, sum, values, known }) {
  const level = mean(values);
  if (!known || sum === undefined || values.length < 3) return size * level;
  const middle = mean(known);
  const squares = known.reduce((a, x) => a + (x - middle) ** 2, 0);
  if (!squares) return size * level;
  const slope = known.reduce((a, x, i) => a + (x - middle) * (values[i] - level), 0) / squares;
  return size * (level + slope * (sum / size - middle));
}

/** That with its variance and the degrees of freedom: from the totals that come with each tile left out
 * in turn (the jackknife). For a plain mean it is the usual variance; for a line it also sees that
 * tiles with more bytes lie farther from it. */
function partOf({ known: bytes, ...rest }) {
  const { size, values } = rest;
  const n = values.length;
  // Too few for a line.
  const known = n < 5 ? undefined : bytes;
  const group = { ...rest, known };
  if (!n) return { total: 0, variance: size ? Infinity : 0, df: 0 };
  const total = totalOf(group);
  if (n === size) return { total, variance: 0, df: 0 };
  if (n === 1) return { total, variance: Infinity, df: 0 };
  const without = values.map((_, i) => {
    const others = (list) => list.filter((_v, j) => j !== i);
    return totalOf({ ...group, values: others(values), known: known && others(known) });
  });
  const middle = mean(without);
  const spread = without.reduce((a, t) => a + (t - middle) ** 2, 0);
  const df = known ? Math.max(1, n - 2) : n - 1;
  return { total, variance: ((1 - n / size) * (n - 1) * spread) / n, df };
}

/** The sum over all tiles of what was measured on a stratified sample, with its 95 % interval.
 * A group is `{ size, sum?, values, known? }`: the tiles in the stratum, and what was measured. Where
 * `known` gives the archive bytes of the same tiles and `sum` those of the whole stratum, a line is
 * laid through the sample (so much a tile and so much a byte) and read at the stratum's true mean.
 * The spread is that of a plain random draw, which is a little too wide for one tile from each run. */
export function estimate(groups) {
  const parts = groups.map(partOf);
  const total = parts.reduce((a, p) => a + p.total, 0);
  const variance = parts.reduce((a, p) => a + p.variance, 0);
  // Satterthwaite's degrees of freedom.
  const under = parts.reduce((a, p) => a + (p.df ? p.variance ** 2 / p.df : 0), 0);
  const df = under ? variance ** 2 / under : Infinity;
  const half =
    variance === 0 ? 0 : Number.isFinite(variance) ? t95(df) * Math.sqrt(variance) : Infinity;
  return { total, half, low: total - half, high: total + half, df, parts };
}

/** The 95 % interval without the belief that errors are even on both sides: the sample is drawn again
 * from itself many times, each time one tile fewer a stratum (Rao and Wu), and estimated anew. */
export function resampled(groups, random, turns = 2000) {
  const totals = Array.from({ length: turns }, () => {
    const again = groups.map(({ size, sum, values, known }) => {
      const n = values.length;
      if (!n) return 0;
      if (n < 2 || n === size) return totalOf({ size, sum, values, known });
      const picks = Array.from({ length: n - 1 }, () => Math.floor(random() * n));
      return totalOf({
        size,
        sum,
        values: picks.map((i) => values[i]),
        known: known && picks.map((i) => known[i]),
      });
    });
    return again.reduce((a, b) => a + b, 0);
  }).sort((a, b) => a - b);
  return { low: totals[Math.floor(0.025 * turns)], high: totals[Math.ceil(0.975 * turns) - 1] };
}

/** The layers of a street pack, and all that a near detail has. */
export const packLayers = ['streets', 'ground', 'rail', 'bridges'];
const allLayers = [
  ...packLayers,
  ...['buildings', 'water', 'trees', 'greenery', 'airport', 'decor'],
];
/** What one manifest of the baker says, in seconds and bytes, and its faults. What a fault makes
 * unknown has no number. `seconds` are those on the clock, without the waiting for facts; `cpuSeconds`
 * are the processor's, of all threads of the tile's process, with its start. `lasting`: so many of the faults
 * are what the facts themselves cost it, for the baker calls the tile made. */
export function measuresOf({ state, made, error, memory, cpuMs, options }) {
  if (!made) return { faults: [`threw: ${error}`] };
  const absent = (options?.layers ?? allLayers).filter((name) => !made.layers[name]);
  const faults = [...made.errors, ...absent.map((name) => `no layer: ${name}`)];
  if (!made.ok && !faults.length) faults.push('no near detail');
  const bytes = Object.fromEntries(
    Object.entries(made.layers).map(([name, layer]) => [name, layer.packedBytes]),
  );
  const sum = (names) =>
    names.some((name) => bytes[name] === undefined)
      ? undefined
      : names.reduce((all, name) => all + bytes[name], 0);
  const { fetch, decode, assemble, stages, pack, whole } = made.ms;
  const groups = { decode: decode / 1000, assemble: assemble / 1000, pack: pack / 1000 };
  for (const [name, ms] of Object.entries(stages)) {
    const group = name.split(':')[0];
    groups[group] = (groups[group] ?? 0) + ms / 1000;
  }
  const own = sum(packLayers);
  return {
    faults,
    ...(state === 'made' && faults.length && { lasting: faults.length }),
    bytes,
    pack: own,
    rest: sum(allLayers.filter((name) => !packLayers.includes(name))),
    seconds: (whole - fetch) / 1000,
    ...(cpuMs !== undefined && { cpuSeconds: cpuMs / 1000 }),
    groups,
    stages: Object.fromEntries(Object.entries(stages).map(([name, ms]) => [name, ms / 1000])),
    ...(memory && { memory }),
    ...(made.warnings?.length && { warnings: tally(made.warnings) }),
  };
}

/** Whether a tile has a fault but those, told by the baker or found since. */
export const isFaulty = ({ faults, lasting = 0 }) => faults.length > lasting;

/** What a tile takes with none beside it, of the measures of its bakes: as it was baked alone, or else as
 * beside others, over how much longer a tile of its sort takes there (`clock`), and how much more of the
 * processor (`cpu`). Nothing where neither is known. */
export function aloneOf(beside, alone, factor) {
  if (alone?.seconds !== undefined) {
    const { seconds, cpuSeconds, stages, groups } = alone;
    return { seconds, cpuSeconds, stages, groups };
  }
  if (beside.seconds === undefined || !factor) return undefined;
  const over = (times) =>
    Object.fromEntries(Object.entries(times).map(([name, s]) => [name, s / factor.clock]));
  return {
    seconds: beside.seconds / factor.clock,
    cpuSeconds: beside.cpuSeconds / factor.cpu,
    stages: over(beside.stages),
    groups: over(beside.groups),
  };
}

/** The measures of a tile with those of a bake of its pack alone. What that lacked for good the tile lacks
 * too, and says so itself. */
export function withPack(measures, pack) {
  measures.packAlone = aloneOf(pack, pack);
  measures.packMemory = pack.memory;
  if (isFaulty(pack)) measures.faults.push(...pack.faults.map((fault) => `pack only: ${fault}`));
  return measures;
}

/** Every stage of every tile, the slowest first, with the share it has of its tile's time. */
export const stagesBySeconds = (items) =>
  items
    .flatMap(({ tile, stratum, name, measures: { alone } }) =>
      Object.entries(alone?.stages ?? {}).map(([stage, seconds]) => {
        return { tile, stratum, name, stage, seconds, share: seconds / alone.seconds };
      }),
    )
    .sort((a, b) => b.seconds - a.seconds);

/** Which strata get packs if only the tiles from a stratum upwards do: the busiest alone, then one more
 * each time, and last all that have streets; with those that then get none. */
export const fromUpwards = (rows) => {
  const own = rows.filter((row) => row.roadBytes);
  return own
    .map((row, i) => ({ from: row.name, packed: own.slice(i), left: own.slice(0, i) }))
    .reverse();
};

/** What `pick` finds in the tiles drawn, weighed up to all tiles of the strata `rows`. A tile where it
 * finds nothing is left out, which takes it for one like the others of its stratum. The interval is
 * the wider of the two ways on each side. */
export function worldOf(rows, drawn, pick) {
  const own = rows.map((row) => drawn.filter((item) => item.stratum === row.name));
  const groups = rows.map((row, i) => {
    const found = own[i].filter((item) => pick(item.measures) !== undefined);
    const values = found.map((item) => pick(item.measures));
    const known = found.map((item) => item.roadBytes);
    return { size: row.tiles, values, ...(row.roadBytes && { sum: row.roadBytes, known }) };
  });
  const byLine = estimate(groups);
  const again = resampled(groups, seeded(SEED));
  const byTile = estimate(groups.map(({ size, values }) => ({ size, values })));
  const used = groups.reduce((n, group) => n + group.values.length, 0);
  return {
    total: byLine.total,
    low: Math.max(0, Math.min(byLine.low, again.low)),
    high: Math.max(byLine.high, again.high),
    strata: rows.map((row, i) => ({ name: row.name, total: byLine.parts[i].total })),
    byTile: { total: byTile.total, low: Math.max(0, byTile.low), high: byTile.high },
    used,
    lacking: own.reduce((n, items) => n + items.length, 0) - used,
  };
}

// ---- Directories ------------------------------------------------------------------------------

/** A PMTiles directory (version 3) as columns. A run of 0 stands for a directory further down. */
export function readDirectory(bytes) {
  let at = 0;
  const next = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = bytes[at++];
      if (byte === undefined) throw new Error('a directory ends too early');
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) return value;
      scale *= 128;
    }
  };
  const n = next();
  const [ids, runs, lengths, offsets] = [0, 1, 2, 3].map(() => new Float64Array(n));
  for (let i = 0, id = 0; i < n; i++) ids[i] = id += next();
  for (let i = 0; i < n; i++) runs[i] = next();
  for (let i = 0; i < n; i++) lengths[i] = next();
  for (let i = 0; i < n; i++) {
    const value = next();
    offsets[i] = value === 0 && i > 0 ? offsets[i - 1] + lengths[i - 1] : value - 1;
  }
  if (at !== bytes.length) throw new Error('a directory has bytes left over');
  return { ids, runs, lengths, offsets };
}

/** The part of a run that lies in zoom 14: the first tile of it, counted from the zoom's first, and how
 * many there are. A run is so many tiles one after another with the same bytes; it may start in zoom 13. */
export const inZoom = (id, run) => {
  const from = Math.max(id, FIRST);
  return { from: from - FIRST, tiles: Math.max(0, Math.min(id + run, FIRST + TILES) - from) };
};

const urlOf = (theme) => `https://tiles.overturemaps.org/${RELEASE}/${theme}.pmtiles`;

async function range(url, from, length) {
  for (let turn = 1; ; turn++) {
    try {
      const got = await fetch(url, { headers: { range: `bytes=${from}-${from + length - 1}` } });
      if (got.status !== 206) throw new Error(`answer ${got.status}`);
      const bytes = new Uint8Array(await got.arrayBuffer());
      if (bytes.length !== length) throw new Error(`${bytes.length} bytes for ${length}`);
      return bytes;
    } catch (error) {
      if (turn === 5) throw error;
      await new Promise((done) => setTimeout(done, 1000 * 2 ** turn));
    }
  }
}

/** A file is written beside its place and then moved, so that one that is there is whole. */
function keep(path, data) {
  writeFileSync(`${path}.part`, data);
  renameSync(`${path}.part`, path);
}
const keepJson = (path, value) => keep(path, `${JSON.stringify(value, null, 1)}\n`);
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

async function each(items, atOnce, work) {
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      await work(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, lane));
}

async function kept(path, length, get) {
  if (existsSync(path)) {
    const bytes = readFileSync(path);
    if (bytes.length === length) return bytes;
  }
  const bytes = await get();
  keep(path, bytes);
  return bytes;
}

/** Every zoom-14 tile an archive has: its place on the Hilbert curve of the zoom, and its bytes. */
async function readTheme(dir, theme) {
  const url = urlOf(theme);
  const head = await kept(join(dir, `${theme}.head`), 16384, () => range(url, 0, 16384));
  const header = bytesToHeader(new Uint8Array(head).buffer);
  const { leafDirectoryOffset: leaves, leafDirectoryLength: length } = header;
  const pieces = Array.from({ length: Math.ceil(length / PIECE) }, (_, i) => i * PIECE);
  const leaf = new Uint8Array(length);
  await each(pieces, AT_ONCE, async (from, i) => {
    const size = Math.min(PIECE, length - from);
    const path = join(dir, `${theme}.leaves.${i}`);
    leaf.set(await kept(path, size, () => range(url, leaves + from, size)), from);
  });

  const root = readDirectory(
    gunzipSync(
      head.subarray(
        header.rootDirectoryOffset,
        header.rootDirectoryOffset + header.rootDirectoryLength,
      ),
    ),
  );
  const ids = new Uint32Array(header.numAddressedTiles);
  const bytes = new Uint32Array(header.numAddressedTiles);
  const seen = { entries: 0, addressed: 0, contents: 0, contentBytes: 0, leaves: 0, shared: 0 };
  let n = 0;
  let end = 0;
  const take = (directory, depth) => {
    for (let i = 0; i < directory.ids.length; i++) {
      const id = directory.ids[i];
      const run = directory.runs[i];
      const size = directory.lengths[i];
      const offset = directory.offsets[i];
      if (run === 0) {
        if (depth) throw new Error('directories three deep');
        seen.leaves++;
        take(readDirectory(gunzipSync(leaf.subarray(offset, offset + size))), depth + 1);
        continue;
      }
      seen.entries++;
      seen.addressed += run;
      // The archives are clustered: what is new starts where the last new one ended.
      if (offset >= end) {
        seen.contents++;
        seen.contentBytes += size;
        end = offset + size;
      } else seen.shared++;
      const { from, tiles } = inZoom(id, run);
      for (let k = 0; k < tiles; k++) {
        ids[n] = from + k;
        bytes[n++] = size;
      }
    }
  };
  take(root, 0);
  const wrong = [
    ['entries', header.numTileEntries],
    ['addressed', header.numAddressedTiles],
    ['contents', header.numTileContents],
    ['contentBytes', header.tileDataLength],
  ].filter(([name, stated]) => stated && seen[name] !== stated);
  if (wrong.length)
    throw new Error(
      `${theme}: ${wrong.map(([k, v]) => `${k} ${seen[k]}, stated ${v}`).join('; ')}`,
    );
  return { ids: ids.slice(0, n), bytes: bytes.slice(0, n), seen, directoryBytes: length };
}

/** The two archives' tiles, read once and then from the folder. */
async function readCounts(dir) {
  const out = {};
  for (const theme of themes) {
    const paths = ['ids', 'bytes'].map((column) => join(dir, `${theme}.z14.${column}`));
    const facts = join(dir, `${theme}.json`);
    if (!existsSync(facts)) {
      const { ids, bytes, ...rest } = await readTheme(dir, theme);
      keep(paths[0], ids);
      keep(paths[1], bytes);
      keepJson(facts, { release: RELEASE, tiles: ids.length, ...rest });
    }
    const stated = readJson(facts);
    ofRelease(stated, facts);
    const [ids, bytes] = paths.map(
      (path) => new Uint32Array(new Uint8Array(readFileSync(path)).buffer),
    );
    out[theme] = { ...stated, ids, bytes };
  }
  return out;
}

/** Calls `visit(id, roads, buildings)` for every tile that either archive has, in order. */
export function eachTile(roads, buildings, visit) {
  let r = 0;
  let b = 0;
  while (r < roads.ids.length || b < buildings.ids.length) {
    const idR = r < roads.ids.length ? roads.ids[r] : Infinity;
    const idB = b < buildings.ids.length ? buildings.ids[b] : Infinity;
    const id = Math.min(idR, idB);
    visit(id, idR === id ? roads.bytes[r++] : 0, idB === id ? buildings.bytes[b++] : 0);
  }
}

const tileOf = (id) => {
  const [z, x, y] = tileIdToZxy(id + FIRST);
  return { z, x, y };
};
const keyOf = ({ z, x, y }) => `${z}/${x}/${y}`;
const continentIndex = (id) => {
  const { z, x, y } = tileOf(id);
  const { lon, lat } = centreOf(z, x, y);
  return continents.indexOf(continentOf(lon, lat));
};

// ---- count ------------------------------------------------------------------------------------

async function count(dir) {
  const { transportation, buildings } = await readCounts(dir);
  const rows = strata.map(({ name }) => ({
    name,
    tiles: 0,
    roadBytes: 0,
    roadSquares: 0,
    buildingBytes: 0,
    continents: continents.map(() => 0),
  }));
  // Tiles by the powers of two of their bytes in each archive; 0 for none.
  const grid = Array.from({ length: 26 }, () => new Array(26).fill(0));
  const gridBytes = new Array(26).fill(0);
  const power = (bytes) => (bytes ? 1 + Math.floor(Math.log2(bytes)) : 0);
  let either = 0;
  eachTile(transportation, buildings, (id, r, b) => {
    either++;
    const row = rows[stratumOf(r, b)];
    row.tiles++;
    row.roadBytes += r;
    row.roadSquares += r * r;
    row.buildingBytes += b;
    row.continents[continentIndex(id)]++;
    grid[power(r)][power(b)]++;
    gridBytes[power(r)] += r;
  });
  rows[0].tiles = TILES - either;
  const facts = ({ release, tiles, seen, directoryBytes }) => ({
    release,
    tiles,
    seen,
    directoryBytes,
  });
  keepJson(join(dir, 'counts.json'), {
    release: RELEASE,
    zoom: ZOOM,
    tiles: TILES,
    archives: { transportation: facts(transportation), buildings: facts(buildings) },
    bounds: strata,
    continents,
    strata: rows,
    grid,
    gridBytes,
  });
  console.table(
    rows.map((row) => ({
      stratum: row.name,
      tiles: row.tiles,
      'road GB': +(row.roadBytes / 1e9).toFixed(2),
      'mean road kB': +(row.roadBytes / row.tiles / 1e3).toFixed(1),
      'building GB': +(row.buildingBytes / 1e9).toFixed(2),
      ...Object.fromEntries(continents.map((c, i) => [c, row.continents[i]])),
    })),
  );
  console.table(
    grid.map((row, i) => ({
      from: i && 2 ** (i - 1),
      tiles: row.reduce((a, b) => a + b, 0),
      GB: gridBytes[i] / 1e9,
      'no buildings': row[0],
    })),
  );
}

// ---- Tiles by their rank ----------------------------------------------------------------------

/** The tiles at given ranks of the strata, `ranks[stratum]` rising, in the order of rule 3. */
function tilesAt(dir, { transportation, buildings }, ranks) {
  const { strata: rows } = readJson(join(dir, 'counts.json'));
  // A rank in the order by continent is a rank within one continent.
  const wanted = rows.map((row, s) => {
    let before = 0;
    return row.continents.map((size) => {
      const own = new Set(
        ranks[s].filter((k) => k >= before && k < before + size).map((k) => k - before),
      );
      before += size;
      return own;
    });
  });
  const at = rows.map((row) => row.continents.map(() => 0));
  const out = [];
  eachTile(transportation, buildings, (id, roadBytes, buildingBytes) => {
    const s = stratumOf(roadBytes, buildingBytes);
    const c = continentIndex(id);
    if (!wanted[s][c].has(at[s][c]++)) return;
    const stratum = strata[s].name;
    out.push({
      tile: keyOf(tileOf(id)),
      stratum,
      continent: continents[c],
      roadBytes,
      buildingBytes,
    });
  });
  return out;
}

const find = (ids, id) => {
  let [low, high] = [0, ids.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ids[middle] < id) low = middle + 1;
    else high = middle;
  }
  return ids[low] === id ? low : -1;
};
const bytesOf = (theme, id) => {
  const at = find(theme.ids, id);
  return at < 0 ? 0 : theme.bytes[at];
};

// ---- Reading single tiles ---------------------------------------------------------------------

/** An archive whose directories come from the folder where `count` has kept them. */
function archiveOf(dir, theme) {
  const url = urlOf(theme);
  const headPath = join(dir, `${theme}.head`);
  const file = {
    getKey: () => url,
    getBytes: async (offset, length) => {
      if (existsSync(headPath)) {
        const head = readFileSync(headPath);
        if (offset + length <= head.length)
          return { data: new Uint8Array(head.subarray(offset, offset + length)).buffer };
        const { leafDirectoryOffset: from, leafDirectoryLength: size } = bytesToHeader(
          new Uint8Array(head).buffer,
        );
        const at = offset - from;
        const [first, last] = [Math.floor(at / PIECE), Math.floor((at + length - 1) / PIECE)];
        const paths = [];
        for (let i = first; i <= last; i++) paths.push(join(dir, `${theme}.leaves.${i}`));
        if (at >= 0 && at + length <= size && paths.every((path) => existsSync(path))) {
          const bytes = Buffer.concat(paths.map((path) => readFileSync(path)));
          const start = at - first * PIECE;
          return { data: new Uint8Array(bytes.subarray(start, start + length)).buffer };
        }
      }
      return { data: (await range(url, offset, length)).buffer };
    },
  };
  return new PMTiles(file);
}

async function layersOf(archive, { z, x, y }) {
  const got = await archive.getZxy(z, x, y);
  if (!got?.data) return { bytes: 0, layers: {} };
  const { layers } = new VectorTile(new PbfReader(new Uint8Array(got.data)));
  return { bytes: got.data.byteLength, layers };
}
const featuresOf = (layer) =>
  Array.from({ length: layer?.length ?? 0 }, (_, i) => layer.feature(i));
const tally = (keys) => {
  const out = {};
  for (const key of keys) out[key] = (out[key] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
};

/** Whether a point lies within rings, by the even-odd rule. */
export function within(rings, px, py) {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = [ring[i], ring[j]];
      if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x)
        inside = !inside;
    }
  return inside;
}

/** The share of a zoom-14 tile that is land, from its base tile (zoom 13), at 64 points. */
async function landOf(base, { x, y }) {
  const { layers } = await layersOf(base, { z: ZOOM - 1, x: x >> 1, y: y >> 1 });
  const land = featuresOf(layers.land)
    .filter((f) => f.type === 3 && f.properties.subtype === 'land' && f.properties.class === 'land')
    .map((f) => f.loadGeometry());
  const half = (layers.land?.extent ?? 4096) / 2;
  let on = 0;
  for (let i = 0; i < 64; i++) {
    const px = ((x & 1) + ((i % 8) + 0.5) / 8) * half;
    const py = ((y & 1) + (Math.floor(i / 8) + 0.5) / 8) * half;
    if (land.some((rings) => within(rings, px, py))) on++;
  }
  return on / 64;
}

// ---- check ------------------------------------------------------------------------------------

const CHECKED = 40;
const NONE_CHECKED = 400;

const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
    : undefined;
};
function correlation(a, b) {
  const [ma, mb] = [mean(a), mean(b)];
  const sum = (f) => a.reduce((s, _, i) => s + f(a[i] - ma, b[i] - mb), 0);
  return sum((x, y) => x * y) / Math.sqrt(sum((x) => x * x) * sum((_, y) => y * y));
}

/** Random tiles that neither archive has, and how much land each has. */
async function emptyTiles(dir, counts) {
  const path = join(dir, 'none.json');
  if (existsSync(path)) return readJson(path);
  const random = seeded(SEED);
  const ids = [];
  while (ids.length < NONE_CHECKED) {
    const id = Math.floor(random() * TILES);
    if (themes.every((theme) => find(counts[theme].ids, id) < 0) && !ids.includes(id)) ids.push(id);
  }
  const base = archiveOf(dir, 'base');
  const out = [];
  await each(ids, AT_ONCE, async (id, i) => {
    const tile = tileOf(id);
    out[i] = {
      tile: keyOf(tile),
      continent: continents[continentIndex(id)],
      land: await landOf(base, tile),
    };
  });
  keepJson(path, out);
  return out;
}

async function check(dir) {
  const counts = await readCounts(dir);
  const { strata: rows } = readJson(join(dir, 'counts.json'));
  const ranks = rows.map((row, s) =>
    s ? drawRanks(row.tiles, CHECKED, seeded(SEED + 100 + s)) : [],
  );
  const picked = tilesAt(dir, counts, ranks);
  const archives = themes.map((theme) => archiveOf(dir, theme));
  await each(picked, AT_ONCE, async (item) => {
    const [z, x, y] = item.tile.split('/').map(Number);
    const [streets, houses] = await Promise.all(archives.map((a) => layersOf(a, { z, x, y })));
    const segments = featuresOf(streets.layers.segment).map((f) => f.properties);
    item.segments = tally(segments.map((p) => p.subtype));
    item.classes = tally(segments.map((p) => p.class));
    item.buildings = houses.layers.building?.length ?? 0;
    item.parts = houses.layers.building_part?.length ?? 0;
    item.unpacked = [streets.bytes, houses.bytes];
  });
  keepJson(join(dir, 'check.json'), picked);
  const all = (item) => Object.values(item.segments).reduce((a, b) => a + b, 0);
  console.table(
    strata.slice(1).map(({ name }) => {
      const own = picked.filter((item) => item.stratum === name);
      const spread = (f) => [0.1, 0.5, 0.9].map((q) => quantile(own.map(f), q)).join(' / ');
      return {
        stratum: name,
        'segments 10/50/90 %': spread(all),
        'buildings 10/50/90 %': spread((item) => item.buildings),
        'road B a segment': spread((item) =>
          all(item) ? Math.round(item.roadBytes / all(item)) : 0,
        ),
        'building B each': spread((item) =>
          item.buildings ? Math.round(item.buildingBytes / item.buildings) : 0,
        ),
        'only water routes': own.filter((item) => item.segments.water === all(item) && all(item))
          .length,
      };
    }),
  );
  const log = (items, f) => items.map((item) => Math.log(f(item)));
  const streets = picked.filter((item) => item.roadBytes && all(item));
  const houses = picked.filter((item) => item.buildingBytes && item.buildings);
  console.log(
    'correlation of the logarithms: road bytes and segments',
    correlation(
      log(streets, (i) => i.roadBytes),
      log(streets, all),
    ).toFixed(3),
    '; building bytes and buildings',
    correlation(
      log(houses, (i) => i.buildingBytes),
      log(houses, (i) => i.buildings),
    ).toFixed(3),
  );
  const empty = await emptyTiles(dir, counts);
  const land = empty.filter((item) => item.land > 0).length / empty.length;
  const half = 1.96 * Math.sqrt((land * (1 - land)) / empty.length);
  console.log(
    `of ${empty.length} tiles with neither: ${(100 * land).toFixed(1)} % have land, +- ${(100 * half).toFixed(1)}; by continent`,
    tally(empty.filter((item) => item.land > 0).map((item) => item.continent)),
  );
}

// ---- sample -----------------------------------------------------------------------------------

/** Tiles drawn at random from the strata that hold something, and the least from each. */
const DRAWN = 192;
const LEAST = 20;
/** Drawn from the tiles that hold land and nothing else, without Antarctica. */
const DRAWN_EMPTY = 8;
/** What is expected of a stratum's spread, in bytes of transportation: that of its own bytes, a third
 * of its mean for streets that cost more or less than their bytes say, and for the ground, which
 * every tile has, what 5 kB of streets would come to. */
export const spreadOf = ({ tiles, roadBytes, roadSquares }) => {
  const mean = roadBytes / tiles;
  return Math.sqrt(Math.max(0, roadSquares / tiles - mean ** 2) + (mean / 3) ** 2 + 5_000 ** 2);
};

/** Places by kind, one on each continent. They show faults and never enter an estimate. */
const named = {
  'city centre': [
    ['Paris, Chatelet', 2.347, 48.859],
    ['Lagos Island', 3.3958, 6.4541],
    ['Tokyo, Shinjuku', 139.7005, 35.6905],
    ['Mumbai, Fort', 72.8347, 18.934],
    ['New York, Midtown', -73.9855, 40.758],
    ['Sao Paulo, Se', -46.634, -23.55],
    ['Sydney, centre', 151.207, -33.869],
  ],
  suburb: [
    ['Reading, Earley', -0.93, 51.435],
    ['Soweto', 27.87, -26.25],
    ['Tama', 139.446, 35.624],
    ['Levittown', -73.514, 40.725],
    ['Quilmes', -58.27, -34.73],
    ['Glen Waverley', 145.164, -37.878],
  ],
  village: [
    ['Burkheim', 7.5967, 48.1009],
    ['Ganvie', 2.417, 6.467],
    ['Shirakawa', 136.906, 36.257],
    ['Woodstock, Vermont', -72.519, 43.624],
    ['Chinchero', -72.048, -13.392],
    ['Akaroa', 172.968, -43.804],
  ],
  farmland: [
    ['Beauce', 1.75, 48.2],
    ['Gezira', 33.1, 14.45],
    ['Punjab, near Ludhiana', 75.6, 30.75],
    ['Iowa', -93.6, 42.4],
    ['Mato Grosso, near Sorriso', -55.8, -12.65],
    ['Wheatbelt', 117.8, -31.6],
  ],
  forest: [
    ['Black Forest, Hornisgrinde', 8.2, 48.6],
    ['Congo, near Kisangani', 25.3, 0.6],
    ['Borneo, near Putussibau', 112.95, 0.85],
    ['Olympic Peninsula', -123.6, 47.5],
    ['Amazon, north of Manaus', -60.05, -2.65],
    ['Tasmania, Styx valley', 146.65, -42.8],
  ],
  desert: [
    ['Tabernas', -2.4, 37.03],
    ['Ghardaia', 3.6736, 32.4909],
    ['Liwa', 53.77, 23.13],
    ['Mojave, Baker', -116.07, 35.27],
    ['San Pedro de Atacama', -68.2, -22.91],
    ['Coober Pedy', 134.755, -29.013],
  ],
  coast: [
    ['Saint-Malo', -2.0257, 48.6493],
    ['Stone Town', 39.1921, -6.1622],
    ['Goa, Calangute', 73.755, 15.544],
    ['Provincetown', -70.186, 42.052],
    ['Punta del Este', -54.95, -34.96],
    ['Surfers Paradise', 153.43, -28.002],
  ],
  airport: [
    ['Zurich airport', 8.5555, 47.4582],
    ['Johannesburg airport', 28.242, -26.136],
    ['Hong Kong airport', 113.9185, 22.308],
    ['Atlanta airport', -84.428, 33.637],
    ['Bogota airport', -74.145, 4.701],
    ['Auckland airport', 174.79, -37.008],
  ],
  port: [
    ['Rotterdam, Maasvlakte', 4.04, 51.95],
    ['Durban harbour', 31.02, -29.88],
    ['Singapore, Jurong', 103.722, 1.307],
    ['Long Beach', -118.22, 33.75],
    ['Santos', -46.3, -23.95],
    ['Port Botany', 151.215, -33.97],
  ],
  'rail yard': [
    ['Maschen', 10.055, 53.405],
    ['Cape Town, Bellville', 18.622, -33.916],
    ['Howrah', 88.342, 22.583],
    ['North Platte, Bailey Yard', -100.844, 41.154],
    ['Buenos Aires, Retiro', -58.376, -34.588],
    ['Sydney, Enfield', 151.07, -33.89],
  ],
  'motorway junction': [
    ['Frankfurter Kreuz', 8.594, 50.052],
    ['Johannesburg, Gillooly', 28.133, -26.17],
    ['Osaka, Suita', 135.538, 34.805],
    ['Los Angeles, Pregerson', -118.28, 33.929],
    ['Sao Paulo, Cebolao', -46.75, -23.53],
    ['Sydney, Light Horse', 150.854, -33.798],
  ],
  'hill town': [
    ['San Gimignano', 11.043, 43.468],
    ['Chefchaouen', -5.268, 35.169],
    ['Shimla', 77.173, 31.104],
    ['Guanajuato', -101.255, 21.016],
    ['Cusco', -71.9785, -13.5167],
    ['Katoomba', 150.312, -33.715],
  ],
  'ice and sea': [
    ['McMurdo Station', 166.67, -77.846],
    ['Atlantic, open sea', -30, 40],
  ],
};

async function sample(dir) {
  const path = join(dir, 'sample.json');
  if (existsSync(path)) throw new Error(`${path} is there; a new draw needs a new folder`);
  const counts = await readCounts(dir);
  const { strata: rows } = ofRelease(readJson(join(dir, 'counts.json')), 'counts.json');
  const drawnFrom = rows.slice(1);
  const wanted = allocate(
    DRAWN,
    drawnFrom.map((row) => ({ size: row.tiles, spread: spreadOf(row) })),
    LEAST,
  );
  const ranks = [
    [],
    ...wanted.map((n, i) => drawRanks(drawnFrom[i].tiles, n, seeded(SEED + 1 + i))),
  ];
  const drawn = tilesAt(dir, counts, ranks);
  const empty = await emptyTiles(dir, counts);
  const land = empty.filter((item) => item.land > 0 && item.continent !== 'Antarctica');
  for (const { tile, continent } of land.slice(0, DRAWN_EMPTY))
    drawn.push({ tile, stratum: 'none', continent, roadBytes: 0, buildingBytes: 0 });

  const archives = ['transportation', 'base'].map((theme) => archiveOf(dir, theme));
  const places = Object.entries(named).flatMap(([kind, list]) =>
    list.map(([name, lon, lat]) => ({ kind, name, lon, lat })),
  );
  await each(places, AT_ONCE, async (place) => {
    const { z, x, y } = tileAt(place.lon, place.lat);
    const id = zxyToTileId(z, x, y) - FIRST;
    const [roadBytes, buildingBytes] = themes.map((theme) => bytesOf(counts[theme], id));
    const [streets, ground] = await Promise.all([
      layersOf(archives[0], { z, x, y }),
      layersOf(archives[1], { z: z - 1, x: x >> 1, y: y >> 1 }),
    ]);
    Object.assign(place, {
      tile: keyOf({ z, x, y }),
      stratum: strata[stratumOf(roadBytes, buildingBytes)].name,
      continent: continentOf(place.lon, place.lat),
      roadBytes,
      buildingBytes,
      classes: tally(featuresOf(streets.layers.segment).map((f) => f.properties.class)),
      ground: Object.fromEntries(
        Object.entries(ground.layers).map(([name, layer]) => [
          name,
          tally(featuresOf(layer).map((f) => `${f.properties.subtype}/${f.properties.class}`)),
        ]),
      ),
    });
  });

  keepJson(path, {
    release: RELEASE,
    seed: SEED,
    strata: rows.map((row, s) => ({
      name: row.name,
      tiles: row.tiles,
      roadBytes: row.roadBytes,
      buildingBytes: row.buildingBytes,
      drawn: s ? wanted[s - 1] : Math.min(DRAWN_EMPTY, land.length),
    })),
    empty: { looked: empty.length, withLand: land.length },
    drawn,
    named: places,
  });
  const all = [...new Set([...drawn, ...places].map((item) => item.tile))];
  keep(join(dir, 'tiles.txt'), `${all.join('\n')}\n`);
  console.table(
    rows.map(({ name }) => {
      const own = drawn.filter((item) => item.stratum === name);
      return {
        stratum: name,
        drawn: own.length,
        named: places.filter((item) => item.stratum === name).length,
        ...Object.fromEntries(
          continents.map((c) => [c, own.filter((i) => i.continent === c).length]),
        ),
      };
    }),
  );
  console.log(`${drawn.length} drawn, ${places.length} named, ${all.length} different tiles`);
}

// ---- bake -------------------------------------------------------------------------------------

const baker = fileURLToPath(new URL('globe-bake.mjs', import.meta.url));
/** The most tiles at a time and the memory a process may come to, by sort. */
const sorts = {
  light: { most: 9, bytes: 0.8e9 },
  dense: { most: 3, bytes: 3.6e9 },
  'very dense': { most: 3, bytes: 3.6e9 },
};
const sortOf = ({ stratum }) => (stratum in sorts ? stratum : 'light');
/** What stays free for others; with less than LOW_BYTES a run is stopped, and goes on later. */
const FREE_BYTES = 3e9;
const LOW_BYTES = 1.5e9;
const atOnceOf = (sort) => {
  const { most, bytes } = sorts[sort];
  return Math.min(most, Math.floor((freemem() - FREE_BYTES) / bytes));
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Runs the baker on tiles, and adds what it says to a file. False if it was stopped, for want of memory
 * or because the file `pause` is there. Its exit code is 1 if a tile is not whole. */
function runBaker(dir, args, log, pause) {
  return new Promise((done, failed) => {
    const all = [baker, ...args, '--store', join(dir, 'store'), '--release', RELEASE];
    const run = spawn(process.execPath, all, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stopped = false;
    const watch = setInterval(() => {
      if (freemem() > LOW_BYTES && !(pause && existsSync(pause))) return;
      stopped = true;
      run.kill();
    }, 3000);
    for (const from of [run.stdout, run.stderr])
      from.on('data', (text) => {
        appendFileSync(log, text);
        if (from === run.stdout) process.stdout.write(text);
      });
    run.on('error', failed);
    run.on('close', (code) => {
      clearInterval(watch);
      if (stopped || code === 0 || code === 1) done(!stopped);
      else failed(new Error(`the baker ended with ${code}: ${log}`));
    });
  });
}

const sampleOf = (dir) => ofRelease(readJson(join(dir, 'sample.json')), 'sample.json');
const optionsOf = (rest) => {
  const text = { type: 'string' };
  return parseArgs({ args: rest, options: { from: text, pause: text, tiles: text } }).values;
};

/** The tiles of the sample, each once; with `from`, those that a file names. */
function itemsOf(dir, from) {
  const { drawn, named: places } = sampleOf(dir);
  const all = new Map([...places, ...drawn].map((item) => [item.tile, item]));
  if (!from) return [...all.values()];
  const names = readFileSync(from, 'utf8')
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0]);
  return names.filter(Boolean).map((name) => {
    if (!all.has(name)) throw new Error(`${name} is not in the sample`);
    return all.get(name);
  });
}

const manifestOf = (dir, pass, tile) => {
  const path = join(dir, pass, tile.replaceAll('/', '-'), 'manifest.json');
  return existsSync(path) ? ofRelease(readJson(path), path) : undefined;
};

/** Bakes the sample into `first`, and the drawn tiles once more into `again`, which finds all facts at
 * hand and must give the same bytes. What was not made whole beside others is made once more alone. For
 * their time the drawn ones are then made one after another, with none beside them: whole into `alone`,
 * and only the layers of a pack into `pack`. */
async function bake(dir, rest) {
  const { from, pause } = optionsOf(rest);
  const items = itemsOf(dir, from);
  const drawn = new Set(sampleOf(dir).drawn.map((item) => item.tile));
  const run = async (pass, name, own, most, layers) => {
    const list = join(dir, `${name.replace(' ', '-')}.txt`);
    keep(list, `${own.map((item) => item.tile).join('\n')}\n`);
    for (let ended = !own.length; !ended;) {
      const jobs = Math.min(most, atOnceOf(sortOf(own[0])));
      if (jobs < 1 || (pause && existsSync(pause))) {
        await wait(10_000);
        continue;
      }
      console.log(`${pass}: ${own.length} ${name} tiles, ${jobs} at a time`);
      const started = Date.now();
      const args = [join(dir, pass), '--from', list, '--jobs', String(jobs), '--leave-incomplete'];
      if (layers) args.push('--layers', layers.join(','));
      ended = await runBaker(dir, args, join(dir, 'bake.log'), pause);
      const about = { at: new Date().toISOString(), pass, name, tiles: own.length, jobs, ended };
      const seconds = (Date.now() - started) / 1000;
      appendFileSync(join(dir, 'runs.jsonl'), `${JSON.stringify({ ...about, seconds })}\n`);
    }
  };
  for (const [pass, all] of [
    ['first', items],
    ['again', items.filter((item) => drawn.has(item.tile))],
  ]) {
    for (const name of Object.keys(sorts))
      await run(
        pass,
        name,
        all.filter((item) => sortOf(item) === name),
        Infinity,
      );
    const broken = all.filter((item) => manifestOf(dir, pass, item.tile)?.state !== 'made');
    // The baker tries again what failed; what is incomplete it would leave, so that goes first.
    for (const { tile } of broken) {
      const before = manifestOf(dir, pass, tile);
      const { state, error, made } = before ?? {};
      const line = { pass, tile, state, error, errors: made?.errors };
      appendFileSync(join(dir, 'broken.jsonl'), `${JSON.stringify(line)}\n`);
      rmSync(join(dir, pass, tile.replaceAll('/', '-')), { recursive: true, force: true });
    }
    await run(pass, 'alone', broken, 1);
  }
  for (const [pass, layers] of [['alone'], ['pack', packLayers]])
    for (const name of Object.keys(sorts)) {
      const own = items.filter((item) => drawn.has(item.tile) && sortOf(item) === name);
      await run(pass, name, own, 1, layers);
    }
}

// ---- pace -------------------------------------------------------------------------------------

/** The share of the processors that is busy over a second. */
async function busy() {
  const read = () =>
    cpus().reduce(
      ([idle, all], { times }) => [
        idle + times.idle,
        all + Object.values(times).reduce((a, b) => a + b, 0),
      ],
      [0, 0],
    );
  const before = read();
  await new Promise((done) => setTimeout(done, 1000));
  const after = read();
  return 1 - (after[0] - before[0]) / (after[1] - before[1]);
}

/** How much longer a tile takes with others beside it: each of `--tiles` by itself, then as many times
 * at once as `bake` does, each time by a baker of its own. */
async function pace(dir, rest) {
  const { tiles } = optionsOf(rest);
  if (!tiles) throw new Error('--tiles 14/x/y,14/x/y');
  const all = new Map(itemsOf(dir).map((item) => [item.tile, item]));
  const rows = [];
  for (const tile of tiles.split(',')) {
    const item = all.get(tile);
    if (!item) throw new Error(`${tile} is not in the sample`);
    const beside = sorts[sortOf(item)].most;
    const measure = async (n) => {
      const outs = Array.from({ length: n }, (_, i) => join(dir, 'pace', String(i)));
      rmSync(join(dir, 'pace'), { recursive: true, force: true });
      mkdirSync(join(dir, 'pace'));
      await Promise.all(outs.map((out) => runBaker(dir, [out, tile], join(dir, 'pace.log'))));
      return outs.map((out) => {
        const found = measuresOf(readJson(join(out, tile.replaceAll('/', '-'), 'manifest.json')));
        if (isFaulty(found)) throw new Error(`${tile}: ${found.faults.join('; ')}`);
        return { seconds: found.seconds, cpuSeconds: found.cpuSeconds };
      });
    };
    await measure(1); // Its facts are fetched.
    const before = await busy();
    const alone = [...(await measure(1)), ...(await measure(1)), ...(await measure(1))];
    const among = await measure(beside);
    const middle = (list, of) =>
      quantile(
        list.map((run) => run[of]),
        0.5,
      );
    rows.push({
      tile,
      stratum: item.stratum,
      beside,
      othersBusy: before,
      alone,
      among,
      factor: mean(among.map((run) => run.seconds)) / middle(alone, 'seconds'),
      cpuFactor: mean(among.map((run) => run.cpuSeconds)) / middle(alone, 'cpuSeconds'),
    });
    keepJson(join(dir, 'pace.json'), { release: RELEASE, rows });
  }
  console.table(
    rows.map(({ alone, among, ...row }) => ({
      ...row,
      'alone s': alone.map((run) => run.seconds.toFixed(1)).join(' '),
      'among s': [0, 0.5, 0.999]
        .map((q) =>
          quantile(
            among.map((r) => r.seconds),
            q,
          ).toFixed(1),
        )
        .join(' '),
    })),
  );
}

// ---- report -----------------------------------------------------------------------------------

/** Seconds from which a stage counts as slow. */
const SLOW_S = 5;

function report(dir) {
  const { strata: rows, drawn, named: places, empty } = sampleOf(dir);
  const pacePath = join(dir, 'pace.json');
  const paces = existsSync(pacePath) ? ofRelease(readJson(pacePath), 'pace.json').rows : [];
  /** How much longer a tile takes beside others, as measured on tiles of its sort (`pace`). */
  const factorOf = (item) => {
    const like = paces.filter((row) => sortOf(row) === sortOf(item));
    const of = (name) => mean(like.map((row) => row[name]));
    return like.length ? { clock: of('factor'), cpu: of('cpuFactor') } : undefined;
  };
  const linkedPath = join(dir, 'linked.json');
  const linked = existsSync(linkedPath)
    ? otherForm(readJson(linkedPath), 'linked.json')
    : undefined;
  const withMeasures = (item) => {
    const again = manifestOf(dir, 'again', item.tile);
    const manifest = again ?? manifestOf(dir, 'first', item.tile);
    if (!manifest) return undefined;
    const measures = measuresOf(manifest);
    const before = again && manifestOf(dir, 'first', item.tile);
    for (const [name, layer] of Object.entries(manifest.made?.layers ?? {})) {
      const other = before?.made?.layers[name];
      if (other && other.sha256 !== layer.sha256) measures.faults.push(`${name}: two bakes differ`);
    }
    const { streets, rail, bridges } = manifest.made?.layers ?? {};
    if (streets && rail && bridges)
      measures.bare = [streets, rail, bridges].every((layer) => layer.triangles === 0);
    if (item.roadBytes && measures.bare)
      measures.empty = 'transportation, but no street, rail or bridge is drawn';
    const packed = manifestOf(dir, 'pack', item.tile);
    const [alone, pack] = [manifestOf(dir, 'alone', item.tile), packed].map(
      (found) => found && measuresOf(found),
    );
    measures.alone = aloneOf(measures, alone, factorOf(item));
    if (pack) {
      withPack(measures, pack);
      for (const name of packLayers)
        if (packed.made?.layers[name]?.sha256 !== manifest.made?.layers[name]?.sha256)
          measures.faults.push(`${name}: differs without the other layers`);
    }
    if (linked?.tiles[item.tile]) measures.linked = linked.tiles[item.tile];
    return { ...item, measures };
  };
  const [sampled, shown] = [drawn, places].map((list) => list.map(withMeasures).filter(Boolean));

  // By stratum, of the tiles drawn.
  const middle = (items, pick) => {
    const values = items.map((item) => pick(item.measures)).filter((v) => v !== undefined);
    return {
      mean: values.length ? mean(values) : 0,
      median: quantile(values, 0.5) ?? 0,
      most: Math.max(0, ...values),
    };
  };
  const groupNames = ['decode', 'assemble', 'core', ...allLayers, 'pack'];
  const byStratum = rows.map(({ name, drawn: wanted }) => {
    const own = sampled.filter((item) => item.stratum === name);
    return {
      name,
      wanted,
      baked: own.length,
      threw: own.filter((item) => item.measures.seconds === undefined).length,
      faulty: own.filter((item) => isFaulty(item.measures)).length,
      seconds: middle(own, (m) => m.seconds),
      alone: middle(own, (m) => m.alone?.seconds),
      cpu: middle(own, (m) => m.cpuSeconds),
      cpuAlone: middle(own, (m) => m.alone?.cpuSeconds),
      packCpuAlone: middle(own, (m) => m.packAlone?.cpuSeconds),
      packClockAlone: middle(own, (m) => m.packAlone?.seconds),
      stages: Object.fromEntries(
        groupNames.map((group) => [
          group,
          middle(own, (m) => m.alone && (m.alone.groups[group] ?? 0)),
        ]),
      ),
      packStages: Object.fromEntries(
        groupNames.map((group) => [
          group,
          middle(own, (m) => m.packAlone && (m.packAlone.groups[group] ?? 0)),
        ]),
      ),
      pack: middle(own, (m) => m.pack),
      rest: middle(own, (m) => m.rest),
      layers: Object.fromEntries(allLayers.map((l) => [l, middle(own, (m) => m.bytes?.[l])])),
      peakHeap: middle(own, (m) => m.memory?.peakHeap),
      peakRss: middle(own, (m) => m.memory?.peakRss),
    };
  });

  const inHours = (seconds) => (seconds === undefined ? undefined : seconds / 3600);
  /** The same, but nothing where no street, rail or bridge is drawn: such a tile gets no pack. */
  const drawing = (pick) => (m) => (m.bare ? 0 : pick(m));
  // The world: tiles with transportation, whether or not any of it is drawn, and those with buildings only beside it. Each tile alone, unless
  // said otherwise.
  const measured = {
    'pack bytes': (m) => m.pack,
    ...Object.fromEntries(packLayers.map((name) => [`pack: ${name}`, (m) => m.bytes?.[name]])),
    'pack bytes, without tiles that draw no street': drawing((m) => m.pack),
    'other layers, bytes': (m) => m.rest,
    'tiles that draw no street': (m) => (m.bare === undefined ? undefined : +m.bare),
    'processor hours, whole': (m) => inHours(m.alone?.cpuSeconds),
    'processor hours, pack only': (m) => inHours(m.packAlone?.cpuSeconds),
    'processor hours, pack only, without tiles that draw no street': drawing((m) =>
      inHours(m.packAlone?.cpuSeconds),
    ),
    'processor hours, whole, beside others': (m) => inHours(m.cpuSeconds),
    'hours on the clock, whole': (m) => inHours(m.alone?.seconds),
    'hours on the clock, pack only': (m) => inHours(m.packAlone?.seconds),
    ...(linked && {
      'linked: pack bytes': (m) => m.linked?.bytes,
      'linked: pack bytes, without tiles that draw no street': drawing((m) => m.linked?.bytes),
      'linked: processor hours more': (m) => inHours(m.linked?.cpuSeconds),
    }),
  };
  const scopes = {
    'tiles with transportation': rows.filter((row) => row.roadBytes),
    'with buildings only': rows.filter((row) => row.roadBytes || row.name === 'buildings only'),
  };
  const world = Object.fromEntries(
    Object.entries(scopes).map(([scope, own]) => [
      scope,
      {
        tiles: own.reduce((n, row) => n + row.tiles, 0),
        ...Object.fromEntries(
          Object.entries(measured).map(([name, pick]) => [name, worldOf(own, sampled, pick)]),
        ),
      },
    ]),
  );
  const faults = [...sampled, ...shown]
    .filter(({ measures: m }) => m.faults.length || m.empty || m.warnings)
    .map(({ tile, stratum, name, measures: { faults: list, empty: none, warnings } }) => {
      return {
        tile,
        stratum,
        ...(name && { name }),
        faults: list,
        ...(none && { note: none }),
        ...(warnings && { warnings }),
      };
    });
  // The slowest stages, and how common they are in the world: a stage counts as slow from SLOW_S.
  const everywhere = [...new Map([...sampled, ...shown].map((item) => [item.tile, item])).values()];
  const slowest = stagesBySeconds(everywhere);
  const streets = scopes['tiles with transportation'];
  const slow = [
    ...new Set(slowest.filter((row) => row.seconds >= SLOW_S).map((row) => row.stage)),
  ].map((stage) => {
    const of = (m) => m.alone && (m.alone.stages[stage] ?? 0);
    const isSlow = (item) => of(item.measures) >= SLOW_S;
    return {
      stage,
      strata: Object.fromEntries(
        rows.map(({ name }) => {
          const own = sampled.filter((item) => item.stratum === name);
          return [name, `${own.filter(isSlow).length}/${own.length}`];
        }),
      ),
      named: `${shown.filter(isSlow).length}/${shown.length}`,
      hours: worldOf(streets, sampled, (m) => inHours(of(m))),
      tiles: worldOf(streets, sampled, (m) => m.alone && +(of(m) >= SLOW_S)),
    };
  });
  // Packs only from a stratum upwards, and what the browser then builds itself.
  const choices = fromUpwards(rows).map(({ from, packed, left }) => {
    const tiles = (list) => list.reduce((n, row) => n + row.tiles, 0);
    const each = (pick) => {
      const { total, low, high } = worldOf(left, sampled, pick);
      return { total: total / tiles(left), low: low / tiles(left), high: high / tiles(left) };
    };
    return {
      from,
      tiles: tiles(packed),
      bytes: worldOf(packed, sampled, measured['pack bytes']),
      hours: worldOf(packed, sampled, measured['processor hours, pack only']),
      ...(linked && {
        linkedBytes: worldOf(packed, sampled, measured['linked: pack bytes']),
        linkedHours: worldOf(packed, sampled, measured['linked: processor hours more']),
      }),
      left: tiles(left),
      ...(left.length && {
        secondsLeft: each((m) => m.alone?.seconds),
        packSecondsLeft: each((m) => m.packAlone?.seconds),
      }),
    };
  });
  const about = {
    release: RELEASE,
    seed: SEED,
    empty,
    ...(linked && { linked: linked.from }),
    paces: paces.map(({ alone: _a, among: _b, ...row }) => row),
  };
  keepJson(join(dir, 'report.json'), {
    ...about,
    byStratum,
    world,
    faults,
    slowest: slowest.slice(0, 50),
    slow,
    choices,
    sampled,
    named: shown,
  });

  const mb = (bytes) => (bytes / 1e6).toFixed(2);
  const both = ({ mean: a, median: b }, digits = 1) =>
    `${a.toFixed(digits)} / ${b.toFixed(digits)}`;
  console.log(
    `${sampled.length} of ${drawn.length} drawn tiles, ${shown.length} of ${places.length} named`,
  );
  console.table(
    byStratum.map((row) => ({
      stratum: row.name,
      baked: `${row.baked}/${row.wanted}`,
      threw: row.threw,
      faulty: row.faulty,
      's mean/median': both(row.alone),
      'processor s': both(row.cpuAlone),
      'beside others': both(row.cpu),
      'pack only, s': both(row.packClockAlone),
      'pack only, processor s': both(row.packCpuAlone),
      'pack MB': `${mb(row.pack.mean)} / ${mb(row.pack.median)}`,
      ...Object.fromEntries(packLayers.map((name) => [name, mb(row.layers[name].mean)])),
      'other MB': mb(row.rest.mean),
      'peak heap MB': Math.round(row.peakHeap.most / 1e6),
      'peak RSS MB': Math.round(row.peakRss.most / 1e6),
    })),
  );
  for (const [said, of] of [
    ['whole', 'stages'],
    ['pack only', 'packStages'],
  ]) {
    console.log(`mean seconds by stage, ${said}, each tile alone`);
    console.table(
      byStratum.map((row) => ({
        stratum: row.name,
        ...Object.fromEntries(groupNames.map((name) => [name, +row[of][name].mean.toFixed(2)])),
      })),
    );
  }
  const show = (name, n) =>
    name.startsWith('tiles')
      ? `${(n / 1e6).toFixed(2)} M`
      : name.includes('hours')
        ? `${Math.round(n)} h`
        : `${(n / 1e12).toFixed(2)} TB`;
  for (const [scope, { tiles, ...found }] of Object.entries(world)) {
    console.log(`the world, ${scope}: ${tiles} tiles`);
    console.table(
      Object.entries(found).map(([name, w]) => ({
        what: name,
        total: show(name, w.total),
        '95 %': `${show(name, w.low)} to ${show(name, w.high)}`,
        'by the tile alone': `${show(name, w.byTile.total)} (${show(name, w.byTile.low)} to ${show(name, w.byTile.high)})`,
        tiles: w.used,
        'left out': w.lacking,
      })),
    );
  }
  console.log('packs only for the tiles from a stratum upwards; TB, hours, seconds with 95 %');
  const spanned = (w, digits, unit = 1) => {
    const [total, low, high] = [w.total, w.low, w.high].map((v) => (v / unit).toFixed(digits));
    return `${total} (${low} to ${high})`;
  };
  console.table(
    choices.map((row) => ({
      from: row.from,
      tiles: row.tiles,
      TB: spanned(row.bytes, 2, 1e12),
      ...(linked && { 'TB linked': spanned(row.linkedBytes, 2, 1e12) }),
      'processor hours, pack only': spanned(row.hours, 0),
      ...(linked && { 'more for linked': spanned(row.linkedHours, 0) }),
      'left without': row.left,
      ...(row.left && {
        'whole, s a tile': spanned(row.secondsLeft, 1),
        'pack layers, s a tile': spanned(row.packSecondsLeft, 1),
      }),
    })),
  );
  console.log('the slowest stages, each tile alone');
  console.table(
    slowest.slice(0, 10).map(({ tile, stratum, name = '', stage, seconds, share }) => {
      return {
        tile,
        stratum,
        name,
        stage,
        s: +seconds.toFixed(1),
        share: `${Math.round(100 * share)} %`,
      };
    }),
  );
  console.log(
    `stages of ${SLOW_S} s or more: tiles drawn, by stratum; and hours on the clock in the world`,
  );
  console.table(
    slow
      .sort((a, b) => b.hours.total - a.hours.total)
      .map(({ stage, strata: by, named: n, hours, tiles }) => {
        return {
          stage,
          ...by,
          named: n,
          hours: spanned(hours, 0),
          'slow tiles, M': spanned(tiles, 2, 1e6),
        };
      }),
  );
  console.log('the named places, by kind');
  console.table(
    [...new Set(shown.map((item) => item.kind))].map((kind) => {
      const own = shown.filter((item) => item.kind === kind);
      const range = (pick, digits) => {
        const values = own.map((item) => pick(item.measures)).filter((v) => v !== undefined);
        return [0, 0.5, 0.999].map((q) => quantile(values, q)?.toFixed(digits) ?? '?').join(' / ');
      };
      return {
        kind,
        tiles: own.length,
        's least/median/most': range((m) => m.alone?.seconds, 1),
        'processor s': range((m) => m.alone?.cpuSeconds, 1),
        'pack MB': range((m) => m.pack / 1e6, 2),
        'other MB': range((m) => m.rest / 1e6, 2),
        'peak RSS MB': range((m) => m.memory.peakRss / 1e6, 0),
      };
    }),
  );
  for (const { tile, stratum, name, faults: list, note, warnings = {} } of faults) {
    const said = Object.entries(warnings).map(([text, n]) => `${n} times: ${text}`);
    console.log(
      `${tile} (${name ?? stratum}): ${[...list, ...(note ? [note] : []), ...said].join('; ')}`,
    );
  }
}

// -----------------------------------------------------------------------------------------------

const commands = { count, check, sample, bake, pace, report };
if (process.argv[1] && resolve(process.argv[1]).endsWith('globe-survey.mjs')) {
  const [command, folder, ...rest] = process.argv.slice(2);
  if (!commands[command] || !folder) {
    console.error(`usage: node bench/globe-survey.mjs <${Object.keys(commands).join('|')}> <dir>`);
    process.exit(2);
  }
  const dir = resolve(folder);
  mkdirSync(dir, { recursive: true });
  await commands[command](dir, rest);
}
