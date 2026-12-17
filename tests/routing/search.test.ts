import { expect, test } from 'vitest';
import { createRandom } from '../../src/geo/random';
import { createPathSearch } from '../../src/routing/search';

test('reused searches preserve cost/node ties and discard queued nodes between requests', () => {
  const search = createPathSearch();
  const expand = (node: number, relax: (to: number, cost: number, via?: number) => void) => {
    if (node === 0) {
      relax(3, 20);
      relax(2, 1, 2);
      relax(1, 1, 1);
    } else if (node === 1 || node === 2) relax(3, 1, node + 3);
  };
  const expected = { nodes: [0, 1, 3], via: [1, 4], costS: 2 };
  expect(search(4, 0, 3, 0, expand)).toEqual(expected);
  expect(search(4, 0, 1, 0, expand)?.nodes).toEqual([0, 1]);
  expect(search(2, 0, 1, 0, () => {})).toBeNull();
  expect(search(8, 0, 3, 0, expand)).toEqual(expected);
  expect(search(4, 0, 3, 0, expand)).toEqual(expected);
});

/** A grid of points with random positive edge costs, each at least the straight distance. */
function grid(size: number, seed: number) {
  const random = createRandom(seed);
  const x: number[] = [],
    y: number[] = [];
  const edges: { to: number; cost: number }[][] = [];
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++) {
      x.push(col * 10 + random.uniform(-3, 3));
      y.push(row * 10 + random.uniform(-3, 3));
      edges.push([]);
    }
  const link = (a: number, b: number) => {
    const d = Math.hypot(x[a]! - x[b]!, y[a]! - y[b]!);
    if (random.next() < 0.85) edges[a]!.push({ to: b, cost: d * random.uniform(1, 3) });
  };
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++) {
      const at = row * size + col;
      if (col + 1 < size) {
        link(at, at + 1);
        link(at + 1, at);
      }
      if (row + 1 < size) {
        link(at, at + size);
        link(at + size, at);
      }
    }
  return { x, y, edges, count: size * size };
}

test('finds the same least cost with a consistent estimate (A*) as without', () => {
  const plain = createPathSearch();
  const guided = createPathSearch();
  let compared = 0;
  for (let seed = 1; seed <= 5; seed++) {
    const { x, y, edges, count } = grid(20, seed);
    const random = createRandom(seed * 101);
    for (let trial = 0; trial < 40; trial++) {
      const origin = Math.floor(random.next() * count);
      const destination = Math.floor(random.next() * count);
      const expand = (node: number, relax: (to: number, cost: number) => void) => {
        for (const { to, cost } of edges[node]!) relax(to, cost);
      };
      const estimate = (node: number) =>
        Math.hypot(x[node]! - x[destination]!, y[node]! - y[destination]!);
      const a = plain(count, origin, destination, 0, expand);
      const b = guided(count, origin, destination, 0, expand, estimate);
      expect(b === null).toBe(a === null);
      if (!a || !b) continue;
      expect(b.costS).toBeCloseTo(a.costS, 9);
      expect(b.nodes[0]).toBe(origin);
      expect(b.nodes.at(-1)).toBe(destination);
      compared++;
    }
  }
  expect(compared).toBeGreaterThan(100);
});

test('A* returns the very path of the plain search when equal-cost ways tie', () => {
  const plain = createPathSearch();
  const guided = createPathSearch();
  let ties = 0;
  for (let seed = 1; seed <= 5; seed++) {
    // Whole-number costs of 1 to 3 on a 12 x 12 grid: many paths cost the same.
    const size = 12;
    const random = createRandom(seed);
    const edges: { to: number; cost: number }[][] = Array.from({ length: size * size }, () => []);
    for (let at = 0; at < size * size; at++) {
      const [row, col] = [Math.floor(at / size), at % size];
      for (const [r, c] of [
        [row + 1, col],
        [row - 1, col],
        [row, col + 1],
        [row, col - 1],
      ] as const)
        if (r >= 0 && r < size && c >= 0 && c < size)
          edges[at]!.push({ to: r * size + c, cost: 1 + Math.floor(random.next() * 3) });
    }
    for (let trial = 0; trial < 60; trial++) {
      const origin = Math.floor(random.next() * size * size);
      const destination = Math.floor(random.next() * size * size);
      const expand = (node: number, relax: (to: number, cost: number, via?: number) => void) => {
        for (const { to, cost } of edges[node]!) relax(to, cost, node * 4 + (to % 4));
      };
      // Each step costs at least 1: the grid distance in steps is a consistent bound.
      const hops = (node: number) =>
        Math.abs(Math.floor(node / size) - Math.floor(destination / size)) +
        Math.abs((node % size) - (destination % size));
      const a = plain(size * size, origin, destination, 0, expand);
      const b = guided(size * size, origin, destination, 0, expand, hops);
      expect(b).toEqual(a);
      if (a && a.nodes.length > 4) ties++;
    }
  }
  expect(ties).toBeGreaterThan(100);
});
