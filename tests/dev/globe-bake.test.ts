// Prototype (not for main): the baker (dev/globe/bake.ts): a tile's files and its manifest, a run of
// tiles, and the height tiles it reads without a browser. The facts are a small town, as an archive has
// them; nothing comes over the network.
import { PbfWriter } from 'pbf';
import { describe, expect, it, vi } from 'vitest';
import {
  bakeAll,
  bakeTile,
  heightFile,
  layersNamed,
  pageOptions,
  pageRelease,
  factsSound,
  hasItsFiles,
  readBaked,
  sourcesOf,
  tilesIn,
  withRetries,
  withoutPaths,
  stateOf,
  type BakeOptions,
  type BakeReads,
  type Bakery,
  type Maker,
  type Manifest,
  type Outcome,
} from '../../dev/globe/bake';
import { detailLayers } from '../../dev/globe/detail';
import mainText from '../../dev/globe/main.ts?raw';
import { EXTENT, tileKey, type RawFeature, type TileId } from '../../dev/globe/overture';
import { nearKey, sheetsAt, worldSheet } from '../../dev/globe/sheets';
import { BAKER } from '../../dev/globe/street-pack';
import { readWebp } from '../../dev/globe/webp';
import { town } from './globe-town';

/** How many of the next imports stop. */
const importer = vi.hoisted(() => ({ stops: 0 }));
vi.mock('../../src/importers/osm/index', async (original) => {
  const real = await original<typeof import('../../src/importers/osm/index')>();
  return {
    ...real,
    importOsmData: (...args: Parameters<typeof real.importOsmData>) => {
      if (importer.stops-- > 0) throw new TypeError('Cannot read properties of undefined');
      return real.importOsmData(...args);
    },
  };
});

const here = { z: 14, x: 8549, y: 5695 },
  elsewhere = { z: 14, x: 8203, y: 5450 };

/** A vector tile, a unit to a step of its grid. */
function vectorTile(tile: TileId, layers: Record<string, RawFeature[]>): ArrayBuffer {
  const extent = EXTENT * 2 ** (14 - tile.z);
  const pbf = new PbfWriter();
  for (const [name, features] of Object.entries(layers))
    pbf.writeMessage(
      3,
      (_, layer) => {
        const keys: string[] = [],
          values: (string | number | boolean)[] = [];
        const numberIn = <T>(list: T[], item: T) =>
          list.includes(item) ? list.indexOf(item) : list.push(item) - 1;
        layer.writeVarintField(15, 2);
        layer.writeStringField(1, name);
        layer.writeVarintField(5, extent);
        for (const { id, type, props, geometry } of features) {
          const tags = Object.entries({ id, ...props }).flatMap(([key, value]) => [
            numberIn(keys, key),
            numberIn(values, value),
          ]);
          let x = tile.x * extent,
            y = tile.y * extent;
          const step = (to: number, from: number) => ((to - from) << 1) ^ ((to - from) >> 31);
          const commands = geometry.flatMap((points) => [
            ...points.flatMap(([toX, toY], i) => {
              const move = [step(toX, x), step(toY, y)];
              [x, y] = [toX, toY];
              return [...(i ? (i === 1 ? [2 | ((points.length - 1) << 3)] : []) : [9]), ...move];
            }),
            ...(type === 3 ? [15] : []),
          ]);
          layer.writeMessage(
            2,
            (_, feature) => {
              feature.writePackedVarint(2, tags);
              feature.writeVarintField(3, type);
              feature.writePackedVarint(4, commands);
            },
            null,
          );
        }
        for (const key of keys) layer.writeStringField(3, key);
        for (const value of values)
          layer.writeMessage(
            4,
            (_, of) => {
              if (typeof value === 'string') of.writeStringField(1, value);
              else if (typeof value === 'number') of.writeDoubleField(3, value);
              else of.writeBooleanField(7, value);
            },
            null,
          );
      },
      null,
    );
  return pbf.finish().slice().buffer as ArrayBuffer;
}

