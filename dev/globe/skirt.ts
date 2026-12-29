// Prototype (not for main): a skirt down the edge of a mesh that was cut to its tile. Two tiles'
// grounds do not meet to the millimetre there, nor in detail: without it the gap shows what is
// behind the world.
import { BufferAttribute, type BufferGeometry, type TypedArray } from 'three';
import type { Vec2 } from '../../src/geo/vec2';

/** As deep as the plain ground's skirts (ground.ts), metres. */
const SKIRT_M = 40;
/** A point this near to the ring lies on it, metres: the cut is exact to a hundredth of this. */
const ON_RING_M = 0.01;
/** Two heights less than this apart leave no gap to be seen, metres. */
const LOW_M = 0.05;

/** Whether ground with this `coverEdge` is a soft band of the land cover, which fades over the ground it
 * lies on: `cfCoverFade` (land-cover.ts) has the same limit. */
const fadesAt = (coverEdge: number) => coverEdge >= 0.5;

/** The sides of a ring, each with its first corner and the direction across it. */
const sidesOf = (ring: readonly Vec2[]) =>
  ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const longM = Math.hypot(b.x - a.x, b.y - a.y);
    return { a, nx: (b.y - a.y) / longM, ny: (a.x - b.x) / longM, longM };
  });

/** Adds the skirt to an indexed mesh with y up, cut to the ring, whose x and z are the ring's x and y: a
 * wall down from each edge on the ring, facing out, drawn as the opaque ground over it. */
