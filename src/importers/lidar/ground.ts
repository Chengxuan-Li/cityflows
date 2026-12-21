import { pointInPolygon } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { City, TerrainInset } from '../../schema';
import { refit, type Cloud } from './classify';

// TASK-581: the LiDAR ground as a grid of heights at nodes, drawn as the app draws its terrain
// (render3d/terrain.ts `surfaceAt`: each cell split into two triangles by the diagonal from its
// (col + 1, row) corner to its (col, row + 1) corner). Coordinates are the city's local metres
// (x east, y south) and heights metres.

/** Heights at the nodes `x0 + col * cellM`, `y0 + row * cellM`, by row. */
export interface NodeGrid {
  x0: number;
  y0: number;
  cellM: number;
  cols: number;
  rows: number;
  z: Float64Array;
}

export interface GroundGrid extends NodeGrid {
  /** 1 where the node's height comes from ground points, 0 where it was filled. */
  measured: Uint8Array;
}

export const groundSettings = {
  cellM: 2,
  /** Sweeps of the membrane that fills the nodes without ground points. */
  fillSweeps: 400,
  /** A node's height from a plane through its points (refitted without those over
   * `planeOutlierM` from the first) where their centre lies over `planeOffset` cells from the
   * node, not their median: the median sits downhill of the node on a slope where the points lie
   * on one side of it (beside a wall, a building or a bridge). Off: on the withheld ground of the
   * development areas the median was as good or better (Cascadilla P90 0.187 m against 0.197 m;
   * a plane at every node, 0.215 m), as a plane carries breaks in slope into the node. */
  planeFit: false,
  planeOffset: 0.25,
  planePoints: 6,
  planeOutlierM: 0.25,
};

/** The height of the triangle under (x, y), clamped to the grid as the app clamps it. */
export function nodeSurfaceAt(grid: NodeGrid, x: number, y: number) {
  const node = (col: number, row: number) =>
    grid.z[
      Math.max(0, Math.min(grid.rows - 1, row)) * grid.cols +
        Math.max(0, Math.min(grid.cols - 1, col))
    ]!;
  const col = Math.floor((x - grid.x0) / grid.cellM),
    row = Math.floor((y - grid.y0) / grid.cellM);
  const dx = (x - grid.x0) / grid.cellM - col,
    dy = (y - grid.y0) / grid.cellM - row;
  if (dx + dy <= 1) {
    const h = node(col, row);
    return h + (node(col + 1, row) - h) * dx + (node(col, row + 1) - h) * dy;
  }
  const h = node(col + 1, row + 1);
  return h + (node(col, row + 1) - h) * (1 - dx) + (node(col + 1, row) - h) * (1 - dy);
}

/** A grid of the ground over `[x0, y0, x1, y1]` (local metres): each node the height of a plane
 * through the ground points within half a cell of it (their median where they are too few), and the nodes without any filled as a membrane (the
 * smoothest surface through the measured nodes around them, which keeps a plane a plane). Every
 * node has a height when any point is ground. */
export function groundGrid(
  cloud: Pick<Cloud, 'count' | 'x' | 'y' | 'z'>,
  isGround: (index: number) => boolean,
  [x0, y0, x1, y1]: [number, number, number, number],
  settings: typeof groundSettings = groundSettings,
): GroundGrid {
  const cellM = settings.cellM;
  const cols = Math.floor((x1 - x0) / cellM) + 1,
    rows = Math.floor((y1 - y0) / cellM) + 1;
  const count = cols * rows;
  const head = new Int32Array(count).fill(-1);
  const next = new Int32Array(cloud.count).fill(-1);
  for (let i = cloud.count - 1; i >= 0; i--) {
    if (!isGround(i)) continue;
    const c = Math.round((cloud.x[i]! - x0) / cellM),
      r = Math.round((cloud.y[i]! - y0) / cellM);
    if (c < 0 || c >= cols || r < 0 || r >= rows) continue;
    next[i] = head[r * cols + c]!;
    head[r * cols + c] = i;
  }
  const z = new Float64Array(count).fill(NaN);
  const measured = new Uint8Array(count);
  const values: number[] = [];
  for (let k = 0; k < count; k++) {
    values.length = 0;
    for (let j = head[k]!; j >= 0; j = next[j]!) values.push(cloud.z[j]!);
    if (!values.length) continue;
    measured[k] = 1;
    const nx = x0 + (k % cols) * cellM,
      ny = y0 + Math.floor(k / cols) * cellM;
    // Too few points for a plane: those of the eight neighbours too.
    let heads = [head[k]!];
    if (values.length < settings.planePoints) {
      const cx = k % cols,
        cy = Math.floor(k / cols);
      heads = [];
      for (let r = Math.max(0, cy - 1); r <= Math.min(rows - 1, cy + 1); r++)
        for (let c = Math.max(0, cx - 1); c <= Math.min(cols - 1, cx + 1); c++)
          heads.push(head[r * cols + c]!);
    }
    const plane = settings.planeFit ? nodePlane(cloud, heads, next, nx, ny, settings) : NaN;
    if (Number.isFinite(plane)) {
      z[k] = plane;
      continue;
    }
    values.sort((a, b) => a - b);
    const m = values.length >> 1;
    z[k] = values.length % 2 ? values[m]! : (values[m - 1]! + values[m]!) / 2;
  }
  fill({ x0, y0, cellM, cols, rows, z }, measured, settings.fillSweeps);
  return { x0, y0, cellM, cols, rows, z, measured };
}

