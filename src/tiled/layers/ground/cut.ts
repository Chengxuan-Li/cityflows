import Flatbush from 'flatbush';
import { BufferGeometry, Float32BufferAttribute } from 'three';

/**
 * Tiled region, phase D (ground): a flat mesh built once for the whole place, cut into square
 * tiles without gaps or overlaps. Each triangle is clipped to every tile its box meets (on x and
 * z; y and every other attribute interpolated along the clipped edges), the pieces fanned into
 * triangles wound as it was, in the triangles' order. A point on a tile's edge is computed the
 * same way from both sides (the edge's end with the lower coordinate first, the edge's own
 * coordinate set exactly), so two tiles' pieces meet on the same points.
 *
 * Ordered meshes drawn without depth (the context ground, `groundMaterial`) stay in order within
 * a tile, and tiles never overlap, so no tile draws over another's ground.
 */

export interface Soup {
  /** The whole mesh's attributes (Float32, any item size), its triangles' corners. */
  attributes: { name: string; array: ArrayLike<number>; itemSize: number }[];
  index: ArrayLike<number> | null;
  triangles: number;
  /** The triangles' boxes on x and z. */
  boxes: Flatbush | null;
}

/** `geometry`'s triangles, indexed by their boxes for `cutSquare`. */
export function soup(geometry: BufferGeometry): Soup {
  const attributes = Object.entries(geometry.attributes).map(([name, a]) => {
    if (!(a.array instanceof Float32Array) || a.normalized)
      throw new Error(`ground cut: ${name} is not plain Float32`);
    return { name, array: a.array, itemSize: a.itemSize };
  });
  const index = geometry.index?.array ?? null;
  const position = geometry.getAttribute('position');
  const triangles = Math.floor((index ? index.length : (position?.count ?? 0)) / 3);
  if (!position || !triangles) return { attributes, index, triangles: 0, boxes: null };
  const p = position.array;
  const boxes = new Flatbush(triangles);
  for (let t = 0; t < triangles; t++) {
    let minX = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxZ = -Infinity;
    for (let k = 0; k < 3; k++) {
      const v = index ? index[3 * t + k]! : 3 * t + k;
      const x = p[3 * v]!,
        z = p[3 * v + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    boxes.add(minX, minZ, maxX, maxZ);
  }
  boxes.finish();
  return { attributes, index, triangles, boxes };
}

/** A corner: all its attributes end to end (position first). */
type Corner = Float64Array;

/** The part of `polygon` on the low (`keepLow`) or high side of `axis` (0: x, 2: z) = `at`. */
function clip(polygon: Corner[], axis: number, at: number, keepLow: boolean): Corner[] {
  const out: Corner[] = [];
  const inside = (c: Corner) => (keepLow ? c[axis]! <= at : c[axis]! >= at);
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!,
      b = polygon[(i + 1) % polygon.length]!;
    const ia = inside(a),
      ib = inside(b);
    if (ia) out.push(a);
    if (ia !== ib) {
      // From the end with the lower coordinate, so that both tiles find the same point.
      const [p, q] = a[axis]! <= b[axis]! ? [a, b] : [b, a];
      const t = (at - p[axis]!) / (q[axis]! - p[axis]!);
      const c = new Float64Array(a.length);
      for (let k = 0; k < c.length; k++) c[k] = p[k]! + (q[k]! - p[k]!) * t;
      c[axis] = at;
      out.push(c);
    }
  }
  return out;
}

/** Twice the area of `polygon` on x and z. */
function area2(polygon: Corner[]) {
  let s = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!,
      b = polygon[(i + 1) % polygon.length]!;
    s += a[0]! * b[2]! - b[0]! * a[2]!;
  }
  return s;
}

/** What of `source` lies in the square from (`minX`, `minZ`), `sizeM` a side: its triangles in
 * order, those across the square's edges clipped to it; null when nothing does. World positions
 * (the encoder moves them to the tile's corner). */
export function cutSquare(
  source: Soup,
  minX: number,
  minZ: number,
  sizeM: number,
): BufferGeometry | null {
  if (!source.boxes) return null;
  const maxX = minX + sizeM,
    maxZ = minZ + sizeM;
  const found = source.boxes.search(minX, minZ, maxX, maxZ).sort((a, b) => a - b);
  if (!found.length) return null;
  const { attributes, index } = source;
  const width = attributes.reduce((s, a) => s + a.itemSize, 0);
  const position = attributes.findIndex((a) => a.name === 'position');
  if (position !== 0) throw new Error('ground cut: position must come first');
  const out: number[][] = attributes.map(() => []);
  const corner = (v: number): Corner => {
    const c = new Float64Array(width);
    let k = 0;
    for (const a of attributes)
      for (let e = 0; e < a.itemSize; e++) c[k++] = a.array[v * a.itemSize + e]!;
    return c;
  };
  const emit = (c: Corner) => {
    let k = 0;
    attributes.forEach((a, n) => {
      const target = out[n]!;
      for (let e = 0; e < a.itemSize; e++) target.push(c[k++]!);
    });
  };
  for (const t of found) {
    let polygon: Corner[] = [0, 1, 2].map((k) => corner(index ? index[3 * t + k]! : 3 * t + k));
    let lowX = Infinity,
      highX = -Infinity,
      lowZ = Infinity,
      highZ = -Infinity;
    for (const c of polygon) {
      lowX = Math.min(lowX, c[0]!);
      highX = Math.max(highX, c[0]!);
      lowZ = Math.min(lowZ, c[2]!);
      highZ = Math.max(highZ, c[2]!);
    }
    if (lowX >= minX && highX <= maxX && lowZ >= minZ && highZ <= maxZ) {
      // Wholly inside: as it is. One that only touches the square from outside clips to nothing
      // below.
      for (const c of polygon) emit(c);
      continue;
    }
    polygon = clip(polygon, 0, minX, false);
    if (polygon.length >= 3) polygon = clip(polygon, 0, maxX, true);
    if (polygon.length >= 3) polygon = clip(polygon, 2, minZ, false);
    if (polygon.length >= 3) polygon = clip(polygon, 2, maxZ, true);
    if (polygon.length < 3 || Math.abs(area2(polygon)) < 1e-9) continue;
    for (let i = 1; i + 1 < polygon.length; i++) {
      emit(polygon[0]!);
      emit(polygon[i]!);
      emit(polygon[i + 1]!);
    }
  }
  if (!out[0]!.length) return null;
  const geometry = new BufferGeometry();
  attributes.forEach((a, n) =>
    geometry.setAttribute(a.name, new Float32BufferAttribute(out[n]!, a.itemSize)),
  );
  return geometry;
}
