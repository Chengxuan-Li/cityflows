import { expect, test } from 'vitest';
import { keptVertices, simplifyLine } from './simplify';

test('collinear vertices go; a bend over the tolerance stays', () => {
  const line = [0, 1, 2, 3, 4].map((x) => ({ x, y: x === 3 ? 0.005 : 0 }));
  expect(simplifyLine(line)).toEqual([line[0], line[4]]);
  const bent = [0, 1, 2, 3, 4].map((x) => ({ x: Math.min(x, 2), y: Math.max(0, x - 2) }));
  expect(simplifyLine(bent)).toEqual([bent[0], bent[2], bent[4]]);
});

test('a ring keeps its corners', () => {
  const ring = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 2, y: 0 },
    { x: 2, y: 2 },
    { x: 0, y: 2 },
    { x: 0, y: 1 },
  ];
  expect(simplifyLine(ring, 0.01, true)).toEqual([ring[0], ring[2], ring[3], ring[4]]);
});

test('lines simplified together keep a vertex any one of them needs', () => {
  const a = [0, 1, 2].map((x) => ({ x, y: 0 }));
  const b = [0, 1, 2].map((x) => ({ x, y: x === 1 ? 1 : 0 }));
  expect([...keptVertices(3, 2, (l, i) => (l ? b : a)[i]!)]).toEqual([1, 1, 1]);
  expect([...keptVertices(3, 1, (_, i) => a[i]!)]).toEqual([1, 0, 1]);
});
