import { BufferAttribute, BufferGeometry } from 'three';
import { finish } from './steps';

// TASK-357: three's `mergeVertices` (BufferGeometryUtils) without its string keys, which were
// about a tenth of Heathrow's 3D build, and `computeVertexNormals` on the arrays directly. Vertices merge exactly as there: each attribute
// component truncated to the tolerance's decimal places, the first vertex of a key kept, the
// same index order. For the plain (not interleaved, no morph) geometries the 3D build makes.

const same = (a: number, b: number) => a === b || (Number.isNaN(a) && Number.isNaN(b));

export function mergeVertices(geometry: BufferGeometry, tolerance = 1e-4) {
  return finish(mergeVerticesSteps(geometry, tolerance));
}

/** `mergeVertices` a run of vertices at a time (steps.ts): a large place's curbs and ground held
 * the page for a tenth of a second (TASK-523). */
export function* mergeVerticesSteps(geometry: BufferGeometry, tolerance = 1e-4) {
  if (Object.keys(geometry.morphAttributes).length)
    throw new Error('mergeVertices: morph attributes are not supported');
  tolerance = Math.max(tolerance, Number.EPSILON);
  const halfTolerance = tolerance * 0.5;
  const exponent = Math.log10(1 / tolerance);
  const hashMultiplier = Math.pow(10, exponent);
  const hashAdditive = halfTolerance * hashMultiplier;
  const indices = geometry.getIndex();
  const vertexCount = indices ? indices.count : geometry.getAttribute('position').count;
  const attributes = Object.keys(geometry.attributes).map((name) => {
    const attribute = geometry.getAttribute(name);
    if (!(attribute instanceof BufferAttribute))
      throw new Error('mergeVertices: interleaved attributes are not supported');
    return attribute;
  });
  const width = attributes.reduce((sum, a) => sum + a.itemSize, 0);
  const key = new Float64Array(width);
  // Open addressing on the truncated components; a slot holds a kept vertex's number + 1.
  let capacity = 1 << Math.max(4, Math.ceil(Math.log2(vertexCount * 2 + 1)));
  let slots = new Int32Array(capacity);
  // The kept vertices' keys, grown as they are kept: sized for every vertex up front, they took
  // hundreds of megabytes on a terrain city's ground and paint, most of it never used.
  let keys = new Float64Array(Math.max(1, Math.min(vertexCount, 1 << 16)) * width);
  // Typed, outside the JS heap: the terrain's meshes run to millions of vertices.
  const sourceIndices = new Uint32Array(vertexCount);
  const newIndices = new Uint32Array(vertexCount);
  let unique = 0;
  const hashOf = (k: Float64Array, offset: number) => {
    let h = 0x811c9dc5;
    for (let j = 0; j < width; j++) {
      const v = k[offset + j]!;
      h = Math.imul(h ^ (v | 0), 0x01000193);
      h = Math.imul(h ^ ((v / 4294967296) | 0), 0x01000193);
    }
    return h >>> 0;
  };
  for (let i = 0; i < vertexCount; i++) {
    if (i % 65536 === 65535) yield;
    const index = indices ? indices.getX(i) : i;
    let c = 0;
    for (const attribute of attributes) {
      const { array, itemSize, normalized } = attribute;
      for (let k = 0; k < itemSize; k++)
        key[c++] = Math.trunc(
          (normalized ? attribute.getComponent(index, k) : array[index * itemSize + k]!) *
            hashMultiplier +
            hashAdditive,
        );
    }
    const mask = capacity - 1;
    let slot = hashOf(key, 0) & mask;
    let found = -1;
    for (; slots[slot]; slot = (slot + 1) & mask) {
      const kept = slots[slot]! - 1;
      let j = 0;
      while (j < width && same(keys[kept * width + j]!, key[j]!)) j++;
      if (j === width) {
        found = kept;
        break;
      }
    }
    if (found >= 0) {
      newIndices[i] = found;
      continue;
    }
    const next = unique++;
    if (unique * width > keys.length) {
      const grown = new Float64Array(keys.length * 2);
      grown.set(keys);
      keys = grown;
    }
    keys.set(key, next * width);
    slots[slot] = next + 1;
    sourceIndices[next] = index;
    newIndices[i] = next;
    if ((next + 1) * 2 > capacity) {
      // Grow and rehash the kept vertices.
      capacity *= 2;
      slots = new Int32Array(capacity);
      for (let v = 0; v <= next; v++) {
        let s = hashOf(keys, v * width) & (capacity - 1);
        while (slots[s]) s = (s + 1) & (capacity - 1);
        slots[s] = v + 1;
      }
    }
  }
  const result = new BufferGeometry();
  result.name = geometry.name;
  result.userData = { ...geometry.userData };
  for (const group of geometry.groups)
    result.addGroup(group.start, group.count, group.materialIndex);
  result.setDrawRange(geometry.drawRange.start, geometry.drawRange.count);
  for (const [name, attribute] of Object.entries(geometry.attributes) as [
    string,
    BufferAttribute,
  ][]) {
    const { array, itemSize } = attribute;
    const remapped = new (array.constructor as new (length: number) => typeof array)(
      unique * itemSize,
    );
    yield;
    for (let i = 0; i < unique; i++)
      for (let j = 0; j < itemSize; j++)
        remapped[i * itemSize + j] = array[sourceIndices[i]! * itemSize + j]!;
    const copy = new BufferAttribute(remapped, itemSize, attribute.normalized);
    copy.setUsage(attribute.usage);
    copy.name = attribute.name;
    copy.gpuType = attribute.gpuType;
    result.setAttribute(name, copy);
  }
  // As `setIndex` would make of a number[]: 16-bit while every index fits below 65535.
  result.setIndex(
    new BufferAttribute(unique > 65535 ? newIndices : Uint16Array.from(newIndices), 1),
  );
  return result;
}

