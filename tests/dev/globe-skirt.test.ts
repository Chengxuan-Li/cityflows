// Prototype (not for main): the skirt of the near detail's ground (dev/globe/skirt.ts).
import { BufferAttribute, BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { withSkirt } from '../../dev/globe/skirt';

const ring = [
  { x: -10, y: -10 },
  { x: 10, y: -10 },
  { x: 10, y: 10 },
  { x: -10, y: 10 },
];
/** Squares 5 m wide over the ring, each with corners and a colour of its own, without `hole`. */
function ground(hole?: number) {
  const position: number[] = [],
    colour: number[] = [],
    index: number[] = [];
  for (let k = 0; k < 16; k++) {
    if (k === hole) continue;
    const x = -10 + 5 * (k % 4),
      z = -10 + 5 * Math.floor(k / 4),
      n = position.length / 3;
    for (const [dx, dz] of [
      [0, 0],
      [0, 5],
      [5, 5],
      [5, 0],
    ] as const)
      position.push(x + dx, 100 + x + dx, z + dz);
    for (let i = 0; i < 4; i++) colour.push(k);
    index.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(position), 3))
    .setAttribute('surfaceIndex', new BufferAttribute(new Float32Array(colour), 1))
    .setIndex(index);
}

describe('the skirt of a cut mesh', () => {
  it.each([undefined, 5])('goes down from its edge on the ring alone (hole: %s)', (hole) => {
    const flat = ground(hole);
    const [vertices, corners] = [flat.getAttribute('position').count, flat.index!.count];
    const made = withSkirt(flat, ring);
    const position = made.getAttribute('position'),
      index = made.index!;
    // Sixteen edges of 5 m; those of the hole, inside, have none.
    expect(index.count - corners).toBe(16 * 6);
    for (let i = corners; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => {
        const v = index.getX(i + k);
        return [position.getX(v), position.getY(v), position.getZ(v)] as const;
      }) as unknown as [number[], number[], number[]];
      const u = b.map((v, k) => v - a[k]!),
        w = c.map((v, k) => v - a[k]!);
      const normal = [u[1]! * w[2]! - u[2]! * w[1]!, 0, u[0]! * w[1]! - u[1]! * w[0]!];
      const middle = [0, 1, 2].map((k) => (a[k]! + b[k]! + c[k]!) / 3);
      // It faces out, and stands on the ring.
      expect(normal[0]! * middle[0]! + normal[2]! * middle[2]!).toBeGreaterThan(0);
      expect(Math.max(Math.abs(middle[0]!), Math.abs(middle[2]!))).toBeCloseTo(10, 6);
    }
    // Each low corner is one of the edge's, 40 m down, and drawn as it is.
    const surface = made.getAttribute('surfaceIndex');
    expect(surface.count).toBe(position.count);
    for (let v = vertices; v < position.count; v++) {
      expect(position.getY(v)).toBeCloseTo(100 + position.getX(v) - 40, 4);
      const cell = surface.getX(v);
      expect(Math.abs(position.getX(v) - (-7.5 + 5 * (cell % 4)))).toBeCloseTo(2.5, 6);
    }
  });

  it('leaves a mesh alone that does not reach the ring', () => {
    const far = ring.map(({ x, y }) => ({ x: x * 2, y: y * 2 }));
    expect(withSkirt(ground(), far).index!.count).toBe(ground().index!.count);
  });
});
