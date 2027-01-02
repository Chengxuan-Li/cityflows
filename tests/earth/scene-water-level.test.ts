import { describe, expect, it } from 'vitest';
import { rulesFor } from '../../src/earth/rules/regional';
import { deckMesh, decksOf } from '../../src/earth/scene/decks';
import { tileLand } from '../../src/earth/scene/land';
import { plainTile, type PlainTile } from '../../src/earth/scene/plain';
import { specimenHouses } from '../../src/earth/scene/specimen';
import {
  EXTENT,
  tileFrame,
  unitToLonLat,
  type RawFeature,
  type Unit,
} from '../../src/earth/scene/streets/facts';
import { isShoreFact, levelIn, watersOf } from '../../src/earth/scene/water-level';
import type { OsmData } from '../../src/importers/osm/parse';

const { tile } = specimenHouses();
const boxOf = (x: number) => ({
  ...{ minX: x * EXTENT, minY: tile.y * EXTENT },
  ...{ maxX: (x + 1) * EXTENT, maxY: (tile.y + 1) * EXTENT },
});
const [left, top] = [tile.x * EXTENT, tile.y * EXTENT];
const middle = top + EXTENT / 2;
/** A river of 300 units, some 110 m, from west to east through two tiles and on. */
const HALF = 150;
const ring: Unit[] = [
  [left - 2 * EXTENT, middle - HALF],
  [left + 4 * EXTENT, middle - HALF],
  [left + 4 * EXTENT, middle + HALF],
  [left - 2 * EXTENT, middle + HALF],
  [left - 2 * EXTENT, middle - HALF],
];
const river = (subtype: string): RawFeature[] => [
  {
    ...{ type: 3, geometry: [ring] },
    props: { subtype, source_tags: JSON.stringify({ natural: 'water', water: subtype }) },
  } as unknown as RawFeature,
];
/** The valley falls by 4 m a tile to the east; its sides rise by a tenth. */
const fall = (x: number) => 50 - (4 * (x - left)) / EXTENT;
const valley = (x: number, y: number) =>
  fall(x) + Math.max(0, Math.abs(y - middle) - HALF + 60) / 25;
/** What lies over the river in the heights: as wide as `wide` units at the middle of the tile. */
const across = (wide: number, high: number) => (x: number, y: number) =>
  Math.abs(x - left - EXTENT / 2) < wide / 2 && Math.abs(y - middle) < HALF
    ? Math.max(valley(x, y), fall(x) + high)
    : valley(x, y);

