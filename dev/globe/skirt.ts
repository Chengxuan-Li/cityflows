// Prototype (not for main): a skirt down the edge of a mesh that was cut to its tile. Two tiles'
// grounds do not meet to the millimetre there, nor in detail: without it the gap shows what is
// behind the world.
import { BufferAttribute, type BufferGeometry, type TypedArray } from 'three';
import type { Vec2 } from '../../src/geo/vec2';

/** As deep as the plain ground's skirts (ground.ts), metres. */
const SKIRT_M = 40;
/** A point this near to the ring lies on it, metres: the cut is exact to a hundredth of this. */
const ON_RING_M = 0.01;

/** Adds the skirt to an indexed mesh with y up, whose x and z are the ring's x and y: a wall down
 * from each edge on the ring that only one triangle has, facing out, drawn as the ground over it. */
export function withSkirt(geometry: BufferGeometry, ring: readonly Vec2[]) {
  const position = geometry.getAttribute('position'),
    index = geometry.index!;
  const sides = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    return { a, nx: (b.y - a.y) / long, ny: (a.x - b.x) / long };
  });
  /** The sides of the ring a vertex lies on, a bit each. */
  const on = new Uint8Array(position.count);
  for (let v = 0; v < position.count; v++)
    sides.forEach(({ a, nx, ny }, i) => {
      if (Math.abs((position.getX(v) - a.x) * nx + (position.getZ(v) - a.y) * ny) < ON_RING_M)
        on[v]! |= 1 << i;
    });
  // Vertices of one place may differ in colour: edges are told by where they are.
  const place = (v: number) =>
    `${Math.round(position.getX(v) / ON_RING_M)},${Math.round(position.getZ(v) / ON_RING_M)}`;
  const edges = new Map<string, [number, number]>();
  for (let t = 0; t < index.count; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = index.getX(t + k),
        b = index.getX(t + ((k + 1) % 3));
      if (!(on[a]! & on[b]!)) continue;
      const [from, to] = [place(a), place(b)];
      if (from === to) continue;
      // Its other triangle runs along it the other way.
      if (!edges.delete(`${to} ${from}`)) edges.set(`${from} ${to}`, [a, b]);
    }
  const walls = [...edges.values()];
  if (!walls.length) return geometry;

  const count = position.count;
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const { itemSize, normalized } = attribute as BufferAttribute;
    const old = attribute.array as TypedArray;
    const array = new (old.constructor as new (n: number) => TypedArray)(
      (count + 2 * walls.length) * itemSize,
    );
    array.set(old);
    walls.flat().forEach((v, i) => {
      const at = (count + i) * itemSize;
      for (let k = 0; k < itemSize; k++) array[at + k] = old[v * itemSize + k]!;
      if (name === 'position') array[at + 1]! -= SKIRT_M;
    });
    geometry.setAttribute(name, new BufferAttribute(array, itemSize, normalized));
  }
  const indices = new Uint32Array(index.count + 6 * walls.length);
  indices.set(index.array);
  walls.forEach(([a, b], i) => {
    const lowA = count + 2 * i,
      lowB = lowA + 1;
    indices.set([a, lowA, b, b, lowA, lowB], index.count + 6 * i);
  });
  geometry.setIndex(new BufferAttribute(indices, 1));
  return geometry;
}
