// Prototype (not for main): what the cache of generated tiles must do. A stored tile comes back as
// it was, its key changes with whatever the tile depends on and with nothing else, the store lets
// go of the tile unused for longest, and a damaged entry is a miss.
import { webcrypto } from 'node:crypto';
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  PlaneGeometry,
  ShaderMaterial,
} from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HEIGHTS,
  LIMIT_BYTES,
  cacheClear,
  cacheGet,
  cacheHas,
  cacheKey,
  cachePut,
  cacheStats,
  contentKey,
  packTile,
  tileGet,
  tilePut,
  transferOf,
  unpackTile,
  type KeyParts,
} from '../../dev/globe/cache';
import { groundMesh } from '../../dev/globe/ground';
import { lightGround } from '../../dev/globe/layout';
import { NO_REF } from '../../dev/globe/ids';
import { build, type BuildJob, type Packed } from '../../dev/globe/job-build';
import { EXTENT, tileFrame } from '../../dev/globe/overture';
import { Packer, type BufferRef, type PackedLayer } from '../../dev/globe/pack';
import { shapeKey, sheetsAt, worldSheet } from '../../dev/globe/sheets';
import { unpack } from '../../dev/globe/unpack';
import { createRandom } from '../../src/geo/random';

/** IndexedDB as far as the cache uses it, in memory. Work is done at once and answered later. */
class MemoryDb {
  /** As on a full disk: every transaction that writes is aborted. */
  refuses = false;
  /** The transactions that write: all there were, and those not over yet. */
  writes = 0;
  writing = 0;
  stores = new Map<string, { rows: Map<string, unknown>; keyPath?: string }>();

  open() {
    const fresh = this.stores.size === 0;
    const db = {
      createObjectStore: (name: string, options?: { keyPath: string }) => {
        this.stores.set(name, { rows: new Map(), ...options });
        return { createIndex: () => undefined };
      },
      transaction: (_: string | string[], mode?: string) => this.transaction(mode === 'readwrite'),
    };
    const request = { result: db } as unknown as IDBOpenDBRequest;
    queueMicrotask(() => {
      if (fresh) request.onupgradeneeded?.({} as IDBVersionChangeEvent);
      request.onsuccess?.({} as Event);
    });
    return request;
  }

  private transaction(writes: boolean) {
    const aborts = this.refuses && writes;
    const error = aborts ? new DOMException('the disk is full', 'QuotaExceededError') : null;
    const tx = { objectStore: (name: string) => store(name), error } as unknown as IDBTransaction;
    if (writes) {
      this.writes++;
      this.writing++;
    }
    setTimeout(() => {
      if (writes) this.writing--;
      tx[aborts ? 'onabort' : 'oncomplete']?.({} as Event);
    }, 0);
    const answer = (result: unknown) => {
      const request = { result, error } as IDBRequest;
      queueMicrotask(() => request[aborts ? 'onerror' : 'onsuccess']?.({} as Event));
      return request;
    };
    const store = (name: string) => {
      const { rows, keyPath } = this.stores.get(name)!;
      return {
        get: (key: string) => answer(structuredClone(rows.get(key))),
        count: (key: string) => answer(rows.has(key) ? 1 : 0),
        getAll: () => answer([...rows.values()]),
        index: (path: string) => ({
          getAll: () =>
            answer(
              [...rows.values()].sort(
                (a, b) =>
                  ((a as Record<string, number>)[path] ?? 0) -
                  ((b as Record<string, number>)[path] ?? 0),
              ),
            ),
        }),
        put: (value: unknown, key?: string) => {
          if (!aborts)
            rows.set(key ?? (value as Record<string, string>)[keyPath!]!, structuredClone(value));
          return answer(undefined);
        },
        delete: (key: string) => answer(aborts || rows.delete(key)),
        clear: () => answer(aborts || rows.clear()),
      };
    };
    return tx;
  }
}

const memory = new MemoryDb();
vi.stubGlobal('indexedDB', memory);

