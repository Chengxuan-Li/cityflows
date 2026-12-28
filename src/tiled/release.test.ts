import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeoReference, lonLatToLocal } from '../geo/projection';
import { globalGrid, keyOf, tileSquare, worldFrame, type FrameId } from './grid';
import { archiveGroup, encodeOpenBundle, openingRanges } from './pack-open';
import { FIRST_BYTES, writeArchive } from './pmtiles';
import {
  openSource,
  PACK_KIND,
  RELEASE_KIND,
  RELEASE_VERSION,
  WHOLE_FILE,
  type Extension,
  type PackFile,
  type ReleaseFile,
  type SourceOptions,
} from './release';

// Large regions, Stage 1: the tiled page reads a release (current.json, the release, packs of
// PMTiles archives) as it reads a place's folder: the same paths, the manifests filled in as the
// packs open round the camera, each tile read by byte ranges from its shard's archive.

const gzip = (b: Uint8Array) => new Uint8Array(gzipSync(b));
const geo = createGeoReference({ lon: 10.7, lat: 53.868 });
const grid = globalGrid(geo);
const BASE = 'http://tiles.test/region/';

/** A host serving `files` (by path under BASE), with byte ranges; the requests it saw. */
function host(files: Map<string, Uint8Array>) {
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
    const path = String(input).slice(BASE.length);
    const bytes = files.get(path);
    const range = (init?.headers as Record<string, string> | undefined)?.Range;
    seen.push(range ? `${path} ${range}` : path);
    if (!bytes) return new Response('Not found', { status: 404 });
    const m = range && /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!m) return new Response(bytes.slice());
    const end = Math.min(Number(m[2]), bytes.length - 1);
    return new Response(bytes.slice(Number(m[1]), end + 1), { status: 206 });
  });
  return seen;
}

afterEach(() => vi.unstubAllGlobals());

/** An app's traffic, as Frankfurt registers it: files at the folder's root, fetched beside the
 * queue, its manifest's notices. Release version 2 names its folder `join.traffic`. */
const TRAFFIC: Extension = {
  name: 'traffic',
  mount: '',
  isPath: (p) => p === 'manifest.json' || p === 'core.bin.gz' || /^(map|cells|day)\//.test(p),
  credits: 'manifest.json',
};

/** The source at BASE with the traffic registered. */
async function open(options?: SourceOptions) {
  const source = await openSource(BASE, options);
  source.register(TRAFFIC);
  return source;
}

const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));

/** Two shards side by side, each a pack with a `3d` archive of two z16 tiles and a `ground`
 * layer's of one z14 tile. */