/** `geometry.computeVertexNormals()` as three computes it (the same arithmetic, read and written
 * through float32 arrays in the same order), on the arrays rather than through Vector3. */
export function computeVertexNormals(geometry: BufferGeometry) {
  finish(computeVertexNormalsSteps(geometry));
}

/** `computeVertexNormals` some hundred thousand corners a step (TASK-523, Phase E: a whole
 * focus's road surfaces). */
export function* computeVertexNormalsSteps(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position');
  if (!(position instanceof BufferAttribute) || position.normalized || position.itemSize !== 3)
    throw new Error('computeVertexNormals: plain float positions only');
  let normal = geometry.getAttribute('normal');
  if (normal === undefined || normal.count !== position.count) {
    normal = new BufferAttribute(new Float32Array(position.count * 3), 3);
    geometry.setAttribute('normal', normal);
  } else if (!(normal instanceof BufferAttribute) || normal.normalized || normal.itemSize !== 3)
    throw new Error('computeVertexNormals: plain float normals only');
  else normal.array.fill(0);
  const p = position.array,
    n = normal.array;
  const index = geometry.getIndex();
  const count = index ? index.count : position.count;
  for (let i = 0; i < count; i += 3) {
    if (i % 196608 === 196605) yield;
    const a = (index ? index.getX(i) : i) * 3,
      b = (index ? index.getX(i + 1) : i + 1) * 3,
      c = (index ? index.getX(i + 2) : i + 2) * 3;
    const bx = p[b]!,
      by = p[b + 1]!,
      bz = p[b + 2]!;
    // cb × ab, as Vector3.cross.
    const cbx = p[c]! - bx,
      cby = p[c + 1]! - by,
      cbz = p[c + 2]! - bz;
    const abx = p[a]! - bx,
      aby = p[a + 1]! - by,
      abz = p[a + 2]! - bz;
    const x = cby * abz - cbz * aby,
      y = cbz * abx - cbx * abz,
      z = cbx * aby - cby * abx;
    if (index) {
      // All three read before any is written, as three does (a repeated corner adds once).
      const ax = n[a]! + x,
        ay = n[a + 1]! + y,
        az = n[a + 2]! + z;
      const bnx = n[b]! + x,
        bny = n[b + 1]! + y,
        bnz = n[b + 2]! + z;
      const cx = n[c]! + x,
        cy = n[c + 1]! + y,
        cz = n[c + 2]! + z;
      n[a] = ax;
      n[a + 1] = ay;
      n[a + 2] = az;
      n[b] = bnx;
      n[b + 1] = bny;
      n[b + 2] = bnz;
      n[c] = cx;
      n[c + 1] = cy;
      n[c + 2] = cz;
    } else
      for (const v of [a, b, c]) {
        n[v] = x;
        n[v + 1] = y;
        n[v + 2] = z;
      }
  }
  // normalizeNormals: Vector3.normalize divides by the length (or 1) as a multiply by 1 / length.
  for (let i = 0; i < n.length; i += 3) {
    if (i % 393216 === 393213) yield;
    const x = n[i]!,
      y = n[i + 1]!,
      z = n[i + 2]!;
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    n[i] = x * scale;
    n[i + 1] = y * scale;
    n[i + 2] = z * scale;
  }
  normal.needsUpdate = true;
}