/** The archives, which have the town on one tile and nothing round it. */
const townReads = (home: TileId): BakeReads => {
  const { own, facts } = town(home);
  const parent = { z: 13, x: home.x >> 1, y: home.y >> 1 };
  const archive: Record<string, ArrayBuffer> = {
    [`buildings/${tileKey(home)}`]: vectorTile(home, {
      building: own.buildings,
      building_part: own.parts,
    }),
    [`transportation/${tileKey(home)}`]: vectorTile(home, {
      segment: facts.segments,
      connector: facts.connectors,
    }),
    [`base/${tileKey(parent)}`]: vectorTile(parent, {
      land_cover: facts.landCover,
      land: facts.land,
      land_use: facts.landUse,
      water: facts.water,
      infrastructure: facts.infrastructure,
    }),
  };
  return {
    facts: (theme, tile) => Promise.resolve(archive[`${theme}/${tileKey(tile)}`]),
    heights: () => Promise.reject(new Error('no network in a test')),
  };
};

const options: BakeOptions = {
  release: 'a-release',
  heights: 'synthetic',
  layers: ['streets', 'ground', 'buildings', 'rail', 'bridges'],
};
async function baked(tile: TileId) {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const made = await bakeTile(
    tile,
    options,
    townReads(tile),
    (name, bytes) => void files.set(name, bytes),
  );
  return { made, files };
}

const maker: Maker = { commit: 'abc', clean: true, node: 'v0', heapLimitMb: 1 };
/** A place for manifests, as text, and a run that keeps them there. */
function run(bake: (tile: TileId) => Promise<Outcome>) {
  const kept = new Map<string, string>();
  const asked: string[] = [];
  const bakery: Bakery = {
    found: (tile) => JSON.parse(kept.get(tileKey(tile)) ?? 'null') ?? undefined,
    bake: (tile) => {
      asked.push(tileKey(tile));
      return bake(tile);
    },
    keep: (tile, manifest) => void kept.set(tileKey(tile), JSON.stringify(manifest)),
  };
  const manifest = (tile: TileId) => JSON.parse(kept.get(tileKey(tile))!) as Manifest;
  return { asked, bakery, manifest };
}

describe('a baked tile', () => {
  it('has the same files each time, whatever was baked in between', async () => {
    const first = await baked(here);
    expect(first.made.errors).toEqual([]);
    expect(first.made.ok).toBe(true);
    const other = await baked(elsewhere);
    const second = await baked(here);
    expect(second.made.layers).toEqual(first.made.layers);
    expect(other.made.layers.streets!.sha256).not.toBe(first.made.layers.streets!.sha256);
    for (const [name, bytes] of first.files)
      expect(Buffer.compare(bytes, second.files.get(name)!)).toBe(0);
  });

  it('is made without the car parks the importer stops on, and not without its streets', async () => {
    importer.stops = 1;
    const parked = await baked(here);
    expect(parked.made).toMatchObject({ ok: true, lasting: 1 });
    expect(parked.made.errors).toEqual([expect.stringMatching(/^import: car parks left out/)]);
    expect(stateOf(parked, options.layers)).toBe('made');
    // It stops without them too. The files are there, those of the streets without a triangle.
    importer.stops = 2;
    const bare = await baked(here);
    expect(bare.made).toMatchObject({ ok: true, lasting: 1, counts: { streetless: 1 } });
    expect(bare.made.layers.streets!.triangles).toBe(0);
    expect(stateOf(bare, options.layers)).toBe('incomplete');
    importer.stops = 0;
  });

  it('is told of by its manifest, and read back by it', async () => {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const { bakery, manifest } = run(async (tile) => ({
      made: await bakeTile(tile, options, townReads(tile), (name, bytes) => files.set(name, bytes)),
      memory: { peakHeap: 3, peakLive: 2, peakRss: 4 },
      cpuMs: 5,
    }));
    const counts = await bakeAll([here], options, maker, bakery);
    expect(counts).toEqual({ made: 1, incomplete: 0, failed: 0, skipped: 0 });
    const { made, ...about } = manifest(here);
    expect(about).toEqual({
      ...maker,
      state: 'made',
      baker: BAKER,
      tile: '14/8549/5695',
      release: 'a-release',
      heights: 'synthetic',
      versions: expect.objectContaining({
        layout: expect.stringMatching(/^g\d+$/),
        detail: expect.any(String),
        facts: expect.any(String),
        heights: expect.any(String),
        three: expect.any(String),
      }),
      options: { layers: options.layers, cells: 160, landCover: false, crowns: 'model' },
      // As the page's key of the same tile has them (stored.ts `nearKeys`).
      sheets: nearKey(sheetsAt({ world: worldSheet }, 'N'), here),
      sources: sourcesOf({ release: 'a-release', heights: 'synthetic', landCover: false }),
      memory: { peakHeap: 3, peakLive: 2, peakRss: 4 },
      cpuMs: 5,
    });
    expect(made!.ms.stages['core: import']).toBeGreaterThan(0);
    expect(made!.ms.whole).toBeGreaterThan(0);
    expect(made!.leftOut).toContain('canvas');
    // What the page keeps beside the layers, to know what an edit reaches.
    expect(made!.uses.blocks).toHaveLength(1);
    expect(made!.uses.blocks[0]!.rules.length).toBeGreaterThan(0);
    expect(made!.lanes.length).toBeGreaterThan(0);
    expect(made!.lanes[0]).toMatchObject({ ref: expect.any(String), lanes: expect.any(Number) });
    expect(Object.keys(made!.layers)).toEqual(options.layers);

    for (const [name, layer] of Object.entries(made!.layers)) {
      const bytes = files.get(layer.file)!;
      expect(layer.packedBytes).toBe(bytes.byteLength);
      expect(layer.sha256).toMatch(/^[0-9a-f]{64}$/);
      const { parts } = await readBaked(bytes);
      expect(parts.length).toBe(['streets', 'bridges', 'decor'].includes(name) ? 2 : 1);
      const buffers = parts.flatMap((part) => part.layer.buffers);
      expect(buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0)).toBe(layer.rawBytes);
      expect(parts.flatMap((part) => part.layer.objects)).toHaveLength(layer.objects);
      expect(parts.every(({ about }) => about.name === name)).toBe(true);
    }
    // The town has all of these but a bridge.
    const { bridges, ...drawn } = made!.layers;
    for (const { objects, triangles, rawBytes } of Object.values(drawn)) {
      expect(objects).toBeGreaterThan(0);
      expect(triangles).toBeGreaterThan(20);
      expect(rawBytes).toBeGreaterThan(1000);
    }
    expect(bridges).toMatchObject({ objects: 0, triangles: 0, rawBytes: 0 });
    expect(made!.warnings).toEqual([]);
  });
});

