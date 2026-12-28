import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeoReference } from '../../src/geo/projection';
import { createFileCache } from '../../src/tiled/file-cache';
import { globalGrid, keyOf, tileSquare } from '../../src/tiled/grid';
import { writeArchive } from '../../src/tiled/pmtiles';
import {
  openSource,
  PACK_KIND,
  RELEASE_KIND,
  RELEASE_VERSION,
  type Extension,
  type PackFile,
  type ReleaseFile,
} from '../../src/tiled/release';

// TASK-584 (docs/decisions/2026-12-26-fetch-once.md): in one page session each byte range of the
// tile host is asked for once. The page's readers all go through the one source (release.ts): the
// traffic's core (read for the worker), the packs' and the join's archives, and the layers' side
// files (`LayerViewContext.files`: the trains' and the airport's), which their views let go of and
// ask for again. The traffic, trains and airport are registered as Frankfurt registers them
// (release.ts `Extension`): its release (version 2) names their folders `join.traffic`, `.trains`
// and `.airport`.

const EXTENSIONS: Extension[] = [
  {
    name: 'traffic',
    mount: '',
    isPath: (p) => p === 'manifest.json' || p === 'core.bin.gz' || /^(map|cells|day)\//.test(p),
    credits: 'manifest.json',
  },
  // A2's whole day of both is some 6.6 MB (the airport's 24 hours 3.1 MB, the trains' 501
  // geometry tiles 3.4 MB): 8 MB kept between them.
  { name: 'trains', mount: 'trains/', priorityClass: 4, keepBytes: 4e6 },
  { name: 'airport', mount: 'airport/', priorityClass: 2, keepBytes: 4e6 },
];

const gzip = (b: Uint8Array) => new Uint8Array(gzipSync(b));
const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const geo = createGeoReference({ lon: 8.68, lat: 50.11 });
const grid = globalGrid(geo);
const BASE = 'http://tiles.test/a2/';

/** A host serving `files` with byte ranges, counting each `path range` asked for. */
function host(files: Map<string, Uint8Array>) {
  const asked = new Map<string, number>();
  vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
    const path = String(input).slice(BASE.length);
    const range = (init?.headers as Record<string, string> | undefined)?.Range ?? '';
    const key = `${path} ${range}`;
    asked.set(key, (asked.get(key) ?? 0) + 1);
    const bytes = files.get(path);
    if (!bytes) return new Response('Not found', { status: 404 });
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!m) return new Response(bytes.slice());
    const end = Math.min(Number(m[2]), bytes.length - 1);
    return new Response(bytes.slice(Number(m[1]), end + 1), { status: 206 });
  });
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

/** A release of one shard (a pack with a `3d` archive of two near tiles), a join with the coarse
 * stand-ins and a far layer, the traffic, the trains (an index and four geometry tiles) and the
 * airport (a manifest and three hours). */
function release() {
  const files = new Map<string, Uint8Array>();
  const shard = { z: 10, x: 536, y: 346 };
  const x16 = shard.x * 64,
    y16 = shard.y * 64;
  const near = [
    { z: 16, x: x16 + 10, y: y16 + 20 },
    { z: 16, x: x16 + 11, y: y16 + 20 },
  ].map((t) => ({ ...t, data: gzip(json({ t: keyOf(t) })) }));
  const meta = (
    layer: string,
    kind: string,
    list: typeof near,
    key: (t: (typeof near)[0]) => string,
  ) => ({
    layer,
    grid: kind,
    zoom: list[0]!.z,
    tiles: Object.fromEntries(list.map((t) => [key(t), { bytes: t.data.length }])),
  });
  const dir = `packs/10-536-346.test/`;
  files.set(
    `${dir}3d.pmtiles`,
    writeArchive(
      near,
      meta('3d', 'near', near, (t) => `${t.x}_${t.y}`),
      gzip,
      [0, 0, 1, 1],
    ),
  );
  const archive = { file: '3d.pmtiles', grid: 'near', zoom: 16, level: 0, tiles: 2, missing: 0 };
  const pack = {
    kind: PACK_KIND,
    version: RELEASE_VERSION,
    format: 2,
    shard: keyOf(shard),
    place: 'test',
    frame: geo,
    grid,
    range: { x0: x16, y0: y16, x1: x16 + 63, y1: y16 + 63 },
    builder: 'b',
    input: 'i',
    osm: { snapshot: null },
    terrain: false,
    complete: true,
    archives: { '3d': { ...archive, bytes: 0, tileBytes: 0, sha256: '' } },
    interfaces: null,
  } as PackFile;
  files.set(`${dir}pack.json`, json(pack));
  // The join: coarse stand-ins (keyed z/x/y) and the far layer's tiles.
  const coarse = [{ z: 10, x: shard.x, y: shard.y, data: gzip(json({ coarse: 1 })) }];
  files.set(
    'join/coarse.c.pmtiles',
    writeArchive(
      coarse,
      meta('coarse', 'coarse', coarse, (t) => `${t.z}/${t.x}/${t.y}`),
      gzip,
      [0, 0, 1, 1],
    ),
  );
  const far = [{ z: 14, x: x16 / 4 + 2, y: y16 / 4 + 5, data: gzip(json({ far: 1 })) }];
  files.set(
    'join/far.f.pmtiles',
    writeArchive(
      far,
      meta('far', 'far', far, (t) => `${t.x}-${t.y}`),
      gzip,
      [0, 0, 1, 1],
    ),
  );
  files.set('traffic/t/core.bin.gz', gzip(json({ core: 1 })));
  files.set('traffic/t/manifest.json', json({ place: 'test' }));
  const geoKeys = ['1_1', '1_2', '2_1', '2_2'];
  files.set('trains/r/index.bin.gz', gzip(json({ index: 1 })));
  for (const k of geoKeys) files.set(`trains/r/geo/${k}.bin.gz`, gzip(json({ geo: k })));
  const hours = ['06', '07', '08'];
  files.set(
    'airport/a/manifest.json',
    json({ hours: Object.fromEntries(hours.map((h) => [h, 1])) }),
  );
  for (const h of hours) files.set(`airport/a/${h}.bin.gz`, gzip(json({ hour: h })));
  const corner = tileSquare(grid, 16, x16, y16);
  const rel: ReleaseFile = {
    kind: RELEASE_KIND,
    version: RELEASE_VERSION,
    format: 2,
    place: 'test',
    frame: geo,
    grid,
    builder: 'b',
    osm: { snapshot: null },
    terrain: false,
    levels: [16, 14, 12, 10, 8],
    layers: {
      '3d': { grid: 'near', zoom: 16, level: 0 },
      far: { grid: 'far', zoom: 14, level: 1 },
    },
    meshes: { kinds: { near: 'n', far: 'f' }, near: ['surfaces'], far: ['farRoads'] },
    view: {
      zoom: 16,
      first: [x16, y16],
      cols: 64,
      rows: 64,
      origin: { x: corner.minX, z: corner.minY },
    },
    packs: [{ shard: keyOf(shard), path: dir, sha256: '', complete: true }],
    join: {
      traffic: { path: 'traffic/t/', sha256: '', files: 2 },
      coarse: { path: 'join/coarse.c.pmtiles', sha256: '', tiles: 1 },
      layers: { far: { path: 'join/far.f.pmtiles', sha256: '', tiles: 1 } },
      trains: { path: 'trains/r/', sha256: '', files: 5 },
      airport: { path: 'airport/a/', sha256: '', files: 4 },
    },
  };
  files.set('releases/r1.json', json(rel));
  files.set('current.json', json({ release: 'releases/r1.json' }));
  return { files, corner, geoKeys, hours, near, far };
}

