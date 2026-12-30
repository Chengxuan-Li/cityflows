// Prototype (not for main): the baker's packs (dev/globe/bake-pack.ts): their files and manifest, what gets none,
// and the way of one through the page's source. The facts are a small town, as an archive has them; nothing
// comes over the network.
import { describe, expect, it, vi } from 'vitest';
import { neighbourhood, townReads } from './globe-archive';
import { town } from './globe-town';
import {
  bakePack,
  bakePacks,
  bakeTile,
  hasPackFiles,
  pageOptions,
  readBaked,
  type BakeReads,
  type Maker,
  type PackBakery,
  type PackNews,
  type PackOutcome,
} from '../../dev/globe/bake-pack';
import { packTile } from '../../dev/globe/cache';
import { detailLayers } from '../../dev/globe/detail';
import type { KeptPart } from '../../dev/globe/job-detail';
import { limits } from '../../dev/globe/near-limits';
import { summaryBytes, type Summary } from '../../dev/globe/near-summary';
import { EXTENT, tileKey, type TileId, type Unit } from '../../dev/globe/overture';
import { checkFile, readLayer, readSummaryFile, ROOM } from '../../dev/globe/pack-file';
import { PackSource } from '../../dev/globe/pack-source';
import { worldSheet } from '../../dev/globe/sheets';
import { generatorsOf } from '../../dev/globe/stored';
import {
  BAKER,
  packFiles,
  packForm,
  packPath,
  readManifest,
  sha256,
  worldHash,
  type PackManifest,
  type PageBasis,
} from '../../dev/globe/street-pack';

/** How many of the next imports stop, whether the summary can be cut, and whether the page's half can be built. */
const fails = vi.hoisted(() => ({ imports: 0, summary: false, local: false }));
vi.mock('../../dev/globe/near-city', async (original) => {
  const real = await original<typeof import('../../dev/globe/near-city')>();
  return {
    ...real,
    cityOf: (...args: Parameters<typeof real.cityOf>) => {
      if (fails.local) throw new Error('no local half');
      return real.cityOf(...args);
    },
  };
});
vi.mock('../../src/importers/osm/index', async (original) => {
  const real = await original<typeof import('../../src/importers/osm/index')>();
  return {
    ...real,
    importOsmData: (...args: Parameters<typeof real.importOsmData>) => {
      if (fails.imports-- > 0) throw new TypeError('Cannot read properties of undefined');
      return real.importOsmData(...args);
    },
  };
});
vi.mock('../../dev/globe/near-live', async (original) => {
  const real = await original<typeof import('../../dev/globe/near-live')>();
  return {
    ...real,
    summaryOf: (...args: Parameters<typeof real.summaryOf>) => {
      if (fails.summary) throw new Error('it cannot be cut, in C:\\Users\\somebody\\a.ts');
      return real.summaryOf(...args);
    },
  };
});

/** The parts that were last written of each layer. */
const given = vi.hoisted(() => new Map<string, KeptPart[]>());
vi.mock('../../dev/globe/pack-file', async (original) => {
  const real = await original<typeof import('../../dev/globe/pack-file')>();
  return {
    ...real,
    layerFile: (...args: Parameters<typeof real.layerFile>) => {
      given.set(args[1][0]!.about.name, [...args[1]]);
      return real.layerFile(...args);
    },
  };
});

/** What the generators were last given by the page's job (job-detail.ts) and by the baker of packs, and the
 * summary that the former would have handed over. */
interface Given {
  facts: unknown;
  features: unknown;
  beside: readonly { ref?: string }[] | undefined;
}
const jobs = vi.hoisted(() => ({
  page: undefined as Given | undefined,
  pack: undefined as Given | undefined,
  summary: undefined as Summary | undefined,
}));
vi.mock('../../dev/globe/detail', async (original) => {
  const real = await original<typeof import('../../dev/globe/detail')>();
  return {
    ...real,
    buildDetail: (...args: Parameters<typeof real.buildDetail>) => {
      jobs.pack = { facts: args[1], features: args[2], beside: args[5] };
      return real.buildDetail(...args);
    },
    detailParts: (...args: Parameters<typeof real.detailParts>) => {
      const [frame, facts, features, heightAt, asked, beside, cores] = args;
      jobs.page = { facts, features, beside };
      return real.detailParts(frame, facts, features, heightAt, asked, beside, {
        ...cores,
        handOver: (_, summary) => void (jobs.summary = summary),
      });
    },
  };
});

