import { expect, test } from 'vitest';
import { strongParts } from './car-service';

test('strongParts numbers each strongly connected part among the nodes kept', () => {
  // 0 <-> 1 -> 2 <-> 3, 3 -> 4 (left out), 4 -> 0; 5 alone.
  const edges = [[1], [0, 2], [3], [2, 4], [0], []];
  const part = strongParts(edges, (node) => node !== 4);
  expect(part[0]).toBe(part[1]);
  expect(part[2]).toBe(part[3]);
  expect(part[0]).not.toBe(part[2]);
  expect(part[4]).toBe(-1);
  expect(part[5]).not.toBe(part[0]);
  expect(part[5]).not.toBe(part[2]);
  // Through the kept node 4, all of 0 to 4 are one part.
  const all = strongParts(edges, () => true);
  expect(new Set([0, 1, 2, 3, 4].map((n) => all[n])).size).toBe(1);
});

test('strongParts handles a long chain without recursion', () => {
  const n = 200_000;
  const edges = Array.from({ length: n }, (_, i) => [(i + 1) % n]);
  const part = strongParts(edges, () => true);
  expect(new Set(part).size).toBe(1);
});
