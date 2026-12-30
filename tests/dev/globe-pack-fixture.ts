// Prototype (not for main): the hosted layers and the summary of the small town of globe-town.ts, and files of
// a street pack whose contents are changed, for the tests of who reads them (dev/globe/pack-file.ts).
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect } from 'vitest';
import { town } from './globe-town';
import { buildDetail } from '../../dev/globe/detail';
import { keptOf, type KeptPart } from '../../dev/globe/job-detail';
import type { TileFacts } from '../../dev/globe/osm';
import type { LinkHead } from '../../dev/globe/linked';
import type { Summary } from '../../dev/globe/near-summary';
import {
  EXTENT,
  tileFrame,
  type RawFeature,
  type TileId,
  type Unit,
} from '../../dev/globe/overture';
import type { PackedLayer } from '../../dev/globe/pack';

export const west = { z: 14, x: 8549, y: 5695 };
const heightAt = (ux: number, uy: number) => 280 + 9 * Math.sin(ux / 700) + 6 * Math.cos(uy / 900);

export const names = ['streets', 'ground', 'rail', 'bridges'] as const;
/** The hosted layers of the town, with a road on a bridge and one in a tunnel. */
export function built(tile: TileId) {
  const { facts } = town(tile);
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
  return builtOf(tile, facts);
}

/** The town and all else that a summary can tell of: a road over the pond and one that dips into a tunnel, a
 * railway in a cutting with two platforms, a covered footbridge with stairs that have a rail, an elevator, a
 * zebra crossing, two streets with a sign at their entry, a hedge, a turbine, a power line, a cliff, a car
 * park with its drive, and an airport. Not with one: only the United Kingdom has beacons. */