/** Where vertex values go a few at a time: a `number[]` or `Floats`. */
export type Sink = { push(...values: number[]): unknown };

/** A vertex list's values for an attribute. */
export const valuesOf = (list: number[] | Floats) => (list instanceof Floats ? list.array() : list);

/**
 * TASK-523: a growing list of numbers kept in a `Float32Array`, for vertex attributes built a
 * value at a time. A plain `number[]` of millions lives in the JS heap and grows by copying into
 * one larger block; on the Lübeck region the 3D rail's (some 100 MB each) found no free block in
 * the tab's 4 GB heap and the tab crashed. A typed array's store lies outside that heap. The values
 * are the ones `Float32BufferAttribute` would make of the same `number[]`.
 */
export class Floats {
  private data: Float32Array;
  length = 0;
  constructor(capacity = 1024) {
    this.data = new Float32Array(capacity);
  }
  /** One value, without `push`'s list of them. */
  push1(value: number) {
    if (this.length === this.data.length) this.grow(this.length + 1);
    this.data[this.length++] = value;
  }
  /** Three values, without `push`'s list of them. */
  push3(a: number, b: number, c: number) {
    if (this.length + 3 > this.data.length) this.grow(this.length + 3);
    const data = this.data;
    data[this.length] = a;
    data[this.length + 1] = b;
    data[this.length + 2] = c;
    this.length += 3;
  }
  private grow(need: number) {
    let size = Math.max(1, this.data.length * 2);
    while (size < need) size *= 2;
    const grown = new Float32Array(size);
    grown.set(this.data.subarray(0, this.length));
    this.data = grown;
  }
  push(...values: number[]) {
    const need = this.length + values.length;
    if (need > this.data.length) {
      let size = this.data.length * 2;
      while (size < need) size *= 2;
      const grown = new Float32Array(size);
      grown.set(this.data.subarray(0, this.length));
      this.data = grown;
    }
    for (const value of values) this.data[this.length++] = value;
    return this.length;
  }
  /** Adds another list's values after these. */
  append(other: Floats) {
    const need = this.length + other.length;
    if (need > this.data.length) {
      const grown = new Float32Array(need);
      grown.set(this.data.subarray(0, this.length));
      this.data = grown;
    }
    this.data.set(other.data.subarray(0, other.length), this.length);
    this.length = need;
  }
  /** The values, in an array of their own length. */
  array() {
    return this.data.slice(0, this.length);
  }
}
