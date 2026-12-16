import { BufferAttribute, BufferGeometry, Float32BufferAttribute } from 'three';
import { describe, expect, it } from 'vitest';
import { TilePool } from './tile-pool';

const triangles = (n: number, x: number, indexed = false) => {
  const positions: number[] = [];
  for (let k = 0; k < n * 3; k++) positions.push(x + k, 1, k % 3);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(new Array(n * 9).fill(0.5), 3));
  if (indexed) geometry.setIndex(Array.from({ length: n * 3 }, (_, k) => k));
  return geometry;
};

/** The triangles a pool draws that have an area, by their first x. */
const drawn = (pool: TilePool) => {
  const g = pool.geometry;
  const p = g.getAttribute('position') as BufferAttribute;
  const count = g.drawRange.count;
  const at = (k: number) => (g.index ? g.index.getX(k) : k);
  const xs: number[] = [];
  for (let k = 0; k < count; k += 3) {
    const [a, b, c] = [at(k), at(k + 1), at(k + 2)];
    if (a === b && b === c) continue;
    if (p.getX(a) === p.getX(b) && p.getX(b) === p.getX(c) && p.getZ(a) === p.getZ(b)) continue;
    xs.push(p.getX(a));
  }
  return xs.sort((a, b) => a - b);
};

describe('TilePool', () => {
  for (const indexed of [false, true])
    it(`keeps each tile's part once, ${indexed ? 'indexed' : 'unindexed'}`, () => {
      const pool = new TilePool();
      let replaced = 0;
      pool.onReplace = () => replaced++;
      pool.add('a', triangles(2, 0, indexed));
      pool.add('b', triangles(1, 100, indexed));
      expect(drawn(pool)).toEqual([0, 3, 100]);
      pool.remove('a');
      expect(drawn(pool)).toEqual([100]);
      // A part that fits takes the freed run.
      pool.add('c', triangles(1, 200, indexed));
      expect(drawn(pool)).toEqual([100, 200]);
      // A part larger than the room left makes the pool again, end to end.
      pool.add('d', triangles(20000, 1000, indexed));
      expect(replaced).toBeGreaterThan(1);
      const xs = drawn(pool);
      expect(xs.length).toBe(20002);
      expect(xs.slice(0, 2)).toEqual([100, 200]);
      pool.remove('d');
      pool.remove('b');
      expect(drawn(pool)).toEqual([200]);
      expect(pool.vertices).toBe(3);
      const box = pool.geometry.boundingBox!;
      // The bounds are those of the parts still in.
      expect(box.min.x).toBe(200);
    });
});
