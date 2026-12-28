// Prototype (not for main): two builds of the same tile give the same bytes, whatever the same
// worker built in between. The painted ground's texture needs a canvas and is not compared here.
import { describe, expect, it } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import { buildDetail, detailLayers } from '../../dev/globe/detail';
import { groundMesh, plantTrees, terrainGrid } from '../../dev/globe/ground';
import { buildingMesh } from '../../dev/globe/job-build';
import {
  EXTENT,
  tileFrame,
  type Props,
  type RawFeature,
  type TileId,
  type Unit,
} from '../../dev/globe/overture';
import { worldSheet } from '../../dev/globe/sheets';
import { createTerrain } from '../../src/render3d/terrain';

// A worker's canvases, drawing nothing: a sign's picture is packed as an empty one.
const pen = new Proxy({}, { get: () => () => undefined, set: () => true });
class Canvas {
  constructor(
    public width = 1,
    public height = 1,
  ) {}
  getContext() {
    return pen;
  }
  transferToImageBitmap() {
    return { width: this.width, height: this.height };
  }
}
const scope = globalThis as unknown as { document?: unknown; OffscreenCanvas?: unknown };
scope.OffscreenCanvas ??= Canvas;
scope.document ??= { createElement: () => new Canvas() };

/** A small town, made anew at each call: streets that cross, a tram, houses, flats and a garage, a
 * hall, a wood, a park, a pond and lamps, on a slope. */
