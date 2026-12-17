import { Box3, BufferAttribute, BufferGeometry, Sphere, type TypedArray } from 'three';

/** A run of vertices or indices in a pool's arrays. */
interface Run {
  start: number;
  count: number;
}

interface Held {
  vertices: Run;
  indices?: Run;
  box: Box3;
}

type ArrayType = { new (length: number): TypedArray };

/** A pool made again holds this much over what is in: room for the tiles a move adds (a column of
 * eight of the focus's 64 is an eighth) without the arrays twice what is drawn. */
const SLACK = 1.3;

/** TASK-523 (tiles): one geometry shared by the focus's tiles, so a kind of thing (the road
 * surfaces, the buildings) stays one draw however many tiles are in. Each tile's part takes a run
 * of the pool's arrays and only that run is uploaded; a dropped tile's run is folded to a point
 * (nothing drawn) and taken again by a later part. When a part does not fit, the pool is made
 * again larger with its parts end to end (`onReplace` hands the new geometry to the meshes). */
export class TilePool {
  geometry = new BufferGeometry();
  /** Called with the old and new geometry when the pool is made again; the old is the caller's to
   * dispose of once no frame draws it. */
  onReplace: ((old: BufferGeometry, next: BufferGeometry) => void) | undefined;
  private held = new Map<string, Held>();
  private freeVertices: Run[] = [];
  private freeIndices: Run[] = [];
  private vertexEnd = 0;
  private indexEnd = 0;
  private vertexCapacity = 0;
  private indexCapacity = 0;
  private indexed: boolean | undefined;
  /** Per attribute: its item size and array type, from the first part. */
  private layout = new Map<string, { itemSize: number; type: ArrayType; normalized: boolean }>();
  private box = new Box3();

  /** Whether `key`'s part is in. */
  has(key: string) {
    return this.held.has(key);
  }

  /** Where `key`'s vertices lie in the pool's arrays (they move when the pool is made again). */
  run(key: string): Readonly<Run> | undefined {
    return this.held.get(key)?.vertices;
  }

  /** The keys of the parts in. */
  keys() {
    return this.held.keys();
  }

  /** The vertices drawn (parts in, not the folded runs). */
  get vertices() {
    let count = 0;
    for (const held of this.held.values()) count += held.vertices.count;
    return count;
  }

  /** Puts `part` in under `key` (replacing what was there); `part` is copied and left as it is. */
  add(key: string, part: BufferGeometry) {
    if (this.held.has(key)) this.remove(key);
    const position = part.getAttribute('position');
    if (!position || position.count === 0) return;
    this.indexed ??= Boolean(part.index);
    // An attribute the pool lacks: added, zero for the parts in (the pool made again).
    let added = false;
    for (const [name, attribute] of Object.entries(part.attributes))
      if (!this.layout.has(name)) {
        this.layout.set(name, {
          itemSize: attribute.itemSize,
          type: (attribute.array as TypedArray).constructor as ArrayType,
          normalized: attribute.normalized,
        });
        added = true;
      }
    if (added && this.vertexCapacity) this.remake(0, 0);
    const source = this.indexed || !part.index ? part : part.toNonIndexed();
    const vertexCount = source.getAttribute('position').count;
    const indexCount = this.indexed ? (source.index?.count ?? vertexCount) : 0;
    let vertices = this.take(this.freeVertices, vertexCount, 'vertex');
    let indices = this.indexed ? this.take(this.freeIndices, indexCount, 'index') : undefined;
    if (!vertices || (this.indexed && !indices)) {
      if (vertices) this.give(this.freeVertices, vertices, 'vertex');
      if (indices) this.give(this.freeIndices, indices, 'index');
      this.remake(vertexCount, indexCount);
      vertices = this.take(this.freeVertices, vertexCount, 'vertex')!;
      indices = this.indexed ? this.take(this.freeIndices, indexCount, 'index') : undefined;
    }
    const geometry = this.geometry;
    for (const [name, { itemSize }] of this.layout) {
      const target = geometry.getAttribute(name) as BufferAttribute;
      const from = source.getAttribute(name) as BufferAttribute | undefined;
      const array = target.array as TypedArray;
      const at = vertices.start * itemSize;
      if (from && from.itemSize === itemSize) array.set(from.array as TypedArray, at);
      else array.fill(0, at, at + vertexCount * itemSize);
      target.addUpdateRange(at, vertexCount * itemSize);
      target.needsUpdate = true;
    }
    if (indices) {
      const index = geometry.index!;
      const array = index.array as TypedArray;
      if (source.index) {
        const from = source.index.array as TypedArray;
        for (let k = 0; k < indexCount; k++) array[indices.start + k] = from[k]! + vertices.start;
      } else for (let k = 0; k < indexCount; k++) array[indices.start + k] = vertices.start + k;
      index.addUpdateRange(indices.start, indexCount);
      index.needsUpdate = true;
    }
    if (source !== part) source.dispose();
    part.computeBoundingBox();
    const box = part.boundingBox!.clone();
    this.held.set(key, { vertices, indices, box });
    this.box.union(box);
    this.drawRange();
  }