export function withSkirt(geometry: BufferGeometry, ring: readonly Vec2[]) {
  const position = geometry.getAttribute('position'),
    index = geometry.index!,
    fade = geometry.attributes.coverEdge;
  const sides = sidesOf(ring);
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
  const height = ([a, b]: readonly [number, number]) => position.getY(a) + position.getY(b);
  const edges = new Map<string, [number, number]>();
  for (let t = 0; t < index.count; t += 3) {
    const corners = [index.getX(t), index.getX(t + 1), index.getX(t + 2)] as const;
    // One that lies along a side has no ground: what the cutter leaves there, by the thousand. The
    // ground it lies against has the edge too.
    if (on[corners[0]]! & on[corners[1]]! & on[corners[2]]!) continue;
    // A soft band fades out over ground that has the same edge: a wall from it would be seen through.
    if (fade && corners.some((v) => fadesAt(fade.getX(v)))) continue;
    for (let k = 0; k < 3; k++) {
      const a = corners[k]!,
        b = corners[(k + 1) % 3]!;
      if (!(on[a]! & on[b]!)) continue;
      const [from, to] = [place(a), place(b)];
      if (from === to) continue;
      // Ground that is drawn twice has one wall: that of what is drawn last, unless it lies lower.
      const known = edges.get(`${from} ${to}`);
      if (!known || height([a, b]) > height(known) - 2 * ON_RING_M)
        edges.set(`${from} ${to}`, [a, b]);
    }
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

// --- What a skirt leaves open ---

/** From where to where along a side, metres from the corner it starts at. */
export type Stretch = [from: number, to: number];
export interface EdgeCover {
  longM: number;
  /** Where the ground reaches the side. It does not where it is open: over a rail cutting, say. */
  ground: Stretch[];
  /** Where it does and no wall hangs from it: none, of a mesh that came from `withSkirt`. */
  bare: Stretch[];
}
export const lengthOf = (stretches: readonly Stretch[]) =>
  stretches.reduce((all, [from, to]) => all + to - from, 0);

/** What of each side of the ring a mesh with a skirt reaches, and what of that has no wall. It reads the
 * triangles alone, so it can be asked of a tile that is stored. The ring runs as a tile's does, north-west,
 * north-east, south-east, south-west. A wall is two triangles that stand on the side, as high as the skirt
 * and facing out, of which no corner fades (`fade` is the mesh's `coverEdge`); one that starts more than
 * `LOW_M` under the ground is none. */
export function edgeCover(
  {
    position,
    index,
    fade,
  }: { position: ArrayLike<number>; index: ArrayLike<number>; fade?: ArrayLike<number> },
  ring: readonly Vec2[],
): EdgeCover[] {
  type Line = [u: number, high: number, u: number, high: number];
  return sidesOf(ring).map(({ a, nx, ny, longM }) => {
    const ground: Line[] = [],
      tops: Line[] = [];
    /** The lower halves of walls, by where they are. */
    const feet = new Set<string>();
    for (let t = 0; t < index.length; t += 3) {
      const corners = [0, 1, 2].map((k) => {
        const v = index[t + k]!;
        const x = position[3 * v]! - a.x,
          y = position[3 * v + 2]! - a.y;
        return {
          on: Math.abs(x * nx + y * ny) < ON_RING_M,
          u: y * nx - x * ny,
          high: position[3 * v + 1]!,
          fades: fade !== undefined && fadesAt(fade[v]!),
        };
      });
      const on = corners.filter((corner) => corner.on).sort((p, q) => p.u - q.u || q.high - p.high);
      if (on.length < 2) continue;
      if (on.length === 2) {
        ground.push([on[0]!.u, on[0]!.high, on[1]!.u, on[1]!.high]);
        continue;
      }
      const highs = on.map(({ high }) => high);
      const highest = Math.max(...highs);
      if (highest - Math.min(...highs) < SKIRT_M - 1 || on.some(({ fades }) => fades)) continue;
      const [p, q, r] = corners as [(typeof on)[0], (typeof on)[0], (typeof on)[0]];
      // Seen from outside, `u` runs to the left: its corners go round against the clock.
      if ((q.u - p.u) * (r.high - p.high) - (q.high - p.high) * (r.u - p.u) >= 0) continue;
      const top = on.filter(({ high }) => high > highest - SKIRT_M / 2);
      if (top.length === 2) tops.push([top[0]!.u, top[0]!.high, top[1]!.u, top[1]!.high]);
      else {
        const foot = on.filter((corner) => !top.includes(corner));
        feet.add(`${foot[0]!.u} ${foot[1]!.u}`);
      }
    }
    const walls = tops.filter(([from, , to]) => feet.has(`${from} ${to}`));
    const at = ([u0, h0, u1, h1]: Line, u: number) =>
      u1 > u0 ? h0 + ((h1 - h0) * (u - u0)) / (u1 - u0) : Math.max(h0, h1);
    const bare = ground.flatMap((line) => {
      const hung = walls.flatMap((wall): Stretch[] => {
        const from = Math.max(line[0], wall[0]),
          to = Math.min(line[2], wall[2]);
        const low = (u: number) => at(wall, u) < at(line, u) - LOW_M;
        return from < to && !low(from) && !low(to) ? [[from, to]] : [];
      });
      return without([line[0], line[2]], joined(hung));
    });
    return { longM, ground: joined(ground.map((line) => [line[0], line[2]])), bare: joined(bare) };
  });
}

/** Stretches as few and in order. What is shorter than the ring's own tolerance is not told apart. */
function joined(stretches: Stretch[]) {
  const all: Stretch[] = [];
  for (const [from, to] of stretches.sort((p, q) => p[0] - q[0])) {
    const last = all.at(-1);
    if (last && from <= last[1] + 2 * ON_RING_M) last[1] = Math.max(last[1], to);
    else all.push([from, to]);
  }
  return all;
}
/** What of a stretch is in none of `others`, which are in order. */
function without([from, to]: Stretch, others: Stretch[]) {
  const left: Stretch[] = [];
  for (const [start, end] of [...others, [to, to] as Stretch]) {
    if (start - from > 2 * ON_RING_M) left.push([from, start]);
    from = Math.max(from, end);
  }
  return left;
}