describe('T584: each byte range once a session', () => {
  it('reads every file and range of a session from the host once', async () => {
    const { files, corner, geoKeys, hours, near, far } = release();
    const asked = host(files);
    const source = await openSource(BASE);
    for (const ext of EXTENSIONS) source.register(ext);
    // The page's start: the core for the worker, the traffic's manifest, the camera's packs.
    expect(await source.bytes('core.bin.gz')).toEqual(files.get('traffic/t/core.bin.gz'));
    await source.json('manifest.json');
    source.want(corner.minX + 100, corner.minY + 100, 1000);
    expect(await source.bytes('3d/10_20.bin.gz')).toEqual(near[0]!.data);
    expect(await source.bytes('layers/far/2-5.bin.gz')).toEqual(far[0]!.data);
    expect(await source.bytes('3d/11_20.bin.gz')).toEqual(near[1]!.data);
    // The layers' side files, as the trains' and the airport's views ask: the trains' tiles
    // several at once, let go out of reach and asked for again on the way back; the airport's
    // hours through the day and round again.
    const side = async () => {
      await Promise.all([
        source.bytes('trains/index.bin.gz'),
        ...geoKeys.map((k) => source.bytes(`trains/geo/${k}.bin.gz`)),
        source.bytes(`trains/geo/${geoKeys[0]}.bin.gz`),
      ]);
      await source.bytes('airport/manifest.json');
      for (const h of hours) await source.bytes(`airport/${h}.bin.gz`);
    };
    await side();
    await side();
    expect(await source.bytes('airport/07.bin.gz')).toEqual(files.get('airport/a/07.bin.gz'));
    expect(source.stats().error).toBeNull();
    const twice = [...asked].filter(([, n]) => n > 1).map(([k]) => k);
    expect(twice).toEqual([]);
    // Each file the session read: the pointer, the release, the pack, its archive's opening and
    // its tiles' ranges, the join's openings and tile, the traffic's two files and the side files.
    expect(asked.has('current.json ')).toBe(true);
    expect([...asked.keys()].filter((k) => k.startsWith('trains/'))).toHaveLength(5);
    expect([...asked.keys()].filter((k) => k.startsWith('airport/'))).toHaveLength(4);
    expect(source.stats().files).toMatchObject({ reads: 9, dropped: 0, files: 9 });
  });

  it('answers a file asked while it is read, and lets the least recently used go past its cap', async () => {
    const reads: string[] = [];
    const read = async (path: string) => {
      reads.push(path);
      await new Promise((resolve) => setTimeout(resolve, 1));
      return new Uint8Array(path === 'big' ? 60 : 40);
    };
    const cache = createFileCache(read, 100);
    // Asked twice at once: one read.
    const [a1, a2] = await Promise.all([cache.bytes('a'), cache.bytes('a')]);
    expect(a1).toBe(a2);
    await cache.bytes('b');
    // a used again, so b is the least recently used when the cap is passed.
    await cache.bytes('a');
    await cache.bytes('big');
    expect(cache.stats()).toMatchObject({ reads: 3, hits: 2, dropped: 1, bytes: 100, files: 2 });
    await cache.bytes('a');
    await cache.bytes('b');
    expect(reads).toEqual(['a', 'b', 'big', 'b']);
  });

  it('forgets a failed read, so the next ask reads again', async () => {
    let fail = true;
    const cache = createFileCache(async () => {
      if (fail) throw new Error('refused');
      return new Uint8Array(4);
    }, 100);
    await expect(cache.bytes('x')).rejects.toThrow('refused');
    fail = false;
    expect(await cache.bytes('x')).toHaveLength(4);
    expect(cache.stats()).toMatchObject({ reads: 2, files: 1 });
  });
});