  /** Takes `key`'s part out: its run folded to a point, for a later part to take. */
  remove(key: string) {
    const held = this.held.get(key);
    if (!held) return;
    this.held.delete(key);
    const geometry = this.geometry;
    if (held.indices) {
      // Every index the run's first vertex: no triangle has an area.
      const index = geometry.index!;
      (index.array as TypedArray).fill(
        held.vertices.start,
        held.indices.start,
        held.indices.start + held.indices.count,
      );
      index.addUpdateRange(held.indices.start, held.indices.count);
      index.needsUpdate = true;
      this.give(this.freeIndices, held.indices, 'index');
    } else {
      const position = geometry.getAttribute('position') as BufferAttribute;
      const array = position.array as TypedArray;
      const { start, count } = held.vertices;
      const x = array[start * 3]!,
        y = array[start * 3 + 1]!,
        z = array[start * 3 + 2]!;
      for (let v = start + 1; v < start + count; v++) {
        array[v * 3] = x;
        array[v * 3 + 1] = y;
        array[v * 3 + 2] = z;
      }
      position.addUpdateRange(start * 3, count * 3);
      position.needsUpdate = true;
    }
    this.give(this.freeVertices, held.vertices, 'vertex');
    // The bounds of the parts still in.
    this.box.makeEmpty();
    for (const other of this.held.values()) this.box.union(other.box);
    this.drawRange();
  }

  /** Frees the pool's geometry (the caller's meshes no longer draw it). */
  dispose() {
    this.geometry.dispose();
    this.held.clear();
  }

  /** A run of `count` from the free runs or the end, or none if the arrays are full. */
  private take(free: Run[], count: number, kind: 'vertex' | 'index'): Run | undefined {
    for (let k = 0; k < free.length; k++) {
      const run = free[k]!;
      if (run.count < count) continue;
      const taken = { start: run.start, count };
      if (run.count === count) free.splice(k, 1);
      else free[k] = { start: run.start + count, count: run.count - count };
      return taken;
    }
    const end = kind === 'vertex' ? this.vertexEnd : this.indexEnd;
    const capacity = kind === 'vertex' ? this.vertexCapacity : this.indexCapacity;
    if (end + count > capacity) return undefined;
    if (kind === 'vertex') this.vertexEnd += count;
    else this.indexEnd += count;
    return { start: end, count };
  }

  /** Returns a run to the free runs, joined with its neighbours; one at the end shortens it. */
  private give(free: Run[], run: Run, kind: 'vertex' | 'index') {
    let { start, count } = run;
    for (let k = free.length - 1; k >= 0; k--) {
      const other = free[k]!;
      if (other.start + other.count === start) {
        start = other.start;
        count += other.count;
        free.splice(k, 1);
      } else if (start + count === other.start) {
        count += other.count;
        free.splice(k, 1);
      }
    }
    const end = kind === 'vertex' ? this.vertexEnd : this.indexEnd;
    if (start + count === end) {
      if (kind === 'vertex') this.vertexEnd = start;
      else this.indexEnd = start;
      return;
    }
    free.push({ start, count });
    free.sort((a, b) => a.start - b.start);
  }

  /** Makes the pool again, its parts end to end, with room for what is in and `vertices` (and
   * `indices`) more, and a share over (`SLACK`) for the parts to come. */
  private remake(vertices: number, indices: number) {
    const old = this.geometry;
    let live = vertices,
      liveIndices = indices;
    for (const held of this.held.values()) {
      live += held.vertices.count;
      liveIndices += held.indices?.count ?? 0;
    }
    this.vertexCapacity = Math.max(1 << 14, Math.ceil(live * SLACK));
    this.indexCapacity = this.indexed ? Math.max(1 << 15, Math.ceil(liveIndices * SLACK)) : 0;
    const next = new BufferGeometry();
    for (const [name, { itemSize, type, normalized }] of this.layout)
      next.setAttribute(
        name,
        new BufferAttribute(new type(this.vertexCapacity * itemSize), itemSize, normalized),
      );
    if (this.indexed) next.setIndex(new BufferAttribute(new Uint32Array(this.indexCapacity), 1));
    // The parts in, end to end.
    let vertexAt = 0,
      indexAt = 0;
    for (const held of this.held.values()) {
      const { start, count } = held.vertices;
      for (const [name, { itemSize }] of this.layout) {
        const from = old.getAttribute(name) as BufferAttribute | undefined;
        if (!from) continue;
        (next.getAttribute(name).array as TypedArray).set(
          (from.array as TypedArray).subarray(start * itemSize, (start + count) * itemSize),
          vertexAt * itemSize,
        );
      }
      if (held.indices) {
        const from = old.index!.array as TypedArray,
          to = next.index!.array as TypedArray;
        const shift = vertexAt - start;
        for (let k = 0; k < held.indices.count; k++)
          to[indexAt + k] = from[held.indices.start + k]! + shift;
        held.indices = { start: indexAt, count: held.indices.count };
        indexAt += held.indices.count;
      }
      held.vertices = { start: vertexAt, count };
      vertexAt += count;
    }
    this.vertexEnd = vertexAt;
    this.indexEnd = indexAt;
    this.freeVertices = [];
    this.freeIndices = [];
    // Bounds from the parts, not the arrays (whose unused end is all zero).
    const box = this.box;
    next.computeBoundingBox = () => {
      next.boundingBox = box.clone();
    };
    next.computeBoundingSphere = () => {
      next.boundingSphere = box.isEmpty() ? new Sphere() : box.getBoundingSphere(new Sphere());
    };
    next.name = old.name;
    next.userData = old.userData;
    this.geometry = next;
    this.onReplace?.(old, next);
  }

  private drawRange() {
    const geometry = this.geometry;
    geometry.setDrawRange(0, this.indexed ? this.indexEnd : this.vertexEnd);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
}