describe('the level of the water', () => {
  const waters = (subtype: string, raw: (x: number, y: number) => number, x = tile.x) =>
    watersOf(river(subtype), boxOf(x), raw)!;

  it('is one across a river, also where a ridge crosses it, and falls along it', () => {
    // One side of the river lies higher, and half of it is a ridge.
    const ridge = (x: number, y: number) =>
      across(70, 9)(x, y) + (y > middle ? (y - middle) / 200 : 0);
    const { level } = waters('river', ridge);
    for (let x = left; x <= left + EXTENT; x += 97) {
      const over = [-0.9, -0.5, 0, 0.5, 0.9].map((k) => level(x, middle + k * HALF)!);
      expect(Math.max(...over) - Math.min(...over)).toBeLessThan(0.5);
      expect(Math.abs(over[2]! - fall(x))).toBeLessThan(1.6);
    }
  });

  it('is not lifted by a bridge in the heights', () => {
    const [plain, bridged] = [valley, across(70, 12)].map((raw) => waters('river', raw).level);
    for (let x = left; x <= left + EXTENT; x += 53)
      expect(Math.abs(bridged!(x, middle)! - plain!(x, middle)!)).toBeLessThan(0.15);
    // A wide one, over water that does not run.
    const calm = waters('lake', (x, y) => across(400, 4)(x, y) - fall(x) + 50).level;
    for (let x = left; x <= left + EXTENT; x += 53)
      expect(Math.abs(calm(x, middle)! - 49)).toBeLessThan(0.15);
  });

  it('has the ground over it by the water and no ridge in it', () => {
    const { level, ground, bed } = waters('river', across(70, 12));
    for (let x = left; x <= left + EXTENT; x += 97)
      for (let y = middle - HALF - 60; y <= middle + HALF + 60; y += 15) {
        expect(ground(x, y)).toBeGreaterThan(level(x, y)! + 0.25);
        if (Math.abs(y - middle) < HALF - 30) expect(ground(x, y)).toBeLessThan(fall(x) + 6);
        if (Math.abs(y - middle) < HALF - 30) expect(bed(x, y)).toBeLessThan(level(x, y)! + 1.01);
        expect(bed(x, y)).toBeGreaterThan(level(x, y)! + 0.25);
      }
    expect(ground(left + 100, middle + 1500)).toBe(valley(left + 100, middle + 1500));
  });

  it('is the same from two tiles at their edge', () => {
    const wild = (x: number, y: number) =>
      across(70, 12)(x + EXTENT / 2 - 40, y) + 2 * Math.sin(x / 90) * Math.cos(y / 70);
    const [here, there] = [0, 1].map((n) => waters('river', wild, tile.x + n));
    for (let y = top; y <= top + EXTENT; y += 31) {
      const x = left + EXTENT;
      expect(here!.level(x, y)).toBe(there!.level(x, y));
      expect(here!.ground(x, y)).toBe(there!.ground(x, y));
    }
  });

  it('has a mole with an even top, which the heights have only here and there', () => {
    // From the north bank to the river's middle, two cells wide.
    const [west, east] = [left + 2000, left + 2026];
    const rings: Unit[][] = [
      [
        [west, middle - HALF],
        [east, middle - HALF],
        [east, middle],
        [west, middle],
        [west, middle - HALF],
      ],
    ];
    const mole = {
      ...{ type: 3, geometry: rings },
      props: { source_tags: JSON.stringify({ man_made: 'breakwater' }) },
    } as unknown as RawFeature;
    expect(isShoreFact(mole)).toBe(true);
    const sunk = (x: number, y: number) =>
      x > west && x < east && Math.sin(y / 15) > 0.3 ? valley(x, y) + 3 : valley(x, y);
    const tops = (beside: RawFeature[]) => {
      const { ground, level, bed } = watersOf(river('river'), boxOf(tile.x), sunk, beside)!;
      return Array.from({ length: 12 }, (_, i) => {
        const y = middle - 130 + 10 * i;
        expect(bed(west + 13, y)).toBe(ground(west + 13, y));
        return ground(west + 13, y) - level(west + 13, y)!;
      });
    };
    const even = tops([mole]);
    expect(Math.min(...even)).toBeGreaterThan(1.5);
    expect(Math.max(...even) - Math.min(...even)).toBeLessThan(0.6);
  });

  /** What the map has on the north shore from one place to another, 500 units deep. */
  const north = (from: number, to: number, tags: object) => {
    const [x0, x1, y0, y1] = [left + from, left + to, middle - HALF - 500, middle - HALF];
    const rings: Unit[][] = [
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0, y0],
      ],
    ];
    const props = { source_tags: JSON.stringify(tags) };
    return { type: 3, geometry: rings, props } as unknown as RawFeature;
  };
  /** Both shores lie 5 m over the water and are level. */
  const high = (_x: number, y: number) => (Math.abs(y - middle) < HALF ? 45 : 50);
  const shores = (...beside: RawFeature[]) =>
    watersOf(river('river'), boxOf(tile.x), high, beside)!;
  const edge = middle - HALF;

  it('runs down into the water over a beach, and has a bank elsewhere', () => {
    const { ground, level } = shores(north(0, 2000, { natural: 'beach' }));
    const over = (x: number, out: number) =>
      ground(left + x, edge - out) - level(left + x, edge - out)!;
    // On the shore, and further and further from it.
    const beach = [0, 15, 30, 45, 60].map((out) => over(1000, out));
    expect(beach[0]).toBeLessThan(0.5);
    for (let i = 1; i < beach.length; i++) {
      expect(beach[i]).toBeGreaterThan(beach[i - 1]!);
      expect(beach[i]! - beach[i - 1]!).toBeLessThan(2.5);
    }
    expect(ground(left + 1000, edge - 170)).toBe(50);
    expect(over(3500, 0)).toBeGreaterThan(4.5);
    // The far shore, of which the map says nothing.
    expect(ground(left + 1000, middle + HALF + 15)).toBeCloseTo(50, 2);
    // And from the one to the other over some 20 m, not at once: the bank is 5 m high.
    for (let x = 1500; x < 2500; x += 20)
      expect(Math.abs(over(x + 20, 5) - over(x, 5))).toBeLessThan(3);
  });

  it('has one beach on both sides of the edge of two tiles', () => {
    const beside = [
      north(EXTENT - 900, EXTENT + 40, { natural: 'beach' }),
      north(EXTENT + 40, EXTENT + 900, { natural: 'wood' }),
    ];
    const steep = (x: number, y: number) => high(x, y) - (3 * (x - left)) / EXTENT;
    const [here, there] = [tile.x, tile.x + 1].map((x) =>
      watersOf(river('river'), boxOf(x), steep, beside)!,
    );
    for (let y = edge - 250; y < edge + 50; y += 7)
      expect(here!.ground(left + EXTENT, y)).toBeCloseTo(there!.ground(left + EXTENT, y), 6);
  });

  it('keeps the bank of a beach that a wall holds, and of a high wooded shore', () => {
    const wall = {
      ...{ type: 2, props: { source_tags: JSON.stringify({ man_made: 'quay' }) } },
      geometry: [
        [
          [left, edge],
          [left + 2000, edge],
        ],
      ],
    } as unknown as RawFeature;
    const over = (...beside: RawFeature[]) => {
      const { ground, level } = shores(...beside);
      return ground(left + 1000, edge - 5) - level(left + 1000, edge - 5)!;
    };
    expect(over(north(0, 2000, { natural: 'beach' }), wall)).toBeGreaterThan(4);
    expect(over(north(0, 2000, { natural: 'wood' }))).toBeGreaterThan(4);
    expect(over(north(0, 2000, { natural: 'wetland' }))).toBeLessThan(0.7);
  });

  it('crosses over as a grid in metres', () => {
    const { level, gridIn } = waters('river', valley);
    const at = levelIn(gridIn([left, middle], 0.4));
    expect(at(400, 10)).toBeCloseTo(level(left + 1000, middle + 25)!, 4);
    expect(at(400, 900)).toBeUndefined();
  });
});

