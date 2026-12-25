import { describe, expect, it } from 'vitest';
import type { Tree } from '../../../render/vegetation';
import { CLUMP_M, clumpsOf, packClumps } from './build';
import { unpackClumps } from './pack';

const origin = { x: -1000, z: 2000 };
const SIZE = 1568.6;
const tree = (x: number, z: number, needle = false): Tree => ({
  pos: { x: origin.x + x, y: origin.z + z },
  heightM: 20,
  crownM: 6,
  leafType: needle ? 'needleleaved' : 'broadleaved',
  source: 'wood',
});

describe('far tree clumps', () => {
  it('cover a wood with about one clump a lattice cell, in the world, kept through their packing', () => {
    const trees: Tree[] = [];
    // A 300 m square wood, a tree every 5 m, a third of them conifers (by a hash).
    for (let x = 100; x < 400; x += 5)
      for (let z = 600; z < 900; z += 5) {
        const h = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
        trees.push(tree(x, z, h - Math.floor(h) < 1 / 3));
      }
    const clumps = clumpsOf(trees, () => 1.5, origin, SIZE);
    const cells = (300 / CLUMP_M) ** 2;
    expect(clumps.length).toBeGreaterThan(cells * 0.8);
    expect(clumps.length).toBeLessThan(cells * 1.5);
    for (const c of clumps) {
      expect(c.x).toBeGreaterThan(origin.x + 95);
      expect(c.x).toBeLessThan(origin.x + 405);
      expect(c.z).toBeGreaterThan(origin.z + 595);
      expect(c.ground).toBeCloseTo(1.5);
      expect(c.top).toBeCloseTo(20);
    }
    const needle = clumps.reduce((n, c) => n + c.needle, 0) / clumps.length;
    expect(Math.abs(needle - 1 / 3)).toBeLessThan(0.06);
    // Together they span the wood, about as their crowns cover it.
    const area = clumps.reduce((n, c) => n + Math.PI * c.a * c.b, 0);
    expect(area).toBeGreaterThan(300 * 300 * 0.9);
    expect(area).toBeLessThan(300 * 300 * 1.8);
    const back = unpackClumps(packClumps(clumps, origin, SIZE), origin, SIZE);
    expect(back).toHaveLength(clumps.length);
    back.forEach((b, i) => {
      const c = clumps[i]!;
      expect(Math.abs(b.x - c.x)).toBeLessThan(0.05);
      expect(Math.abs(b.z - c.z)).toBeLessThan(0.05);
      expect(Math.abs(b.a - c.a)).toBeLessThanOrEqual(0.125);
      expect(Math.abs(b.top - c.top)).toBeLessThanOrEqual(0.125);
      expect(b.ground).toBeCloseTo(1.5, 5);
      expect(Math.abs(b.needle - c.needle)).toBeLessThan(0.01);
    });
  });

  it('draw a row of street trees as long clumps along it, and a lone tree as itself', () => {
    const turn = Math.PI / 6;
    const row: Tree[] = [];
    for (let k = 0; k < 40; k++)
      row.push(tree(500 + Math.cos(turn) * k * 9, 500 + Math.sin(turn) * k * 9));
    const clumps = clumpsOf(row, () => 0, origin, SIZE);
    expect(clumps.length).toBeLessThan(row.length / 2);
    const long = clumps.filter((c) => c.a > 2 * c.b);
    expect(long.length).toBeGreaterThan(clumps.length / 2);
    for (const c of long) {
      const d = Math.abs(((c.turn - turn + Math.PI / 2) % Math.PI) - Math.PI / 2);
      expect(d).toBeLessThan(0.15);
      // As wide as a crown.
      expect(c.b).toBeLessThan(4);
    }
    // Vines are left out.
    const vines: Tree[] = [];
    for (let x = 0; x < 100; x += 1)
      for (let z = 0; z < 100; z += 2) vines.push({ ...tree(x, z), heightM: 1.6, crownM: 0.9 });
    expect(clumpsOf(vines, () => 0, origin, SIZE)).toEqual([]);
    const [lone] = clumpsOf([tree(50, 50)], () => 0, origin, SIZE);
    expect(lone!.x).toBeCloseTo(origin.x + 50);
    expect(lone!.a).toBeCloseTo(3);
    expect(lone!.b).toBeCloseTo(3);
  });
});
