// Prototype (not for main): the files of a street pack (dev/globe/pack-file.ts): what is read is what was
// built, two tiles meet at their edge, and what is no such file is refused.
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  built,
  changed,
  changedSummary,
  names,
  saying,
  west,
  type Columns,
  type Entry,
  type Marked,
  type StoredBuffer,
} from './globe-pack-fixture';
import { inflated, packTile, unpackTile } from '../../dev/globe/cache';
import type { KeptPart } from '../../dev/globe/job-detail';
import { fromLinked, linkable, linked, planes, type LinkHead } from '../../dev/globe/linked';
import { readSummary, summaryBytes } from '../../dev/globe/near-summary';
import { tileFrame, type TileId } from '../../dev/globe/overture';
import type { BufferRef, PackedLayer } from '../../dev/globe/pack';
import {
  checkFile,
  layerFile,
  readLayer,
  readSummaryFile,
  summaryFile,
} from '../../dev/globe/pack-file';
import { packForm } from '../../dev/globe/street-pack';
import { unpack } from '../../dev/globe/unpack';

const east = { ...west, x: west.x + 1 };
const made = built(west);

type Attributes = Record<string, ArrayLike<number>>;
const types = { Float32Array, Int16Array, Uint16Array, Uint32Array } as const;
const arrayOf = ({ buffers }: PackedLayer, { buffer, type, offset, length }: BufferRef) =>
  new types[type as keyof typeof types](buffers[buffer]!, offset, length);
/** The arrays of an object's shape, and of its instances. */
function arraysOf(layer: PackedLayer, i: number): Attributes {
  const { geometry, instanceMatrix, instanceColor } = layer.objects[i]!;
  const { attributes, index } = layer.geometries[geometry]!;
  return {
    ...Object.fromEntries(
      Object.entries(attributes).map(([name, { array }]) => [name, arrayOf(layer, array)]),
    ),
    ...(index && { index: arrayOf(layer, index.array) }),
    ...(instanceMatrix && { instanceMatrix: arrayOf(layer, instanceMatrix) }),
    ...(instanceColor && { instanceColor: arrayOf(layer, instanceColor) }),
  };
}

/** Pictures as the page has them: their numbers, and all that is said of them. */
const picturesOf = (layer: PackedLayer) =>
  layer.textures.map(({ data, mipmaps, ...rest }) => ({
    ...rest,
    data: data && bytesAt(layer, data),
    mipmaps: mipmaps?.map((level) => ({ ...level, data: bytesAt(layer, level.data) })),
  }));
const bytesAt = ({ buffers }: PackedLayer, { buffer, type, offset, length }: BufferRef) => {
  const each = /8/.test(type) ? 1 : /16/.test(type) ? 2 : 4;
  return [type, Buffer.from(buffers[buffer]!, offset, length * each).toString('base64')];
};

describe.each(names)('the file of a layer: %s', (name) => {
  const parts = made.layers[name];

  it('gives back each object as the forms have it, and all that is said of it', async () => {
    const file = await layerFile(west, parts);
    const read = await readLayer(file);
    // As the page's own store gives it, to the byte: what is not linked is the same here.
    const stored = await unpackTile<{ parts: KeptPart[] }>(await packTile(west, { parts }));
    let taken = 0;
    expect(read.parts).toHaveLength(parts.length);
    read.parts.forEach(({ layer, offset, about }, n) => {
      const was = parts[n]!;
      expect({ offset, about: { ...about, bytes: 0 } }).toEqual({
        ...{ offset: was.offset, about: { ...was.about, bytes: 0 } },
      });
      const bytes = layer.buffers.reduce((sum, { byteLength }) => sum + byteLength, 0);
      expect(about.bytes).toBe(bytes);
      expect(layer.objects).toEqual(was.layer.objects);
      expect(layer.materials).toEqual(stored.parts[n]!.layer.materials);
      expect(picturesOf(layer)).toEqual(picturesOf(was.layer));
      const drawn = layer.objects.reduce((sum, { geometry, kind, count = 1 }) => {
        const { attributes, index } = layer.geometries[geometry]!;
        const corners = index?.array.length ?? attributes.position!.array.length / 3;
        return (
          sum + (kind === 'mesh' ? corners / 3 : kind === 'instanced' ? (corners / 3) * count : 0)
        );
      }, 0);
      const { triangles, ...size } = layer.sizes[name]!;
      expect(triangles).toBe(drawn);
      expect(size).toEqual({ ...was.layer.sizes[name], triangles: undefined, bytes });
      layer.objects.forEach((_, i) => {
        const mesh = linkable(was.layer, i);
        const { tileBits, heightStep } = packForm;
        const fine = { sideM: made.frame.sideM, tileBits, heightStep };
        const form = mesh && linked(mesh, { fine, octBits: 10, bendDeg: 0.5 });
        if (!form) return expect(arraysOf(layer, i)).toEqual(arraysOf(stored.parts[n]!.layer, i));
        taken++;
        // Whole numbers that stand for the length 1, which nothing but this flag says.
        const { attributes } = layer.geometries[layer.objects[i]!.geometry]!;
        for (const [name, { array, normalized }] of Object.entries(attributes))
          expect(normalized, name).toBe(array.type === 'Int16Array');
        const { position, normal, uv, rest, index } = fromLinked(form);
        expect(arraysOf(layer, i)).toEqual({
          ...{ position, index, ...rest, ...(normal && { normal }), ...(uv && { uv }) },
        });
      });
      expect(unpack(layer).layers.size).toBe(layer.objects.length ? 1 : 0);
    });
    expect(taken).toBeGreaterThan(0);
  });

  it('is the same each time, and leaves the parts as they are', async () => {
    const before = structuredClone(parts);
    const file = await layerFile(west, parts);
    expect(parts).toEqual(before);
    expect(Buffer.compare(file, await layerFile(west, parts))).toBe(0);
  });
});