const tile = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(tile);
const half = frame.sideM / 2;
const plain = <T>(value: T): T => structuredClone(value);

/** Two triangles a wall, as the generators leave them: no index, corners repeated. */
function soup(seed: number, walls: number) {
  const random = createRandom(seed);
  const between = (low: number, high: number) => low + random.next() * (high - low);
  const positions: number[] = [],
    normals: number[] = [],
    colours: number[] = [];
  for (let i = 0; i < walls; i++) {
    const [x, z, h] = [between(-half, half), between(-half, half), between(200, 900)];
    const angle = between(0, 7);
    const [dx, dz] = [Math.cos(angle), Math.sin(angle)];
    const corner = (along: number, up: number) => [x + dx * along, h + up, z + dz * along];
    const [a, b, c, d] = [corner(0, 0), corner(9, 0), corner(9, 7), corner(0, 7)];
    positions.push(...([a, b, c, a, c, d].flat() as number[]));
    const tint = [random.next(), random.next(), random.next()];
    for (let k = 0; k < 6; k++) {
      normals.push(dz, 0, -dx);
      colours.push(...tint);
    }
  }
  return {
    position: new Float32Array(positions),
    normal: new Float32Array(normals),
    color: new Float32Array(colours),
  };
}

/** A tile's own view, as job-build.ts makes one. */
function ownView() {
  const { position, normal, color } = soup(1, 400);
  // Corners on the source's own lattice, the tile's edge among them.
  const units = [0, 1, 17, 2048, 4095, EXTENT];
  units.forEach((u, i) => {
    position[i * 3] = (u - EXTENT / 2) * frame.mPerUnit;
    position[i * 3 + 2] = (EXTENT / 2 - u) * frame.mPerUnit;
  });
  const count = position.length / 3;
  const attribute = (array: Float32Array, itemSize: number) => ({
    array,
    itemSize,
    normalized: false,
  });
  const buildings: Packed = {
    attributes: {
      position: attribute(position, 3),
      normal: attribute(normal, 3),
      color: attribute(color, 3),
      facade: attribute(
        Float32Array.from({ length: count * 4 }, (_, i) => (i % 4 === 2 ? 11099455 : i / 7)),
        4,
      ),
    },
    index: Uint32Array.from({ length: count }, (_, i) => count - 1 - i),
    ids: {
      unit: 'vertex',
      refs: ['w1', 'r2'],
      ranges: new Uint32Array([0, 0, 600, NO_REF, 600, 6, 1, 606, count - 606]),
    },
  };
  return {
    buildings,
    ground: lightGround(groundMesh(frame, (x, y) => 280 + x / 90 + 6 * Math.sin(y / 70))),
    trees: Float32Array.from({ length: 500 }, (_, i) => Math.sin(i) * 100),
    picks: [{ ref: 'w1', height: 7.25, why: { height: 'stated' }, levels: null }],
    stats: { firstMs: 12.5, segments: undefined, high: -Infinity, low: -0 },
  };
}

/** A near detail, as detail.ts packs one: a mesh, trees that share a small shape, a texture and a
 * shader's uniforms. */