function release() {
  const files = new Map<string, Uint8Array>();
  const shards = [
    { z: 10, x: 542, y: 329 },
    { z: 10, x: 543, y: 329 },
  ];
  const packs: ReleaseFile['packs'] = [];
  const tiles: Record<string, Uint8Array> = {};
  for (const shard of shards) {
    const x16 = shard.x * 64,
      y16 = shard.y * 64;
    const near = [
      { z: 16, x: x16 + 10, y: y16 + 20 },
      { z: 16, x: x16 + 11, y: y16 + 20 },
    ].map((t) => ({ ...t, data: gzip(json({ t: keyOf(t) })) }));
    const ground = [{ z: 14, x: x16 / 4 + 2, y: y16 / 4 + 5 }].map((t) => ({
      ...t,
      data: gzip(json({ t: keyOf(t) })),
    }));
    for (const t of [...near, ...ground]) tiles[keyOf(t)] = t.data;
    const box = (z: number, x: number, y: number) => {
      const s = tileSquare(grid, z, x, y);
      return { min: [s.minX, 0, s.minY], max: [s.maxX, 12, s.maxY] };
    };
    const meta = (layer: string, kind: string, list: typeof near, sep: string) => ({
      layer,
      grid: kind,
      zoom: list[0]!.z,
      tiles: Object.fromEntries(
        list.map((t) => [`${t.x}${sep}${t.y}`, { bytes: t.data.length, box: box(t.z, t.x, t.y) }]),
      ),
    });
    const dir = `packs/${shard.z}-${shard.x}-${shard.y}.test/`;
    files.set(
      `${dir}3d.pmtiles`,
      writeArchive(near, meta('3d', 'near', near, '_'), gzip, [0, 0, 1, 1]),
    );
    files.set(
      `${dir}ground.pmtiles`,
      writeArchive(ground, meta('ground', 'ground', ground, '-'), gzip, [0, 0, 1, 1]),
    );
    const archive = (file: string, zoom: number, kind: 'near' | 'ground') => ({
      file,
      grid: kind,
      zoom,
      level: zoom === 16 ? 0 : 1,
      tiles: 1,
      missing: 0,
      bytes: 0,
      tileBytes: 0,
      sha256: '',
    });
    const pack: PackFile = {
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
      archives: {
        '3d': archive('3d.pmtiles', 16, 'near'),
        ground: archive('ground.pmtiles', 14, 'ground'),
      },
      interfaces: null,
    };
    files.set(`${dir}pack.json`, json(pack));
    packs.push({ shard: keyOf(shard), path: dir, sha256: '', complete: true });
  }
  const first: [number, number] = [shards[0]!.x * 64, shards[0]!.y * 64];
  const corner = tileSquare(grid, 16, first[0], first[1]);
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
      ground: { grid: 'ground', zoom: 14, level: 1 },
    },
    meshes: { kinds: { near: 'n', far: 'f' }, near: ['surfaces'], far: ['farRoads'] },
    view: { zoom: 16, first, cols: 128, rows: 64, origin: { x: corner.minX, z: corner.minY } },
    packs,
    join: { traffic: { path: 'traffic/abc/', sha256: '', files: 2 } },
  };
  files.set('releases/r1.json', json(rel));
  files.set('current.json', json({ release: 'releases/r1.json' }));
  files.set(
    'traffic/abc/manifest.json',
    json({ place: 'test', credits: [{ text: 'from the traffic', url: '' }] }),
  );
  files.set('traffic/abc/core.bin.gz', gzip(json({ core: 1 })));
  return { files, tiles, shards, corner };
}

