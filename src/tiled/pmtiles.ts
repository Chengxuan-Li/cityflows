/**
 * Large regions, Stage 1: PMTiles version 3 archives (github.com/protomaps/PMTiles, spec v3), our
 * own small writer and reader (no dependency). An archive is a 127-byte header, the root
 * directory, the JSON metadata, the leaf directories and the tiles' data; a directory lists tiles
 * by their Hilbert tile id with each one's offset and length in the data, and a reader finds a
 * tile with one or two byte ranges after the first 16 KiB. The writer runs in node (the benches),
 * the reader in the page and in node.
 *
 * As written here: directories and metadata gzipped; tiles stored as given (ours are gzipped tiled
 * files: tile compression gzip, type unknown); entries sorted by tile id, the data in that order
 * (clustered), equal contents stored once; leaf directories only when the root would not fit in
 * the first 16 KiB.
 */

export const HEADER_BYTES = 127;
/** The header and root directory lie within this many first bytes (the spec's rule). */
export const FIRST_BYTES = 16_384;
const COMPRESSION_GZIP = 2;

/** The tile id of z/x/y: the tiles of the zooms below, then the Hilbert index at z. */
export function zxyToTileId(z: number, x: number, y: number): number {
  if (z > 26) throw new Error(`Tile zoom ${z} over 26`);
  const n = 2 ** z;
  if (x < 0 || y < 0 || x >= n || y >= n) throw new Error(`No tile ${z}/${x}/${y}`);
  let acc = (4 ** z - 1) / 3;
  let tx = x,
    ty = y;
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = (tx & s) > 0 ? 1 : 0,
      ry = (ty & s) > 0 ? 1 : 0;
    acc += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        tx = n - 1 - tx;
        ty = n - 1 - ty;
      }
      [tx, ty] = [ty, tx];
    }
  }
  return acc;
}

export interface Entry {
  tileId: number;
  offset: number;
  length: number;
  /** 0: a leaf directory's entry (its offset and length in the leaf directories). */
  runLength: number;
}

export interface Header {
  rootOffset: number;
  rootLength: number;
  metadataOffset: number;
  metadataLength: number;
  leafOffset: number;
  leafLength: number;
  dataOffset: number;
  dataLength: number;
  addressed: number;
  entries: number;
  contents: number;
  clustered: boolean;
  internalCompression: number;
  tileCompression: number;
  tileType: number;
  minZoom: number;
  maxZoom: number;
  /** West, south, east, north, degrees. */
  bounds: [number, number, number, number];
  centerZoom: number;
  center: [number, number];
}

function pushVarint(out: number[], v: number) {
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}

function readVarint(bytes: Uint8Array, at: { i: number }) {
  let v = 0,
    scale = 1;
  for (;;) {
    if (at.i >= bytes.length) throw new Error('PMTiles: directory cut short');
    const b = bytes[at.i++]!;
    v += (b & 0x7f) * scale;
    if (b < 0x80) return v;
    scale *= 0x80;
  }
}

/** A directory's bytes, before compression. */
export function encodeDirectory(entries: readonly Entry[]): Uint8Array {
  const out: number[] = [];
  pushVarint(out, entries.length);
  let last = 0;
  for (const e of entries) {
    pushVarint(out, e.tileId - last);
    last = e.tileId;
  }
  for (const e of entries) pushVarint(out, e.runLength);
  for (const e of entries) pushVarint(out, e.length);
  entries.forEach((e, k) => {
    const prev = entries[k - 1];
    pushVarint(out, k > 0 && e.offset === prev!.offset + prev!.length ? 0 : e.offset + 1);
  });
  return Uint8Array.from(out);
}

