// Prototype (not for main): a small town for the tests of the near detail (dev/globe/detail.ts), as
// the facts of one tile, and what a worker has that node has not.
import {
  EXTENT,
  type Props,
  type RawFeature,
  type TileId,
  type Unit,
} from '../../dev/globe/overture';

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
 * hall, a wood, a park, allotments, a pond and lamps, on a slope. */
export function town(tile: TileId) {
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
      feature(...([3, 'w504', box(600, 600, 500, 300), { class: 'allotments' }] as const), {
        landuse: 'allotments',
      }),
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