function town(tile: TileId) {
  const at = (x: number, y: number): Unit => [tile.x * EXTENT + x, tile.y * EXTENT + y];
  const box = (x: number, y: number, w: number, h: number) => [
    [at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)],
  ];
  const osm = (record: string) =>
    JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` }]);
  const feature = (
    type: number,
    record: string,
    geometry: Unit[][],
    props: Props,
    tags?: Record<string, string>,
  ): RawFeature => ({
    id: `gers-${record}`,
    type,
    geometry,
    crosses: false,
    props: {
      ...props,
      sources: osm(record),
      ...(tags && { source_tags: JSON.stringify(tags) }),
    },
  });
  const line = (record: string, points: Unit[], nodes: number[], props: Props) =>
    feature(2, record, [points], {
      ...props,
      connectors: JSON.stringify(
        nodes.map((node, i) => ({ connector_id: `gers-n${node}`, at: i / (nodes.length - 1) })),
      ),
    });
  const road = { subtype: 'road', class: 'residential' };
  const buildings = [
    ...Array.from({ length: 30 }, (_, i) =>
      feature(3, `w${100 + i}`, box(300 + (i % 10) * 70, 1700 + Math.floor(i / 10) * 60, 32, 24), {
        class: 'house',
        height: 5 + (i % 4),
      }),
    ),
    ...Array.from({ length: 10 }, (_, i) =>
      feature(3, `w${200 + i}`, box(2200 + (i % 5) * 150, 1700 + (i > 4 ? 100 : 0), 100, 32), {
        class: 'apartments',
        height: 16,
        num_floors: 5,
      }),
    ),
    feature(3, 'w300', box(2100, 1900, 10, 10), { class: 'garage', height: 3 }),
    feature(3, 'r400', box(2200, 2200, 200, 90), { class: 'public', height: 30 }),
  ];
  const parts = [
    feature(3, 'w401', box(2200, 2200, 40, 40), { building_id: 'gers-r400', height: 38 }),
  ];
  const base = {
    land: [
      feature(3, 'w500', box(300, 2600, 900, 700), { class: 'wood' }, { natural: 'wood' }),
      ...Array.from({ length: 12 }, (_, i) =>
        feature(
          1,
          `n${600 + i}`,
          [[at(400 + i * 100, 1960)]],
          { class: 'tree' },
          { natural: 'tree' },
        ),
      ),
    ],
    landUse: [
      feature(3, 'w501', box(2300, 2600, 700, 600), { class: 'park' }, { leisure: 'park' }),
    ],
    water: [feature(3, 'w502', box(1300, 2700, 400, 300), { class: 'pond' }, { natural: 'water' })],
    infrastructure: [
      ...Array.from({ length: 6 }, (_, i) =>
        feature(1, `n${700 + i}`, [[at(500 + i * 200, 2015)]], {}, { highway: 'street_lamp' }),
      ),
      feature(1, 'n100', [[at(2000, 2000)]], {}, { highway: 'traffic_signals' }),
    ],
    landCover: [feature(3, 'w503', box(0, 0, 1500, 1500), { subtype: 'grass' })],
  };
  return {
    own: { buildings, parts },
    facts: {
      ...base,
      segments: [
        line('w1', [at(-60, 2000), at(2000, 2000), at(4150, 2000)], [101, 100, 102], road),
        line('w2', [at(2000, -60), at(2000, 2000), at(2000, 4150)], [103, 100, 104], road),
        line('w3', [at(-60, 1500), at(4150, 1480)], [105, 106], {
          subtype: 'rail',
          class: 'tram',
        }),
      ],
      connectors: (
        [
          [100, 2000, 2000],
          [101, -60, 2000],
          [102, 4150, 2000],
          [103, 2000, -60],
          [104, 2000, 4150],
          [105, -60, 1500],
          [106, 4150, 1480],
        ] as const
      ).map(([node, x, y]) => feature(1, `n${node}`, [[at(x, y)]], {})),
    },
    heightAt: (ux: number, uy: number) =>
      280 + (ux - tile.x * EXTENT) / 200 + 6 * Math.sin((uy - tile.y * EXTENT) / 700),
  };
}

const here = { z: 14, x: 8549, y: 5695 },
  elsewhere = { z: 14, x: 8203, y: 5450 };

/** Sent as a worker sends it, so that a buffer the first build handed over is gone for the next. */
const sent = <T>(message: T, transfer: readonly unknown[]): T =>
  structuredClone(message, {
    transfer: transfer.filter((item) => item instanceof ArrayBuffer),
  });

/** Every buffer in a message by its path, as bytes, and the rest of it as text. */
function contents(message: unknown) {
  const buffers = new Map<string, Uint8Array>();
  const plain: Record<string, unknown> = {};
  const walk = (value: unknown, path: string) => {
    if (value instanceof ArrayBuffer) buffers.set(path, new Uint8Array(value));
    else if (ArrayBuffer.isView(value))
      buffers.set(
        `${path}:${value.constructor.name}`,
        new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
      );
    else if (value && typeof value === 'object')
      for (const [key, item] of Object.entries(value)) walk(item, `${path}/${key}`);
    else plain[path] = value;
  };
  walk(message, '');
  return { buffers, plain };
}

function expectSame(a: unknown, b: unknown) {
  const one = contents(a),
    two = contents(b);
  expect([...two.buffers.keys()]).toEqual([...one.buffers.keys()]);
  const different = [...one.buffers].filter(
    ([path, bytes]) => Buffer.compare(bytes, two.buffers.get(path)!) !== 0,
  );
  expect(different.map(([path]) => path)).toEqual([]);
  expect(two.plain).toEqual(one.plain);
  return one;
}

describe('two builds of a tile', () => {
  const ownView = (tile: TileId, detail: 'near' | 'far') => {
    const { own, facts, heightAt } = town(tile);
    const frame = tileFrame(tile);
    const assembled = assembleBuildings(frame, own, [], { world: worldSheet });
    const { picks } = assembled;
    const terrain = createTerrain(terrainGrid(frame, heightAt), []);
    const { packed } = buildingMesh(frame, assembled, terrain, detail, '');
    const mask = new Uint8ClampedArray(64 * 64 * 4).fill(255, 0, 64 * 64);
    const { trees } = plantTrees(frame, mask, 64, facts.land, terrain.groundAt, 44, 9000);
    const ground = groundMesh(frame, terrain.groundAt);
    const buffers = [...Object.values(packed.attributes).map((a) => a.array), trees];
    return sent(
      { buildings: packed, ground, trees, picks },
      buffers.map((array) => array.buffer),
    );
  };
  for (const detail of ['near', 'far'] as const)
    it(`give the same bytes for its own view (${detail})`, () => {
      const first = ownView(here, detail);
      ownView(elsewhere, detail);
      const { buffers } = expectSame(first, ownView(here, detail));
      expect(first.trees.length).toBeGreaterThan(100);
      expect([...buffers.keys()].some((path) => path.includes('/buildings/ids/'))).toBe(true);
    });

  const nearDetail = (tile: TileId) => {
    const { own, facts, heightAt } = town(tile);
    const frame = tileFrame(tile);
    const { features } = assembleBuildings(frame, own, [], { world: worldSheet });
    const { layer, transfer, offset, density, stats } = buildDetail(
      frame,
      facts,
      features,
      heightAt,
      { layers: detailLayers, cells: 164, landCover: true, crowns: 'model' },
    );
    expect(stats.errors).toEqual([]);
    expect(stats.ok).toBe(true);
    const { counts, sizes } = stats;
    return sent({ layer: layer!, offset, density, counts, sizes }, transfer);
  };
  it('give the same bytes for its near detail', () => {
    const first = nearDetail(here);
    // The town has something in every layer but the bridges and the airport.
    const drawn = new Set(first.layer.objects.map((object) => object.layer));
    for (const name of ['streets', 'ground', 'buildings', 'trees', 'greenery', 'water', 'rail'])
      expect(drawn).toContain(name);
    expect(drawn).toContain('decor');
    for (const size of Object.values(first.sizes)) expect(size.skipped).toBe(0);
    nearDetail(elsewhere);
    expectSame(first, nearDetail(here));
  });
});