export function decodeDirectory(bytes: Uint8Array): Entry[] {
  const at = { i: 0 };
  const n = readVarint(bytes, at);
  const entries: Entry[] = [];
  let last = 0;
  for (let k = 0; k < n; k++) {
    last += readVarint(bytes, at);
    entries.push({ tileId: last, offset: 0, length: 0, runLength: 1 });
  }
  for (const e of entries) e.runLength = readVarint(bytes, at);
  for (const e of entries) e.length = readVarint(bytes, at);
  entries.forEach((e, k) => {
    const v = readVarint(bytes, at);
    const prev = entries[k - 1];
    if (v === 0 && !prev) throw new Error('PMTiles: first offset relative');
    e.offset = v === 0 ? prev!.offset + prev!.length : v - 1;
  });
  return entries;
}

/** The entry for `tileId` (a tile's or the leaf directory's that would hold it), or null. */
export function findEntry(entries: readonly Entry[], tileId: number): Entry | null {
  let lo = 0,
    hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const e = entries[mid]!;
    if (e.tileId === tileId) return e;
    if (e.tileId < tileId) lo = mid + 1;
    else hi = mid - 1;
  }
  // The last entry before it: a run that covers it, or the leaf directory it falls in.
  const e = entries[hi];
  if (!e) return null;
  if (e.runLength === 0) return e;
  return tileId - e.tileId < e.runLength ? e : null;
}

function u64(view: DataView, at: number, v: number) {
  view.setUint32(at, v % 2 ** 32, true);
  view.setUint32(at + 4, Math.floor(v / 2 ** 32), true);
}
const readU64 = (view: DataView, at: number) =>
  view.getUint32(at, true) + view.getUint32(at + 4, true) * 2 ** 32;

function encodeHeader(h: Header): Uint8Array {
  const bytes = new Uint8Array(HEADER_BYTES);
  bytes.set(new TextEncoder().encode('PMTiles'), 0);
  bytes[7] = 3;
  const view = new DataView(bytes.buffer);
  const longs = [
    h.rootOffset,
    h.rootLength,
    h.metadataOffset,
    h.metadataLength,
    h.leafOffset,
    h.leafLength,
    h.dataOffset,
    h.dataLength,
    h.addressed,
    h.entries,
    h.contents,
  ];
  longs.forEach((v, k) => u64(view, 8 + 8 * k, v));
  bytes[96] = h.clustered ? 1 : 0;
  bytes[97] = h.internalCompression;
  bytes[98] = h.tileCompression;
  bytes[99] = h.tileType;
  bytes[100] = h.minZoom;
  bytes[101] = h.maxZoom;
  const e7 = (v: number) => Math.round(v * 1e7);
  h.bounds.forEach((v, k) => view.setInt32(102 + 4 * k, e7(v), true));
  bytes[118] = h.centerZoom;
  view.setInt32(119, e7(h.center[0]), true);
  view.setInt32(123, e7(h.center[1]), true);
  return bytes;
}

export function decodeHeader(bytes: Uint8Array): Header {
  if (bytes.length < HEADER_BYTES) throw new Error('PMTiles: header cut short');
  if (new TextDecoder().decode(bytes.subarray(0, 7)) !== 'PMTiles' || bytes[7] !== 3)
    throw new Error('Not a PMTiles v3 archive');
  const view = new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES);
  const long = (k: number) => readU64(view, 8 + 8 * k);
  const e7 = (at: number) => view.getInt32(at, true) / 1e7;
  return {
    rootOffset: long(0),
    rootLength: long(1),
    metadataOffset: long(2),
    metadataLength: long(3),
    leafOffset: long(4),
    leafLength: long(5),
    dataOffset: long(6),
    dataLength: long(7),
    addressed: long(8),
    entries: long(9),
    contents: long(10),
    clustered: bytes[96] === 1,
    internalCompression: bytes[97]!,
    tileCompression: bytes[98]!,
    tileType: bytes[99]!,
    minZoom: bytes[100]!,
    maxZoom: bytes[101]!,
    bounds: [e7(102), e7(106), e7(110), e7(114)],
    centerZoom: bytes[118]!,
    center: [e7(119), e7(123)],
  };
}

