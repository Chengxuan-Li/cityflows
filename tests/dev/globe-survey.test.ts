// Prototype (not for main): the world survey's own arithmetic: strata, the draw, the estimate.
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain script, without types
import * as survey from '../../bench/globe-survey.mjs';

const { allocate, centreOf, continentOf, drawRanks, eachTile, estimate, readDirectory } = survey;
const { seeded, strata, stratumOf, t95, tileAt, within } = survey;
const nameOf = (roads: number, buildings: number): string =>
  strata[stratumOf(roads, buildings)].name;

describe('strata', () => {
  it('tell tiles without streets or buildings from the rest', () => {
    expect(nameOf(0, 0)).toBe('none');
    expect(nameOf(0, 5)).toBe('buildings only');
    expect(nameOf(1e6, 0)).toBe('roads only');
  });

  it('go by the bytes of the streets, each bound belonging to the stratum above it', () => {
    for (const [at, { name, from }] of strata.entries()) {
      if (from === undefined) continue;
      expect(nameOf(from, 1)).toBe(name);
      if (from > 1) expect(nameOf(from - 1, 1)).toBe(strata[at - 1].name);
    }
    expect(nameOf(1e9, 1)).toBe('very dense');
  });
});

describe('places', () => {
  it('find the tile of a place, and its middle', () => {
    expect(tileAt(7.8522, 47.9959)).toEqual({ z: 14, x: 8549, y: 5695 });
    const { lon, lat } = centreOf(14, 8549, 5695);
    expect(tileAt(lon, lat)).toEqual({ z: 14, x: 8549, y: 5695 });
  });

  it('lie on their continent', () => {
    const places: [string, number, number][] = [
      ['Africa', 31.24, 30.05],
      ['Africa', 3.4, 6.45],
      ['Africa', 47.5, -18.9],
      ['Africa', 45.34, 2.04],
      ['Africa', -5.27, 35.17],
      ['Antarctica', 166.67, -77.85],
      ['Asia', 39.2, 21.5],
      ['Asia', 29.4, 40.2],
      ['Asia', 106.8, -6.2],
      ['Asia', 121, 14.6],
      ['Asia', 139.7, 35.7],
      ['Asia', 158.65, 53.02],
      ['Europe', 28.95, 41.01],
      ['Europe', 25.13, 35.34],
      ['Europe', -5.6, 36.02],
      ['Europe', -21.9, 64.15],
      ['Europe', 49.1, 55.8],
      ['North America', -51.7, 64.18],
      ['North America', -79.5, 9],
      ['North America', -149.9, 61.2],
      ['Oceania', -157.86, 21.31],
      ['Oceania', 147.18, -9.44],
      ['Oceania', 115.86, -31.95],
      ['Oceania', 174.76, -36.85],
      ['South America', -74.07, 4.71],
      ['South America', -34.9, -8.05],
    ];
    for (const [name, lon, lat] of places)
      expect([lon, lat, continentOf(lon, lat)]).toEqual([lon, lat, name]);
  });

  it('are within rings by the even-odd rule', () => {
    const square = (from: number, to: number) =>
      [
        [from, from],
        [to, from],
        [to, to],
        [from, to],
      ].map(([x, y]) => ({ x, y }));
    expect(within([square(0, 10)], 5, 5)).toBe(true);
    expect(within([square(0, 10)], 15, 5)).toBe(false);
    expect(within([square(0, 10), square(3, 7)], 5, 5)).toBe(false);
  });
});

