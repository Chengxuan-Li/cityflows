// Prototype (not for main): the skirt of the near detail's ground (dev/globe/skirt.ts).
import { BufferAttribute, BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { edgeCover, lengthOf, withSkirt } from '../../dev/globe/skirt';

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

/** Triangles given by their corners [x, height, z], each corner a vertex of its own; `colour` is the
 * triangle's number. */
function mesh(triangles: [number, number, number][][]) {
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(triangles.flat(2)), 3))
    .setAttribute(
      'surfaceIndex',
      new BufferAttribute(new Float32Array(triangles.flatMap((_, t) => [t, t, t])), 1),
    )
    .setIndex(triangles.flatMap((_, t) => [3 * t, 3 * t + 1, 3 * t + 2]));
}
const coverOf = (geometry: BufferGeometry) =>
  edgeCover(
    { position: geometry.getAttribute('position').array, index: geometry.index!.array },
    ring,
  );
/** The square of the ring in two triangles, with its edge at z = 10 from corner `a` to `b`. */
const a: [number, number, number] = [-10, 100, 10],
  b: [number, number, number] = [10, 104, 10];
const square = [
  [a, b, [10, 104, -10]],
  [a, [10, 104, -10], [-10, 100, -10]],
] as [number, number, number][][];
/** What the cutter leaves along an edge: triangles of no area, wound either way, before or after the
 * ground's own. The corners in one place are a hair apart, as cut ones are. */
const a2: typeof a = [-9.9999, 100, 10],
  b2: typeof b = [9.9999, 104, 10],
  middle: typeof a = [2, 102.4, 10];
const slivers: Record<string, [number, number, number][]> = {
  'a doubled corner': [a, a2, b],
  'a doubled corner, the other way round': [b, a2, a],
  'a doubled corner at its other end': [b2, b, a],
  'three corners in a line': [a, middle, b],
  'three corners in a line, the other way round': [b, middle, a],
};

describe('triangles of no area along the edge', () => {
  it.each(
    Object.entries(slivers).flatMap(([name, sliver]) =>
      [0, 1, 2].flatMap((turn) => {
        const turned = [...sliver.slice(turn), ...sliver.slice(0, turn)];
        return [
          [`${name}, turned ${turn}, after the ground`, [...square, turned]],
          [`${name}, turned ${turn}, before the ground`, [turned, ...square]],
        ] as [string, typeof square][];
      }),
    ),
  )('take no wall away and bring none: %s', (_, triangles) => {
    const flat = mesh(triangles);
    const corners = flat.index!.count;
    const made = withSkirt(flat, ring);
    for (const side of coverOf(made)) {
      expect(lengthOf(side.ground)).toBeCloseTo(20, 2);
      expect(side.bare).toEqual([]);
    }
    expect(made.index!.count - corners).toBe(4 * 6);
  });

  it('take no wall away when several lie on one another', () => {
    const made = withSkirt(mesh([...Object.values(slivers), ...square]), ring);
    expect(coverOf(made).flatMap(({ bare }) => bare)).toEqual([]);
  });
});

it('hangs one wall from ground that is drawn twice, from the higher and the later of the two', () => {
  const lower = square.map((triangle) =>
    triangle.map(([x, y, z]) => [x, y - 1, z] as [number, number, number]),
  );
  const made = withSkirt(mesh([...square, ...square, ...lower]), ring);
  expect(made.index!.count).toBe(6 * 3 + 4 * 6);
  expect(coverOf(made).flatMap(({ bare }) => bare)).toEqual([]);
  const surface = made.getAttribute('surfaceIndex');
  for (let v = 18; v < surface.count; v++) expect([2, 3]).toContain(surface.getX(v));
});

describe('the measure of a skirt', () => {
  const sum = (part: 'ground' | 'bare', geometry: BufferGeometry) =>
    coverOf(geometry).map((side) => lengthOf(side[part]));

  it('finds ground without a wall, side by side', () => {
    expect(sum('bare', ground())).toEqual([20, 20, 20, 20]);
    expect(sum('bare', withSkirt(ground(), ring))).toEqual([0, 0, 0, 0]);
    expect(coverOf(ground()).map(({ longM }) => longM)).toEqual([20, 20, 20, 20]);
  });
  it('does not ask for a wall where there is no ground', () => {
    // The second square of the side at z = -10.
    const open = withSkirt(ground(1), ring);
    expect(coverOf(open)[0]).toEqual({
      longM: 20,
      ground: [
        [0, 5],
        [10, 20],
      ],
      bare: [],
    });
  });
  it('finds the wall that is missing, and those that start below the ground', () => {
    const corners = ground().index!.count;
    const made = withSkirt(ground(), ring);
    const position = [...made.getAttribute('position').array],
      index = [...made.index!.array];
    const less = edgeCover({ position, index: index.slice(0, -6) }, ring);
    expect(less.reduce((all, { bare }) => all + lengthOf(bare), 0)).toBe(5);
    const lower = (by: number) => {
      const own = index.slice(corners);
      const copies = own.flatMap((v) => [
        position[3 * v]!,
        position[3 * v + 1]! - by,
        position[3 * v + 2]!,
      ]);
      const first = position.length / 3;
      return edgeCover(
        {
          position: [...position, ...copies],
          index: [...index.slice(0, corners), ...own.map((_, i) => first + i)],
        },
        ring,
      ).map(({ bare }) => lengthOf(bare));
    };
    expect(lower(0.01)).toEqual([0, 0, 0, 0]);
    expect(lower(0.2)).toEqual([20, 20, 20, 20]);
  });
});