const here = { z: 14, x: 8549, y: 5695 },
  elsewhere = { z: 14, x: 8203, y: 5450 };
const options = { release: 'a-release', heights: 'synthetic' } as const;
const maker: Maker = { commit: 'abc', clean: true, node: 'v0', heapLimitMb: 1 };
const meshes = packFiles.filter((name) => name !== 'summary');

/** A folder of packs, as the first process keeps one. */
function folder(reads: (tile: TileId) => BakeReads = townReads) {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  /** What was written, in order. */
  const written: string[] = [];
  const news: PackNews[] = [];
  const asked: string[] = [];
  /** What was read of the facts. */
  const themes = new Set<string>();
  const readsOf = (tile: TileId): BakeReads => {
    const { facts, heights } = reads(tile);
    return { heights, facts: (theme, at) => (themes.add(theme), facts(theme, at)) };
  };
  const write = (path: string, bytes: Uint8Array<ArrayBuffer>) => {
    written.push(path);
    files.set(path, bytes);
  };
  const manifest = (tile: TileId) => {
    const bytes = files.get(packPath(tile));
    return bytes && (JSON.parse(new TextDecoder().decode(bytes)) as PackManifest);
  };
  const bakery: PackBakery = {
    found: (tile) => {
      const there = manifest(tile);
      return there && hasPackFiles(there, (file) => files.get(packPath(tile, file))?.length)
        ? there
        : undefined;
    },
    bake: async (tile): Promise<PackOutcome> => {
      asked.push(tileKey(tile));
      return {
        made: await bakePack(tile, options, readsOf(tile), (file, bytes) =>
          write(packPath(tile, file), bytes),
        ),
      };
    },
    keep: (tile, text) => write(packPath(tile), new TextEncoder().encode(text)),
    tell: (one) => void news.push(one),
  };
  const run = (...tiles: TileId[]) => bakePacks(tiles, options, maker, bakery);
  return { files, written, news, asked, themes, manifest, bakery, run };
}

const all = { made: 1, incomplete: 0, past: 0, failed: 0, skipped: 0 };