function nearDetail() {
  const geometry = new BufferGeometry();
  const arrays = soup(2, 300);
  for (const [name, array] of Object.entries(arrays))
    geometry.setAttribute(name, new BufferAttribute(array, 3));
  // Another object on the same stretch of the same buffer, by an index of the wider type.
  const second = new BufferGeometry();
  second.setAttribute('position', geometry.getAttribute('position'));
  second.setIndex(
    new BufferAttribute(
      Uint32Array.from({ length: 900 }, (_, i) => 1799 - i),
      1,
    ),
  );
  const picture = new DataTexture(
    Uint8Array.from({ length: 64 }, (_, i) => i * 3),
    4,
    4,
  );
  const water = new ShaderMaterial({
    uniforms: { depth: { value: 2.5 }, waves: { value: new Float32Array([0.1, 0.7]) } },
    vertexShader: 'void main() {}',
    fragmentShader: 'void main() {}',
  });
  const street = new Mesh(geometry, new MeshLambertMaterial({ map: picture }));
  street.userData.sources = [
    { ref: 'w9', start: 0, count: 1200 },
    { start: 1200, count: 90 },
    { ref: 'w7', start: 1290, count: 510 },
  ];
  const trees = new InstancedMesh(new PlaneGeometry(0.3337, 1.777), new MeshLambertMaterial(), 50);
  for (let i = 0; i < 50; i++)
    trees.setMatrixAt(
      i,
      new Matrix4()
        .makeRotationY(i)
        .scale({ x: 3 + i / 9, y: 8, z: 3 } as never)
        .setPosition(i * 11.1234 - half / 2, 270 + i / 7, i * -3.21),
    );
  const { layer } = new Packer()
    .add('streets', street)
    .add('water', new Mesh(second, water))
    .add('trees', trees)
    .done();
  return { layer, offset: { x: 0.25, y: 0.0583 }, density: { data: new Uint8Array(99).fill(7) } };
}

const furthest = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  expect(b.length).toBe(a.length);
  let most = 0;
  for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i]! - b[i]!));
  return most;
};
const floats = (layer: PackedLayer, ref: BufferRef) =>
  new Float32Array(layer.buffers[ref.buffer]!, ref.offset, ref.length);

