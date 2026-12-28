import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { archiveGroup, decodeOpenBundle, encodeOpenBundle, openingRanges } from './pack-open';
import { FIRST_BYTES, openArchive, writeArchive } from './pmtiles';

const gzip = (bytes: Uint8Array) => new Uint8Array(gzipSync(bytes, { level: 9 }));
const gunzip = async (bytes: Uint8Array) => new Uint8Array(gunzipSync(bytes));

describe('pack openings', () => {
  it('groups an archive by its grid, the every-level layers with the coarse levels', () => {
    const everyLevel = new Set(['coarse', 'airfield']);
    expect(archiveGroup('coarse', undefined, everyLevel)).toBe('coarse');
    expect(archiveGroup('airfield', 'ground', everyLevel)).toBe('coarse');
    expect(archiveGroup('airport', 'ground', everyLevel)).toBe('detail');
    expect(archiveGroup('rail-near', 'near', everyLevel)).toBe('near');
    // A place without an airfield layer passes only the coarse levels.
    expect(archiveGroup('airfield', 'ground', new Set(['coarse']))).toBe('detail');
  });

  it("opens an archive from its group's bundle, tiles past the opening from the archive", async () => {
    // One large tile: the archive's data reaches past its opening's first bytes.
    const big = new Uint8Array(40_000).map((_, i) => (i * 31) & 0xff);
    const archive = writeArchive(
      [
        { z: 16, x: 34_700, y: 21_000, data: new Uint8Array([1, 2, 3]) },
        { z: 16, x: 34_701, y: 21_000, data: big },
      ],
      { layer: 'test' },
      gzip,
      [8, 50, 9, 51],
    );
    const parts = openingRanges(archive.subarray(0, FIRST_BYTES), archive.length).map(
      ([o, l]) => [o, archive.slice(o, o + l)] as [number, Uint8Array],
    );
    const bundle = decodeOpenBundle(
      encodeOpenBundle({ test: { file: 'test.pmtiles', size: archive.length, parts } }),
    );
    expect(bundle.archives.get('test')).toMatchObject({
      file: 'test.pmtiles',
      size: archive.length,
    });
    const fallback: [number, number][] = [];
    const opened = await openArchive(
      bundle.reader('test', async (offset, length) => {
        fallback.push([offset, length]);
        return archive.slice(offset, offset + length);
      }),
      gunzip,
    );
    expect(opened.metadata).toEqual({ layer: 'test' });
    expect(await opened.tile(16, 34_700, 21_000)).toEqual(new Uint8Array([1, 2, 3]));
    expect(fallback).toEqual([]);
    expect(await opened.tile(16, 34_701, 21_000)).toEqual(big);
    expect(fallback.length).toBe(1);
  });

  it('refuses a bundle of another kind or version', () => {
    const json = new TextEncoder().encode(
      JSON.stringify({ kind: 'cityflows-pack-open', version: 2 }),
    );
    const bytes = new Uint8Array(4 + json.length);
    new DataView(bytes.buffer).setUint32(0, json.length, true);
    bytes.set(json, 4);
    expect(() => decodeOpenBundle(bytes)).toThrow(/Not a pack opening bundle/);
  });
});