describe('a baked pack', () => {
  it('is its files and then its manifest, which says what each is and where it came from', async () => {
    const { files, written, manifest, news, run } = folder();
    expect(await run(here)).toEqual(all);
    expect(news).toMatchObject([{ state: 'made', skipped: false, why: [] }]);
    expect(written.at(-1)).toBe('14/8549/5695/manifest.json');
    const { layers, ...about } = manifest(here)!;
    expect(about).toEqual({
      ...{ tile: '14/8549/5695', release: 'a-release', versions: generatorsOf('N') },
      ...{ baker: BAKER, form: packForm, world: await worldHash(), heights: 'synthetic' },
      options: { unit: 'tile', ...pageOptions },
      ...{ commit: 'abc', clean: true, node: 'v0' },
      counts: expect.any(Object),
      ...{ ok: true, errors: [] },
      lanes: expect.arrayContaining([expect.objectContaining({ rule: expect.any(String) })]),
      read: expect.any(Array),
      region: expect.objectContaining({ read: about.read }),
    });
    expect(Object.keys(layers).sort()).toEqual([...packFiles].sort());
    // The town has no bridge.
    expect(layers.bridges).toBeNull();
    for (const name of ['streets', 'ground', 'rail', 'summary'] as const) {
      const record = layers[name]!;
      const bytes = files.get(packPath(here, record.file))!;
      expect(record).toMatchObject({
        file: `${name}.pack`,
        ...{ bytes: bytes.length, sha256: await sha256(bytes) },
        form: name === 'summary' ? 'summary' : 'linked',
      });
      const { data, note } = record.sources;
      expect(data.map((source) => source.name)).toEqual([
        'OpenStreetMap',
        'Overture Maps Foundation',
      ]);
      expect(JSON.stringify(data)).not.toMatch(/building/i);
      expect(note).toContain('not for publication');
    }
    expect(files.size).toBe(5);
  });

  it('holds what the page’s own job builds of a tile with neighbours, but for the footbridges', async () => {
    given.clear();
    const { files, run } = folder(neighbourhood);
    expect(await run(here)).toEqual(all);
    const own = new Map<string, Uint8Array<ArrayBuffer>>();
    await bakeTile(here, { ...options, layers: meshes }, neighbourhood(here), (file, bytes) =>
      own.set(file, bytes),
    );
    expect([...given.keys()]).toEqual(['streets', 'ground', 'rail', 'bridges']);
    for (const [name, parts] of given) {
      // Both in the form of cache.ts, whose steps `bakeTile` has rounded to.
      const [ours, pages] = [await packTile(here, { parts }), own.get(`${name}.pack`)!];
      const all = await readBaked(pages);
      const hosted = all.parts.filter(({ about }) => name !== 'bridges' || !about.rest);
      expect((await readBaked(ours)).parts, name).toEqual(hosted);
    }
    // The same was read for both, of the neighbour too, but for the buildings.
    expect(jobs.page!.beside!.map(({ ref }) => ref)).toEqual(['osm:way/960', 'osm:way/961']);
    expect(jobs.pack).toEqual({ facts: jobs.page!.facts, features: [], beside: [] });
    // And the summary is what the page's job would hand over.
    const summary = await readSummaryFile(files.get(packPath(here, 'summary.pack'))!);
    expect(Buffer.compare(summaryBytes(summary), summaryBytes(jobs.summary!))).toBe(0);
  });

  it('has no word of a building: none is read for it, nor is the half made that goes by them', async () => {
    fails.local = true;
    const { manifest, themes, run } = folder(neighbourhood);
    expect(await run(here)).toEqual(all);
    fails.local = false;
    expect([...themes].sort()).toEqual(['base', 'transportation']);
    const { counts } = manifest(here)!;
    // What the page counts is of its half: both together are what a tile has that is built at once.
    const whole = await bakeTile(
      here,
      { ...options, layers: detailLayers },
      neighbourhood(here),
      () => undefined,
    );
    const others = Object.keys(whole.counts).filter((name) => !(name in counts));
    expect(others).toEqual(expect.arrayContaining(['buildings', 'trees', 'roads', 'features']));
    for (const [name, count] of Object.entries(counts))
      expect(whole.counts[name], name).toBe(count);
  });

  it('is the same each time, its manifest too, whatever was baked in between', async () => {
    const first = folder(),
      second = folder();
    await first.run(here);
    await second.run(elsewhere, here);
    for (const [path, bytes] of first.files)
      expect(Buffer.compare(bytes, second.files.get(path)!), path).toBe(0);
    expect([...second.files.keys()].filter((path) => path.startsWith('14/8549/')).sort()).toEqual(
      [...first.files.keys()].sort(),
    );
  });

  it('is there for a tile without a street, and holds no layer that is empty', async () => {
    const { manifest, files, run } = folder((tile) => {
      const made = town(tile);
      made.facts.segments = [];
      made.facts.connectors = [];
      return townReads(tile, made);
    });
    expect(await run(here)).toEqual(all);
    const { layers, counts } = manifest(here)!;
    expect(counts.roadless).toBe(1);
    expect(layers).toMatchObject({ streets: null, rail: null, bridges: null });
    expect(layers.ground).not.toBeNull();
    expect(files.size).toBe(3);
  });

  it('has no footbridge, and is there where that is all there is of bridges', async () => {
    given.clear();
    const reads = (tile: TileId) => {
      const made = town(tile);
      const at = (x: number, y: number): Unit => [tile.x * EXTENT + x, tile.y * EXTENT + y];
      made.facts.segments.push({
        ...{ id: 'gers-w910', type: 2, crosses: false },
        geometry: [[at(2100, 1716), at(2340, 1716)]],
        props: {
          ...{ subtype: 'road', class: 'footway', connectors: '[]' },
          sources: made.facts.segments[0]!.props.sources!.toString().replace('w1@', 'w910@'),
          road_flags: JSON.stringify([{ values: ['is_bridge'] }]),
          level_rules: JSON.stringify([{ value: 1 }]),
        },
      });
      return townReads(tile, made);
    };
    const { files, manifest, run } = folder(reads);
    expect(await run(here)).toEqual(all);
    const { layers } = manifest(here)!;
    const summary = await readSummaryFile(files.get(packPath(here, 'summary.pack'))!);
    expect(summary.walkLinks.length).toBeGreaterThan(0);
    expect(given.get('bridges')?.filter(({ about }) => about.rest) ?? []).toEqual([]);
    expect(layers.bridges).toBeNull();
  });

  it('is there without the car parks that the importer stops on each time', async () => {
    fails.imports = 1;
    const { manifest, news, run } = folder();
    expect(await run(here)).toEqual(all);
    expect(manifest(here)).toMatchObject({ ok: true, lasting: 1 });
    expect(news[0]!.why).toEqual([expect.stringMatching(/^import: car parks left out/)]);
    fails.imports = 0;
  });
});