describe('a stored tile', () => {
  it('comes back within 1 mm, and exactly in all but its positions and normals', async () => {
    const value = ownView();
    const before = plain(value);
    const bytes = await packTile(tile, value);
    expect(value).toEqual(before);
    const back = await unpackTile<typeof value>(bytes);

    const was = value.buildings.attributes,
      is = back.buildings.attributes;
    expect(furthest(was.position!.array as never, is.position!.array as never)).toBeLessThan(6e-4);
    expect(furthest(was.normal!.array as never, is.normal!.array as never)).toBeLessThan(2e-4);
    for (const name of ['position', 'normal']) was[name] = is[name]!;
    expect(back).toStrictEqual(value);

    const buffers = transferOf(before) as ArrayBuffer[];
    const raw = buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
    expect(bytes.byteLength).toBeLessThan(raw / 3);
  });

  it('stays within 1 mm half way between two steps, and in a coarse tile', async () => {
    for (const z of [14, 12, 10, 8, 6]) {
      const at = { z, x: tile.x >> (14 - z), y: tile.y >> (14 - z) };
      const { sideM } = tileFrame(at);
      const step = sideM / 2 ** Math.ceil(Math.log2(sideM * 1024));
      const array = new Float32Array(3000);
      for (let i = 0; i < 1000; i++) {
        const along = Math.round(((i / 999 - 0.5) * sideM) / step) + 0.5;
        array.set([along * step, (i * 1357 + 0.5) / 1024, -along * step], i * 3);
      }
      const mesh = { attributes: { position: { array, itemSize: 3, normalized: false } } };
      const back = await unpackTile<typeof mesh>(await packTile(at, mesh));
      expect(furthest(array, back.attributes.position.array)).toBeLessThan(6e-4);
    }
  });

  it('keeps the bits of positions that are no numbers, or too far off for the grid', async () => {
    for (const odd of [NaN, Infinity, -Infinity, 1e30]) {
      const array = new Float32Array([1.23456, 2, 3, 4, odd, 6]);
      const mesh = { attributes: { position: { array, itemSize: 3, normalized: false } } };
      const back = await unpackTile<typeof mesh>(await packTile(tile, mesh));
      expect(back.attributes.position.array).toEqual(array);
    }
  });

  it('keeps an array whose length its name does not lead one to expect', async () => {
    const value = {
      trees: Float32Array.from({ length: 7 }, (_, i) => i / 3),
      attributes: {
        position: { array: new Float32Array([0.12345, 1, 2, 3]), itemSize: 3, normalized: false },
      },
    };
    expect(await unpackTile(await packTile(tile, value))).toStrictEqual(value);
  });

  it('refuses what it cannot give back', async () => {
    for (const odd of [new Map([[1, 2]]), new Set([1]), new ArrayBuffer(8), new Date(0), () => 1])
      await expect(packTile(tile, { stats: { odd } })).rejects.toThrow('cannot store a');
  });

  it('keeps the corners on the source lattice, the tile edge among them, to the bit', async () => {
    const value = ownView();
    const back = await unpackTile<typeof value>(await packTile(tile, value));
    const corners = (view: typeof value) =>
      [0, 1, 2, 3, 4, 5].flatMap((i) => {
        const at = view.buildings.attributes.position!.array as Float32Array;
        return [at[i * 3], at[i * 3 + 2]];
      });
    expect(corners(back)).toEqual(corners(value));
  });

  it('gives equal heights on both sides of an edge, whatever the tile', async () => {
    const above = { ...tile, y: tile.y - 1 };
    const heights = Float32Array.from({ length: 300 }, (_, i) => 250 + Math.sin(i) * 40);
    const back = await Promise.all(
      [tile, above].map(async (at) => {
        const position = { array: heights, itemSize: 3, normalized: false };
        const bytes = await packTile(at, { attributes: { position } });
        const { attributes } = await unpackTile<Packed>(bytes);
        const array = attributes.position!.array as Float32Array;
        return array.filter((_, i) => i % 3 === 1);
      }),
    );
    expect(back[0]).toEqual(back[1]);
  });

  it('may lack any layer, and may have a mesh without a vertex', async () => {
    for (const value of [
      { ground: ownView().ground },
      { buildings: { attributes: {} } },
      {
        buildings: { attributes: {}, ids: { unit: 'vertex', refs: [], ranges: new Uint32Array() } },
      },
    ])
      expect(await unpackTile(await packTile(tile, value))).toStrictEqual(value);
  });

  it('is the same bytes for the same tile', async () => {
    const [a, b] = await Promise.all([ownView(), ownView()].map((view) => packTile(tile, view)));
    expect(Buffer.compare(Buffer.from(a!), Buffer.from(b!))).toBe(0);
  });

  it('keeps an encoded picture as it is', async () => {
    const picture = new Blob([new Uint8Array([9, 8, 7])], { type: 'image/webp' });
    const back = await unpackTile<{ picture: Blob }>(await packTile(tile, { picture }));
    expect(back.picture.type).toBe('image/webp');
    expect([...new Uint8Array(await back.picture.arrayBuffer())]).toEqual([9, 8, 7]);
  });

  it('holds a near detail that draws as it did', async () => {
    const value = nearDetail();
    const back = await unpackTile<typeof value>(await packTile(tile, value));
    const { layer } = back;
    expect({ ...back, layer: { ...layer, buffers: [] } }).toStrictEqual({
      ...value,
      layer: { ...value.layer, buffers: [] },
    });
    expect(layer.buffers.map((b) => b.byteLength)).toEqual(
      value.layer.buffers.map((b) => b.byteLength),
    );
    const [street, , trees] = layer.objects;
    const compare = (ref: BufferRef) => furthest(floats(value.layer, ref), floats(layer, ref));
    const mesh = layer.geometries[street!.geometry]!.attributes,
      crown = layer.geometries[trees!.geometry]!.attributes;
    expect(compare(mesh.position!.array)).toBeLessThan(6e-4);
    expect(compare(mesh.normal!.array)).toBeLessThan(2e-4);
    expect(compare(mesh.color!.array)).toBe(0);
    const whole = (from: PackedLayer, { buffer, type, offset, length }: BufferRef) =>
      type === 'Uint16Array'
        ? new Uint16Array(from.buffers[buffer]!, offset, length)
        : new Uint32Array(from.buffers[buffer]!, offset, length);
    const numbered = [
      ...value.layer.geometries.flatMap(({ index }) => (index ? [index.array] : [])),
      ...value.layer.objects.flatMap(({ ids }) => (ids ? [ids.ranges] : [])),
    ];
    expect(numbered.map(({ type }) => type)).toEqual(['Uint32Array', 'Uint16Array', 'Uint32Array']);
    for (const ref of numbered) expect(whole(layer, ref)).toEqual(whole(value.layer, ref));
    // The matrices make the small shape larger, and would an error in it.
    expect(compare(crown.position!.array)).toBe(0);
    expect(compare(trees!.instanceMatrix!)).toBe(0);

    const { layers } = unpack(layer);
    expect([...layers.keys()]).toEqual(['streets', 'water', 'trees']);
  });

  it('keeps the bits of a buffer that is read in two ways', async () => {
    const array = soup(3, 20).position;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(array, 3));
    geometry.setAttribute('weight', new BufferAttribute(array, 1));
    const { layer } = new Packer().add('streets', new Mesh(geometry)).done();
    const back = await unpackTile<{ layer: PackedLayer }>(await packTile(tile, { layer }));
    expect(new Float32Array(back.layer.buffers[0]!)).toEqual(array);
  });

  it('names each buffer to hand over once', () => {
    const { layer, density } = nearDetail();
    const list = transferOf({ layer, again: layer, density });
    expect(new Set(list).size).toBe(list.length);
    for (const buffer of [...layer.buffers, density.data.buffer]) expect(list).toContain(buffer);
  });
});

