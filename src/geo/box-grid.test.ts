import { expect, test } from 'vitest';
import { BoxGrid, insideRing } from './box-grid';
import { pointInPolygon } from './polyline';

/** A repeatable random sequence. */
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

test('a box grid finds each box meeting the query once, as a scan does', () => {
  const next = random(7);
  const n = 500;
  const boxes = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    const x = next() * 1000,
      y = next() * 1000,
      w = next() < 0.1 ? next() * 400 : next() * 20,
      h = next() * 30;
    boxes.set([x, y, x + w, y + h], i * 4);
  }
  for (const cell of [5, 64, 1000]) {
    const grid = new BoxGrid(boxes, cell);
    for (let q = 0; q < 50; q++) {
      const x = next() * 1000,
        y = next() * 1000,
        s = next() * 60;
      const found: number[] = [];
      grid.forEach(x, y, x + s, y + s, (i) => void found.push(i));
      const expected: number[] = [];
      for (let i = 0; i < n; i++)
        if (
          boxes[4 * i]! <= x + s &&
          boxes[4 * i + 2]! >= x &&
          boxes[4 * i + 1]! <= y + s &&
          boxes[4 * i + 3]! >= y
        )
          expected.push(i);
      expect(found.sort((a, b) => a - b)).toEqual(expected);
    }
  }
  // A visitor that returns true stops the query.
  const grid = new BoxGrid(boxes, 64);
  let visits = 0;
  grid.forEach(0, 0, 1000, 1000, () => ++visits === 3);
  expect(visits).toBe(3);
  // No boxes: nothing found.
  new BoxGrid(new Float64Array(0), 10).forEach(0, 0, 1, 1, () => {
    throw new Error('visited');
  });
});

test('insideRing agrees with pointInPolygon, outline included or not', () => {
  const ring = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 4 },
    { x: 4, y: 4 },
    { x: 4, y: 10 },
    { x: 0, y: 10 },
    { x: 0, y: 0 },
  ];
  const next = random(3);
  for (let k = 0; k < 400; k++) {
    const p = { x: next() * 14 - 2, y: next() * 14 - 2 };
    expect(insideRing(p.x, p.y, ring)).toBe(pointInPolygon(p, ring, -1));
    expect(insideRing(p.x, p.y, ring, 1e-6)).toBe(pointInPolygon(p, ring));
  }
  // On the outline: inside with a tolerance, by the crossings alone without.
  expect(insideRing(10, 2, ring, 1e-6)).toBe(true);
  expect(pointInPolygon({ x: 10, y: 2 }, ring)).toBe(true);
  // An open ring closes itself.
  expect(insideRing(2, 2, ring.slice(0, -1))).toBe(true);
});
