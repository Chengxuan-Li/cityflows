// Prototype (not for main): a tile's near detail in quarters (zoom-15 tiles): which there are, in what
// order they are built, and how the meshes a block made are cut to it. What a block imports is
// seams.ts's: the same rule for a tile and for a quarter. Buildings are drawn whole, by the quarter
// their middle lies in; trees, lamps and the like by the one they stand in; every surface (streets,
// ground, water, paths, rails) is cut along the block's own edge, so that a block lacks nothing on its
// ground whatever is drawn beside it. detail.ts builds a block, whole tile or quarter, with these.
import {
  BufferAttribute,
  BufferGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Mesh,
  Object3D,
  Vector3,
  type TypedArray,
} from 'three';
import type { Vec2 } from '../../src/geo/vec2';
import type { ContextAreaFeature } from '../../src/schema/city';
import { EXTENT, type TileId } from './overture';
import { boxOf, type Limits } from './seams';

/** The quarter of a tile a point of the tile's frame lies in: 0 north-west, 1 north-east, 2 south-
 * west, 3 south-east. Each point lies in one, those past the tile's edge too. */
export const quarterAt = (p: Vec2) => Number(p.x >= 0) + 2 * Number(p.y >= 0);

/** A tile's quarters as they are built: that nearest to the camera's target first. */
export function nearestFirst(tile: TileId, target: { ux: number; uy: number }): number[] {
  const away = (quarter: number) => {
    const x = (tile.x + 0.25 + 0.5 * (quarter & 1)) * EXTENT,
      y = (tile.y + 0.25 + 0.5 * (quarter >> 1)) * EXTENT;
    return Math.hypot(x - target.ux, y - target.uy);
  };
  return [0, 1, 2, 3].sort((a, b) => away(a) - away(b) || a - b);
}

/** The middle of a building: of the box round its outline. */
export function middleOf({ rings }: Pick<ContextAreaFeature, 'rings'>): Vec2 {
  const box = boxOf(rings[0]!);
  return { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
}

/** A geometry of the triangles in `index`, and of the vertices they use. `extra` vertices follow those
 * it has: each a mixture of three of them. */
function remade(
  geometry: BufferGeometry,
  index: readonly number[],
  extra: readonly { of: readonly number[]; by: readonly number[] }[] = [],
) {
  const made = new BufferGeometry();
  const count = geometry.getAttribute('position').count;
  const place = new Int32Array(count + extra.length).fill(-1);
  const used = new Uint32Array(count + extra.length);
  const indices = new Uint32Array(index.length);
  let n = 0;
  for (let i = 0; i < index.length; i++) {
    const v = index[i]!;
    if (place[v]! < 0) {
      used[n] = v;
      place[v] = n++;
    }
    indices[i] = place[v]!;
  }
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const { itemSize, normalized } = attribute as BufferAttribute;
    const old = attribute.array as TypedArray;
    const array = new (old.constructor as new (n: number) => TypedArray)(n * itemSize);
    for (let i = 0; i < n; i++) {
      const v = used[i]!;
      if (v < count)
        for (let k = 0; k < itemSize; k++) array[i * itemSize + k] = old[v * itemSize + k]!;
      else {
        const { of, by } = extra[v - count]!;
        for (let k = 0; k < itemSize; k++)
          array[i * itemSize + k] = of.reduce(
            (sum, u, j) => sum + by[j]! * old[u * itemSize + k]!,
            0,
          );
      }
    }
    made.setAttribute(name, new BufferAttribute(array, itemSize, normalized));
  }
  return made.setIndex(new BufferAttribute(indices, 1));
}

/** A triangle narrower than this, seen from above, metres, whose corners' heights are this far apart, was
 * given heights that mean nothing (`definite`). */
const NARROW_M = 1e-3;
const APART_M = 5;

/** A geometry (y up) without the triangles that have a corner nowhere; itself if there are none. The paint
 * of a gore over a triangle whose corners lie on one line is made so (src/render3d/markings.ts
 * `triangleHeight` divides by its area): NaN, or up to a million metres high where the area is a rounding
 * error. Seen from above there is nothing of it, but from the side it is a needle into the sky, and it
 * takes the bounds of the whole mesh with it. */