/** The corners at a tile's edge, by how far along it they are and how high, both in steps. */
async function atEdge(tile: TileId, parts: KeptPart[], side: 1 | -1) {
  const { sideM } = tileFrame(tile);
  const { parts: read } = await readLayer(await layerFile(tile, parts));
  const [{ layer }] = read as [KeptPart];
  const { position } = arraysOf(layer, 0);
  const found = new Set<string>();
  let off = 0;
  for (let i = 0; i < position!.length; i += 3) {
    const [x, height, z] = [0, 1, 2].map((k) => position![i + k]!) as [number, number, number];
    const past = Math.abs(x - (side * sideM) / 2);
    if (past > 0.01) continue;
    off = Math.max(off, past);
    found.add([(z / sideM) * 2 ** packForm.tileBits, height * 1024].map(Math.round).join());
  }
  return { found, off };
}

it('puts the ground of two tiles at the same places along their edge', async () => {
  const beside = built(east);
  const one = await atEdge(west, made.layers.ground, 1);
  const other = await atEdge(east, beside.layers.ground, -1);
  // The edge itself is a step of the grid: what is left is the rounding of 32 bits.
  expect(Math.max(one.off, other.off)).toBeLessThan(5e-5);
  const common = [...one.found].filter((place) => other.found.has(place));
  expect(common.length).toBeGreaterThan(60);
});

it('refuses what is no such file, of another version, or not whole', async () => {
  const file = await layerFile(west, made.layers.ground);
  const word = (at: number, value: number) => {
    const other = file.slice();
    new DataView(other.buffer).setUint32(at, value, true);
    return other;
  };
  const start = 16 + new DataView(file.buffer).getUint32(8, true);
  const inner = gunzipSync(file.subarray(start));
  for (const [bytes, what] of [
    [new Uint8Array(3), 'too short'],
    [new TextEncoder().encode('<!doctype html><title>'), 'other bytes'],
    [word(4, 99), `form 99, and this code reads ${packForm.linked}`],
    [word(8, 2 ** 31), 'cut off'],
    [word(12, 2 ** 20), 'cut off'],
    [word(12, 2 ** 31), 'a list of 2147483648 bytes'],
    [new Uint8Array([...file.subarray(0, start), ...gzipSync(inner.subarray(0, -9))]), 'cut off'],
    [
      new Uint8Array([
        ...file.subarray(0, start),
        ...gzipSync(Buffer.concat([inner, new Uint8Array(1)])),
      ]),
      'too long',
    ],
  ] as const)
    await expect(readLayer(bytes)).rejects.toThrow(what);
  await expect(readLayer(file.slice(0, -9))).rejects.toThrow();
});

