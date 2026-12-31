import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  decodeDirectory,
  encodeDirectory,
  FIRST_BYTES,
  openArchive,
  writeArchive,
  zxyToTileId,
  type ArchiveTile,
} from './pmtiles';

const gzip = (bytes: Uint8Array) => new Uint8Array(gzipSync(bytes, { level: 9 }));

/** A seeded byte source (xorshift). */
function bytesOf(seed: number, length: number) {
  const out = new Uint8Array(length);
  let s = seed | 1;
  for (let i = 0; i < length; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    out[i] = s & 0xff;
  }
  return out;
}

/** The archive read by ranges from its bytes, counting the reads. */
async function open(archive: Uint8Array) {
  const reads: [number, number][] = [];
  const opened = await openArchive(
    async (offset, length) => {
      reads.push([offset, length]);
      return archive.slice(offset, Math.min(archive.length, offset + length));
    },
    async (bytes) => gunzipSync(bytes),
  );
  return { opened, reads };
}

describe('PMTiles', () => {
  it('numbers tiles as the spec does (Hilbert order by zoom)', () => {
    expect(zxyToTileId(0, 0, 0)).toBe(0);
    expect([
      zxyToTileId(1, 0, 0),
      zxyToTileId(1, 0, 1),
      zxyToTileId(1, 1, 1),
      zxyToTileId(1, 1, 0),
    ]).toEqual([1, 2, 3, 4]);
    expect(zxyToTileId(2, 0, 0)).toBe(5);
    expect(zxyToTileId(12, 3423, 1763)).toBe(19078479);
    // Every z16 tile of a block gets its own id.
    const ids = new Set<number>();
    for (let x = 34700; x < 34732; x++)
      for (let y = 21000; y < 21032; y++) ids.add(zxyToTileId(16, x, y));
    expect(ids.size).toBe(32 * 32);
  });

  it('writes a directory that reads back', () => {
    const entries = [
      { tileId: 5, offset: 0, length: 10, runLength: 1 },
      { tileId: 6, offset: 10, length: 7, runLength: 2 },
      { tileId: 9, offset: 0, length: 10, runLength: 1 },
      { tileId: 1000, offset: 17, length: 300, runLength: 1 },
    ];
    expect(decodeDirectory(encodeDirectory(entries))).toEqual(entries);
  });

  it('gives every tile back by byte ranges, equal contents stored once', async () => {
    const tiles: ArchiveTile[] = [];
    for (let k = 0; k < 300; k++)
      tiles.push({
        z: 16,
        x: 34700 + (k % 20),
        y: 21000 + Math.floor(k / 20),
        data: bytesOf(k + 1, 40 + (k % 37)),
      });
    tiles.push({ z: 14, x: 8675, y: 5250, data: bytesOf(999, 500) });
    // Two tiles with the same bytes as the first.
    tiles.push({ z: 16, x: 34800, y: 21100, data: tiles[0]!.data.slice() });
    tiles.push({ z: 16, x: 34801, y: 21100, data: tiles[0]!.data.slice() });
    const metadata = { layer: 'test', tiles: { a: 1 } };
    const archive = writeArchive(tiles.slice().reverse(), metadata, gzip, [10.4, 53.7, 10.9, 54]);
    const { opened, reads } = await open(archive);
    expect(opened.metadata).toEqual(metadata);
    expect(opened.header.addressed).toBe(tiles.length);
    expect(opened.header.contents).toBe(tiles.length - 2);
    expect(opened.header.minZoom).toBe(14);
    expect(opened.header.maxZoom).toBe(16);
    expect(reads).toEqual([[0, FIRST_BYTES]]);
    for (const t of tiles) expect(await opened.tile(t.z, t.x, t.y)).toEqual(t.data);
    // TASK-737: where each lies, from the root alone.
    for (const t of tiles) {
      const at = opened.locate(t.z, t.x, t.y)!;
      expect(archive.subarray(at.offset, at.offset + at.length)).toEqual(t.data);
    }
    expect(opened.locate(16, 1, 1)).toBeNull();
    expect(await opened.tile(16, 1, 1)).toBeNull();
    expect(await opened.tile(15, 17350, 10500)).toBeNull();
    // The same tiles in another order make the same bytes.
    expect(writeArchive(tiles, metadata, gzip, [10.4, 53.7, 10.9, 54])).toEqual(archive);
  });

  it('puts the directory in leaves when the root does not fit in the first 16 KiB', async () => {
    const tiles: ArchiveTile[] = [];
    // Scattered tiles of scattered lengths: a directory that compresses poorly.
    const taken = new Set<string>();
    for (let k = 0; tiles.length < 12_000; k++) {
      const x = 30000 + ((k * 7919) % 5003),
        y = 20000 + ((k * 104_729) % 4999);
      if (taken.has(`${x},${y}`)) continue;
      taken.add(`${x},${y}`);
      tiles.push({ z: 16, x, y, data: bytesOf(k + 7, 1 + ((k * 7907) % 300)) });
    }
    const archive = writeArchive(tiles, {}, gzip, [0, 0, 1, 1]);
    const { opened, reads } = await open(archive);
    expect(opened.header.leafLength).toBeGreaterThan(0);
    // TASK-737: a tile behind a leaf not yet read is not located; once read, it is.
    const t0 = tiles[0]!;
    expect(opened.locate(t0.z, t0.x, t0.y)).toBeUndefined();
    for (let k = 0; k < tiles.length; k += 997) {
      const t = tiles[k]!;
      expect(await opened.tile(t.z, t.x, t.y)).toEqual(t.data);
      const at = opened.locate(t.z, t.x, t.y)!;
      expect(archive.subarray(at.offset, at.offset + at.length)).toEqual(t.data);
    }
    expect(await opened.tile(16, 29999, 20000)).toBeNull();
    // Each leaf read once.
    const leafReads = reads.filter(
      ([o]) => o >= opened.header.leafOffset && o < opened.header.dataOffset,
    );
    expect(new Set(leafReads.map(([o]) => o)).size).toBe(leafReads.length);
  });
});