export interface ArchiveTile {
  z: number;
  x: number;
  y: number;
  /** As stored (ours: a gzipped tiled file). */
  data: Uint8Array;
}

/**
 * An archive of `tiles` (any order; one entry a z/x/y) with `metadata` (JSON), its directories and
 * metadata compressed by `gzip` (node's, in the benches: the bytes are the same every run).
 * `bounds` (west, south, east, north) and the centre are the header's.
 */
export function writeArchive(
  tiles: readonly ArchiveTile[],
  metadata: unknown,
  gzip: (bytes: Uint8Array) => Uint8Array,
  bounds: [number, number, number, number],
): Uint8Array {
  const sorted = tiles
    .map((t) => ({ id: zxyToTileId(t.z, t.x, t.y), t }))
    .sort((a, b) => a.id - b.id);
  for (let k = 1; k < sorted.length; k++)
    if (sorted[k]!.id === sorted[k - 1]!.id) throw new Error('PMTiles: a tile given twice');
  // The data, equal contents once (by their bytes, compared in full).
  const chunks: Uint8Array[] = [];
  const seen = new Map<string, { offset: number; data: Uint8Array }[]>();
  const entries: Entry[] = [];
  let dataLength = 0;
  for (const { id, t } of sorted) {
    const sig = `${t.data.length}:${t.data.subarray(0, 64).join(',')}`;
    const same = seen.get(sig)?.find((c) => equal(c.data, t.data));
    if (same) {
      entries.push({ tileId: id, offset: same.offset, length: t.data.length, runLength: 1 });
      continue;
    }
    entries.push({ tileId: id, offset: dataLength, length: t.data.length, runLength: 1 });
    let list = seen.get(sig);
    if (!list) seen.set(sig, (list = []));
    list.push({ offset: dataLength, data: t.data });
    chunks.push(t.data);
    dataLength += t.data.length;
  }
  // Runs: a tile with the same content as the tile id just before it joins that entry's run.
  const runs: Entry[] = [];
  for (const e of entries) {
    const last = runs[runs.length - 1];
    if (
      last &&
      e.offset === last.offset &&
      e.length === last.length &&
      e.tileId === last.tileId + last.runLength
    )
      last.runLength++;
    else runs.push({ ...e });
  }
  const meta = gzip(new TextEncoder().encode(JSON.stringify(metadata)));
  // The root directory, or leaves when it does not fit beside the header.
  let root = gzip(encodeDirectory(runs));
  let leaves = new Uint8Array(0);
  if (HEADER_BYTES + root.length > FIRST_BYTES) {
    for (let size = 4096; ; size *= 2) {
      const leafParts: Uint8Array[] = [];
      const rootEntries: Entry[] = [];
      let at = 0;
      for (let k = 0; k < runs.length; k += size) {
        const leaf = gzip(encodeDirectory(runs.slice(k, k + size)));
        rootEntries.push({
          tileId: runs[k]!.tileId,
          offset: at,
          length: leaf.length,
          runLength: 0,
        });
        leafParts.push(leaf);
        at += leaf.length;
      }
      root = gzip(encodeDirectory(rootEntries));
      if (HEADER_BYTES + root.length <= FIRST_BYTES) {
        leaves = concat(leafParts);
        break;
      }
    }
  }
  const zooms = tiles.map((t) => t.z);
  const header: Header = {
    rootOffset: HEADER_BYTES,
    rootLength: root.length,
    metadataOffset: HEADER_BYTES + root.length,
    metadataLength: meta.length,
    leafOffset: HEADER_BYTES + root.length + meta.length,
    leafLength: leaves.length,
    dataOffset: HEADER_BYTES + root.length + meta.length + leaves.length,
    dataLength,
    addressed: entries.length,
    entries: runs.length,
    contents: chunks.length,
    clustered: true,
    internalCompression: COMPRESSION_GZIP,
    tileCompression: COMPRESSION_GZIP,
    tileType: 0,
    minZoom: zooms.length ? Math.min(...zooms) : 0,
    maxZoom: zooms.length ? Math.max(...zooms) : 0,
    bounds,
    centerZoom: zooms.length ? Math.min(...zooms) : 0,
    center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2],
  };
  return concat([encodeHeader(header), root, meta, leaves, ...chunks]);
}

