// Prototype (not for main): the baker (dev/globe/bake.ts): a tile's files and its manifest, a run of
// tiles, and the height tiles it reads without a browser. The facts are a small town, as an archive has
// them; nothing comes over the network.
import { PbfWriter } from 'pbf';
import { describe, expect, it } from 'vitest';
import {
  bakeAll,
  bakeTile,
  layersNamed,
  pageRelease,
  pixelsOf,
  readBaked,
  tilesIn,
  withRetries,
  withoutPaths,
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
import { town } from './globe-town';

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

  it('is told of by its manifest, and read back by it', async () => {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const { bakery, manifest } = run(async (tile) => ({
      made: await bakeTile(tile, options, townReads(tile), (name, bytes) => files.set(name, bytes)),
      memory: { peakHeap: 3, peakLive: 2, peakRss: 4 },
      cpuMs: 5,
    }));
    const counts = await bakeAll([here], options, maker, bakery);
    expect(counts).toEqual({ made: 1, failed: 0, skipped: 0 });
    const { made, ...about } = manifest(here);
    expect(about).toEqual({
      ...maker,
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
      memory: { peakHeap: 3, peakLive: 2, peakRss: 4 },
      cpuMs: 5,
    });
    expect(made!.ms.stages['core: import']).toBeGreaterThan(0);
    expect(made!.ms.whole).toBeGreaterThan(0);
    expect(made!.leftOut).toContain('canvas');
    expect(Object.keys(made!.layers)).toEqual(options.layers);

    for (const [name, layer] of Object.entries(made!.layers)) {
      const bytes = files.get(layer.file)!;
      expect(layer.packedBytes).toBe(bytes.byteLength);
      expect(layer.sha256).toMatch(/^[0-9a-f]{64}$/);
      const { parts } = await readBaked(bytes);
      expect(parts.length).toBe(name === 'streets' ? 2 : 1);
      const buffers = parts.flatMap((part) => part.layer.buffers);
      expect(buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0)).toBe(layer.rawBytes);
      expect(parts.flatMap((part) => part.layer.objects)).toHaveLength(layer.objects);
      expect(parts.every(({ about }) => about.name === name)).toBe(true);
    }
    const { streets, ground } = made!.layers;
    for (const layer of [streets, ground]) expect(layer!.triangles).toBeGreaterThan(100);
  });
});

describe('a run', () => {
  const made = { made: { ok: true } } as unknown as Outcome;

  it('records a tile that throws, and goes on', async () => {
    const { bakery, manifest } = run((tile) =>
      tile === here
        ? Promise.reject(new Error('no such ring in C:\\Users\\somebody\\work\\a.ts:3'))
        : Promise.resolve(made),
    );
    const counts = await bakeAll([here, elsewhere], options, maker, bakery);
    expect(counts).toEqual({ made: 1, failed: 1, skipped: 0 });
    expect(manifest(here)).toMatchObject({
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
      ...{ made: 1, failed: 0, skipped: 1 },
    });
    expect(asked).toEqual([tileKey(here)]);
    // Of another release it is another tile.
    asked.length = 0;
    await bakeAll(tiles, { ...options, release: 'the-next' }, maker, bakery);
    expect(asked).toEqual(tiles.map(tileKey));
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
    await bakeAll(tiles, options, maker, bakery, 2);
    expect(asked).toHaveLength(5);
    expect(most).toBe(2);
  });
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

  it("is the page's release", () => {
    expect(mainText).toContain(`params.get('release') ?? '${pageRelease}'`);
  });
});

it('keeps the places of files out of a message, and leaves addresses in it', () => {
  expect(withoutPaths('at file:///D:/a/b.ts:3 (/home/me/c.ts) of https://tiles.org/x')).toBe(
    'at <path> (<path>) of https://tiles.org/x',
  );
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
    expect([...pixelsOf(bytesOf(file))]).toEqual(expected.flat());
  });

  it('is refused if it is cut off, or of another form', () => {
    const bytes = bytesOf(pictures.hill.file);
    expect(() => pixelsOf(bytes.subarray(0, 120))).toThrow('cut off');
    expect(() => pixelsOf(new Uint8Array(40))).toThrow('not a WebP picture');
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
    const size = [body.length, 0, 0, 0];
    return new Uint8Array([
      ...[...text('RIFF'), 0, 0, 0, 0, ...text('WEBP'), ...before],
      ...[...text('VP8L'), ...size, ...body],
    ]);
  };

  it('is found after another chunk, whose size may be odd', () => {
    const wide = [[1999, 14] as [number, number], [0, 40] as [number, number]];
    const other = [88, 88, 88, 88, 3, 0, 0, 0, 1, 2, 3, 0];
    expect(() => pixelsOf(written(wide, other))).toThrow('2000 by 1');
  });

  it('is refused if a chunk runs past its end, however large it says it is', () => {
    for (const size of [
      [0xf8, 0xff, 0xff, 0xff],
      [0, 0, 0, 0x80],
      [200, 0, 0, 0],
    ]) {
      const other = [88, 88, 88, 88, ...size];
      expect(() => pixelsOf(written([[0, 40]], other))).toThrow('cut off');
    }
  });

  it('is refused if it is larger than any height tile, or changes its colours twice in one way', () => {
    const side = (n: number): [number, number] => [n - 1, 14];
    expect(() => pixelsOf(written([side(1025), side(4), [0, 40]]))).toThrow('1025 by 4');
    expect(() => pixelsOf(written([side(4), side(16384), [0, 40]]))).toThrow('4 by 16384');
    // Green taken from the others: a one, and the number 2.
    const green: [number, number] = [0b101, 3];
    expect(() => pixelsOf(written([side(4), side(4), [0, 4], green, green, [0, 40]]))).toThrow(
      'twice',
    );
  });
});