describe('no pack', () => {
  const none = { ...all, made: 0, incomplete: 1 };

  it('is written of a tile without its streets, and the run says why', async () => {
    fails.imports = 2;
    const { written, news, run } = folder();
    expect(await run(here)).toEqual(none);
    fails.imports = 0;
    expect(written).toEqual([]);
    expect(news).toMatchObject([
      { state: 'incomplete', why: [expect.stringMatching(/^import: streets and rails left out/)] },
    ]);
  });

  it('is written of a tile without its summary', async () => {
    fails.summary = true;
    const { written, news, run } = folder();
    expect(await run(here)).toEqual(none);
    fails.summary = false;
    expect(written).toEqual([]);
    expect(news[0]!.why).toEqual(['core: what the local half needs: it cannot be cut, in <path>']);
  });

  it('is written of a tile whose summary a page would refuse, and the run says by what limit', async () => {
    const { roads } = limits;
    limits.roads = { ...roads!, all: 1, one: 1 };
    const { written, news, manifest, run } = folder();
    try {
      // It lacks nothing: that is told apart.
      expect(await run(here)).toEqual({ ...all, made: 0, past: 1 });
      expect(written).toEqual([]);
      expect(news).toMatchObject([{ state: 'past', tile: '14/8549/5695' }]);
      expect(news[0]!.outcome!.made!.lacks).toEqual([]);
      expect(news[0]!.why).toEqual([
        expect.stringMatching(/^summary: its roads of \d+, of 1 at most$/),
        expect.stringMatching(/^summary: its roads: \d+, of 1 at most$/),
      ]);
    } finally {
      limits.roads = roads!;
    }
    // It is tried again, and has one once the limit allows it.
    expect(await run(here)).toEqual(all);
    expect(manifest(here)!.layers.summary).toBeTruthy();
  });

  it.each(Object.keys(ROOM) as (keyof typeof ROOM)[])(
    'is written of a tile whose %s would come to more than a page has room for, which is no lack',
    async (of) => {
      const { [of]: room } = ROOM;
      ROOM[of] = 100;
      const { written, news, run } = folder();
      try {
        expect(await run(here)).toEqual({ ...all, made: 0, past: 1 });
        expect(written).toEqual([]);
        expect(news[0]!.why[0]).toMatch(
          /^(summary|streets): .*(of \d+ bytes, of 100 at most| room for)$/,
        );
      } finally {
        ROOM[of] = room;
      }
    },
  );

  it('is written of a tile whose facts do not come, and the run goes on', async () => {
    const { written, news, run } = folder((tile) => ({
      ...townReads(tile),
      ...(tile === here && { facts: () => Promise.reject(new Error('the archive is away')) }),
    }));
    expect(await run(here, elsewhere)).toEqual({ ...all, failed: 1 });
    expect(news[0]).toMatchObject({ state: 'failed', tile: '14/8549/5695' });
    expect(news[0]!.why[0]).toContain('the archive is away');
    expect(written.every((path) => path.startsWith('14/8203/5450/'))).toBe(true);
  });
});

describe('a run of packs', () => {
  it('skips a pack that is there, whole and made of the same, and no other', async () => {
    const { files, asked, manifest, news, run } = folder();
    await run(here);
    expect(await run(here)).toEqual({ ...all, skipped: 1 });
    expect(news.at(-1)).toMatchObject({ skipped: true, state: 'made' });
    expect(asked).toHaveLength(1);
    const path = packPath(here);
    const older = { ...manifest(here)!, baker: '1' };
    files.set(path, new TextEncoder().encode(JSON.stringify(older)));
    await run(here);
    expect(asked).toHaveLength(2);
    files.delete(packPath(here, 'rail.pack'));
    await run(here);
    expect(asked).toHaveLength(3);
    expect(await run(here)).toEqual({ ...all, skipped: 1 });
  });
});

