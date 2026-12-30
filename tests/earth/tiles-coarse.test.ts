import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CELLS,
  LEVELS,
  builtAt,
  closed,
  figuresOf,
  halved,
  joined,
  over,
  simpler,
  softened,
  townOf,
  within,
  type Grid,
} from '../../bench/earth-coarse';
import { areaTile } from '../../bench/earth-coarse-tile';
import { createTiles } from '../../src/earth/tiles';
import { COARSE } from '../../src/earth/tiles/coarse-form';
import { EXTENT, areaOf, boxOf, type Polygon, type Unit } from '../../src/earth/tiles/shapes';
import { writeArchive } from '../../src/tiled/pmtiles';
import { box, hole, vectorTile } from './tiles-served';

const areas = (polygons: readonly Polygon[]) => polygons.map(areaOf).sort((a, b) => a - b);

describe('houses grown together', () => {
  it('close the gaps that are narrower than asked, and no others', () => {
    const row = [[box(100, 100, 50, 50)], [box(160, 100, 50, 50)], [box(240, 100, 50, 50)]];
    const [alone, both, ...none] = closed(row, 20);
    expect(none).toEqual([]);
    expect(areas([alone!, both!])).toEqual([50 * 50, 110 * 50]);
  });

  it('keep a yard that is wider than that', () => {
    const [ring] = closed([[box(0, 0, 200, 200), hole(50, 50, 100, 100)]], 40);
    expect(ring).toHaveLength(2);
    expect(closed([[box(0, 0, 200, 200), hole(80, 80, 30, 30)]], 40)[0]).toHaveLength(1);
  });

  it('are cut at the tile’s edge, with their yards', () => {
    const cut = within([[box(-100, 100, 200, 200), hole(-50, 150, 100, 100)]], 0);
    expect(areas(cut)).toEqual([100 * 200 - 50 * 100]);
    expect(within([[box(-100, 100, 50, 50)]], 0)).toEqual([]);
  });

  it('have fewer points, none left out that lies far off, and all on the tile’s edge', () => {
    const ring: Unit[] = [...box(0, 100, 400, 200), [0, 200]];
    ring.splice(1, 0, [200, 101]);
    ring.splice(3, 0, [360, 200]);
    const plain = simpler(ring, 5);
    expect(plain).toHaveLength(6);
    expect(plain).toContainEqual([0, 200]);
    expect(plain).toContainEqual([360, 200]);
    expect(plain).not.toContainEqual([200, 101]);
  });

  it('are one over the edge between two tiles, and those that are small there are left out', () => {
    const level = { leastM2: 100, errorM: 1 };
    const pieces = [
      { dx: 0, dy: 0, polygons: [[box(EXTENT - 100, 200, 104, 100)], [box(10, 10, 12, 12)]] },
      { dx: 1, dy: 0, polygons: [[box(-4, 200, 104, 100)]] },
    ];
    const one = joined(pieces, 2, level, 1);
    expect(areas(one)).toEqual([100 * 50]);
    expect(boxOf(one[0]!)).toMatchObject({ minX: EXTENT / 2 - 50, maxX: EXTENT / 2 + 50 });
    // Half as many units to a metre: a building of the same metres is a quarter as many.
    expect(LEVELS[11].closeM).toBe(4 * LEVELS[13].closeM);
  });

  it('are as high as those of them whose height is mapped, by the ground these cover', () => {
    const blocks = [[box(0, 0, 100, 100)], [box(200, 0, 100, 100)], [box(400, 0, 9, 9)]];
    const facts = [
      { x: 10, y: 10, area: 100, heightM: 4 },
      { x: 50, y: 50, area: 300, heightM: 12 },
      { x: 90, y: 90, area: 400 },
      { x: 250, y: 50, area: 400 },
      { x: 900, y: 50, area: 400, heightM: 50 },
    ];
    expect(figuresOf(blocks, facts)).toEqual([
      { heightM: 10, mapped: 50 },
      { heightM: 0, mapped: 0 },
      { heightM: 0, mapped: 0 },
    ]);
  });
});

describe('the tint of a town', () => {
  const grid = (side: number, is: (x: number, y: number) => number): Grid => ({
    side,
    values: Float32Array.from({ length: side * side }, (_, i) => is(i % side, (i / side) | 0)),
  });
  const cell = EXTENT / CELLS;

  it('counts the points that are built on, not those in a yard', () => {
    const hit = builtAt([[box(0, 0, 1024, 1024), hole(256, 256, 512, 512)]], 16);
    expect(hit.reduce((sum, one) => sum + one, 0)).toBe(16 - 4);
    expect([hit[0], hit[1 * 16 + 1], hit[4]]).toEqual([1, 0, 0]);
  });

  it('is full for a street of houses in gardens, and none for a farm', () => {
    expect([townOf(0.01), townOf(0.2)]).toEqual([0, 1]);
  });

  it('melts four cells into one, and an edge into its neighbours', () => {
    expect([...halved(grid(4, (x) => (x < 1 ? 1 : 0))).values]).toEqual([0.5, 0, 0.5, 0]);
    const soft = softened(grid(5, (x, y) => (x === 2 && y === 2 ? 1 : 0))).values;
    expect(soft[12]).toBeCloseTo(0.25);
    expect(soft.reduce((sum, one) => sum + one, 0)).toBeCloseTo(1);
  });

  it('has a line halfway between town and none', () => {
    const [town, ...none] = over(
      grid(256, (x, y) => +(x >= 20 && x < 30 && y >= 40 && y < 50)),
      0,
      0,
      0.5,
    );
    expect(none).toEqual([]);
    const { minX, maxX, minY, maxY } = boxOf(town!);
    expect([minX, maxX, minY, maxY].map((n) => n / cell)).toEqual([20, 30, 40, 50]);
  });

  it('goes on over the tile’s edge, so that its end is not seen', () => {
    const all = grid(3 * CELLS, () => 1);
    const [whole] = over(all, CELLS, CELLS, 0.5);
    const { minX, maxX } = boxOf(whole!);
    expect(minX).toBeLessThan(-cell);
    expect(maxX).toBeGreaterThan(EXTENT + cell);
  });

  it('keeps two towns that meet in a corner whole, each line closed', () => {
    const two = grid(CELLS, (x, y) => +((x === 9 && y === 9) || (x === 10 && y === 10)));
    // Its middle is half town: above that they are two, below it one.
    expect(over(two, 0, 0, 0.6)).toHaveLength(2);
    expect(over(two, 0, 0, 0.4)).toHaveLength(1);
  });

  it('keeps a park open', () => {
    const [town] = over(
      grid(
        CELLS,
        (x, y) => +(x > 5 && x < 40 && y > 5 && y < 40 && !(x > 15 && x < 25 && y > 15 && y < 25)),
      ),
      ...([0, 0, 0.5] as const),
    );
    expect(town).toHaveLength(2);
  });
});