describe('a run', () => {
  /** A tile with every layer that is asked for, or without `lacks`. */
  const outcome = (more: object = {}, lacks?: string) => {
    const layers = options.layers.filter((name) => name !== lacks).map((name) => [name, {}]);
    const made = { ok: true, errors: [], counts: {}, layers: Object.fromEntries(layers), ...more };
    return { made } as unknown as Outcome;
  };
  const made = outcome();

  it('records a tile that throws, and goes on', async () => {
    const { bakery, manifest } = run((tile) =>
      tile === here
        ? Promise.reject(new Error('no such ring in C:\\Users\\somebody\\work\\a.ts:3'))
        : Promise.resolve(made),
    );
    const counts = await bakeAll([here, elsewhere], options, maker, bakery);
    expect(counts).toEqual({ made: 1, incomplete: 0, failed: 1, skipped: 0 });
    expect(manifest(here)).toMatchObject({
      state: 'failed',
      tile: tileKey(here),
      commit: 'abc',
      error: 'no such ring in <path>',
    });
    expect(manifest(here).made).toBeUndefined();
    expect(manifest(elsewhere).error).toBeUndefined();
  });

  it('records what a job throws whose facts do not come', async () => {
    const { bakery, manifest } = run(async (tile) => {
      const facts = () => Promise.reject(new Error('the archive is away'));
      return { made: await bakeTile(tile, options, { ...townReads(tile), facts }, () => {}) };
    });
    await bakeAll([here], options, maker, bakery);
    expect(manifest(here).error).toContain('the archive is away');
  });

  it('that is taken up again skips what is done, and tries again what threw', async () => {
    let broken = true;
    const { asked, bakery } = run((tile) =>
      tile === here && broken ? Promise.reject(new Error('broken')) : Promise.resolve(made),
    );
    const tiles = [here, elsewhere];
    await bakeAll(tiles, options, maker, bakery);
    broken = false;
    asked.length = 0;
    expect(await bakeAll(tiles, options, maker, bakery)).toEqual({
      ...{ made: 2, incomplete: 0, failed: 0, skipped: 1 },
    });
    expect(asked).toEqual([tileKey(here)]);
    // Of another release it is another tile.
    asked.length = 0;
    await bakeAll(tiles, { ...options, release: 'the-next' }, maker, bakery);
    expect(asked).toEqual(tiles.map(tileKey));
  });

  it.each([
    ['a generator', { versions: { detail: 'an older one' } }],
    ['the baker', { baker: 'an older one' }],
    ['the rules', { sheets: 'an older one' }],
  ])('makes a tile again that is of another version of %s', async (_, older) => {
    const { asked, bakery } = run(() => Promise.resolve(made));
    await bakeAll([here], options, maker, bakery);
    const before = bakery.found(here)!;
    bakery.keep(here, { ...before, ...older } as Manifest);
    await bakeAll([here], options, maker, bakery);
    await bakeAll([here], options, maker, bakery);
    expect(asked).toHaveLength(2);
  });

  it.each([
    ['has an error of a stage', { errors: ['rail: no room'] }, undefined],
    ['has no near detail', { ok: false }, undefined],
    ['lacks a layer', {}, 'rail'],
  ])(
    'counts a tile apart that %s, and tries it once more the next time',
    async (_, more, lacks) => {
      const { asked, bakery, manifest } = run(() => Promise.resolve(outcome(more, lacks)));
      const apart = { made: 0, incomplete: 1, failed: 0, skipped: 0 };
      expect(await bakeAll([here], options, maker, bakery)).toEqual(apart);
      expect(manifest(here).state).toBe('incomplete');
      expect(await bakeAll([here], options, maker, bakery)).toEqual(apart);
      expect(asked).toHaveLength(2);
      const left = await bakeAll([here], options, maker, bakery, { leaveIncomplete: true });
      expect(left).toEqual({ ...apart, skipped: 1 });
      expect(asked).toHaveLength(2);
    },
  );

  const parked = 'import: car parks left out after no_ring: no such ring';
  it('takes a tile as made that lacks only what the importer stops on each time', async () => {
    const more = { errors: [parked], lasting: 1 };
    const { asked, bakery, manifest } = run(() => Promise.resolve(outcome(more)));
    const all = { made: 1, incomplete: 0, failed: 0, skipped: 0 };
    expect(await bakeAll([here], options, maker, bakery)).toEqual(all);
    expect(manifest(here)).toMatchObject({ state: 'made', made: more });
    expect(await bakeAll([here], options, maker, bakery)).toEqual({ ...all, skipped: 1 });
    expect(asked).toHaveLength(1);
  });

  it.each([
    ['ran out of memory', { errors: [parked] }, undefined],
    ['has another error too', { errors: [parked, 'rail: x'], lasting: 1 }, undefined],
    ['has another that reads the same', { errors: [parked, parked], lasting: 1 }, undefined],
    ['has no file of a layer', { errors: [parked], lasting: 1 }, 'rail'],
    [
      'is without its streets each time',
      { errors: ['import: streets and rails left out'], lasting: 1, counts: { streetless: 1 } },
      undefined,
    ],
  ])('takes none as made that %s', (_, more, lacks) => {
    expect(stateOf(outcome(more, lacks), options.layers)).toBe('incomplete');
  });

  it('goes on past a file that cannot be read or written', async () => {
    const { asked, bakery } = run(() => Promise.resolve(made));
    const locked = (): never => {
      throw new Error('EPERM: it is locked');
    };
    const told: Manifest[] = [];
    const counts = await bakeAll([here, elsewhere], options, maker, {
      ...{ ...bakery, found: locked, tell: (manifest) => void told.push(manifest) },
      keep: (tile) => (tile === here ? locked() : undefined),
    });
    expect(counts).toEqual({ made: 1, incomplete: 0, failed: 1, skipped: 0 });
    expect(asked).toHaveLength(2);
    expect(told[0]).toMatchObject({ state: 'failed', error: 'EPERM: it is locked' });
    // Thrown at once, not by the promise.
    const thrown = await bakeAll([here], options, maker, { ...bakery, bake: locked });
    expect(thrown.failed).toBe(1);
  });

  it('records a tile as failed whose file cannot be written', async () => {
    const { bakery, manifest } = run(async (tile) => ({
      made: await bakeTile(tile, options, townReads(tile), () => {
        throw new Error('ENOSPC: no space left');
      }),
    }));
    expect((await bakeAll([here], options, maker, bakery)).failed).toBe(1);
    expect(manifest(here).error).toBe('ENOSPC: no space left');
  });

  it('makes a tile again whose files are not as its manifest says', async () => {
    const files = new Map<string, number>();
    const bake = async (tile: TileId) => ({
      made: await bakeTile(tile, options, townReads(tile), (name, { length }) => {
        files.set(name, length);
      }),
    });
    const { asked, bakery } = run(bake);
    const again = async () => {
      asked.length = 0;
      await bakeAll([here], options, maker, {
        ...bakery,
        found: (tile) => {
          const manifest = bakery.found(tile);
          return manifest && hasItsFiles(manifest, (file) => files.get(file))
            ? manifest
            : undefined;
        },
      });
      return asked.length;
    };
    expect(await again()).toBe(1);
    expect(await again()).toBe(0);
    files.set('ground.pack', 7);
    expect(await again()).toBe(1);
    files.delete('rail.pack');
    expect(await again()).toBe(1);
    expect(await again()).toBe(0);
  });

  it('makes no more tiles at a time than it may', async () => {
    let now = 0,
      most = 0;
    const { asked, bakery } = run(async () => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 5));
      now--;
      return made;
    });
    const tiles = tilesIn('14/1/1\n14/2/1\n14/3/1\n14/4/1\n14/5/1');
    await bakeAll(tiles, options, maker, bakery, { jobs: 2 });
    expect(asked).toHaveLength(5);
    expect(most).toBe(2);
  });
});

