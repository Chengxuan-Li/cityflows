import type { BufferAttribute, TypedArray } from 'three';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import { facadeCell } from './facade-normals';
import type { TilePool } from './tile-pool';

/** A wall vertex on a corner line other parts of the pool may share: its part, its place in the
 * part's run and its own (flat) normal. */
interface Seam {
  key: string;
  at: number;
  nx: number;
  ny: number;
  nz: number;
}

/**
 * TASK-523 (tiles): the model city's smoothed facade normals (`smoothFacadeNormals`) across the
 * parts of a pool. Each part is smoothed alone; where its walls stand on a corner line with walls
 * of another part (buildings that meet across a tile's border), the vertices there are smoothed
 * again over all the parts in, as one geometry of them all would be. A part names the corner
 * lines that may be shared (`marked`: those of the things beside it it does not draw), and all its
 * wall vertices on them are kept here.
 */
export class FacadeSeams {
  private cells = new Map<number, Seam[]>();
  private parts = new Map<string, number[]>();
  private readonly crease: number;

  constructor(
    private readonly pool: TilePool,
    creaseDeg = 32,
  ) {
    this.crease = Math.cos((creaseDeg * Math.PI) / 180);
  }

  /** `key`'s part, in the pool: its wall vertices on the `marked` corner lines kept, and those
   * lines smoothed again. */
  add(key: string, marked: (cell: number) => boolean) {
    this.remove(key);
    const run = this.pool.run(key);
    const geometry = this.pool.geometry;
    const position = geometry.getAttribute('position'),
      normal = geometry.getAttribute('normal');
    if (!run || !position || !normal || !geometry.getAttribute('smoothNormal')) return;
    const p = position.array as TypedArray,
      n = normal.array as TypedArray;
    const touched = new Set<number>();
    for (let v = run.start; v < run.start + run.count; v++) {
      const ny = n[v * 3 + 1]!;
      if (Math.abs(ny) > 0.3) continue;
      const cell = facadeCell(p[v * 3]!, p[v * 3 + 2]!);
      if (!marked(cell)) continue;
      const seam = { key, at: v - run.start, nx: n[v * 3]!, ny, nz: n[v * 3 + 2]! };
      const list = this.cells.get(cell);
      if (list) list.push(seam);
      else this.cells.set(cell, [seam]);
      touched.add(cell);
    }
    this.parts.set(key, [...touched]);
    for (const cell of touched) this.smooth(cell);
  }

  /** `key`'s part gone (or going) from the pool: the lines it shared smoothed again without it. */
  remove(key: string) {
    const cells = this.parts.get(key);
    if (!cells) return;
    this.parts.delete(key);
    for (const cell of cells) {
      const list = this.cells.get(cell)!.filter((seam) => seam.key !== key);
      if (list.length) {
        this.cells.set(cell, list);
        this.smooth(cell);
      } else this.cells.delete(cell);
    }
  }

  /** The vertices kept, for tests. */
  get size() {
    let count = 0;
    for (const list of this.cells.values()) count += list.length;
    return count;
  }

  /** As `smoothFacadeNormals` does for a corner line, over the vertices of all parts on it. */
  private smooth(cell: number) {
    const list = this.cells.get(cell)!;
    const smooth = this.pool.geometry.getAttribute('smoothNormal') as BufferAttribute;
    const out = smooth.array as TypedArray;
    for (const seam of list) {
      let x = seam.nx,
        z = seam.nz;
      if (list.length > 1) {
        let sx = 0,
          sz = 0;
        for (const other of list) {
          if (seam.nx * other.nx + seam.nz * other.nz < this.crease) continue;
          sx += other.nx;
          sz += other.nz;
        }
        const l = Math.hypot(sx, sz);
        if (l) {
          const h = Math.sqrt(Math.max(0, 1 - seam.ny * seam.ny));
          x = (sx / l) * h;
          z = (sz / l) * h;
        }
      }
      const v = this.pool.run(seam.key)!.start + seam.at;
      out[v * 3] = x;
      out[v * 3 + 1] = seam.ny;
      out[v * 3 + 2] = z;
      smooth.addUpdateRange(v * 3, 3);
    }
    smooth.needsUpdate = true;
  }
}

/** The corner lines (`facadeCell`, and the cells round them) of the buildings in `features` that
 * a part does not draw (`drawn`): where its walls may meet another part's. */
export function seamCells(
  features: readonly ContextFeature[],
  drawn: (feature: ContextFeature) => boolean,
) {
  const cells = new Set<number>();
  const mark = (p: Vec2) => {
    const x = Math.round(p.x * 20),
      z = Math.round(p.y * 20);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) cells.add((x + dx) * 4194304 + z + dz);
  };
  for (const feature of features) {
    if (feature.kind !== 'area' || feature.class !== 'building' || drawn(feature)) continue;
    for (const ring of feature.rings) for (const p of ring) mark(p);
    for (const part of feature.parts ?? [])
      for (const ring of part.rings) for (const p of ring) mark(p);
  }
  return cells;
}
