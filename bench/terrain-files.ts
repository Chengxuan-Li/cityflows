import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs';
import process from 'node:process';
import { inflateRawSync } from 'node:zlib';
import type { TerrainFiles } from '../src/importers/terrain';

// The downloaded terrain inputs (handoff step 5) as the `files` store of the local terrain
// sources (src/importers/terrain-local.ts), indexed by extent from the file names:
// - <root>/dgm1-hesse/zips/*.zip: Hesse's DGM1 by municipality, 1 km tiles
//   dgm1_32_<e km>_<n km>_1_he.tif inside; read from the zip in place (its central directory,
//   then the one entry). A tile on a municipal boundary is in several zips, usually the same
//   bytes; where the copies differ (596 of 3,714 shared tiles in the A2 download, 56 of them in
//   their heights, by up to 7.9 m: a newer survey), the newest copy by its entry's timestamp is
//   read, the first zip by name on a tie. Entry names differ in case and some sit in a folder.
// - <root>/dgm1-rlp/tiles/dgm1_32_<e km>_<n km>_1_rp_<year>.tif: Rhineland-Palatinate's, the
//   newest year of a tile; a file whose size differs from the download list's
//   (_index/selected_tiles.json) is still downloading and is left out.
// - <root>/dgm1-bayern/[tiles/]<e km>_<n km>.tif: Bavaria's, likewise checked against its list.
// - <root>/glo30/Copernicus_DSM_COG_10_N50_00_E008_00_DEM.tif: GLO-30 degree tiles.
// - <root>/osm/states-261215.geojson: Hesse's, Rhineland-Palatinate's and Bavaria's outlines, cut
//   from the pinned extract by `osmium getid -r <germany pbf> r62650 r62341 r2145268` and `osmium
//   export -f geojson --geometry-types=polygon`.
// The root is CITYFLOWS_DATA, or E:/cityflows-data (the lab server's).

export const terrainDataRoot = () => process.env.CITYFLOWS_DATA ?? 'E:/cityflows-data';

interface ZipEntry {
  zip: string;
  /** The entry's DOS date and time as one sortable number. */
  modified: number;
  method: number;
  compressedSize: number;
  size: number;
  crc: number;
  localHeader: number;
}