describe('tiled region: a release', () => {
  it('asks again when the host refuses for a moment (a rate limit, a server error)', async () => {
    const { files, tiles, shards, corner } = release();
    const seen = host(files);
    const serve = globalThis.fetch;
    // Each path's (and range's) first read is refused: 429 for the json and archives, else 503.
    const refused = new Set<string>();
    vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
      const path = String(input).slice(BASE.length);
      const key = `${path} ${(init?.headers as Record<string, string> | undefined)?.Range ?? ''}`;
      if (files.has(path) && !refused.has(key)) {
        refused.add(key);
        return new Response('', { status: /\.(pmtiles|json)$/.test(path) ? 429 : 503 });
      }
      return serve(input, init);
    });
    // current.json refused once is still a release, not a place folder.
    const source = await open();
    expect(source.lazy).toBe(true);
    source.want(corner.minX + 5000, corner.minY + 5000, 1000);
    const t = { z: 16, x: shards[0]!.x * 64 + 11, y: shards[0]!.y * 64 + 20 };
    expect(await source.bytes('3d/11_20.bin.gz')).toEqual(tiles[keyOf(t)]);
    expect(await source.bytes('core.bin.gz')).toEqual(files.get('traffic/abc/core.bin.gz'));
    expect(source.stats().error).toBeNull();
    // A missing file is not asked again.
    const before = seen.length;
    await expect(source.bytes('3d/12_20.bin.gz')).rejects.toThrow(/404/);
    expect(seen.length - before).toBeLessThanOrEqual(1);
  }, 20000);

  it('opens its packs round the camera and reads their tiles by byte ranges', async () => {
    const { files, tiles, shards, corner } = release();
    const seen = host(files);
    const source = await open();
    expect(source.lazy).toBe(true);
    // The traffic from the join's folder.
    expect(await source.json('manifest.json')).toEqual({
      place: 'test',
      credits: [{ text: 'from the traffic', url: '' }],
    });
    expect(await source.bytes('core.bin.gz')).toEqual(files.get('traffic/abc/core.bin.gz'));
    // The notices: the release's own, else its traffic manifest's.
    expect(await source.credits()).toEqual([{ text: 'from the traffic', url: '' }]);
    // The manifests are there at once, empty until a pack opens.
    const m = (await source.json<{ near: Record<string, unknown>; tileM: number }>(
      '3d-manifest.json',
    ))!;
    const ground = (await source.json<{ tiles: Record<string, unknown> }>(
      'layers/ground/manifest.json',
    ))!;
    expect(m.tileM).toBe(grid.tileM);
    expect(Object.keys(m.near)).toEqual([]);
    expect(await source.json('layers/water/manifest.json')).toBeNull();
    // The camera over the first shard: only its pack opens.
    // (Its detailed archives and its coarse ones, of which it has none, open apart; each layer's
    // tiles are known as its archive opens.)
    const opened = new Promise<void>((resolve) =>
      source.onChange(() => {
        if (Object.keys(m.near).length && Object.keys(ground.tiles).length) resolve();
      }),
    );
    source.want(corner.minX + 5000, corner.minY + 5000, 1000);
    await opened;
    expect(Object.keys(m.near).sort()).toEqual(['10_20', '11_20']);
    expect(Object.keys(ground.tiles)).toEqual(['2-5']);
    expect(source.stats()).toMatchObject({ packs: 2, open: 1 });
    // A tile by the view's key: its archive's bytes, by a byte range.
    const t = { z: 16, x: shards[0]!.x * 64 + 11, y: shards[0]!.y * 64 + 20 };
    expect(await source.bytes('3d/11_20.bin.gz')).toEqual(tiles[keyOf(t)]);
    expect(seen.some((s) => s.startsWith('packs/10-542-329.test/3d.pmtiles bytes='))).toBe(true);
    expect(seen.some((s) => s.endsWith('.pmtiles'))).toBe(false);
    // A tile of the other shard opens its pack first; its keys follow the view's grid.
    const g = { z: 14, x: shards[1]!.x * 16 + 2, y: shards[1]!.y * 16 + 5 };
    expect(await source.bytes('layers/ground/18-5.bin.gz')).toEqual(tiles[keyOf(g)]);
    // Its near layers' archives open apart, when one of their tiles is asked for.
    expect(Object.keys(m.near).sort()).toEqual(['10_20', '11_20']);
    const n = { z: 16, x: shards[1]!.x * 64 + 10, y: shards[1]!.y * 64 + 20 };
    expect(await source.bytes('3d/74_20.bin.gz')).toEqual(tiles[keyOf(n)]);
    expect(Object.keys(m.near).sort()).toEqual(['10_20', '11_20', '74_20', '75_20']);
    // A request no longer wanted when its turn comes is dropped.
    await expect(source.bytes('3d/75_20.bin.gz', () => Infinity)).rejects.toThrow(/skipped/);
    await expect(source.bytes('3d/12_20.bin.gz')).rejects.toThrow(/404/);
  });

  it('reads far layers derived into the join: a layer only there pack by pack, a tile in place of a pack one', async () => {
    const { files, tiles, shards, corner } = release();
    const rel = JSON.parse(new TextDecoder().decode(files.get('releases/r1.json'))) as ReleaseFile;
    // The clumps: a z14 tile in each shard; a second ground tile in the first shard, in place of
    // its pack's.
    const clumps = shards.map((s) => ({ z: 14, x: s.x * 16 + 3, y: s.y * 16 + 4 }));
    const clumpData = clumps.map((t) => ({ ...t, data: gzip(json({ clumps: keyOf(t) })) }));
    const meta = (layer: string, list: typeof clumpData) => ({
      layer,
      grid: layer === 'ground' ? 'ground' : 'far',
      zoom: 14,
      tiles: Object.fromEntries(list.map((t) => [`${t.x}-${t.y}`, { bytes: t.data.length }])),
    });
    files.set(
      'join/vegetation-far.x.pmtiles',
      writeArchive(clumpData, meta('vegetation-far', clumpData), gzip, [0, 0, 1, 1]),
    );
    const g = { z: 14, x: shards[0]!.x * 16 + 2, y: shards[0]!.y * 16 + 5 };
    const ground = [{ ...g, data: gzip(json({ joined: keyOf(g) })) }];
    files.set(
      'join/ground.x.pmtiles',
      writeArchive(ground, meta('ground', ground), gzip, [0, 0, 1, 1]),
    );
    rel.layers['vegetation-far'] = { grid: 'far', zoom: 14, level: 1 };
    rel.join.layers = {
      'vegetation-far': { path: 'join/vegetation-far.x.pmtiles', sha256: '', tiles: 2 },
      ground: { path: 'join/ground.x.pmtiles', sha256: '', tiles: 1 },
    };
    files.set('releases/r1.json', json(rel));
    host(files);
    const source = await open();
    const veg = (await source.json<{ tiles: Record<string, unknown> }>(
      'layers/vegetation-far/manifest.json',
    ))!;
    const known = new Promise<void>((resolve) =>
      source.onChange(() => Object.keys(veg.tiles).length && resolve()),
    );
    source.want(corner.minX + 5000, corner.minY + 5000, 1000);
    await known;
    // Only the open pack's tile is known.
    expect(Object.keys(veg.tiles)).toEqual(['3-4']);
    expect(await source.bytes('layers/vegetation-far/3-4.bin.gz')).toEqual(clumpData[0]!.data);
    // The ground tile from the join, not the pack; the other shard's from its pack.
    expect(await source.bytes('layers/ground/2-5.bin.gz')).toEqual(ground[0]!.data);
    const g2 = { z: 14, x: shards[1]!.x * 16 + 2, y: shards[1]!.y * 16 + 5 };
    expect(await source.bytes('layers/ground/18-5.bin.gz')).toEqual(tiles[keyOf(g2)]);
    expect(source.stats().error).toBeNull();
  });

  it('opens a pack group from its opening bundle in one request, its tiles by ranges', async () => {
    const { files, tiles, shards, corner } = release();
    // The bundles as bench/tiles-pack.ts --open-bundles writes them, named in the release.
    const rel = JSON.parse(new TextDecoder().decode(files.get('releases/r1.json'))) as ReleaseFile;
    for (const p of rel.packs) {
      const pack = JSON.parse(
        new TextDecoder().decode(files.get(`${p.path}pack.json`)),
      ) as PackFile;
      const groups: Record<string, Parameters<typeof encodeOpenBundle>[0]> = {};
      for (const [name, a] of Object.entries(pack.archives)) {
        const bytes = files.get(`${p.path}${a.file}`)!;
        const parts = openingRanges(bytes.subarray(0, FIRST_BYTES), bytes.length).map(
          ([o, l]) => [o, bytes.slice(o, o + l)] as [number, Uint8Array],
        );
        (groups[archiveGroup(name, a.grid, new Set(['coarse']))] ??= {})[name] = {
          file: a.file,
          size: bytes.length,
          parts,
        };
      }
      p.open = {};
      for (const [g, archives] of Object.entries(groups)) {
        files.set(`${p.path}open-${g}.bin`, encodeOpenBundle(archives));
        p.open[g as 'near'] = `open-${g}.bin`;
      }
    }
    files.set('releases/r1.json', json(rel));
    const seen = host(files);
    const source = await open();
    source.want(corner.minX + 5000, corner.minY + 5000, 1000);
    const t = { z: 16, x: shards[0]!.x * 64 + 11, y: shards[0]!.y * 64 + 20 };
    expect(await source.bytes('3d/11_20.bin.gz')).toEqual(tiles[keyOf(t)]);
    const g = { z: 14, x: shards[0]!.x * 16 + 2, y: shards[0]!.y * 16 + 5 };
    expect(await source.bytes('layers/ground/2-5.bin.gz')).toEqual(tiles[keyOf(g)]);
    // No archive's opening read went to the host: only the bundles, then the tiles' ranges.
    expect(seen.filter((r) => /\.pmtiles bytes=0-/.test(r))).toEqual([]);
    expect(seen.some((r) => r.startsWith('packs/10-542-329.test/open-near.bin'))).toBe(true);
    // (These archives are smaller than an opening's first bytes: their tiles come from the bundle
    // too, as a real pack's few-kB layers do.)
    expect(seen.filter((r) => r.includes('.pmtiles'))).toEqual([]);
    // Nor its pack's file: the bundles list their archives.
    expect(seen.filter((r) => r.endsWith('pack.json'))).toEqual([]);
  });

  it('cuts off a whole file a host sends for a range read of a large archive', async () => {
    const { files, shards, corner, tiles } = release();
    host(files);
    const serve = globalThis.fetch;
    // A host that ignores ranges on the archives: whole files, with their length.
    vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
      if (!String(input).endsWith('.pmtiles')) return serve(input, init);
      const whole = files.get(String(input).slice(BASE.length))!;
      return new Response(whole.slice(), { headers: { 'Content-Length': String(whole.length) } });
    });
    const saved = WHOLE_FILE.most;
    try {
      const source = await open();
      source.want(corner.minX + 5000, corner.minY + 5000, 1000);
      // Small archives (within the limit) are read whole, as from a host without ranges.
      const t = { z: 16, x: shards[0]!.x * 64 + 11, y: shards[0]!.y * 64 + 20 };
      expect(await source.bytes('3d/11_20.bin.gz')).toEqual(tiles[keyOf(t)]);
      // Past the limit, the read fails rather than downloading the file.
      WHOLE_FILE.most = 100;
      await expect(source.bytes('3d/74_20.bin.gz')).rejects.toThrow(/without the range/);
    } finally {
      WHOLE_FILE.most = saved;
    }
  }, 20000);

  it('reads a place folder as before where there is no current.json', async () => {
    const files = new Map([
      ['3d-manifest.json', json({ near: { '1_2': {} } })],
      ['3d/1_2.bin.gz', gzip(json({ a: 1 }))],
    ]);
    host(files);
    const source = await open();
    expect(source.lazy).toBe(false);
    expect(await source.json('3d-manifest.json')).toEqual({ near: { '1_2': {} } });
    expect(await source.bytes('3d/1_2.bin.gz')).toEqual(files.get('3d/1_2.bin.gz'));
    expect(await source.json('layers/water/manifest.json')).toBeNull();
    // No traffic manifest: no notices to show (the page shows none rather than failing).
    expect(await source.credits()).toEqual([]);
  });
});