function equal(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function concat(parts: readonly Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Reads `length` bytes from `offset` of the archive (a byte range). */
/** Reads `length` bytes from `offset`; `signal` cancels a read no longer wanted. */
export type RangeReader = (
  offset: number,
  length: number,
  signal?: AbortSignal,
) => Promise<Uint8Array>;

export interface Archive {
  header: Header;
  /** The archive's JSON metadata. */
  metadata: unknown;
  /** A tile's bytes as stored, or null when the archive has none; `signal` cancels the tile's
   * read (not a leaf directory's, which is kept for the others). */
  tile(z: number, x: number, y: number, signal?: AbortSignal): Promise<Uint8Array | null>;
  /** TASK-737: where a tile's bytes lie in the archive (from its start), when its directory is at
   * hand (the root, or a leaf directory already read): null when the archive has no such tile,
   * undefined when a leaf directory must be read first (`tile` reads it). */
  locate(z: number, x: number, y: number): { offset: number; length: number } | null | undefined;
}

/**
 * An archive read by byte ranges: the first 16 KiB (header and root directory), the metadata
 * (from those bytes when it lies in them), then a tile with one range (two through a leaf
 * directory, each leaf read once and kept).
 */
export async function openArchive(
  read: RangeReader,
  gunzip: (bytes: Uint8Array) => Promise<Uint8Array>,
): Promise<Archive> {
  const first = await read(0, FIRST_BYTES);
  const header = decodeHeader(first);
  if (header.internalCompression !== COMPRESSION_GZIP && header.internalCompression !== 1)
    throw new Error(`PMTiles: internal compression ${header.internalCompression} not read here`);
  const inflate = (bytes: Uint8Array) =>
    header.internalCompression === COMPRESSION_GZIP ? gunzip(bytes) : Promise.resolve(bytes);
  const slice = async (offset: number, length: number) =>
    offset + length <= first.length
      ? first.subarray(offset, offset + length)
      : read(offset, length);
  const root = decodeDirectory(
    await inflate(first.subarray(header.rootOffset, header.rootOffset + header.rootLength)),
  );
  const metadata: unknown = header.metadataLength
    ? JSON.parse(
        new TextDecoder().decode(
          await inflate(await slice(header.metadataOffset, header.metadataLength)),
        ),
      )
    : {};
  const leaves = new Map<number, Promise<Entry[]>>();
  const leavesRead = new Map<number, Entry[]>();
  return {
    header,
    metadata,
    locate(z, x, y) {
      const id = zxyToTileId(z, x, y);
      let entries = root;
      for (let depth = 0; depth < 4; depth++) {
        const e = findEntry(entries, id);
        if (!e) return null;
        if (e.runLength > 0) return { offset: header.dataOffset + e.offset, length: e.length };
        const leaf = leavesRead.get(header.leafOffset + e.offset);
        if (!leaf) return undefined;
        entries = leaf;
      }
      throw new Error('PMTiles: directories nested too deep');
    },
    async tile(z, x, y, signal) {
      const id = zxyToTileId(z, x, y);
      let entries = root;
      for (let depth = 0; depth < 4; depth++) {
        const e = findEntry(entries, id);
        if (!e) return null;
        if (e.runLength > 0) return read(header.dataOffset + e.offset, e.length, signal);
        const at = header.leafOffset + e.offset;
        let leaf = leaves.get(at);
        if (!leaf) {
          leaf = read(at, e.length)
            .then(inflate)
            .then(decodeDirectory)
            .then((read) => (leavesRead.set(at, read), read));
          leaves.set(at, leaf);
        }
        entries = await leaf;
      }
      throw new Error('PMTiles: directories nested too deep');
    },
  };
}