describe('the archive of towns', () => {
  const tile = { z: 13, x: 4274, y: 2847 };
  const free = vectorTile({ building: [{ rings: [box(100, 100, 300, 300)] }] });
  afterEach(() => vi.unstubAllGlobals());

  /** What the page reads where the archive answers so. */
  async function reads(answer: (init?: RequestInit) => Response, z = 13) {
    const asked: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      asked.push(url);
      if (url.startsWith('https://towns.test')) return Promise.resolve(answer(init));
      return Promise.resolve(
        url.endsWith('/planet')
          ? Response.json({ tiles: ['https://free.test/{z}/{x}/{y}.pbf'] })
          : new Response(free.slice().buffer),
      );
    });
    const towns = 'https://towns.test/towns.pmtiles';
    const tiles = createTiles({ pausesMs: [], answerMs: 500, towns });
    const ground = await tiles.builtGround({ ...tile, z });
    return { asked, ground, tiles };
  }

  it('is written as the page reads it: areas that say the same are one feature', () => {
    const says = { [COARSE.height]: 9, [COARSE.mapped]: 40 };
    const [one, two] = [[box(0, 0, 50, 50), hole(10, 10, 9, 9)], [box(90, 0, 50, 50)]];
    const together = areaTile({
      blocks: [
        { polygon: one, says },
        { polygon: two, says },
      ],
    });
    const apart = areaTile({
      blocks: [
        { polygon: one, says },
        { polygon: two, says: { ...says, [COARSE.height]: 0 } },
      ],
    });
    expect(together.length).toBeLessThan(apart.length);
    expect(areaTile({ blocks: [], town: [] })).toHaveLength(0);
  });

  it('is read back as it was written, and what it lacks is the map’s own', async () => {
    const polygon = [box(0, 0, 500, 500), hole(100, 100, 90, 90)];
    const says = { [COARSE.height]: 9, [COARSE.mapped]: 40 };
    const put = (more: object, layers: Parameters<typeof areaTile>[0]) => ({
      ...{ ...tile, ...more },
      data: gzipSync(areaTile(layers)),
    });
    const file = writeArchive(
      [
        put({}, { blocks: [{ polygon, says }] }),
        put({ x: 4275 }, { blocks: [] }),
        put({ z: 11, x: 1068, y: 711 }, { town: [{ polygon, says: { [COARSE.step]: 1 } }] }),
      ],
      {},
      gzipSync,
      [7, 47, 8, 48],
    );
    const { ground, asked, tiles } = await reads((init) => {
      const [, from, to] = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get('range')!)!;
      const part = file.slice(Number(from), Number(to) + 1);
      const headers = {
        'Content-Range': `bytes ${from}-${Number(from) + part.length - 1}/${file.length}`,
      };
      return new Response(part, { status: 206, headers });
    });
    expect(ground).toEqual([{ polygon, heightM: 9, mapped: 0.4 }]);
    // Nothing is built there: that is an answer, and nobody else is asked.
    expect(await tiles.builtGround({ ...tile, x: 4275 })).toEqual([]);
    expect(asked.some((url) => url.includes('free.test'))).toBe(false);
    expect(await tiles.builtGround({ ...tile, x: 4276 })).toHaveLength(1);
    expect(asked.some((url) => url.includes('free.test'))).toBe(true);
    // Where it knows the towns, the land cover is not read.
    const eleven = { z: 11, x: 1068, y: 711 };
    expect((await tiles.townGround(eleven)).byteLength).toBeGreaterThan(0);
    expect((await tiles.landCover(eleven)).byteLength).toBe(0);
  });

  it('out of reach, the map’s own houses stand for it, and it is left alone a while', async () => {
    const { ground, asked, tiles } = await reads(() => new Response(null, { status: 503 }));
    expect(ground!.map(({ polygon }) => areaOf(polygon))).toEqual([300 * 300]);
    const before = asked.filter((url) => url.startsWith('https://towns.test')).length;
    expect(before).toBeGreaterThan(0);
    await tiles.builtGround({ ...tile, x: 4275 });
    expect(asked.filter((url) => url.startsWith('https://towns.test'))).toHaveLength(before);
    expect((await tiles.townGround(tile)).byteLength).toBe(0);
  });

  it('is all there is of the coarser tiles', async () => {
    const { ground, asked } = await reads(() => new Response(null, { status: 503 }), 12);
    expect(ground).toBeUndefined();
    expect(asked.some((url) => url.includes('free.test'))).toBe(false);
  });
});