describe('tiled region: a release, shared by the apps', () => {
  /** The release of `release()`, changed by `edit`. */
  function edited(edit: (rel: ReleaseFile, files: Map<string, Uint8Array>) => void) {
    const made = release();
    const rel = JSON.parse(
      new TextDecoder().decode(made.files.get('releases/r1.json')),
    ) as ReleaseFile;
    edit(rel, made.files);
    made.files.set('releases/r1.json', json(rel));
    return made;
  }

  it("reads an app's folders from join.ext under their mounts, kept where asked", async () => {
    const { files } = edited((rel, f) => {
      rel.join.ext = { boards: { path: 'boards/b1/', sha256: '', files: 2 } };
      f.set('boards/b1/index.json', json({ boards: 3 }));
      f.set('boards/b1/12.bin.gz', gzip(json({ hour: 12 })));
    });
    const seen = host(files);
    const source = await open();
    source.register({ name: 'boards', mount: 'boards/', priorityClass: 4, keepBytes: 1e6 });
    source.register({ name: 'missing', mount: 'missing/', priorityClass: 4 });
    expect(source.joined('boards')).toBe(true);
    expect(source.joined('traffic')).toBe(true);
    expect(source.joined('missing')).toBe(false);
    expect(await source.json('boards/index.json')).toEqual({ boards: 3 });
    const hour = files.get('boards/b1/12.bin.gz');
    expect(await source.bytes('boards/12.bin.gz')).toEqual(hour);
    // Kept: asked again, not read again.
    expect(await source.bytes('boards/12.bin.gz')).toEqual(hour);
    expect(seen.filter((r) => r === 'boards/b1/12.bin.gz')).toHaveLength(1);
    expect(source.stats().files).toMatchObject({ reads: 1, hits: 1 });
    // The traffic is not kept: read each time it is asked.
    await source.bytes('core.bin.gz');
    await source.bytes('core.bin.gz');
    expect(seen.filter((r) => r === 'traffic/abc/core.bin.gz')).toHaveLength(2);
    await expect(source.bytes('missing/a.bin.gz')).rejects.toThrow(/has no missing/);
  });

  it('names its frame: the local frame of release version 2, a frame of another kind refused', async () => {
    host(release().files);
    const local = await open();
    expect(local.frame!.id).toEqual({
      kind: 'local-mercator',
      origin: geo.origin,
      scale: geo.scale,
      lattice: 1024,
    });
    expect(local.frame!.grid).toEqual(grid);
    expect(local.frame!.fromLonLat({ lon: 10.71, lat: 53.87 })).toEqual(
      lonLatToLocal(geo, { lon: 10.71, lat: 53.87 }),
    );
    host(edited((rel) => (rel.frame = worldFrame().id)).files);
    expect((await open()).frame!.id).toEqual(worldFrame().id);
    host(edited((rel) => (rel.frame = { kind: 'utm', zone: 32 } as unknown as FrameId)).files);
    await expect(openSource(BASE)).rejects.toThrow(/frame this page does not know/);
    host(edited((rel) => (rel.version = 3)).files);
    await expect(openSource(BASE)).rejects.toThrow(/not a release this page reads/);
  });

  it('opens a layer drawn at every level with the coarse levels, as its entry or the app says', async () => {
    for (const how of ['entry', 'option'] as const) {
      const everyLevel = new Set(['coarse', 'ground']);
      const { files, tiles, shards, corner } = edited((rel, f) => {
        if (how === 'entry') rel.layers.ground!.group = 'coarse';
        for (const p of rel.packs) {
          const pack = JSON.parse(
            new TextDecoder().decode(f.get(`${p.path}pack.json`)),
          ) as PackFile;
          const groups: Record<string, Parameters<typeof encodeOpenBundle>[0]> = {};
          for (const [name, a] of Object.entries(pack.archives)) {
            const bytes = f.get(`${p.path}${a.file}`)!;
            const parts = openingRanges(bytes.subarray(0, FIRST_BYTES), bytes.length).map(
              ([o, l]) => [o, bytes.slice(o, o + l)] as [number, Uint8Array],
            );
            (groups[archiveGroup(name, a.grid, everyLevel)] ??= {})[name] = {
              file: a.file,
              size: bytes.length,
              parts,
            };
          }
          p.open = {};
          for (const [g, archives] of Object.entries(groups)) {
            f.set(`${p.path}open-${g}.bin`, encodeOpenBundle(archives));
            p.open[g as 'near'] = `open-${g}.bin`;
          }
        }
      });
      const seen = host(files);
      const source = await open(how === 'option' ? { everyLevel: ['ground'] } : {});
      // Only the coarse reach takes in the first shard: its ground opens with the coarse group.
      source.want(corner.minX + 5000, corner.minY + 5000, 0, 1000, 0);
      const g = { z: 14, x: shards[0]!.x * 16 + 2, y: shards[0]!.y * 16 + 5 };
      expect(await source.bytes('layers/ground/2-5.bin.gz')).toEqual(tiles[keyOf(g)]);
      expect(seen.some((r) => r.startsWith('packs/10-542-329.test/open-coarse.bin'))).toBe(true);
      expect(seen.some((r) => r.startsWith('packs/10-542-329.test/open-detail.bin'))).toBe(false);
    }
  });

  it('cancels a tile read in flight once it is no longer wanted', async () => {
    const { files, shards, corner, tiles } = release();
    host(files);
    const serve = globalThis.fetch;
    const aborted: string[] = [];
    // The host holds the near tiles' ranges until the page cancels them.
    vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
      const range = (init?.headers as Record<string, string> | undefined)?.Range ?? '';
      if (!String(input).endsWith('3d.pmtiles') || range.startsWith('bytes=0-'))
        return serve(input, init);
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => {
          aborted.push(String(input).slice(BASE.length));
          reject(new DOMException('aborted', 'AbortError'));
        }),
      );
    });
    const source = await open();
    source.want(corner.minX + 5000, corner.minY + 5000, 1000);
    let priority = 0;
    const read = source.bytes('3d/11_20.bin.gz', () => priority);
    await new Promise((r) => setTimeout(r, 50));
    expect(aborted).toEqual([]);
    priority = Infinity;
    source.reorder();
    await expect(read).rejects.toThrow(/skipped/);
    expect(aborted).toEqual(['packs/10-542-329.test/3d.pmtiles']);
    expect(source.stats().requests.active).toBe(0);
    // A cancelled read is not the host's failure; asked again, it reads.
    vi.stubGlobal('fetch', serve);
    const t = { z: 16, x: shards[0]!.x * 64 + 11, y: shards[0]!.y * 64 + 20 };
    expect(await source.bytes('3d/11_20.bin.gz')).toEqual(tiles[keyOf(t)]);
    expect(source.stats().error).toBeNull();
  });
});
