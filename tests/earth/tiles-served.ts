/** Made-up vector tiles and archives, and a `fetch` that serves them, for the tests of
 * src/earth/tiles. Outlines are given in units of a z14 tile (4096 to a side), counted from the
 * north-west corner of the tile `HOME`, and cut into tiles as the real ones are. */
import { PbfWriter } from 'pbf';
import { zxyToTileId } from 'pmtiles';
import { OVERTURE_RELEASE } from '../../src/earth/tiles';
import type { Unit } from '../../src/earth/tiles/shapes';

export const HOME = { z: 14, x: 8549, y: 5695 } as const;
const EXTENT = 4096;
const REACH = 64;

type Value = string | number | boolean;
export interface Made {
  id?: string;
  props?: Record<string, Value>;
  /** Outer rings clockwise on the screen, holes the other way. */
  rings: Unit[][];
  /** They are lines, not areas. */
  line?: true;
}
type Layers = Record<string, Made[]>;

export const box = (x: number, y: number, w: number, h: number): Unit[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
export const hole = (x: number, y: number, w: number, h: number) => box(x, y, w, h).reverse();
export const osm = (record: string) =>
  JSON.stringify([{ property: '', dataset: 'OpenStreetMap', provider: 'osm', record_id: record }]);

/** A ring as the tile `dx`, `dy` from home holds it, in that tile's units. */
function cut(ring: Unit[], dx: number, dy: number): Unit[] {
  let points: Unit[] = ring.map(([x, y]) => [x - dx * EXTENT, y - dy * EXTENT]);
  for (const axis of [0, 1] as const)
    for (const [edge, side] of [
      [-REACH, 1],
      [EXTENT + REACH, -1],
    ] as const) {
      const kept: Unit[] = [];
      points.forEach((a, i) => {
        const b = points[(i + 1) % points.length]!;
        const aIn = (a[axis] - edge) * side >= 0,
          bIn = (b[axis] - edge) * side >= 0;
        if (aIn) kept.push(a);
        if (aIn === bIn) return;
        const t = (edge - a[axis]) / (b[axis] - a[axis]);
        kept.push([Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t)]);
      });
      points = kept;
    }
  return points;
}