export function full(tile: TileId) {
  const { facts, own, deep } = fullFacts(tile);
  return { ...builtOf(tile, facts, deep), own };
}
export function fullFacts(tile: TileId) {
  const { facts, own } = town(tile);
  const at = (x: number, y: number): Unit => [tile.x * EXTENT + x, tile.y * EXTENT + y];
  const box = (x: number, y: number, w: number, h: number) => [
    ...[at(x, y), at(x + w, y)],
    ...[at(x + w, y + h), at(x, y + h)],
  ];
  const sources = (record: string) =>
    JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` }]);
  const feature = (record: string, geometry: Unit[], props: object): RawFeature => ({
    ...{ id: `gers-${record}`, type: Math.min(3, geometry.length), crosses: false },
    ...{ geometry: [geometry], props: { sources: sources(record), ...props } },
  });
  const tagged = (
    record: string,
    geometry: Unit[],
    tags: Record<string, string>,
    line = false,
  ) => ({
    ...feature(record, geometry, { source_tags: JSON.stringify(tags) }),
    ...(line && { type: 2 }),
  });
  /** A way with a node at each point, numbered from its own number times ten, or by these names. */
  const way = (
    number: number,
    points: Unit[],
    { nodes = [], ...props }: { nodes?: (string | undefined)[]; [name: string]: unknown },
  ) => {
    const names = points.map((_, i) => nodes[i] ?? `n${number}${i}`);
    const between = names.map((name, i) => ({
      ...{ connector_id: `gers-${name}`, at: i / (names.length - 1) },
    }));
    facts.segments.push({
      ...feature(`w${number}`, points, { connectors: JSON.stringify(between), ...props }),
      type: 2,
    });
    names.forEach((name, i) => {
      if (!nodes[i]) facts.connectors.push(feature(name, [points[i]!], {}));
    });
  };
  const road = { subtype: 'road', class: 'residential' },
    foot = { subtype: 'road', class: 'footway' };
  const flags = (values: string[], between?: [number, number]) =>
    JSON.stringify([{ values, ...(between && { between }) }]);
  const level = (value: number, between?: [number, number]) =>
    JSON.stringify([{ value, ...(between && { between }) }]);
  way(800, [at(1100, 2850), at(1250, 2850), at(1750, 2850), at(2000, 2850)], {
    ...{ ...road, road_flags: flags(['is_bridge'], [0.3, 0.7]), level_rules: level(1, [0.3, 0.7]) },
  });
  way(801, [at(2100, 3400), at(2500, 3400), at(3100, 3400), at(3500, 3400)], {
    ...{ ...road, road_flags: flags(['is_tunnel'], [0.3, 0.7]) },
    level_rules: level(-1, [0.3, 0.7]),
  });
  const rail = { subtype: 'rail', class: 'standard_gauge' };
  way(802, [at(-60, 1150), at(1000, 1150), at(3000, 1150), at(4150, 1150)], {
    ...{ ...rail, rail_flags: flags(['is_tunnel'], [0.3, 0.7]) },
    level_rules: level(-1, [0.3, 0.7]),
  });
  // The bridge, its stairs, a path on from them, and one that is no more than mapped.
  way(810, [at(2100, 1716), at(2340, 1716)], {
    ...{ ...foot, road_flags: flags(['is_bridge', 'is_covered']), level_rules: level(1) },
  });
  way(811, [at(2340, 1716), at(2340, 1760)], { ...foot, class: 'steps', nodes: ['n8101'] });
  way(812, [at(2340, 1760), at(2340, 1950)], { ...foot, nodes: ['n8111'] });
  // Beside the road over the pond, and with its foot on another road.
  way(816, [at(1200, 2866), at(1800, 2866)], {
    ...{ ...foot, road_flags: flags(['is_bridge']), level_rules: level(1) },
  });
  way(817, [at(1800, 2866), at(1998, 2866)], { ...foot, class: 'steps', nodes: ['n8161'] });
  // A road that climbs onto a bridge beside the footbridge.
  way(823, [at(2050, 1695), at(2150, 1695), at(2300, 1695), at(2500, 1695)], {
    ...{ ...road, road_flags: flags(['is_bridge'], [0.3, 0.7]), level_rules: level(1, [0.3, 0.7]) },
  });
  way(813, [at(500, 2200), at(900, 2300)], foot);
  way(814, [at(3000, 800), at(3000, 860)], foot);
  way(815, [at(3000, 800), at(3060, 800)], {
    ...{ ...foot, road_flags: flags(['is_bridge']), level_rules: level(1) },
  });
  way(820, [at(1500, 2550), at(2000, 2000)], {
    ...{ ...road, nodes: [undefined, 'n100'] },
    access_restrictions: JSON.stringify([
      { access_type: 'allowed', when: { recognized: ['as_private'] } },
    ]),
  });
  way(821, [at(1400, 1750), at(2000, 2000)], {
    ...{ ...road, nodes: [undefined, 'n100'] },
    access_restrictions: JSON.stringify([
      { access_type: 'denied', when: { mode: ['motor_vehicle'] } },
    ]),
  });
  way(822, [at(3300, 2000), at(3300, 1900)], { ...road, class: 'service', subclass: 'driveway' });
  const terminal = box(2600, 2600, 300, 100);
  own.buildings.push(feature('w870', terminal, { height: 9 }));
  facts.infrastructure.push(
    tagged('n850', [at(3000, 800)], { highway: 'elevator' }),
    tagged('n851', [at(1600, 2000)], { highway: 'crossing', crossing: 'zebra' }),
    tagged('w852', [at(3300, 700), at(3900, 700), at(3950, 900)], { power: 'line' }, true),
    tagged('n853', [at(3300, 700)], { power: 'tower' }),
    tagged('n854', [at(3700, 400)], { 'generator:source': 'wind', power: 'generator' }),
    tagged('w855', box(3250, 1800, 160, 100), { amenity: 'parking' }),
    tagged('w856', box(1500, 1160, 260, 12), { railway: 'platform' }),
    tagged('w858', [at(2300, 1170), at(2600, 1170)], { railway: 'platform' }, true),
    tagged('n859', [at(1000, 1495)], { railway: 'tram_stop' }),
    tagged('w857', [at(3000, 300), at(3600, 320)], { barrier: 'city_wall' }, true),
    tagged('w871', [at(200, 3700), at(3900, 3700)], { aeroway: 'runway', ref: '09/27' }),
    tagged('w872', [at(200, 3300), at(3900, 3300)], { aeroway: 'taxiway', ref: 'A' }),
    tagged('w873', box(2500, 2750, 600, 450), { aeroway: 'apron' }),
    tagged('w874', terminal, { aeroway: 'terminal' }),
    tagged('n876', [at(2750, 2700)], { aeroway: 'gate', ref: '1' }),
    tagged('w875', [at(2750, 3300), at(2750, 2730)], { aeroway: 'parking_position', ref: '1' }),
  );
  facts.land.push(
    tagged('w860', [at(1250, 2690), at(1750, 2720)], { natural: 'cliff', height: '12' }, true),
    tagged('w861', [at(300, 300), at(1400, 330)], { natural: 'tree_row' }, true),
    tagged('w862', [at(300, 400), at(1400, 430)], { barrier: 'hedge' }, true),
  );
  facts.water.push(
    tagged('w863', [at(1500, 3000), at(1450, 3500), at(1600, 4150)], { waterway: 'stream' }, true),
  );
  // Beside the tile there is water by which the heights go.
  const round = [
    tagged('w864', box(4090, 2200, 200, 90), { natural: 'water' }),
    tagged('w863', [at(1450, 3500), at(1600, 4150)], { waterway: 'stream' }, true),
  ];
  // The pond lies in a gorge, so that what crosses it goes straight from side to side.
  const deep = (ux: number, uy: number) => {
    const [x, y] = [ux - tile.x * EXTENT - 1500, uy - tile.y * EXTENT - 2850];
    return heightAt(ux, uy) - 25 * Math.max(0, 1 - Math.abs(x / 250) - Math.abs(y / 600));
  };
  return { facts: { ...facts, waterRound: round } satisfies TileFacts, own, deep };
}

function builtOf(tile: TileId, facts: TileFacts, heights = heightAt) {
  const frame = tileFrame(tile);
  let summary: Summary | undefined;
  const { parts, stats } = buildDetail(
    frame,
    facts,
    [],
    heights,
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
