// Prototype (not for main): the files of a street pack (dev/globe/pack-file.ts): what is read is what was
// built, two tiles meet at their edge, and what is no such file is refused.
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { town } from './globe-town';
import { packTile, unpackTile } from '../../dev/globe/cache';
import { buildDetail } from '../../dev/globe/detail';
import { keptOf, type KeptPart } from '../../dev/globe/job-detail';
import { fromLinked, linkable, linked } from '../../dev/globe/linked';
import { summaryBytes, type CutSummary } from '../../dev/globe/near-summary';
import { EXTENT, tileFrame, type TileId, type Unit } from '../../dev/globe/overture';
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

const west = { z: 14, x: 8549, y: 5695 },
  east = { ...west, x: 8550 };
const heightAt = (ux: number, uy: number) => 280 + 9 * Math.sin(ux / 700) + 6 * Math.cos(uy / 900);

const names = ['streets', 'ground', 'rail', 'bridges'] as const;
/** The hosted layers of the town, with a road on a bridge and one in a tunnel. */
function built(tile: TileId) {
  const { facts } = town(tile);
  const frame = tileFrame(tile);
  const at = (x: number, y: number): Unit => [tile.x * EXTENT + x, tile.y * EXTENT + y];
  const [road] = facts.segments;
  [
    [900, 'is_bridge', 1, 2300],
    [901, 'is_tunnel', -1, 2700],
  ].forEach(([number, flag, level, y]) =>
    facts.segments.push({
      ...road!,
      id: `gers-w${number}`,
      geometry: [[at(2500, Number(y)), at(3300, Number(y))]],
      props: {
        ...road!.props,
        sources: road!.props.sources!.toString().replace('w1@', `w${number}@`),
        connectors: '[]',
        road_flags: JSON.stringify([{ values: [flag] }]),
        level_rules: JSON.stringify([{ value: level }]),
      },
    }),
  );
  let summary: CutSummary | undefined;
  const { parts, stats } = buildDetail(
    frame,
    facts,
    [],
    heightAt,
    { layers: names, cells: 80, landCover: false, crowns: 'model' },
    [],
    { handOver: (_, made) => void (summary = made) },
  );
  expect(stats.errors).toEqual([]);
  const layers = Object.fromEntries(
    names.map((name) => [
      name,
      parts
        .filter((part) => part.name === name && !(name === 'bridges' && part.rest))
        .map(({ transfer, ...part }) => {
          void transfer;
          for (const texture of part.layer.textures) delete texture.bitmap;
          return keptOf(part);
        }),
    ]),
  ) as Record<(typeof names)[number], KeptPart[]>;
  return { frame, layers, summary: summary! };
}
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
    [word(12, 2 ** 31), 'cut off'],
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

describe('the file of the summary', () => {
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