describe('the water of a tile of the plain town', () => {
  const raw = across(70, 12);
  const made = (x: number): PlainTile => {
    const one = { ...tile, x };
    const { mPerUnit, cx, cy, origin, sideM } = tileFrame(one);
    const waters = watersOf(river('river'), boxOf(x), raw)!;
    const line: Unit[] = [0, 1].map((n) => [left + (6 * n - 2) * EXTENT, middle]);
    const weir: Unit[] = [-HALF, HALF].map((y) => [left + 1000, middle + y]);
    const node = [...ring.slice(0, 4), ...line, ...weir].map(([u, v], i) => ({
      ...{ id: i + 1, tag: {} },
      ...unitToLonLat(u, v),
    }));
    const osm = {
      ...{ node, relation: [] },
      way: [
        { id: 9, nd: [1, 2, 3, 4, 1], tag: { natural: 'water', water: 'river' } },
        { id: 10, nd: [5, 6], tag: { waterway: 'river' } },
        { id: 11, nd: [7, 8], tag: { waterway: 'weir' } },
      ],
    } as unknown as OsmData;
    return plainTile(
      { ...specimenHouses(), tile: one, frame: { ...origin, tile: one, sideM }, features: [] },
      osm,
      rulesFor('DE'),
      ...([undefined, true, tileLand(one, waters.ground)] as const),
      waters.gridIn([cx, cy], mPerUnit),
    );
  };
  const [here, there] = [made(tile.x), made(tile.x + 1)];
  const half = tileFrame(tile).sideM / 2;

  it('is level across, has banks beside it, and no ground over it', () => {
    const { corners, flow } = here.water;
    expect(corners.length).toBeGreaterThan(1000);
    expect(flow!.some((v) => v !== 0)).toBe(true);
    expect(here.banks!.position!.array.length).toBeGreaterThan(1000);
    const waters = watersOf(river('river'), boxOf(tile.x), raw)!;
    const { mPerUnit, cx, cy } = tileFrame(tile);
    const level = levelIn(waters.gridIn([cx, cy], mPerUnit));
    for (let i = 0; i < corners.length; i += 3)
      expect(Math.abs(corners[i + 1]! - level(corners[i]!, corners[i + 2]!)!)).toBeLessThan(0.3);
    // No triangle of the bare ground has its middle in the river, but the walls at the tile's edges.
    const { position, index } = here.land!.bare;
    const at = (n: number) => [0, 1, 2].map((k) => position!.array[3 * index!.array[n]! + k]!);
    for (let n = 0; n < index!.array.length; n += 3) {
      const [a, b, c] = [at(n), at(n + 1), at(n + 2)];
      const [x, , y] = [0, 1, 2].map((k) => (a[k]! + b[k]! + c[k]!) / 3);
      if (Math.abs(y!) > HALF * mPerUnit - 1 || Math.abs(x!) > half - 1) continue;
      throw new Error(`ground in the water at ${x} ${y}`);
    }
  });

  it('has the weirs in it, each in the tile it lies in', () => {
    expect(here.docks!.position!.array.length).toBeGreaterThan(0);
    expect(there.docks).toBeUndefined();
  });

  it('meets that of the next tile at their edge, and so do its banks', () => {
    const edge = (list: ArrayLike<number>, x: number) => {
      const out = new Map<string, number[]>();
      for (let i = 0; i < list.length; i += 3)
        if (Math.abs(list[i]! - x) < 0.02) {
          const y = list[i + 2]!.toFixed(1);
          out.set(y, [...(out.get(y) ?? []), list[i + 1]!]);
        }
      return out;
    };
    // The water goes on over the edge a little: nothing shows between.
    const reach = Math.max(...here.water.corners.filter((_, i) => i % 3 === 0));
    expect(reach).toBeGreaterThan(half + 0.2);
    expect(reach).toBeLessThan(half + 1);
    const [a, b] = [
      edge(here.banks!.position!.array, half),
      edge(there.banks!.position!.array, -half),
    ];
    const both = [...a.keys()].filter((y) => b.has(y));
    // One bank on each side.
    expect(both.length).toBeGreaterThan(1);
    for (const y of both)
      for (const most of [Math.min, Math.max])
        expect(Math.abs(most(...a.get(y)!) - most(...b.get(y)!))).toBeLessThan(0.15);
  });
});