describe('the draw', () => {
  it('is the same for a seed, and takes one from each run', () => {
    const ranks: number[] = drawRanks(1000, 10, seeded(7));
    expect(drawRanks(1000, 10, seeded(7))).toEqual(ranks);
    expect(drawRanks(1000, 10, seeded(8))).not.toEqual(ranks);
    expect(ranks.map((rank) => Math.floor(rank / 100))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('takes every tile where there are no more than wanted', () => {
    expect(drawRanks(3, 10, seeded(1))).toEqual([0, 1, 2]);
  });

  it('gives every rank the same chance', () => {
    const random = seeded(3);
    const hits = new Array<number>(20).fill(0);
    for (let i = 0; i < 8000; i++) for (const rank of drawRanks(20, 4, random)) hits[rank]!++;
    for (const count of hits) expect(Math.abs(count - 1600)).toBeLessThan(160);
  });

  it('is shared by size and spread, with a least for each', () => {
    const groups = [
      { size: 1000, spread: 1 },
      { size: 1000, spread: 3 },
      { size: 10, spread: 1 },
    ];
    expect(allocate(100, groups, 5)).toEqual([24, 71, 5]);
    expect(
      allocate(
        100,
        [
          { size: 4, spread: 1 },
          { size: 1000, spread: 1 },
        ],
        5,
      ),
    ).toEqual([4, 96]);
  });
});

describe('the estimate', () => {
  it('weighs each stratum by its tiles', () => {
    const found = estimate([
      { size: 100, values: [1, 2, 3] },
      { size: 10, values: [50, 70] },
    ]);
    expect(found.total).toBeCloseTo(800);
    const variance = (100 ** 2 * 0.97 * 1) / 3 + (10 ** 2 * 0.8 * 200) / 2;
    expect(found.half).toBeCloseTo(t95(found.df) * Math.sqrt(variance));
  });

  it('has no error where all is known, by a full count or by the bytes', () => {
    expect(estimate([{ size: 3, values: [1, 2, 6] }])).toMatchObject({ total: 9, half: 0 });
    const byBytes = estimate([{ size: 100, sum: 1500, values: [20, 40, 60], known: [10, 20, 30] }]);
    expect(byBytes.total).toBeCloseTo(3000);
    expect(byBytes.half).toBeCloseTo(0);
  });

  it('does not hide a stratum without a sample', () => {
    expect(estimate([{ size: 5, values: [] }]).half).toBe(Infinity);
    expect(estimate([{ size: 5, values: [3] }]).half).toBe(Infinity);
  });

  it('holds the truth in about 95 of 100 draws', () => {
    // Two strata with skewed values that go with known bytes, drawn again and again.
    const make = seeded(11);
    const world = [2000, 300].map((size, s) =>
      Array.from({ length: size }, () => {
        const known = (1 + 9 * make() ** 3) * (s ? 20 : 1);
        return { known, value: known * (0.6 + 0.8 * make()) + 1 };
      }),
    );
    const truth = world.flat().reduce((sum, item) => sum + item.value, 0);
    const random = seeded(12);
    let held = 0;
    for (let turn = 0; turn < 400; turn++) {
      const found = estimate(
        world.map((items) => {
          const drawn = drawRanks(items.length, 20, random).map((rank: number) => items[rank]!);
          return {
            size: items.length,
            sum: items.reduce((sum, item) => sum + item.known, 0),
            values: drawn.map((item: { value: number }) => item.value),
            known: drawn.map((item: { known: number }) => item.known),
          };
        }),
      );
      if (found.low <= truth && truth <= found.high) held++;
    }
    expect(held).toBeGreaterThan(400 * 0.92);
    expect(held).toBeLessThan(400 * 0.985);
  });

  it('knows the usual values of t', () => {
    expect(t95(4)).toBeCloseTo(2.776, 1);
    expect(t95(10)).toBeCloseTo(2.228, 2);
    expect(t95(Infinity)).toBeCloseTo(1.96, 2);
  });
});

describe('the archives', () => {
  it('give their directories as columns, with runs and shared places', () => {
    const varint = (value: number): number[] =>
      value < 128 ? [value] : [(value % 128) + 128, ...varint(Math.floor(value / 128))];
    const columns = [
      [5, 1, 300], // ids 5, 6, 306
      [1, 200, 0], // the second covers 200 tiles, the third is a directory
      [40, 1000, 7],
      [1, 0, 1], // at 0, right after it, at 0 again
    ];
    const bytes = new Uint8Array([3, ...columns.flat().flatMap(varint)]);
    const { ids, runs, lengths, offsets } = readDirectory(bytes);
    expect([...ids]).toEqual([5, 6, 306]);
    expect([...runs]).toEqual([1, 200, 0]);
    expect([...lengths]).toEqual([40, 1000, 7]);
    expect([...offsets]).toEqual([0, 40, 0]);
    expect(() => readDirectory(bytes.subarray(0, 8))).toThrow(/too early/);
  });

  it('are read side by side, each tile once', () => {
    const seen: number[][] = [];
    eachTile(
      { ids: [1, 4, 9], bytes: [10, 40, 90] },
      { ids: [4, 5], bytes: [7, 8] },
      (...tile: number[]) => seen.push(tile),
    );
    expect(seen).toEqual([
      [1, 10, 0],
      [4, 40, 7],
      [5, 0, 8],
      [9, 90, 0],
    ]);
  });
});