describe('the sources of a baked tile', () => {
  const release = '2026-12-16.0';
  const of = (more: object) =>
    sourcesOf({ release, heights: 'mapterhorn', landCover: false, ...more });
  const names = (more: object) => of(more).data.map(({ name }) => name);

  it('are those it was made of, with the licences that are known', () => {
    const { data, note } = of({});
    expect(data).toMatchObject(
      [
        { name: 'OpenStreetMap', credit: '© OpenStreetMap contributors', licence: /ODbL/ },
        { name: 'Overture Maps Foundation', release, licence: /overturemaps\.org\/attribution/ },
        { name: 'Mapterhorn', credit: '© Mapterhorn' },
      ].map(({ licence, ...rest }) => ({
        ...rest,
        ...(licence && { licence: expect.stringMatching(licence) }),
      })),
    );
    expect(note).toMatch(/prototype.*not for publication/);
  });

  it('name land cover and heights only where they were read', () => {
    expect(names({ landCover: true })).toContain('ESA WorldCover');
    expect(names({})).not.toContain('ESA WorldCover');
    expect(names({ heights: 'synthetic' })).not.toContain('Mapterhorn');
  });
});

it('tells kept facts that can be read from those that cannot', () => {
  const tile = new Uint8Array(vectorTile(here, { building: town(here).own.buildings }));
  expect(factsSound(tile)).toBe(true);
  const page = new TextEncoder().encode('<html>Too many requests</html>');
  for (const wrong of [tile.subarray(0, -9), new Uint8Array(900), page])
    expect(factsSound(wrong)).toBe(false);
});