describe('a bridge over the water of the plain town', () => {
  const places = [-60, -20, 20, 60, 200].map((x) => ({ x, y: 0 }));
  const site = {
    at: (node: number) => places[node],
    ground: ({ x }: { x: number }) => (x < 0 ? 10 : 14),
    isWater: ({ x }: { x: number }) => Math.abs(x) < 30,
  };
  const way = (bridge: boolean, ...nodes: number[]) => ({ bridge, nodes });
  it('goes straight from bank to bank', () => {
    const decks = decksOf([way(true, 0, 1, 2, 3), way(false, 3, 4)], site, 500);
    expect(decks.map(({ line }) => line.map(({ h }) => +h.toFixed(1)))).toEqual([
      [10, 11.3, 12.7, 14],
    ]);
    const { position, normal } = deckMesh(decks[0]!.line, 8);
    expect(position.length).toBe(normal.length);
    expect(position.length).toBe(3 * 3 * 6 * 3);
  });
  it('ends on the ground at the edge of its tile, as it does in the next', () => {
    const [deck] = decksOf([way(true, 0, 1, 2, 3)], site, 40);
    expect(deck!.line.map(({ x, h }) => [x, +h.toFixed(1)])).toEqual([
      [-40, 10],
      [-20, 11],
      [20, 13],
      [40, 14],
    ]);
  });
  it('is the ground’s where it crosses no water and no valley', () => {
    expect(decksOf([way(true, 3, 4)], site, 500)).toEqual([]);
  });
  it('has a path beside a street on the street’s deck, and not one over it', () => {
    const at = (node: number) => (node < 10 ? places[node] : { x: places[node - 10]!.x, y: 6 });
    const ground = ({ x, y }: { x: number; y: number }) =>
      site.ground({ x }) - (y && x > 0 ? 8 : 0);
    const street = { ...way(true, 0, 3), layer: 1, halfM: 4 };
    const heights = (layer: number) =>
      decksOf([street, { ...way(true, 10, 13), layer }], { ...site, at, ground }, 500)[1]!.line;
    for (const { x, h } of heights(1)) expect(h).toBeCloseTo(12 + x / 30);
    expect(heights(2).map(({ h }) => h)).toEqual([10, 6]);
    // The same beside a track, 4 m wide.
    const track = { ...street, halfM: 2 };
    const [, walk] = decksOf(
      [track, { ...way(true, 10, 13), layer: 1 }],
      { ...site, at, ground },
      500,
    );
    for (const { x, h } of walk!.line) expect(h).toBeCloseTo(12 + x / 30);
  });
  it('has a track beside a street on the street’s deck, and a path under it below', () => {
    // At 10 the street, at 20 the track beside it, at 30 one over it, at 40 the path.
    const offs = [0, 0, 7, 1, 1];
    const at = (node: number) => ({ x: places[node % 10]!.x, y: offs[Math.floor(node / 10)]! });
    const ground = ({ x, y }: { x: number; y: number }) =>
      site.ground({ x }) - (y === 7 && x > 0 ? 3 : 0);
    const over = (first: number, layer: number, halfM?: number, track = false) => ({
      ...{ ...way(true, first, first + 3), layer, track },
      ...(halfM !== undefined && { halfM }),
    });
    const street = over(10, 2, 4);
    const lie = (other: ReturnType<typeof over>) =>
      decksOf([street, other], { ...site, at, ground }, 500)[1]!.line;
    for (const layer of [1, 2])
      for (const { x, h } of lie(over(20, layer, 2, true))) expect(h).toBeCloseTo(12 + x / 30);
    expect(lie(over(30, 3, 2, true)).map(({ h }) => h)).toEqual([10, 14]);
    for (const { x, h } of lie(over(40, 1))) expect(h).toBeCloseTo(12 + x / 30 - 3.3);
  });
  it('has a track that crosses a street on its own deck, and one beside a street of two parts on its', () => {
    const at = (node: number) =>
      [places[0]!, { x: 0, y: 0 }, places[3]!, { x: -60, y: 6 }, { x: 60, y: -6 }, { x: 60, y: 6 }][
        node
      ];
    const ground = ({ x, y }: { x: number; y: number }) =>
      site.ground({ x }) - (y && x > 0 ? 3 : 0);
    const street = (...nodes: number[]) => ({ ...way(true, ...nodes), layer: 1, halfM: 4 });
    const track = (to: number) => ({ ...way(true, 3, to), layer: 2, halfM: 2, track: true });
    const on = (...ways: ReturnType<typeof street>[]) =>
      decksOf(ways, { ...site, at, ground }, 500).at(-1)!.line;
    expect(on(street(0, 2), track(4)).map(({ h }) => h)).toEqual([10, 11]);
    for (const { x, h } of on(street(0, 1), street(1, 2), track(5)))
      expect(h).toBeCloseTo(12 + x / 30);
  });
  it('goes straight over a valley without water', () => {
    const dry = {
      ...{ ...site, isWater: () => false },
      ground: (p: { x: number }) => site.ground(p) - (Math.abs(p.x) < 20 ? 9 : 0),
    };
    const [deck] = decksOf([way(true, 0, 1, 2, 3)], dry, 500);
    expect(deck!.line.map(({ h }) => +h.toFixed(1))).toEqual([10, 11.3, 12.7, 14]);
  });
});