describe('a pack on its way to the page', async () => {
  const { files, run } = folder();
  await run(here);
  /** As if its heights were those of the ground: a page takes no others. */
  const real = (change: object = {}) => {
    const text = new TextDecoder().decode(files.get(packPath(here)));
    const manifest = { ...(JSON.parse(text) as object), heights: 'mapterhorn', ...change };
    return new TextEncoder().encode(JSON.stringify(manifest));
  };
  const page: PageBasis = {
    ...{ release: options.release, versions: generatorsOf('N'), baker: BAKER, form: packForm },
    ...{ options: { unit: 'tile', ...pageOptions }, heights: 'mapterhorn' },
    ...{ sheets: { world: worldSheet }, world: await worldHash() },
  };
  /** What the page's source makes of the pack, some of its files being others. */
  async function got(others: Record<string, Uint8Array<ArrayBuffer>> = {}, by = page) {
    const base = 'https://packs.test';
    const get = (url: string) => {
      const path = url.slice(base.length + 1);
      const file = path.split('/').at(-1)!;
      const bytes =
        others[file] ?? (file === 'manifest.json' ? real() : (files.get(path) ?? undefined));
      return Promise.resolve(new Response(bytes, { status: bytes ? 200 : 404 }));
    };
    const source = new PackSource(base, { fetch: get as typeof fetch, check: checkFile });
    const answer = await source.open(here, by);
    return answer.state === 'open' ? answer.whole() : answer;
  }
  const fileOf = (name: string) => files.get(packPath(here, name))!;

  it('comes whole, and is read', async () => {
    const whole = await got();
    if (whole.state !== 'whole') throw new Error(JSON.stringify(whole));
    expect(Object.keys(whole.files).sort()).toEqual(['ground', 'rail', 'streets', 'summary']);
    for (const name of ['ground', 'rail', 'streets'] as const) {
      const { parts } = await readLayer(whole.files[name]!);
      expect(parts.map(({ about }) => about.rest)).toEqual(
        name === 'streets' ? [undefined, true] : [undefined],
      );
      expect(parts.every(({ about }) => about.name === name)).toBe(true);
    }
    const summary = await readSummaryFile(whole.files.summary!);
    expect(summary.region).toEqual(whole.manifest.region);
    expect(summary.streets.length).toBeGreaterThan(0);
  });

  it('is refused for what is wrong with it, by its reason', async () => {
    const flipped = fileOf('ground.pack').slice();
    flipped[flipped.length >> 1]! ^= 1;
    const cut = fileOf('streets.pack').slice(0, -7);
    for (const [others, by, reason, detail] of [
      [{ 'ground.pack': flipped }, page, 'damaged', 'ground.pack: its SHA-256'],
      [{ 'streets.pack': cut }, page, 'damaged', `streets.pack: ${cut.length} bytes`],
      [{}, { ...page, release: 'the-next' }, 'release', 'a-release'],
      [{ 'manifest.json': real({ world: 'c'.repeat(64) }) }, page, 'version', 'world sheet'],
      [{ 'manifest.json': real({ baker: '2' }) }, page, 'version', 'baker'],
    ] as const) {
      const answer = await got(others, by);
      expect(answer).toMatchObject({ state: 'refused', reason });
      expect((answer as { detail: string }).detail).toContain(detail);
    }
  });

  it('is refused for a summary that cannot be read, though it is the one it was written with', async () => {
    const wrong = new TextEncoder().encode('no summary');
    const { layers } = JSON.parse(new TextDecoder().decode(real())) as PackManifest;
    const summary = { ...layers.summary, bytes: wrong.length, sha256: await sha256(wrong) };
    const answer = await got({
      'summary.pack': wrong,
      'manifest.json': real({ layers: { ...layers, summary } }),
    });
    expect(answer).toMatchObject({ state: 'refused', reason: 'damaged' });
    expect((answer as { detail: string }).detail).toContain('summary.pack: it cannot be read');
  });

  it('is refused as it is, since its heights are made up', () => {
    const text = new TextDecoder().decode(files.get(packPath(here)));
    expect(readManifest(text, here, page).refusal?.reason).toBe('heights');
  });
});
