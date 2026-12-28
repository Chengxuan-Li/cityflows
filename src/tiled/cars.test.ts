import { expect, test } from 'vitest';
import { carMatrix, placeCars } from './cars';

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
});