/** The height at (nx, ny) of a plane through the points chained from `heads`, refitted once
 * without the points over `planeOutlierM` from it; NaN for too few points or a degenerate plane.
 * Coordinates are taken relative to the node so the fit keeps its precision. */
function nodePlane(
  cloud: Pick<Cloud, 'x' | 'y' | 'z'>,
  heads: number[],
  next: Int32Array,
  nx: number,
  ny: number,
  settings: typeof groundSettings,
) {
  const xs: number[] = [],
    ys: number[] = [],
    zs: number[] = [];
  for (const first of heads)
    for (let j = first; j >= 0; j = next[j]!) {
      xs.push(cloud.x[j]! - nx);
      ys.push(cloud.y[j]! - ny);
      zs.push(cloud.z[j]!);
    }
  if (xs.length < settings.planePoints) return NaN;
  const ox = xs.reduce((t, v) => t + v, 0) / xs.length,
    oy = ys.reduce((t, v) => t + v, 0) / xs.length;
  if (Math.hypot(ox, oy) <= settings.planeOffset * settings.cellM) return NaN;
  const p = refit(xs, ys, zs);
  if (!p) return NaN;
  const keep = zs.flatMap((v, i) =>
    Math.abs(v - (p.a * xs[i]! + p.b * ys[i]! + p.c)) <= settings.planeOutlierM ? [i] : [],
  );
  if (keep.length === zs.length) return p.c;
  if (keep.length < settings.planePoints) return NaN;
  const q = refit(
    keep.map((i) => xs[i]!),
    keep.map((i) => ys[i]!),
    keep.map((i) => zs[i]!),
  );
  return q ? q.c : NaN;
}

/** Fills the nodes not `fixed`: first from the nearest ring of fixed nodes (inverse distance),
 * then by Gauss-Seidel sweeps of the Laplace equation, the fixed nodes held. */
function fill(grid: NodeGrid, fixed: Uint8Array, sweeps: number) {
  const { cols, rows, z } = grid;
  const free: number[] = [];
  for (let k = 0; k < cols * rows; k++) if (!fixed[k]) free.push(k);
  if (!free.length || free.length === cols * rows) return;
  const start = Float64Array.from(z);
  for (const k of free) {
    const cx = k % cols,
      cy = Math.floor(k / cols);
    for (let r = 1; r <= Math.max(cols, rows); r++) {
      let sum = 0,
        weights = 0;
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = cx + dx,
            y = cy + dy;
          if (x < 0 || x >= cols || y < 0 || y >= rows || !fixed[y * cols + x]) continue;
          const w = 1 / (dx * dx + dy * dy);
          sum += start[y * cols + x]! * w;
          weights += w;
        }
      if (weights > 0) {
        z[k] = sum / weights;
        break;
      }
    }
  }
  for (let s = 0; s < sweeps; s++)
    for (const k of free) {
      const cx = k % cols,
        cy = Math.floor(k / cols);
      let sum = 0,
        n = 0;
      const add = (j: number) => {
        sum += z[j]!;
        n++;
      };
      if (cx > 0) add(k - 1);
      if (cx < cols - 1) add(k + 1);
      if (cy > 0) add(k - cols);
      if (cy < rows - 1) add(k + cols);
      z[k] = sum / n;
    }
}

/** The fine grid's height on each node of `coarse` (whose own heights are ignored): the mean of
 * the fine grid over the coarse node's cell, the square of one coarse cell centred on the node.
 * Nodes whose cell misses the fine grid are NaN. */