describe('a file from a server that agrees with its manifest', async () => {
  const file = await layerFile(west, made.layers.rail);
  /** The arrays that the rest has of a layer; one has distinct rows. */
  const arrayIn = ({ parts }: Marked) =>
    parts[0]!.layer.buffers.flatMap((buffer) => buffer.parts).find((array) => 'distinct' in array)!;

  it('is read, as these tests write it', async () => {
    const [ours, theirs] = [await readLayer(await changed(file, {})), await readLayer(file)];
    expect(ours).toEqual(theirs);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a row of three thousand million', { stride: 3e9, distinct: 0, length: 0 }],
    ['rows of no whole length', { stride: 1.5 }],
    ['rows of nothing', { stride: 0 }],
    ['more distinct rows than rows', { distinct: 4e9 }],
    ['less than none', { length: -3 }],
    ['more numbers than there are', { length: 3e9, stride: 3 }],
    ['streams of no width', { widths: [0, 0, 0, 0] }],
    ['streams that are missing', { widths: [1] }],
    ['streams that are none', { widths: 'x' }],
    ['a place that is none', { at: -8 }],
    ['raw bytes past the end', { widths: undefined, length: 4e9 }],
  ])('has no array with %s', async (_, wrong) => {
    const bad = await changed(file, { rest: (value) => void Object.assign(arrayIn(value), wrong) });
    const started = performance.now();
    await expect(readLayer(bad)).rejects.toThrow('not a layer of a street pack: an array');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each<[string, (buffers: StoredBuffer[]) => void]>([
    ['larger than all may be', (buffers) => (buffers[0]!.byteLength = 2 ** 40)],
    ['too large together', (all) => all.forEach((buffer) => (buffer.byteLength = 2 ** 29))],
    ['of no size', (buffers) => (buffers[0]!.byteLength = NaN)],
    [
      'told twice in one place',
      (buffers) => {
        const { parts } = buffers.find((buffer) => buffer.parts.length)!;
        parts.push(...Array.from({ length: 9 }, () => parts[0]!));
      },
    ],
  ])('has no buffer %s', async (_, spoil) => {
    const bad = await changed(file, { rest: ({ parts }) => spoil(parts[0]!.layer.buffers) });
    await expect(readLayer(bad)).rejects.toThrow('not a layer of a street pack: a buffer');
  });

  it('has no picture: it could be small as a file and huge as one', async () => {
    const picture = { $: 'blob', type: '', at: 0, size: 1 };
    const bad = await changed(file, { rest: (value) => void Object.assign(value, { picture }) });
    await expect(readLayer(bad)).rejects.toThrow('not a layer of a street pack: a picture');
  });

  it('has no name that every object knows of itself', async () => {
    const inherited = ['constructor', '__proto__', 'toString'];
    const own = [Object, Object.prototype].map((has) => Reflect.ownKeys(has).length);
    for (const name of inherited) {
      const typed = await changed(file, {
        rest: ({ parts }) => {
          const { buffers } = parts[0]!.layer;
          buffers[0]!.parts = [{ type: name, offset: 0, length: 0, at: 0 }];
        },
      });
      await expect(readLayer(typed)).rejects.toThrow(`: cannot store a ${name}`);
      // The sizes are looked up by a layer's name, and written to.
      const called = await changed(file, {
        rest: ({ parts }) => Object.assign((parts as unknown as KeptPart[])[0]!.about, { name }),
      });
      await expect(readLayer(called)).rejects.toThrow(': a part without its size');
      const listed = await changed(file, {
        list: (all) => all.map((one) => ({ ...one, geometry: name })),
      });
      await expect(readLayer(listed)).rejects.toThrow(': its list');
    }
    expect([Object, Object.prototype].map((has) => Reflect.ownKeys(has).length)).toEqual(own);
    const hidden = await changed(file, {
      rest: (value) =>
        void Object.defineProperty(value, '__proto__', { value: { more: 1 }, enumerable: true }),
    });
    await expect(readLayer(hidden)).rejects.toThrow(': a name that is none');
  });

  it('has steps to measure by, and columns with a name', async () => {
    const headed = (change: (head: LinkHead) => object) =>
      changed(file, {
        list: (all) => all.map((one) => ({ ...one, head: { ...one.head, ...change(one.head) } })),
      });
    for (const steps of [{ sideM: 0 }, { tileBits: -1 }, { heightStep: null }]) {
      const bad = await headed(({ fine }) => ({ fine: { ...fine, ...steps } }));
      await expect(readLayer(bad)).rejects.toThrow(': steps of no length');
    }
    const named = await headed(({ table }) => ({
      table: { names: [...(table?.names ?? []), 7], strides: [...(table?.strides ?? []), 1] },
    }));
    await expect(readLayer(named)).rejects.toThrow(': other columns told than a table has');
  });

  it('has no text that is longer than a tile needs', async () => {
    const many = Array.from({ length: 4e5 }, () => ({}));
    const rest = await changed(file, { rest: (value) => void Object.assign(value, { many }) });
    await expect(readLayer(rest)).rejects.toThrow('a text of 1');
    const list = await changed(file, { list: (all) => [...all, ...many] });
    await expect(readLayer(list)).rejects.toThrow('a list of 1');
  });

  it('is not inflated past a limit, whatever it says of itself', async () => {
    const zeros = new Uint8Array(gzipSync(Buffer.alloc(3e6)));
    expect(await inflated(zeros, 3e6)).toHaveLength(3e6);
    await expect(inflated(zeros, 3e6 - 1)).rejects.toThrow('3000000 bytes, of 2999999 at most');
    // It says fewer, and goes on.
    await expect(inflated(saying(zeros, 1000), 3e6)).rejects.toThrow('more bytes than it says');
    await expect(inflated(new Uint8Array(3), 9)).rejects.toThrow('cut off');
    // Both of a layer's, and the summary's, have a limit.
    const size = new DataView(file.buffer).getUint32(8, true);
    const rest = file.slice();
    new DataView(rest.buffer).setUint32(16 + size - 4, 2 ** 31, true);
    for (const bytes of [rest, saying(file, 2 ** 31)])
      await expect(readLayer(bytes)).rejects.toThrow('at most');
    const summary = saying(await summaryFile(made.summary), 2 ** 31);
    await expect(readSummaryFile(summary)).rejects.toThrow('at most');
    await expect(checkFile('summary', summary)).rejects.toThrow('at most');
  });

  /** One triangle, or more in one place, with a table. */
  const mesh = (corners: number, itemSize: number) => {
    const position = Float32Array.from(
      { length: corners * 3 },
      (_, i) => [0, 0, 0, 1, 0, 0, 0, 0, 1][i % 9]!,
    );
    const array = Float32Array.from({ length: corners * itemSize }, (_, i) => i);
    const attributes = { position: { array: position, itemSize: 3 }, tint: { array, itemSize } };
    const fine = { sideM: 2, tileBits: 10, heightStep: 1 };
    return linked({ attributes }, { fine, octBits: 10, bendDeg: 0 })!;
  };

  it('has no mesh with rows of any other length than it says', () => {
    const { head, streams } = mesh(3, 2);
    expect(fromLinked({ head, streams }).rest.tint).toHaveLength(6);
    for (const [names, strides] of [
      [
        ['a', 'b'],
        [3e8, 1 - 3e8],
      ],
      [['a'], [3e8]],
      [['a'], [1.5]],
      [['a'], [0]],
      [['a'], [1, 1]],
      [
        ['a', 'a'],
        [1, 1],
      ],
      [Array.from({ length: 99 }, (_, i) => `${i}`), Array.from({ length: 99 }, () => 1)],
    ] as [string[], number[]][])
      expect(() =>
        fromLinked({ head: { ...head, table: { ...head.table!, names, strides } }, streams }),
      ).toThrow('columns told');
  });

  it('has no mesh that takes more room than is left', async () => {
    const { head, streams } = mesh(3, 2);
    // Its places, its table and its index, and what it takes to read them.
    const bytes = 3 * (4 * 3 + 4 * 2 + 4) + 3 * (16 + 48);
    expect(fromLinked({ head, streams }, bytes).position).toHaveLength(9);
    expect(() => fromLinked({ head, streams }, bytes - 1)).toThrow('room');
    // Of zeros alone: 20 MB of triangles in some 20 kB.
    const many = 20e6;
    const flat = [new Uint8Array(many), new Uint8Array(0)];
    const says = { ...head, triangles: many, points: 0, vertices: many * 3, loose: 0, far: 0 };
    const list = ([first]: Entry[]) => [
      { ...first!, head: { ...says, across: 0, table: undefined }, sizes: [many, 0] },
    ];
    const bad = await changed(file, { list, streams: Buffer.concat(flat) });
    await expect(readLayer(bad)).rejects.toThrow('room');
  });

  it('does not look for a vertex among all of them again and again', () => {
    // A triangle told again and again, each corner with a row of its own: three places with all vertices.
    const { head, streams } = mesh(3, 1);
    const triangles = 2e5,
      corners = triangles * 3;
    const [LOOSE, FAR] = [15, 15];
    const each = (count: number, value: (i: number) => number) =>
      Uint32Array.from({ length: count }, (_, i) => value(i));
    const again = triangles - 1;
    const first = streams[0]![0]!,
      pair = streams[1]![0]!;
    const told: LinkHead = {
      ...head,
      ...{ triangles, loose: triangles, far: again * 3, vertices: corners },
      table: { ...head.table!, rows: corners, told: corners },
    };
    // Points 0, 1, 2 and then 0 again, as steps from the one before, turned to whole numbers.
    const back = each(again * 3, (i) => (i % 3 ? 2 : i ? 3 : 0));
    const list = [
      Uint8Array.from({ length: triangles }, (_, i) => (i ? (LOOSE << 4) | FAR : first)),
      Uint8Array.from({ length: triangles }, (_, i) => (i ? (FAR << 4) | FAR : pair)),
      planes(back),
      ...streams.slice(3, 6),
      // Each corner has the triangle's own normal, of which there is none, and a row that is new.
      new Uint8Array(triangles).fill(0b010101),
      planes(new Uint32Array(corners)),
      planes(each(corners, () => 2)),
    ];
    const started = performance.now();
    expect(() => fromLinked({ head: told, streams: list })).toThrow(
      'too many vertices in one place',
    );
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('has no shape that is missing, or told twice, or of another object', async () => {
    const none = await changed(file, { list: () => [], streams: new Uint8Array(0) });
    await expect(readLayer(none)).rejects.toThrow('a shape is missing');
    for (const [list, what] of [
      [(all: Entry[]) => [all[0], { ...all[0], sizes: [] }], 'told twice'],
      [(all: Entry[]) => all.map((one) => ({ ...one, geometry: 99 })), 'a shape of no object'],
      [(all: Entry[]) => all.map((one) => ({ ...one, sizes: [-1, 1] })), 'its list'],
      [(all: Entry[]) => all.map(({ head, ...one }) => (void head, one)), 'its list'],
      [() => null, 'its list'],
      [() => [null], 'its list'],
      [() => ({}), 'its list'],
    ] as [(all: Entry[]) => unknown, string][])
      await expect(readLayer(await changed(file, { list })), what).rejects.toThrow(
        `not a layer of a street pack: ${what === 'told twice' ? 'a shape told twice' : what}`,
      );
    // Nor one whose numbers are not there.
    const gone = await changed(file, {
      rest: ({ parts }) => {
        for (const { array } of parts[0]!.layer.layer.geometries.flatMap(({ attributes }) =>
          Object.values(attributes),
        ))
          array.offset += 2 ** 20;
      },
    });
    await expect(readLayer(gone)).rejects.toThrow('numbers that are missing');
    for (const parts of [null, {}, [null], [{}]])
      await expect(
        readLayer(await changed(file, { rest: (value) => void Object.assign(value, { parts }) })),
      ).rejects.toThrow('not a layer of a street pack: ');
  });
});

it('says of its gzips no machine they were made on', async () => {
  const file = await layerFile(west, made.layers.ground);
  const size = new DataView(file.buffer).getUint32(8, true);
  const summary = await summaryFile(made.summary);
  for (const gzip of [file.subarray(16), file.subarray(16 + size), summary])
    expect([...gzip.subarray(0, 10)]).toEqual([31, 139, 8, 0, 0, 0, 0, 0, gzip[8], 255]);
});

describe('the file of the summary', () => {
  /** What a summary may come to, bytes (pack-file.ts `ROOM`). */
  const MOST = 62e6;
  it('makes no more of its header than there is of it', async () => {
    const file = await summaryFile(made.summary);
    const read = (change: (header: { texts: string[] }) => object) =>
      readSummaryFile(changedSummary(file, (header) => change(header as { texts: string[] })));
    const fields = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${i}`, i]));
    // The texts that say what a kind of land is are JSON.
    const told = (count: number) => (header: { texts: string[] }) => ({
      ...header,
      texts: header.texts.map((text) =>
        text.startsWith('{')
          ? JSON.stringify({ ...(JSON.parse(text) as object), ...fields(count) })
          : text,
      ),
    });
    const { land } = await read(told(40));
    expect(land[0]).toMatchObject({ f39: 39 });
    // Every feature copies what is said of its kind.
    await expect(read(told(100))).rejects.toThrow('not a summary of a near detail: its land');
    const long = read((header) => ({ ...header, more: 'x'.repeat(2 ** 20) }));
    await expect(long).rejects.toThrow('not a summary of a near detail: its header');
    // What is wrong further in is told by its own error too.
    await expect(read((header) => ({ ...header, geo: { scale: 1 } }))).rejects.toThrow(
      'not a summary of a near detail: ',
    );
    await expect(readSummaryFile(new Uint8Array(30))).rejects.toThrow(
      'not a summary of a near detail: ',
    );
  });

  // Each is some 85 kB, and took 3 to 13 s and 0.4 to 4 GB to be read.
  it.each<[string, (header: { texts: string[] }, columns: Columns) => void]>([
    [
      'land of which much is said of each kind',
      ({ texts }, columns) => {
        const count = Math.floor(MOST / 29);
        const about = { kind: 'point', class: 'tree' };
        const fields = Array.from({ length: 62 }, (_, i) => [`f${i}`, i]);
        texts.push(JSON.stringify({ ...about, ...(Object.fromEntries(fields) as object) }));
        columns['land#'] = Uint32Array.of(count);
        columns['land[].about'] = new Uint32Array(count).fill(texts.length - 1);
        columns['land[].ref?'] = new Uint8Array(count);
        columns['land[].ref'] = new Uint32Array();
        columns['land[].rings#'] = new Uint32Array(count).fill(1);
        columns['land[].rings[]#'] = new Uint32Array(count).fill(1);
        columns['land[].rings[][]'] = new Float64Array(2 * count);
      },
    ],
    [
      'an airport of empty lists',
      (_, columns) => {
        const text = new Uint8Array(Buffer.from(`{"a":[[]${',[]'.repeat(MOST / 3 - 5)}]}`));
        columns['airport?'] = Uint8Array.of(1);
        columns['airport#'] = Uint32Array.of(text.length);
        columns.airport = text;
      },
    ],
    [
      'strips of no corner',
      (_, columns) => {
        const count = Math.floor(MOST / 5);
        columns['strips#'] = Uint32Array.of(count);
        columns['strips[]~'] = new Uint8Array(count).fill(1);
        columns['strips[]~#'] = new Uint32Array(count);
        for (const name of ['strips[]#', 'strips[][]']) columns[name] = columns[name]!.slice(0, 0);
        for (const name of ['strips[]~x', 'strips[]~y']) columns[name] = new Int32Array();
      },
    ],
    [
      'an outline of millions of corners',
      (_, columns) => {
        const count = Math.floor(MOST / 8);
        columns['strips#'] = Uint32Array.of(1);
        columns['strips[]~'] = Uint8Array.of(1);
        columns['strips[]~#'] = Uint32Array.of(count);
        for (const name of ['strips[]#', 'strips[][]']) columns[name] = columns[name]!.slice(0, 0);
        for (const name of ['strips[]~x', 'strips[]~y']) columns[name] = new Int32Array(count);
      },
    ],
  ])('a small file is none that takes far more to read: %s', async (_, change) => {
    const file = await summaryFile(made.summary);
    const large = changedSummary(
      file,
      (header) => header,
      (columns, header) => change(header as { texts: string[] }, columns),
    );
    expect(large.length).toBeLessThan(400e3);
    const bytes = new Uint8Array(gunzipSync(large));
    expect(bytes.length).toBeGreaterThan(MOST * 0.9);
    // By its file's size; and also where the file is large enough for that.
    const ways: [() => unknown, RegExp][] = [
      [() => readSummaryFile(large), /^not a summary of a near detail: a gzip of .* at most/],
      [() => readSummary(bytes), /^not a summary of a near detail: .*( things| at most)$/],
    ];
    for (const [read, why] of ways) {
      const { maxRSS: before } = process.resourceUsage();
      const started = performance.now();
      await expect((async () => read())()).rejects.toThrow(why);
      expect(performance.now() - started).toBeLessThan(3000);
      // Kilobytes.
      expect(process.resourceUsage().maxRSS - before).toBeLessThan(400e3);
    }
  });

  it('gives the summary back, and is looked through before it is used', async () => {
    const file = await summaryFile(made.summary);
    expect(summaryBytes(await readSummaryFile(file))).toEqual(summaryBytes(made.summary));
    await checkFile('summary', file);
    // Another file is held against its hash alone.
    await checkFile('ground', file.slice(0, 9));
    const other = gunzipSync(file);
    other[4] = 99;
    for (const bytes of [file.slice(0, -9), new Uint8Array(gzipSync(other)), new Uint8Array(0)])
      await expect(checkFile('summary', bytes)).rejects.toThrow();
  });
});