describe('the key', () => {
  const parts: KeyParts = {
    release: '2026-12-16.0',
    tile,
    level: 'L1',
    sheets: '0a1b2c3d',
    generators: { buildings: '3', ground: '1' },
    patches: '',
  };
  it('changes with each part', async () => {
    const others: Partial<KeyParts>[] = [
      { release: '2027-01-20.0' },
      { tile: { ...tile, x: tile.x + 1 } },
      { tile: { ...tile, y: tile.y + 1 } },
      { tile: { ...tile, z: 13 } },
      { level: 'N' },
      { level: 'L1-plain' },
      { sheets: '0a1b2c3e' },
      { generators: { buildings: '4', ground: '1' } },
      { generators: { buildings: '3' } },
      { generators: { buildings: '3', ground: '1', trees: '1' } },
      { generators: { buildings: '1', ground: '3' } },
      { generators: { buildings: '3', ground: '1', heights: HEIGHTS } },
      { patches: 'f00d' },
    ];
    const keys = await Promise.all([{}, ...others].map((o) => contentKey({ ...parts, ...o })));
    expect(new Set(keys).size).toBe(keys.length);
  });
  it('changes with nothing else', async () => {
    const key = await contentKey(parts);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    const same = {
      patches: '',
      generators: { ground: '1', buildings: '3' },
      sheets: '0a1b2c3d',
      level: 'L1' as const,
      tile: { y: tile.y, x: tile.x, z: tile.z },
      release: '2026-12-16.0',
      id: 7,
    };
    expect(await contentKey(same)).toBe(key);
  });
  it('is none where the page may not hash, so that the tile is made without the cache', async () => {
    vi.stubGlobal('crypto', {});
    try {
      expect(await contentKey(parts)).toBeUndefined();
    } finally {
      vi.stubGlobal('crypto', webcrypto);
    }
  });
});