export function averageTo(fine: NodeGrid, coarse: Omit<NodeGrid, 'z'>): Float64Array {
  const z = new Float64Array(coarse.cols * coarse.rows).fill(NaN);
  const half = coarse.cellM / 2;
  for (let r = 0; r < coarse.rows; r++)
    for (let c = 0; c < coarse.cols; c++) {
      const cx = coarse.x0 + c * coarse.cellM,
        cy = coarse.y0 + r * coarse.cellM;
      const c0 = Math.max(0, Math.ceil((cx - half - fine.x0) / fine.cellM)),
        c1 = Math.min(fine.cols - 1, Math.floor((cx + half - fine.x0) / fine.cellM - 1e-9));
      const r0 = Math.max(0, Math.ceil((cy - half - fine.y0) / fine.cellM)),
        r1 = Math.min(fine.rows - 1, Math.floor((cy + half - fine.y0) / fine.cellM - 1e-9));
      let sum = 0,
        n = 0;
      for (let fr = r0; fr <= r1; fr++)
        for (let fc = c0; fc <= c1; fc++) {
          sum += fine.z[fr * fine.cols + fc]!;
          n++;
        }
      if (n) z[r * coarse.cols + c] = sum / n;
    }
  return z;
}

/** The coarse node heights whose triangles come closest to the fine grid (least squares over
 * the fine nodes, conjugate gradients), held towards `start` with weight `hold` per node so that
 * nodes the fine grid barely touches stay put. Nodes with a NaN start are left NaN. */
export function fitTo(
  fine: NodeGrid,
  coarse: Omit<NodeGrid, 'z'>,
  start: Float64Array,
  hold = 0.01,
): Float64Array {
  const n = coarse.cols * coarse.rows;
  // Each fine node in the coarse grid touches the three nodes of its triangle.
  const rows: { i: [number, number, number]; w: [number, number, number]; b: number }[] = [];
  for (let fr = 0; fr < fine.rows; fr++)
    for (let fc = 0; fc < fine.cols; fc++) {
      const x = fine.x0 + fc * fine.cellM,
        y = fine.y0 + fr * fine.cellM;
      const u = (x - coarse.x0) / coarse.cellM,
        v = (y - coarse.y0) / coarse.cellM;
      const col = Math.floor(u),
        row = Math.floor(v);
      if (col < 0 || row < 0 || col >= coarse.cols - 1 || row >= coarse.rows - 1) continue;
      const dx = u - col,
        dy = v - row;
      const at = (c: number, r: number) => r * coarse.cols + c;
      const entry: (typeof rows)[number] =
        dx + dy <= 1
          ? {
              i: [at(col, row), at(col + 1, row), at(col, row + 1)],
              w: [1 - dx - dy, dx, dy],
              b: fine.z[fr * fine.cols + fc]!,
            }
          : {
              i: [at(col + 1, row + 1), at(col, row + 1), at(col + 1, row)],
              w: [dx + dy - 1, 1 - dx, 1 - dy],
              b: fine.z[fr * fine.cols + fc]!,
            };
      if (entry.i.some((k) => Number.isNaN(start[k]!))) continue;
      rows.push(entry);
    }
  const x = Float64Array.from(start, (v) => (Number.isNaN(v) ? 0 : v));
  const active = Uint8Array.from(start, (v) => (Number.isNaN(v) ? 0 : 1));
  // (A'A + hold I) x = A'b + hold start, by conjugate gradients.
  const apply = (p: Float64Array, out: Float64Array) => {
    for (let k = 0; k < n; k++) out[k] = active[k] ? hold * p[k]! : 0;
    for (const { i, w } of rows) {
      const s = w[0] * p[i[0]]! + w[1] * p[i[1]]! + w[2] * p[i[2]]!;
      for (let t = 0; t < 3; t++) out[i[t]!] = out[i[t]!]! + w[t]! * s;
    }
  };
  const rhs = new Float64Array(n);
  for (let k = 0; k < n; k++) rhs[k] = active[k] ? hold * x[k]! : 0;
  for (const { i, w, b } of rows) for (let t = 0; t < 3; t++) rhs[i[t]!] = rhs[i[t]!]! + w[t]! * b;
  const ax = new Float64Array(n);
  apply(x, ax);
  const r = Float64Array.from(rhs, (v, k) => v - ax[k]!);
  const p = Float64Array.from(r);
  const ap = new Float64Array(n);
  let rr = r.reduce((s, v) => s + v * v, 0);
  for (let it = 0; it < 500 && rr > 1e-12; it++) {
    apply(p, ap);
    const alpha = rr / p.reduce((s, v, k) => s + v * ap[k]!, 0);
    for (let k = 0; k < n; k++) {
      x[k] = x[k]! + alpha * p[k]!;
      r[k] = r[k]! - alpha * ap[k]!;
    }
    const next = r.reduce((s, v) => s + v * v, 0);
    const beta = next / rr;
    rr = next;
    for (let k = 0; k < n; k++) p[k] = r[k]! + beta * p[k]!;
  }
  return Float64Array.from(x, (v, k) => (active[k] ? v : NaN));
}