export function definite(geometry: BufferGeometry) {
  const { position } = geometry.attributes;
  if (!position?.count) return geometry;
  const list = geometry.index;
  const count = list?.count ?? position.count;
  const index: number[] = [];
  for (let i = 0; i < count; i += 3) {
    const a = list ? list.getX(i) : i,
      b = list ? list.getX(i + 1) : i + 1,
      c = list ? list.getX(i + 2) : i + 2;
    const [ha, hb, hc] = [position.getY(a), position.getY(b), position.getY(c)];
    const apart = Math.max(ha, hb, hc) - Math.min(ha, hb, hc);
    // Also false for NaN.
    if (!(apart < APART_M)) {
      const [ax, ay, bx, by, cx, cy] = [a, b, c].flatMap((v) => [
        position.getX(v),
        position.getZ(v),
      ]) as [number, number, number, number, number, number];
      const longest = Math.max(
        Math.hypot(bx - ax, by - ay),
        Math.hypot(cx - bx, cy - by),
        Math.hypot(ax - cx, ay - cy),
      );
      const width = Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / longest;
      if (!Number.isFinite(apart) || !(width > NARROW_M)) continue;
    }
    index.push(a, b, c);
  }
  return index.length === count ? geometry : remade(geometry, index);
}

/** A geometry (y up) cut at the sides of a box, seen from above. */
function trianglesIn(geometry: BufferGeometry, limits: Limits) {
  const { position } = geometry.attributes;
  if (!position?.count) return geometry;
  // Which sides each corner lies past: most triangles lie wholly in the box, or past one side of it.
  const past = new Uint8Array(position.count);
  let any = 0;
  for (let v = 0; v < past.length; v++) {
    const x = position.getX(v),
      y = position.getZ(v);
    any |= past[v] =
      Number(x < limits.minX) |
      (Number(x > limits.maxX) << 1) |
      (Number(y < limits.minY) << 2) |
      (Number(y > limits.maxY) << 3);
  }
  if (!any) return geometry;
  const list = geometry.index;
  const index: number[] = [];
  const extra: { of: number[]; by: number[] }[] = [];
  const sides = (
    [
      ['x', limits.minX, 1],
      ['x', limits.maxX, -1],
      ['y', limits.minY, 1],
      ['y', limits.maxY, -1],
    ] as const
  ).filter(([, at]) => Number.isFinite(at));
  const count = list?.count ?? position.count;
  for (let i = 0; i < count; i += 3) {
    const a = list ? list.getX(i) : i,
      b = list ? list.getX(i + 1) : i + 1,
      c = list ? list.getX(i + 2) : i + 2;
    if (past[a]! & past[b]! & past[c]!) continue;
    if (!(past[a]! | past[b]! | past[c]!)) {
      index.push(a, b, c);
      continue;
    }
    const of = [a, b, c];
    let ring = of.map((v, k) => ({
      x: position.getX(v),
      y: position.getZ(v),
      by: [0, 1, 2].map((j) => Number(j === k)),
      v,
    }));
    for (const [axis, at, sign] of sides) {
      const inside = ring.map((p) => (p[axis] - at) * sign >= 0);
      if (inside.every(Boolean)) continue;
      ring = ring.flatMap((p, k) => {
        const next = ring[(k + 1) % ring.length]!;
        const kept = inside[k] ? [p] : [];
        if (inside[k] === inside[(k + 1) % ring.length]) return kept;
        const t = (at - p[axis]) / (next[axis] - p[axis]);
        const by = p.by.map((w, j) => w + t * (next.by[j]! - w));
        const cut = { x: p.x + t * (next.x - p.x), y: p.y + t * (next.y - p.y), by, v: -1 };
        return [...kept, { ...cut, [axis]: at }];
      });
      if (!ring.length) break;
    }
    const corners = ring.map(({ v, by }) =>
      v >= 0 ? v : position.count + extra.push({ of, by }) - 1,
    );
    for (let k = 2; k < corners.length; k++) index.push(corners[0]!, corners[k - 1]!, corners[k]!);
  }
  return remade(geometry, index, extra);
}

/** What of an object and all in it lies in a block: meshes are cut at its sides (`limits`), instances
 * and lines go by where they stand (`inBlock`, of a point of the object's frame). */
