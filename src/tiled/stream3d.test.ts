import { expect, test } from 'vitest';
import {
  carMatrix,
  distanceToSquare,
  farCovered,
  placeCars,
  quantiles,
  tilesByPriority,
  type TileSquare,
} from './stream3d';
import { createLoader } from './tiles';

/** A row of five 500 m tiles along x from 0, and one far off. */
const squares: TileSquare[] = [
  ...[0, 1, 2, 3, 4].map((i) => ({
    key: `${i}_0`,
    minX: i * 500,
    minZ: 0,
    maxX: (i + 1) * 500,
    maxZ: 500,
  })),
  { key: '20_0', minX: 10_000, minZ: 0, maxX: 10_500, maxZ: 500 },
];

test('the 3D tiles wanted: within the radius, those in view first, each nearest first', () => {
  expect(distanceToSquare(squares[1]!, 700, 250)).toBe(0);
  expect(distanceToSquare(squares[0]!, 700, 250)).toBe(200);
  expect(distanceToSquare(squares[0]!, 800, 900)).toBeCloseTo(500);
  // From (1100, 250): 2_0 holds it, then 1_0 and 3_0 (100 and 400 off), 0_0, 4_0; 20_0 is beyond.
  const all = tilesByPriority(squares, { x: 1100, z: 250 }, 2000, () => true);
  expect(all).toEqual(['2_0', '1_0', '3_0', '0_0', '4_0']);
  // Looking east: 3_0 and 4_0 are in the view and go first, though 1_0 is nearer.
  const east = tilesByPriority(squares, { x: 1100, z: 250 }, 2000, (k) => k >= '3');
  expect(east).toEqual(['3_0', '4_0', '2_0', '1_0', '0_0']);
  expect(tilesByPriority(squares, { x: 1100, z: 250 }, 300, () => true)).toEqual(['2_0', '1_0']);
});

test('a far tile is covered when every near tile under it that exists is loaded', () => {
  // Far tile (1, 0) of two near tiles a side holds near tiles 2_0, 3_0, 2_1, 3_1.
  const exists = new Set(['2_0', '3_0', '3_1']);
  const loaded = new Set(['2_0', '3_0']);
  const covered = () =>
    farCovered(
      1,
      0,
      2,
      (k) => exists.has(k),
      (k) => loaded.has(k),
    );
  expect(covered()).toBe(false);
  loaded.add('3_1');
  expect(covered()).toBe(true);
  // Nothing under it: never covered (it may hold what no near tile has).
  expect(
    farCovered(
      5,
      5,
      2,
      () => false,
      () => true,
    ),
  ).toBe(false);
});

test('the loader keeps the 3D tiles least recently used first, past a budget of bytes', async () => {
  const pending = new Map<string, () => void>();
  const sizes: Record<string, number> = { a: 60, b: 50, c: 40, d: 30 };
  const evicted: string[] = [];
  const loader = createLoader<string>({
    cap: Infinity,
    capBytes: 100,
    maxInFlight: 4,
    load: (key) =>
      new Promise((resolve) => pending.set(key, () => resolve({ value: key, bytes: sizes[key]! }))),
    onEvict: (key) => evicted.push(key),
  });
  const finish = async (key: string) => {
    pending.get(key)!();
    await new Promise((r) => setTimeout(r, 0));
  };
  loader.want(['a']);
  await finish('a');
  loader.want(['b']);
  await finish('b');
  // 110 bytes and `a` is no longer wanted: it goes.
  expect(evicted).toEqual(['a']);
  loader.want(['b', 'c']);
  await finish('c');
  // 90 bytes: both stay.
  expect(evicted).toEqual(['a']);
  loader.want(['d', 'b']);
  await finish('d');
  // 120 bytes: `c`, the least recently used not wanted, goes; `b` (wanted) stays.
  expect(evicted).toEqual(['a', 'c']);
  expect(loader.stats().bytes).toBe(80);
  // Wanted tiles over the budget are all kept.
  loader.want(['a', 'b', 'd']);
  await finish('a');
  expect(loader.stats()).toMatchObject({ loaded: 3, bytes: 140 });
});

test('a car stands on its road at its share of the line, along the line, on the ground', () => {
  // Road 7's line: 0,0 to 100,0 (east), then to 100,50 (south): 150 m.
  const tile = {
    offsets: Uint32Array.from([0, 3]),
    xy: Float32Array.from([0, 0, 100, 0, 100, 50]),
    cum: Float32Array.from([0, 100, 150]),
  };
  const roadTile = [];
  roadTile[7] = tile;
  const records = {
    count: 3,
    road: Int32Array.from([7, 3, 7]),
    along: Float32Array.from([0.2, 0.5, 0.9]),
  };
  const matrix = new Float32Array(16 * 4);
  const record = new Int32Array(4);
  const n = placeCars(records, roadTile, new Map([[7, 0]]), null, 0.12, matrix, record);
  // Record 1's road (3) is not loaded.
  expect(n).toBe(2);
  expect([...record.subarray(0, n)]).toEqual([0, 2]);
  // Record 0: 30 m along, heading east: its length along x, at (30, 0.12, 0).
  expect([matrix[12], matrix[13], matrix[14]]).toEqual([30, expect.closeTo(0.12, 6), 0]);
  expect(matrix[0]).toBeCloseTo(1);
  expect(matrix[2]).toBeCloseTo(0);
  // Record 2: 135 m along, heading south (y south is three's z): its length along z.
  expect(matrix[16 + 12]).toBeCloseTo(100);
  expect(matrix[16 + 14]).toBeCloseTo(35);
  expect(matrix[16 + 0]).toBeCloseTo(0);
  expect(matrix[16 + 2]).toBeCloseTo(1);
  // The width runs across it, level: local z to (-sin, 0, cos).
  expect(matrix[16 + 8]).toBeCloseTo(-1);
  expect(matrix[16 + 10]).toBeCloseTo(0);
  // Skipped (a puppet): not placed.
  const skip = Uint8Array.from([1, 0, 0]);
  expect(placeCars(records, roadTile, new Map([[7, 0]]), skip, 0, matrix, record)).toBe(1);
  expect(record[0]).toBe(2);
  // Out of the view (west of x 50): not placed.
  const shows = (x: number) => x > 50;
  const roads = new Map([[7, 0]]);
  expect(
    placeCars(records, roadTile, roads, null, 0, matrix, record, undefined, undefined, shows),
  ).toBe(1);
  expect(record[0]).toBe(2);
});

test('a box turned to a heading keeps its size', () => {
  const m = new Float32Array(16);
  carMatrix(m, 0, 1, 2, 3, 0.7);
  // Columns 0 and 2 are unit vectors at right angles, column 1 is up.
  expect(Math.hypot(m[0]!, m[1]!, m[2]!)).toBeCloseTo(1);
  expect(Math.hypot(m[8]!, m[9]!, m[10]!)).toBeCloseTo(1);
  expect(m[0]! * m[8]! + m[2]! * m[10]!).toBeCloseTo(0);
  expect([m[4], m[5], m[6], m[15]]).toEqual([0, 1, 0, 1]);
  expect(quantiles([5, 1, 3, 2, 4])).toEqual({ median: 3, p95: 5 });
});