describe('what is asked for', () => {
  it('is the tiles a text names, each once', () => {
    const text = '# dense\n14/8549/5695 Freiburg, minster\r\n\n 14/1/2\n14/8549/5695\n';
    expect(tilesIn(text)).toEqual([here, { z: 14, x: 1, y: 2 }]);
    for (const wrong of ['13/1/2', '14/1', '14/16384/0', 'Freiburg'])
      expect(() => tilesIn(wrong)).toThrow('not a zoom-14 tile');
  });

  it('is all layers, or those that are named', () => {
    expect(layersNamed()).toEqual(detailLayers);
    expect(layersNamed('rail, streets')).toEqual(['streets', 'rail']);
    expect(() => layersNamed('roads')).toThrow('no such layer');
  });

  it('is what the page builds by itself', () => {
    expect(mainText).toContain(`params.get('release') ?? '${pageRelease}'`);
    expect(pageOptions).toEqual({
      cells: Number(/count\('cells', (\d+),/.exec(mainText)?.[1]),
      // On, or a kit's, only where the address says so.
      landCover: !mainText.includes("landCover: params.get('cover') === '1',"),
      crowns: /params\.get\('crowns'\) === 'kit' \? .* : \('(\w+)' as const\)/.exec(mainText)?.[1],
    });
    expect(mainText).toContain("params.get('block') === 'quarter' ?");
    expect(mainText).toContain('sheets: { world: structuredClone(worldSheet) }');
  });
});

it.each([
  ["EPERM: no, open 'C:\\Users\\Jo O'Neil Smith\\a b.ts'", "EPERM: no, open '<path>"],
  ['at file:///D:/a/b.ts:3\nand (/home/me too/c.ts)', 'at <path>\nand (<path>'],
  ['in \\\\server\\of me\\x', 'in <path>'],
  ['status 503 of https://tiles.org/home/x', 'status 503 of https://tiles.org/home/x'],
])('keeps the places of files out of a message: %s', (text, clean) => {
  expect(withoutPaths(text)).toBe(clean);
});

it('asks again after a pause, but not for what is not there', async () => {
  const pauses: number[] = [];
  const pause = (ms: number) => Promise.resolve(void pauses.push(ms));
  let asked = 0;
  const work = (error: object) => () =>
    ++asked < 3 ? Promise.reject(Object.assign(new Error('away'), error)) : Promise.resolve('here');
  expect(await withRetries(work({}), pause)).toBe('here');
  expect(pauses).toEqual([4000, 8000]);
  asked = 0;
  await expect(withRetries(work({ permanent: true }), pause)).rejects.toThrow('away');
  expect(asked).toBe(1);
  asked = -9;
  await expect(withRetries(work({}), pause)).rejects.toThrow('away');
  expect(pauses).toHaveLength(6);
});

describe('a height tile', () => {
  // Two small pictures written by libwebp, one with many colours and one with three.
  const pictures = {
    hill: {
      ...{ width: 40, height: 24 },
      colour: (x: number, y: number) => [129, (x * x + 3 * y) % 256, (x * 37 + y * y * 11) % 256],
      file: 'UklGRsoAAABXRUJQVlA4TL0AAAAvJ8AFAM1VIKL/sYsoeP8DDiPJNq33at77tm3btpl/ThvBBDqNAABR3t3d/9EJiExAZAIiExCZgMgERCYgMgHR3d1dL9IImKII2wInz83xsvyMIC1MiZLihCQujcmi8ogirAypguqApn/bt+vd9xy6j12nznPHpf3admu9tzyan02vxnfDp/5b96v91wQhgydDQoaUDBkZcjIUZCjJUJGhJsNUhrcMggxxGZIypGXIypCXoShDWYaqDHUZtjIA',
    },
    few: {
      ...{ width: 21, height: 9 },
      colour: (x: number, y: number) =>
        [
          [128, 40, 0],
          [128, 41, 128],
          [129, 0, 7],
        ][(Math.floor(x / 3) + (y >> 1)) % 3]!,
      file: 'UklGRjoAAABXRUJQVlA4TC0AAAAvFAACAAaDbCMdzp2/5OcNesBAIUFC87bT+z8IhZmMwkxG4eI+b5vxtoW3nQEA',
    },
  };
  const bytesOf = (file: string) => Uint8Array.from(atob(file), (c) => c.charCodeAt(0));

  it.each(Object.entries(pictures))('is read to the bit (%s)', (_, picture) => {
    const { width, height, colour, file } = picture;
    const expected = Array.from({ length: width * height }, (_, i) => [
      ...colour(i % width, Math.floor(i / width)),
      255,
    ]);
    expect(readWebp(bytesOf(file))).toEqual({
      ...{ width, height, pixels: new Uint8ClampedArray(expected.flat()) },
    });
  });

  it('is refused if it is cut off, or of another form', () => {
    const bytes = bytesOf(pictures.hill.file);
    expect(() => readWebp(bytes.subarray(0, 120))).toThrow('cut off');
    expect(() => readWebp(new Uint8Array(40))).toThrow('not a WebP picture');
  });

  /** A file of one picture, whose bits are given as `[value, count]`, after a chunk of another name. */
  const written = (fields: [value: number, count: number][], before: number[] = []) => {
    const all = fields.flatMap(([value, count]) =>
      Array.from({ length: count }, (_, i) => (value >> i) & 1),
    );
    const body = new Uint8Array(1 + Math.ceil(all.length / 8));
    body[0] = 0x2f;
    all.forEach((bit, i) => (body[1 + (i >> 3)]! |= bit << (i & 7)));
    const text = (of: string) => [...of].map((c) => c.charCodeAt(0));
    const sizeOf = (n: number) => [0, 8, 16, 24].map((by) => (n >> by) & 255);
    const chunks = [
      ...[...text('WEBP'), ...before, ...text('VP8L'), ...sizeOf(body.length), ...body],
      ...(body.length % 2 ? [0] : []),
    ];
    return new Uint8Array([...text('RIFF'), ...sizeOf(chunks.length), ...chunks]);
  };

  it('is found after another chunk, whose size may be odd', () => {
    const wide = [[1999, 14] as [number, number], [0, 40] as [number, number]];
    const other = [88, 88, 88, 88, 3, 0, 0, 0, 1, 2, 3, 0];
    expect(() => readWebp(written(wide, other))).toThrow('2000 by 1');
  });

  it('is refused if a chunk runs past its end, however large it says it is', () => {
    for (const size of [
      [0xf8, 0xff, 0xff, 0xff],
      [0, 0, 0, 0x80],
      [200, 0, 0, 0],
    ]) {
      const other = [88, 88, 88, 88, ...size];
      expect(() => readWebp(written([[0, 40]], other))).toThrow('cut off');
    }
  });

  it('is refused if it is larger than any height tile, or changes its colours twice in one way', () => {
    const side = (n: number): [number, number] => [n - 1, 14];
    expect(() => readWebp(written([side(1025), side(4), [0, 40]]))).toThrow('1025 by 4');
    expect(() => readWebp(written([side(4), side(16384), [0, 40]]))).toThrow('4 by 16384');
    // Green taken from the others: a one, and the number 2.
    const green: [number, number] = [0b101, 3];
    expect(() => readWebp(written([side(4), side(4), [0, 4], green, green, [0, 40]]))).toThrow(
      'twice',
    );
  });

  it('is refused if it says what no picture may, though its bits can be read', () => {
    type Field = [value: number, count: number];
    const [size, plainBits]: Field[] = [
      [3, 14],
      [0, 4],
    ];
    const one = (symbol: number): Field[] => [
      [0b101, 3],
      [symbol, 8],
    ];
    const rest = [one(0), one(0), one(255), one(0)].flat();
    const head: Field[] = [size!, size!, plainBits!, [0, 1]];
    const picture =
      (...fields: Field[]) =>
      () =>
        readWebp(written(fields));
    /** A code whose lengths are told by a code of their own: `told`, three bits each, in the order of
     * the form (17, 18, 0, 1, 2, 3, ...). */
    const long = (told: number[], ...after: Field[]): Field[] => [
      [0, 1],
      [told.length - 4, 4],
      ...told.map((length): Field => [length, 3]),
      ...after,
    ];
    // It is read if nothing is wrong with it: 4 by 4 pixels, no cache, one set of codes.
    expect(picture(...head, [0, 2], ...one(9), ...rest)().pixels[1]).toBe(9);
    // The version, after the bit for alpha.
    expect(picture(size!, size!, [0b0010, 4], [0, 3], ...one(9), ...rest)).toThrow('version');
    // A cache of no bits, and of twelve.
    for (const cache of [0, 12])
      expect(picture(...head, [1, 1], [cache, 4], [0, 1], ...one(9), ...rest)).toThrow('cache');
    // A distance of 40 has no meaning.
    const { length } = rest;
    expect(picture(...head, [0, 2], ...one(9), ...rest.slice(0, length - 2), ...one(40))).toThrow(
      'alphabet',
    );
    // Lengths of 1 and 2 bits alone: one code in four is nobody's. Then three of one bit.
    expect(picture(...head, [0, 2], ...long([0, 0, 0, 1, 2]))).toThrow('complete');
    expect(picture(...head, [0, 2], ...long([0, 0, 1, 1, 1]))).toThrow('complete');
    // 138 zeros three times are more than the 280 symbols: 18 is told by the bit 1, 0 by the bit 0.
    const zeros: Field = [0b11111111, 8];
    expect(picture(...head, [0, 2], ...long([0, 1, 1, 0], [0, 1], zeros, zeros, zeros))).toThrow(
      'alphabet',
    );
    // 2 + 1023 lengths of 280.
    expect(picture(...head, [0, 2], ...long([0, 1, 1, 0], [1, 1], [4, 3], [1023, 10]))).toThrow(
      'alphabet',
    );
  });

  it('is refused if bytes are left over, or missing by what the file says', () => {
    const file = plain(4, 4, [1, 2, 3]);
    readWebp(file);
    expect(() => readWebp(new Uint8Array([...file, 1, 2]))).toThrow('left over');
    const more = file.slice();
    more[4]! += 2;
    expect(() => readWebp(more)).toThrow('cut off');
    // Eight bits more than its pixels take.
    const five = [2, 1, 3, 255, 0].flatMap((symbol): [number, number][] => [
      [0b101, 3],
      [symbol, 8],
    ]);
    const long = written([[3, 14], [3, 14], [0, 7], ...five, [0, 16]]);
    expect(() => readWebp(long)).toThrow('left over');
  });

  /** A picture of one colour. */
  const plain = (width: number, height: number, [red, green, blue]: [number, number, number]) => {
    const code = (symbol: number): [number, number][] => [
      ...([[0b101, 3]] as [number, number][]),
      [symbol, 8],
    ];
    return written([
      ...([
        [width - 1, 14],
        [height - 1, 14],
        // No alpha, version 0; no change of the colours, no cache, one set of codes.
        [0, 4 + 3],
      ] as [number, number][]),
      ...[green, red, blue, 255, 0].flatMap(code),
    ]);
  };
  /** 200 m: 128 * 256 + 200 - 32768. */
  const at200 = plain(512, 512, [128, 200, 0]);

  it('is kept as it came; a 404 alone says that there is none', () => {
    expect(heightFile(200, at200)).toBe(at200);
    expect(heightFile(404, new Uint8Array([1, 2]))).toHaveLength(0);
    for (const status of [204, 206, 403, 429, 500, 503])
      expect(() => heightFile(status, at200)).toThrow(`status ${status}`);
  });

  it('is not kept if it is empty, damaged or of another size', () => {
    expect(() => heightFile(200, new Uint8Array(0))).toThrow('not a WebP picture');
    expect(() => heightFile(200, at200.subarray(0, -3))).toThrow('cut off');
    const page = new TextEncoder().encode('<html>Too many requests</html>');
    expect(() => heightFile(200, page)).toThrow('not a WebP picture');
    for (const [width, height] of [
      [256, 256],
      [1024, 1024],
      [512, 256],
    ] as const)
      expect(() => heightFile(200, plain(width, height, [128, 200, 0]))).toThrow(
        `${width} by ${height} pixels, not 512`,
      );
  });

  // Tiles that no other test bakes: a worker keeps the heights it has read.
  const high = { z: 14, x: 8702, y: 5502 },
    higher = { z: 14, x: 9002, y: 5602 };

  it('is the ground of the tile that reads it', async () => {
    const read: string[] = [];
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const made = await bakeTile(
      high,
      { ...options, heights: 'mapterhorn', layers: ['ground'] },
      {
        ...townReads(high),
        heights: (tile) => {
          read.push(tileKey(tile));
          return Promise.resolve(at200);
        },
      },
      (name, bytes) => void files.set(name, bytes),
    );
    expect(made.errors).toEqual([]);
    expect(read).toContain('12/2175/1375');
    const { parts } = await readBaked(files.get('ground.pack')!);
    const { layer } = parts[0]!;
    const { array } = layer.geometries[0]!.attributes.position!;
    const places = new Float32Array(layer.buffers[array.buffer]!, array.offset, array.length);
    const heights = places.filter((_, i) => i % 3 === 1).sort();
    expect(heights[heights.length >> 1]).toBeCloseTo(200, 0);
  });

  it('fails the tile if it cannot be read', async () => {
    const heights = () => Promise.resolve(at200.subarray(0, -3));
    const reads = { ...townReads(higher), heights };
    const bake = bakeTile(higher, { ...options, heights: 'mapterhorn' }, reads, () => {});
    await expect(bake).rejects.toThrow('height tile 12/');
  });
});