export function cutObject(root: Object3D, limits: Limits, inBlock: (p: Vec2) => boolean) {
  root.updateMatrixWorld(true);
  const at = new Vector3();
  /** Attributes shared by several meshes (a crown and its shade) stay shared. */
  const kept = new Map<unknown, InstancedBufferAttribute>();
  const pick = (attribute: InstancedBufferAttribute, which: readonly number[]) => {
    let made = kept.get(attribute);
    if (!made) {
      const { itemSize, normalized, meshPerAttribute } = attribute;
      const old = attribute.array as TypedArray;
      const array = new (old.constructor as new (n: number) => TypedArray)(which.length * itemSize);
      which.forEach((n, i) =>
        array.set(old.subarray(n * itemSize, (n + 1) * itemSize), i * itemSize),
      );
      made = new InstancedBufferAttribute(array, itemSize, normalized, meshPerAttribute);
      kept.set(attribute, made);
    }
    return made;
  };
  /** A copy of a geometry with some of its instances. */
  const some = <G extends BufferGeometry>(geometry: G, which: readonly number[]) => {
    const own = Object.entries(geometry.attributes).filter(
      ([, a]) => (a as InstancedBufferAttribute).isInstancedBufferAttribute,
    );
    if (!own.length) return geometry;
    const made = new (geometry.constructor as new () => G)();
    made.setIndex(geometry.index);
    for (const [name, a] of Object.entries(geometry.attributes)) made.setAttribute(name, a);
    for (const [name, a] of own)
      made.setAttribute(name, pick(a as InstancedBufferAttribute, which));
    return made;
  };
  const list = (n: number, stands: (i: number) => Vector3) =>
    Array.from({ length: n }, (_, i) => i).filter((i) => {
      const { x, z } = stands(i);
      return inBlock({ x, y: z });
    });
  root.traverse((object) => {
    const mesh = object as Mesh & InstancedMesh & { isLine?: boolean; isLineSegments?: boolean };
    const geometry = mesh.geometry as BufferGeometry | undefined;
    const position = geometry?.getAttribute('position');
    if (!geometry || !position?.count) return;
    const world = object.matrixWorld;
    if (mesh.isInstancedMesh) {
      const { instanceMatrix, instanceColor } = mesh;
      const which = list(mesh.count, (i) =>
        at.fromArray(instanceMatrix.array, i * 16 + 12).applyMatrix4(world),
      );
      mesh.instanceMatrix = pick(instanceMatrix, which);
      if (instanceColor) mesh.instanceColor = pick(instanceColor, which);
      mesh.geometry = some(geometry, which);
      mesh.count = which.length;
    } else if ((geometry as InstancedBufferGeometry).isInstancedBufferGeometry) {
      // A wire from `wa` to `wb` (power-wires.ts), a light at its centre (airfield-lights.ts).
      const from = geometry.getAttribute('wa') ?? geometry.getAttribute('centreSize'),
        to = geometry.getAttribute('wb') ?? from;
      if (!from) return;
      const instanced = geometry as InstancedBufferGeometry;
      const which = list(instanced.instanceCount, (i) =>
        at
          .set(from.getX(i) + to!.getX(i), from.getY(i) + to!.getY(i), from.getZ(i) + to!.getZ(i))
          .divideScalar(2)
          .applyMatrix4(world),
      );
      const made = some(instanced, which);
      made.instanceCount = which.length;
      mesh.geometry = made;
      object.visible = which.length > 0;
    } else if (mesh.isMesh && isPlain(object)) mesh.geometry = trianglesIn(geometry, limits);
    else if (mesh.isLineSegments && isPlain(object) && !geometry.index) {
      const index: number[] = [];
      for (let i = 0; i + 1 < position.count; i += 2) {
        const [x, y] = [
          (position.getX(i) + position.getX(i + 1)) / 2,
          (position.getZ(i) + position.getZ(i + 1)) / 2,
        ];
        if (inBlock({ x, y })) index.push(i, i + 1);
      }
      mesh.geometry = remade(geometry, index);
    } else {
      geometry.computeBoundingBox();
      const { x, z } = geometry.boundingBox!.getCenter(at).applyMatrix4(world);
      // Not `visible`: what hangs from it goes by its own place.
      if (!inBlock({ x, y: z })) mesh.geometry = new BufferGeometry();
    }
  });
  return root;
}

const isPlain = (object: Object3D) =>
  object.matrixWorld.elements.every((value, i) => value === Number(i % 5 === 0));