describe('the store', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1000 });
    await cacheClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const later = () => vi.setSystemTime(Date.now() + 1000);
  const value = { stats: { note: 'a tile' } };

  it('gives a tile back without the network', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('asked the network');
    });
    const view = ownView();
    await tilePut('a', tile, view);
    expect(await cacheHas('a')).toBe(true);
    const back = await tileGet<typeof view>('a');
    expect(back?.picks).toEqual(view.picks);
    expect(await tileGet('b')).toBeUndefined();
  });

  it('lets go of the tile unused for longest', async () => {
    const { byteLength } = await packTile(tile, value);
    const limit = byteLength * 5;
    for (const key of ['a', 'b', 'c', 'd', 'e']) {
      await tilePut(key, tile, value, limit);
      later();
    }
    expect((await cacheStats()).tiles).toBe(5);
    await tileGet('a');
    later();
    await tilePut('f', tile, value, limit);
    // Down to four fifths of the limit: `b` and `c` go, and `a` stays because it was read.
    const left = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((key) => cacheHas(key)));
    expect(left).toEqual([true, false, false, true, true, true]);
    expect(await cacheStats()).toEqual({ tiles: 4, bytes: byteLength * 4 });
  });

  it('writes nothing when it is only read', async () => {
    await cachePut('a', { some: 1 }, 1);
    const { writes } = memory;
    expect(await cacheGet('a')).toEqual({ some: 1 });
    expect(await cacheGet('b')).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(memory.writes).toBe(writes);
  });

  it('has a tile that the build job read marked as used before the job is over', async () => {
    const sheets = { world: worldSheet };
    const job: BuildJob = {
      type: 'build',
      id: 1,
      tile,
      detail: 'near',
      texturePx: 2048,
      release: '2026-12-16.0',
      sheets,
      useCache: true,
    };
    const key = cacheKey(job.release, tile, 'near', 2048, shapeKey(sheetsAt(sheets, 'L1'), tile));
    const stored = {
      buildings: { attributes: {} },
      ground: { positions: new Float32Array(3) },
      picks: [],
      trees: new Float32Array(4),
      texture: 'a picture',
      stats: { buildings: 0 },
    };
    await cachePut(key, stored, 100);
    later();
    const usedAt = () => (memory.stores.get('index')!.rows.get(key) as { stored: number }).stored;
    const posted: object[] = [];
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({}));
    vi.stubGlobal('self', {
      postMessage: ({ type, stats }: { type: string; stats: { cache: string } }) =>
        posted.push({ type, cache: stats.cache, usedAt: usedAt(), writing: memory.writing }),
    });
    try {
      await build(job);
    } finally {
      vi.stubGlobal('createImageBitmap', undefined);
      vi.stubGlobal('self', undefined);
    }
    expect(posted).toEqual([
      { type: 'first', cache: 'hit', usedAt: 1000, writing: 0 },
      { type: 'complete', cache: 'hit', usedAt: 2000, writing: 0 },
    ]);
  });

  it('drops a damaged entry, which is then made again', async () => {
    const good = await packTile(tile, ownView());
    const flipped = good.slice();
    flipped[flipped.length >> 1]! ^= 0x10;
    for (const bad of [flipped, good.slice(0, 1000), new Uint8Array(0), { buildings: 1 }]) {
      await cachePut('a', bad, 1000);
      expect(await tileGet('a')).toBeUndefined();
      expect(await cacheHas('a')).toBe(false);
      await tilePut('a', tile, value);
      expect(await tileGet('a')).toEqual(value);
    }
  });

  it('gives nothing for a damaged entry that cannot be deleted either', async () => {
    await cachePut('a', new Uint8Array([1, 2, 3]), 3);
    memory.refuses = true;
    try {
      expect(await tileGet('a')).toBeUndefined();
      expect(await cacheHas('a')).toBe(true);
    } finally {
      memory.refuses = false;
    }
    expect(await tileGet('a')).toBeUndefined();
    expect(await cacheHas('a')).toBe(false);
  });

  it('keeps what the first interface stores, under the same limit and count', async () => {
    await cachePut('old', { some: new Float32Array([1.5]) }, LIMIT_BYTES);
    expect(await cacheGet('old')).toEqual({ some: new Float32Array([1.5]) });
    later();
    await tilePut('new', tile, value);
    expect(await cacheHas('old')).toBe(false);
    expect((await cacheStats()).tiles).toBe(1);
    await cacheClear();
    expect(await cacheStats()).toEqual({ tiles: 0, bytes: 0 });
  });
});
