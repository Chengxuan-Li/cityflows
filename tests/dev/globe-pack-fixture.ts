// Prototype (not for main): the hosted layers and the summary of the small town of globe-town.ts, and files of
// a street pack whose contents are changed, for the tests of who reads them (dev/globe/pack-file.ts).
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect } from 'vitest';
import { town } from './globe-town';
import { buildDetail } from '../../dev/globe/detail';
import { keptOf, type KeptPart } from '../../dev/globe/job-detail';
import type { LinkHead } from '../../dev/globe/linked';
import type { Summary } from '../../dev/globe/near-summary';
import { EXTENT, tileFrame, type TileId, type Unit } from '../../dev/globe/overture';
import type { PackedLayer } from '../../dev/globe/pack';

export const west = { z: 14, x: 8549, y: 5695 };
const heightAt = (ux: number, uy: number) => 280 + 9 * Math.sin(ux / 700) + 6 * Math.cos(uy / 900);

export const names = ['streets', 'ground', 'rail', 'bridges'] as const;
/** The hosted layers of the town, with a road on a bridge and one in a tunnel. */
export function built(tile: TileId) {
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
  let summary: Summary | undefined;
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
/** A layer's file of other contents: what stands in the rest, and the list with its streams. */
export type Marked = { parts: { layer: { layer: PackedLayer; buffers: StoredBuffer[] } }[] };
export interface StoredBuffer {
  byteLength: number;
  parts: Record<string, unknown>[];
}
export async function changed(
  file: Uint8Array<ArrayBuffer>,
  change: {
    rest?: (value: Marked) => void;
    list?: (list: Entry[]) => unknown;
    streams?: Uint8Array;
  },
) {
  const [, , size, length] = new Uint32Array(file.slice(0, 16).buffer);
  const rest = gunzipSync(file.subarray(16, 16 + size!)),
    all = gunzipSync(file.subarray(16 + size!));
  const text = rest.readUInt32LE(4);
  const value = JSON.parse(rest.subarray(8, 8 + text).toString()) as Marked;
  change.rest?.(value);
  const told = Buffer.from(JSON.stringify(value));
  const head = Buffer.from(rest.subarray(0, 8));
  head.writeUInt32LE(told.length, 4);
  const packed = gzipSync(Buffer.concat([head, told, rest.subarray(8 + text)]));
  const list = JSON.parse(all.subarray(0, length).toString()) as Entry[];
  const other = Buffer.from(JSON.stringify(change.list ? change.list(list) : list));
  const streams = change.streams ?? all.subarray(length);
  return new Uint8Array(
    Buffer.concat([
      file.subarray(0, 8),
      new Uint8Array(Uint32Array.of(packed.length, other.length).buffer),
      packed,
      gzipSync(Buffer.concat([other, streams])),
    ]),
  );
}
export interface Entry {
  part: number;
  geometry: number;
  head: LinkHead;
  sizes: number[];
}

/** A gzip that says another size of itself. */
export function saying(bytes: Uint8Array<ArrayBuffer>, size: number) {
  const other = bytes.slice();
  new DataView(other.buffer).setUint32(other.length - 4, size, true);
  return other;
}

const kinds = {
  ...{ f64: Float64Array, i32: Int32Array, u32: Uint32Array },
  ...{ i16: Int16Array, u8: Uint8Array },
};
export type Columns = Record<string, InstanceType<(typeof kinds)[keyof typeof kinds]>>;
/** A summary's file with another header, or with other numbers in its columns, or others of them. */
export function changedSummary(
  file: Uint8Array,
  change: (header: Record<string, unknown>) => unknown,
  others?: (columns: Columns, header: Record<string, unknown>) => void,
) {
  const all = gunzipSync(file);
  const padded = (n: number) => Math.ceil(n / 8) * 8;
  const length = all.readUInt32LE(8);
  const header = JSON.parse(all.subarray(16, 16 + length).toString()) as Record<string, unknown>;
  let rest = all.subarray(16 + padded(length));
  if (others) {
    let from = 0;
    const columns: Columns = {};
    for (const [name, kind, count] of header.columns as [string, keyof typeof kinds, number][]) {
      const size = count * kinds[kind].BYTES_PER_ELEMENT;
      columns[name] = new kinds[kind](Uint8Array.from(rest.subarray(from, from + size)).buffer);
      from += padded(size);
    }
    others(columns, header);
    from = 0;
    const now = Object.values(columns);
    rest = Buffer.alloc(now.reduce((sum, { byteLength }) => sum + padded(byteLength), 0));
    for (const { buffer, byteOffset, byteLength } of now) {
      rest.set(new Uint8Array(buffer, byteOffset, byteLength), from);
      from += padded(byteLength);
    }
    for (const column of header.columns as [string, string, number][])
      column[2] = columns[column[0]]!.length;
  }
  const text = Buffer.from(JSON.stringify(change(header)));
  const head = Buffer.from(all.subarray(0, 16));
  head.writeUInt32LE(text.length, 8);
  const gap = Buffer.alloc(padded(text.length) - text.length);
  return new Uint8Array(gzipSync(Buffer.concat([head, text, gap, rest]), { level: 1 }));
}
