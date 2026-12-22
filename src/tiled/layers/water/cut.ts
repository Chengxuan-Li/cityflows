import Flatbush from 'flatbush';

/**
 * Tiled region, phase D (water): a triangle soup cut into squares. Each triangle goes whole to the
 * square that holds it, and one that crosses a square's edge is clipped to it (Sutherland and
 * Hodgman's clipping of the triangle against the square's four sides, the piece fanned into
 * triangles), every attribute interpolated along the cut; so the squares' pieces tile the soup
 * without a gap or an overlap, whatever the triangles' size (a lake's triangulation crosses
 * kilometres).
 */

/** A soup's attributes: non-indexed, three vertices a triangle, positions x, y, z (world). */
export type SoupAttributes = Record<string, { array: ArrayLike<number>; itemSize: number }>;

/** A square, world x and z. */
export interface Square {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export class TriangleCut {
  private readonly names: string[];
  private readonly sizes: number[];
  private readonly width: number;
  private readonly triangles: number;
  private readonly index: Flatbush | null;

  constructor(private readonly attributes: SoupAttributes) {
    const position = attributes.position;
    if (!position || position.itemSize !== 3) throw new Error('cut: a soup without positions');
    this.names = ['position', ...Object.keys(attributes).filter((n) => n !== 'position')];
    this.sizes = this.names.map((n) => attributes[n]!.itemSize);
    this.width = this.sizes.reduce((s, n) => s + n, 0);
    this.triangles = Math.floor(position.array.length / 9);
    const p = position.array;
    if (!this.triangles) {
      this.index = null;
      return;
    }
    const index = new Flatbush(this.triangles);
    for (let t = 0; t < this.triangles; t++) {
      const a = t * 9;
      index.add(
        Math.min(p[a]!, p[a + 3]!, p[a + 6]!),
        Math.min(p[a + 2]!, p[a + 5]!, p[a + 8]!),
        Math.max(p[a]!, p[a + 3]!, p[a + 6]!),
        Math.max(p[a + 2]!, p[a + 5]!, p[a + 8]!),
      );
    }
    index.finish();
    this.index = index;
  }

  /** The soup's part in `square`: its attributes (as the soup's, Float32), or null if none. */
  cut(square: Square): Record<string, { array: Float32Array; itemSize: number }> | null {
    if (!this.index) return null;
    const hits = this.index
      .search(square.minX, square.minZ, square.maxX, square.maxZ)
      .sort((a, b) => a - b);
    if (!hits.length) return null;
    const out: number[][] = this.names.map(() => []);
    const corner = (t: number, k: number) => {
      const v = new Float64Array(this.width);
      let o = 0;
      this.names.forEach((name, n) => {
        const size = this.sizes[n]!;
        const array = this.attributes[name]!.array;
        for (let c = 0; c < size; c++) v[o + c] = array[(t * 3 + k) * size + c]!;
        o += size;
      });
      return v;
    };
    const emit = (v: Float64Array) => {
      let o = 0;
      this.names.forEach((_, n) => {
        const size = this.sizes[n]!;
        for (let c = 0; c < size; c++) out[n]!.push(v[o + c]!);
        o += size;
      });
    };
    const p = this.attributes.position!.array;
    for (const t of hits) {
      const a = t * 9;
      const inside =
        Math.min(p[a]!, p[a + 3]!, p[a + 6]!) >= square.minX &&
        Math.max(p[a]!, p[a + 3]!, p[a + 6]!) <= square.maxX &&
        Math.min(p[a + 2]!, p[a + 5]!, p[a + 8]!) >= square.minZ &&
        Math.max(p[a + 2]!, p[a + 5]!, p[a + 8]!) <= square.maxZ;
      // A triangle on the square's edge goes to the square it lies in (the far side's: its middle).
      if (inside) {
        const mx = (p[a]! + p[a + 3]! + p[a + 6]!) / 3,
          mz = (p[a + 2]! + p[a + 5]! + p[a + 8]!) / 3;
        if (mx === square.maxX || mz === square.maxZ) continue;
        for (let k = 0; k < 3; k++) emit(corner(t, k));
        continue;
      }
      let poly: Float64Array[] = [corner(t, 0), corner(t, 1), corner(t, 2)];
      const flat = area(poly) < 1e-9;
      poly = clip(poly, 0, square.minX, 1);
      poly = clip(poly, 0, square.maxX, -1);
      poly = clip(poly, 2, square.minZ, 1);
      poly = clip(poly, 2, square.maxZ, -1);
      if (poly.length < 3) continue;
      // What only touches the square is left out (a wall, upright, has no area in plan: kept).
      if (!flat && area(poly) < 1e-9) continue;
      for (let k = 1; k + 1 < poly.length; k++) {
        emit(poly[0]!);
        emit(poly[k]!);
        emit(poly[k + 1]!);
      }
    }
    if (!out[0]!.length) return null;
    const result: Record<string, { array: Float32Array; itemSize: number }> = {};
    this.names.forEach((name, n) => {
      result[name] = { array: new Float32Array(out[n]!), itemSize: this.sizes[n]! };
    });
    return result;
  }
}

/** The part of `poly` where `sign` (value at `axis` minus `at`) is not negative. */
function clip(poly: Float64Array[], axis: number, at: number, sign: number) {
  if (poly.length < 3) return poly;
  const out: Float64Array[] = [];
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k]!,
      b = poly[(k + 1) % poly.length]!;
    const da = (a[axis]! - at) * sign,
      db = (b[axis]! - at) * sign;
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      const v = new Float64Array(a.length);
      for (let c = 0; c < a.length; c++) v[c] = a[c]! + (b[c]! - a[c]!) * t;
      // Exactly on the edge, so neighbouring squares' pieces meet.
      v[axis] = at;
      out.push(v);
    }
  }
  return out;
}

/** The area of a polygon in plan (x, z). */
function area(poly: Float64Array[]) {
  let s = 0;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k]!,
      b = poly[(k + 1) % poly.length]!;
    s += a[0]! * b[2]! - b[0]! * a[2]!;
  }
  return Math.abs(s) / 2;
}