/** The city's terrain grid as node heights in metres (its Int16 decimetres about `baseM`). */
export function cityNodeGrid(terrain: NonNullable<City['terrain']>): NodeGrid {
  const binary = atob(terrain.heights);
  const z = new Float64Array(terrain.cols * terrain.rows);
  for (let i = 0; i < z.length; i++) {
    const value = binary.charCodeAt(2 * i) | (binary.charCodeAt(2 * i + 1) << 8);
    z[i] = terrain.baseM + ((value << 16) >> 16) / 10;
  }
  return {
    x0: terrain.originM.x,
    y0: terrain.originM.y,
    cellM: terrain.cellM,
    cols: terrain.cols,
    rows: terrain.rows,
    z,
  };
}

export const insetSettings = {
  cellM: 2,
  /** The band outside a surveyed area over which its ground eases into the city's. */
  bandM: 30,
};

/** The rectangle of whole city cells, within the city grid, that holds `ring` and the band around
 * it: [x0, y0, x1, y1], on the grid's lines. */
export function insetBox(
  terrain: NonNullable<City['terrain']>,
  ring: readonly Vec2[],
  bandM = insetSettings.bandM,
): [number, number, number, number] {
  const { originM, cellM, cols, rows } = terrain;
  const xs = ring.map((p) => p.x),
    ys = ring.map((p) => p.y);
  const line = (v: number, origin: number, last: number, up: boolean) =>
    origin +
    Math.max(0, Math.min(last, (up ? Math.ceil : Math.floor)((v - origin) / cellM))) * cellM;
  return [
    line(Math.min(...xs) - bandM, originM.x, cols - 1, false),
    line(Math.min(...ys) - bandM, originM.y, rows - 1, false),
    line(Math.max(...xs) + bandM, originM.x, cols - 1, true),
    line(Math.max(...ys) + bandM, originM.y, rows - 1, true),
  ];
}

/** The distance from p to a closed ring's outline; 0 inside it. */
function outside(ring: readonly Vec2[], p: Vec2) {
  if (pointInPolygon(p, ring as Vec2[])) return 0;
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!,
      b = ring[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const t = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

/** TASK-581: a surveyed area's ground as an inset of the city's terrain grid over `insetBox`, at
 * `insetSettings.cellM` on the grid's lattice: the ground inside `ring`, easing over the band to the
 * city's terrain (smoothstep on the distance from the ring), which it meets at the inset's edges.
 * `source` is the survey's key in `City.sources`. */
export function terrainInset(
  terrain: NonNullable<City['terrain']>,
  ground: NodeGrid,
  ring: readonly Vec2[],
  source: string,
  settings: typeof insetSettings = insetSettings,
): TerrainInset {
  const [x0, y0, x1, y1] = insetBox(terrain, ring, settings.bandM);
  const city = cityNodeGrid(terrain);
  const cols = Math.round((x1 - x0) / settings.cellM) + 1,
    rows = Math.round((y1 - y0) / settings.cellM) + 1;
  const bytes = new Uint8Array(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const p = { x: x0 + c * settings.cellM, y: y0 + r * settings.cellM };
      const u = Math.min(1, outside(ring, p) / settings.bandM);
      const w = 1 - u * u * (3 - 2 * u);
      const here = nodeSurfaceAt(city, p.x, p.y);
      const z = here + w * (nodeSurfaceAt(ground, p.x, p.y) - here);
      const value = Math.max(-32768, Math.min(32767, Math.round((z - terrain.baseM) * 10)));
      bytes[2 * (r * cols + c)] = value & 0xff;
      bytes[2 * (r * cols + c) + 1] = (value >> 8) & 0xff;
    }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {
    source,
    originM: { x: x0, y: y0 },
    cellM: settings.cellM,
    cols,
    rows,
    heights: btoa(binary),
  };
}