export function vectorTile(layers: Layers, dx = 0, dy = 0): Uint8Array {
  const pbf = new PbfWriter();
  for (const [name, features] of Object.entries(layers)) {
    const keys: string[] = [],
      values: Value[] = [];
    const placeIn = <T>(list: T[], item: T) =>
      list.includes(item) ? list.indexOf(item) : list.push(item) - 1;
    pbf.writeMessage(
      3,
      (_, layer) => {
        layer.writeVarintField(15, 2);
        layer.writeStringField(1, name);
        layer.writeVarintField(5, EXTENT);
        for (const { id, props, rings, line } of features) {
          const here = line
            ? rings
            : rings.map((ring) => cut(ring, dx, dy)).filter((ring) => ring.length > 2);
          if (!here.length) continue;
          const tags = Object.entries({ ...(id && { id }), ...props }).flatMap(([key, value]) => [
            placeIn(keys, key),
            placeIn(values, value),
          ]);
          let x = 0,
            y = 0;
          const zigzag = (n: number) => (n << 1) ^ (n >> 31);
          const commands = here.flatMap((ring) => [
            ...ring.flatMap(([toX, toY], i) => {
              const move = [zigzag(toX - x), zigzag(toY - y)];
              [x, y] = [toX, toY];
              return [...(i ? (i === 1 ? [2 | ((ring.length - 1) << 3)] : []) : [9]), ...move];
            }),
            ...(line ? [] : [15]),
          ]);
          layer.writeMessage(
            2,
            (_, feature) => {
              feature.writePackedVarint(2, tags);
              feature.writeVarintField(3, line ? 2 : 3);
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
  }
  return pbf.finish();
}

/** The archive (PMTiles, version 3, nothing packed) of some tiles. */
export function archiveOf(tiles: { z: number; x: number; y: number; data: Uint8Array }[]) {
  const entries = tiles
    .map(({ z, x, y, data }) => ({ id: zxyToTileId(z, x, y), data }))
    .sort((a, b) => a.id - b.id);
  const directory = new PbfWriter();
  directory.writeVarint(entries.length);
  entries.forEach(({ id }, i) => directory.writeVarint(id - (entries[i - 1]?.id ?? 0)));
  entries.forEach(() => directory.writeVarint(1));
  entries.forEach(({ data }) => directory.writeVarint(data.length));
  entries.forEach((_, i) => directory.writeVarint(i ? 0 : 1));
  const root = directory.finish(),
    dataAt = 127 + root.length;
  const bytes = new Uint8Array(entries.reduce((sum, { data }) => sum + data.length, dataAt));
  const header = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('PMTiles'));
  bytes[7] = 3;
  const long = (at: number, n: number) => header.setBigUint64(at, BigInt(n), true);
  long(8, 127);
  long(16, root.length);
  long(24, dataAt);
  long(40, dataAt);
  long(56, dataAt);
  long(64, bytes.length - dataAt);
  bytes.set([1, 1, 1, 1, 0, 14], 96);
  bytes.set(root, 127);
  let at = dataAt;
  for (const { data } of entries) {
    bytes.set(data, at);
    at += data.length;
  }
  return bytes;
}

export interface World {
  building?: Made[];
  building_part?: Made[];
  /** Outlines in the units of the z8 tile that holds home. */
  division_area?: Made[];
  free?: { building?: Made[]; landcover?: Made[]; transportation?: Made[] };
  /** Tiles round home that hold something (default 2). */
  round?: number;
  home?: { x: number; y: number };
}
/** What a server does instead of answering as it should; undefined: it does not. `sent`: the
 * requests so far; `from`: the first byte that is asked for. */
export type Trouble = (
  url: string,
  sent: number,
  from: number,
) => Response | Promise<Response> | undefined;

/** A `fetch` over a made-up world, which counts what is asked of it. */
export function serve(world: World, trouble: Trouble = () => undefined) {
  const { building = [], building_part = [], division_area, free, round = 2 } = world;
  const home = world.home ?? HOME;
  const steps = Array.from({ length: 2 * round + 1 }, (_, i) => i - round);
  const tiles = steps.flatMap((dy) => steps.map((dx) => ({ dx, dy })));
  const wrap = (x: number) => (x + 2 ** 14) % 2 ** 14;
  const buildings = archiveOf(
    tiles.map(({ dx, dy }) => ({
      z: 14,
      x: wrap(home.x + dx),
      y: home.y + dy,
      data: vectorTile({ building, building_part }, dx, dy),
    })),
  );
  const divisions = archiveOf([
    {
      z: 8,
      x: home.x >> 6,
      y: home.y >> 6,
      data: vectorTile({ division_area: division_area ?? [] }),
    },
  ]);
  const asked: string[] = [];
  let running = 0;
  /** `twice`: requests for bytes that were asked for before. */
  const seen = { asked, most: 0, aborted: 0, twice: 0 };
  const ranges = new Set<string>();
  const answer = async (url: string, init?: RequestInit): Promise<Response> => {
    asked.push(url);
    const what = `${url} ${new Headers(init?.headers).get('range')}`;
    if (ranges.has(what)) seen.twice++;
    ranges.add(what);
    const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get('range') ?? '');
    const odd = trouble(url, asked.length, Number(range?.[1] ?? 0));
    if (odd) return odd;
    await new Promise((done) => setTimeout(done, 0));
    if (url.includes(`/${OVERTURE_RELEASE}/`)) {
      const file = url.endsWith('/buildings.pmtiles') ? buildings : divisions;
      return new Response(file.slice(Number(range![1]), Number(range![2]) + 1), { status: 206 });
    }
    if (url.endsWith('/planet'))
      return Response.json({ tiles: ['https://free.test/planet/v1/{z}/{x}/{y}.pbf'] });
    const [x, y] = /14\/(\d+)\/(\d+)\.pbf$/.exec(url)!.slice(1).map(Number) as [number, number];
    let dx = x - home.x;
    if (Math.abs(dx) > 2 ** 13) dx -= Math.sign(dx) * 2 ** 14;
    return new Response(vectorTile({ ...free }, dx, y - home.y).slice().buffer);
  };
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    running++;
    seen.most = Math.max(seen.most, running);
    return new Promise<Response>((resolve, reject) => {
      const stop = () => {
        seen.aborted++;
        reject(init!.signal!.reason as Error);
      };
      init?.signal?.addEventListener('abort', stop, { once: true });
      answer(String(input), init).then(resolve, reject);
    }).finally(() => void running--);
  };
  return { fetch, seen };
}