/** The entries of a zip's central directory (no ZIP64: the state's zips are under 4 GB). */
function zipEntries(path: string): Map<string, ZipEntry> {
  const fd = openSync(path, 'r');
  try {
    const size = statSync(path).size;
    const tail = Buffer.alloc(Math.min(size, 65_557));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (end < 0) throw new Error(`${path}: no end of central directory`);
    const count = tail.readUInt16LE(end + 10),
      cdSize = tail.readUInt32LE(end + 12),
      cdOffset = tail.readUInt32LE(end + 16);
    if (cdOffset === 0xffffffff) throw new Error(`${path}: ZIP64 is not supported`);
    const cd = Buffer.alloc(cdSize);
    readSync(fd, cd, 0, cdSize, cdOffset);
    const entries = new Map<string, ZipEntry>();
    for (let p = 0, i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error(`${path}: bad central directory`);
      const nameLength = cd.readUInt16LE(p + 28),
        extra = cd.readUInt16LE(p + 30),
        comment = cd.readUInt16LE(p + 32);
      entries.set(cd.toString('utf8', p + 46, p + 46 + nameLength), {
        zip: path,
        method: cd.readUInt16LE(p + 10),
        modified: cd.readUInt16LE(p + 14) * 65536 + cd.readUInt16LE(p + 12),
        crc: cd.readUInt32LE(p + 16),
        compressedSize: cd.readUInt32LE(p + 20),
        size: cd.readUInt32LE(p + 24),
        localHeader: cd.readUInt32LE(p + 42),
      });
      p += 46 + nameLength + extra + comment;
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}

function readZipEntry(entry: ZipEntry): Uint8Array {
  const fd = openSync(entry.zip, 'r');
  try {
    const header = Buffer.alloc(30);
    readSync(fd, header, 0, 30, entry.localHeader);
    const start = entry.localHeader + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const raw = Buffer.alloc(entry.compressedSize);
    readSync(fd, raw, 0, raw.length, start);
    if (entry.method === 0) return raw;
    if (entry.method !== 8) throw new Error(`${entry.zip}: method ${entry.method} not supported`);
    const bytes = inflateRawSync(raw);
    if (bytes.length !== entry.size) throw new Error(`${entry.zip}: entry size differs`);
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export interface TerrainFileIndex {
  files: TerrainFiles;
  /** Tiles per set (dgm1-hessen, dgm1-rlp, glo30). */
  counts: Record<string, number>;
  /** Keys read so far, in order. */
  read: string[];
  /** Every key, sorted. */
  keys: string[];
}

/** The local terrain files under `root`, indexed by key (see src/importers/terrain-local.ts). */
export function localTerrainFiles(root = terrainDataRoot()): TerrainFileIndex {
  if (!existsSync(root)) throw new Error(`No terrain data at ${root} (set CITYFLOWS_DATA)`);
  const index = new Map<string, () => Uint8Array>();
  const counts: Record<string, number> = { 'dgm1-hessen': 0, 'dgm1-rlp': 0, glo30: 0 };

  const hesse = `${root}/dgm1-hesse/zips`;
  const zipped = new Map<string, ZipEntry>();
  if (existsSync(hesse))
    for (const zip of readdirSync(hesse)
      .filter((f) => f.endsWith('.zip'))
      .sort())
      for (const [name, entry] of zipEntries(`${hesse}/${zip}`)) {
        const m = /(?:^|\/)dgm1_32_(\d+)_(\d+)_1_he\.tif$/i.exec(name);
        if (!m) continue;
        const key = `dgm1-hessen/${m[1]}_${m[2]}`;
        const seen = zipped.get(key);
        if (!seen || entry.modified > seen.modified) zipped.set(key, entry);
      }
  for (const [key, entry] of zipped) index.set(key, () => readZipEntry(entry));
  counts['dgm1-hessen'] = zipped.size;

  const rlp = `${root}/dgm1-rlp/tiles`;
  if (existsSync(rlp)) {
    const listPath = `${root}/dgm1-rlp/_index/selected_tiles.json`;
    const expected = new Map<string, number>(
      existsSync(listPath)
        ? (JSON.parse(readFileSync(listPath, 'utf8')) as { name: string; size: number }[]).map(
            (t) => [t.name, t.size],
          )
        : [],
    );
    const newest = new Map<string, { year: number; path: string }>();
    for (const name of readdirSync(rlp)) {
      const m = /^dgm1_32_(\d+)_(\d+)_1_rp_(\d{4})\.tif$/i.exec(name);
      if (!m) continue;
      const path = `${rlp}/${name}`;
      const want = expected.get(name);
      if (want !== undefined && statSync(path).size !== want) continue;
      const key = `dgm1-rlp/${m[1]}_${m[2]}`;
      const year = Number(m[3]);
      if ((newest.get(key)?.year ?? 0) < year) newest.set(key, { year, path });
    }
    for (const [key, { path }] of newest) index.set(key, () => new Uint8Array(readFileSync(path)));
    counts['dgm1-rlp'] = newest.size;
  }

  // Bavaria's: <e km>_<n km>.tif, in tiles/ or the folder itself, sizes as its download list's.
  const bayern = `${root}/dgm1-bayern`;
  if (existsSync(bayern)) {
    const listPath = `${bayern}/_index/selected_tiles.json`;
    const expected = new Map<string, number>(
      existsSync(listPath)
        ? (JSON.parse(readFileSync(listPath, 'utf8')) as { name: string; size: number }[]).map(
            (t) => [t.name, t.size],
          )
        : [],
    );
    for (const dir of [`${bayern}/tiles`, bayern].filter(existsSync))
      for (const name of readdirSync(dir)) {
        const m = /^(\d{3})_(\d{4})\.tif$/i.exec(name);
        if (!m) continue;
        const path = `${dir}/${name}`;
        const want = expected.get(name);
        if (want !== undefined && statSync(path).size !== want) continue;
        index.set(`dgm1-bayern/${m[1]}_${m[2]}`, () => new Uint8Array(readFileSync(path)));
        counts['dgm1-bayern'] = (counts['dgm1-bayern'] ?? 0) + 1;
      }
  }

  const glo = `${root}/glo30`;
  if (existsSync(glo))
    for (const name of readdirSync(glo)) {
      const m = /^Copernicus_DSM_COG_10_([NS]\d{2})_00_([EW]\d{3})_00_DEM\.tif$/.exec(name);
      if (!m) continue;
      index.set(`glo30/${m[1]}_${m[2]}`, () => new Uint8Array(readFileSync(`${glo}/${name}`)));
      counts.glo30!++;
    }

  // The states' outlines (OSM relations 62650, 62341 and 2145268, admin level 4).
  const outlines = `${root}/osm/states-261215.geojson`;
  if (existsSync(outlines)) {
    const features = (
      JSON.parse(readFileSync(outlines, 'utf8')) as {
        features: { properties: { name?: string; admin_level?: string } }[];
      }
    ).features.filter((f) => f.properties.admin_level === '4');
    for (const [state, name] of [
      ['dgm1-hessen', 'Hessen'],
      ['dgm1-rlp', 'Rheinland-Pfalz'],
      ['dgm1-bayern', 'Bayern'],
    ] as const) {
      const feature = features.find((f) => f.properties.name === name);
      if (!feature) throw new Error(`${outlines} has no outline of ${name}`);
      const bytes = new TextEncoder().encode(JSON.stringify(feature));
      index.set(`${state}/outline`, () => bytes);
    }
  }

  const read: string[] = [];
  return {
    counts,
    read,
    keys: [...index.keys()].sort(),
    files: async (key) => {
      const load = index.get(key);
      if (!load) return undefined;
      read.push(key);
      return load();
    },
  };
}
