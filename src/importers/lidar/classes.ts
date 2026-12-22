import type { Vec2 } from '../../geo/vec2';
import { Class, gridAt, type Classified, type Cloud, type Masks } from './classify';
import type { Crown } from './trees';

// TASK-590: point classes beyond ASPRS's, a second step over classify()'s result. classify() and
// its ASPRS classes are left as they are (the roof fits, the crown finder and the ground grid read
// them); this step names roofs, walls, roof furniture, crowns, hedges, poles, wires, vehicles and
// fences from point features at three neighbourhood sizes, the returns, NDVI where the bench has a
// photograph, and OSM's footprints, carriageways, car parks and rail. Each code has a parent code
// from TASK-580's set, so a reader that knows only those can fall back.

export const Code = {
  unresolved: 1,
  ground: 2,
  lowVegetation: 3,
  shrub: 4,
  crown: 5,
  noise: 7,
  water: 9,
  rail: 10,
  road: 11,
  wire: 14,
  tower: 15,
  bridge: 17,
  highNoise: 18,
  roof: 64,
  wall: 65,
  roofFurniture: 66,
  pole: 67,
  vehicle: 68,
  fence: 69,
} as const;
export type CodeKey = keyof typeof Code;

/** The class table: ASPRS 1.4 codes where they exist, user codes from 64. */
export const lidarClasses: readonly {
  code: number;
  key: CodeKey;
  name: string;
  parent: number;
  colour: string;
}[] = [
  { code: 1, key: 'unresolved', name: 'Unresolved', parent: 1, colour: '#9e9e9e' },
  { code: 2, key: 'ground', name: 'Ground', parent: 2, colour: '#a1887f' },
  { code: 3, key: 'lowVegetation', name: 'Low vegetation', parent: 3, colour: '#c5e1a5' },
  { code: 4, key: 'shrub', name: 'Shrub or hedge', parent: 4, colour: '#7cb342' },
  { code: 5, key: 'crown', name: 'Tree crown', parent: 5, colour: '#2e7d32' },
  { code: 7, key: 'noise', name: 'Noise', parent: 7, colour: '#e040fb' },
  { code: 9, key: 'water', name: 'Water', parent: 9, colour: '#1e88e5' },
  { code: 10, key: 'rail', name: 'Rail', parent: 2, colour: '#6d4c41' },
  { code: 11, key: 'road', name: 'Road surface', parent: 2, colour: '#616161' },
  { code: 14, key: 'wire', name: 'Wire', parent: 1, colour: '#ffd600' },
  { code: 15, key: 'tower', name: 'Transmission tower', parent: 1, colour: '#ff6f00' },
  { code: 17, key: 'bridge', name: 'Bridge deck', parent: 17, colour: '#8d6e63' },
  { code: 18, key: 'highNoise', name: 'High noise', parent: 7, colour: '#aa00ff' },
  { code: 64, key: 'roof', name: 'Building roof', parent: 6, colour: '#e53935' },
  { code: 65, key: 'wall', name: 'Building wall', parent: 6, colour: '#ffab91' },
  {
    code: 66,
    key: 'roofFurniture',
    name: 'Roof furniture (chimneys, rooftop plant)',
    parent: 6,
    colour: '#880e4f',
  },
  {
    code: 67,
    key: 'pole',
    name: 'Pole (street lights, utility poles)',
    parent: 1,
    colour: '#00e5ff',
  },
  { code: 68, key: 'vehicle', name: 'Vehicle', parent: 1, colour: '#3949ab' },
  { code: 69, key: 'fence', name: 'Fence or wall (barrier)', parent: 1, colour: '#ff8f00' },
];

/** classify()'s mask set and the surfaces the new classes need. */
export interface ClassMasks extends Masks {
  /** Carriageways: centre lines and widths. */
  roads: { line: Vec2[]; widthM: number }[];
  /** Car parks: outer rings. */
  parking: Vec2[][];
  /** Rail: centre lines. */
  rail: Vec2[][];
}

export interface ClassInput {
  cloud: Cloud & { intensity?: Uint16Array };
  classified: Classified;
  masks: ClassMasks;
  /** TASK-582's crowns over the same cloud. */
  crowns?: Crown[];
  /** NDVI at each point where a photograph covers it (NaN elsewhere), and the value from which it is
   * vegetation. */
  ndvi?: Float32Array;
  ndviVegetation?: number;
}

/** Settings, tuned on the development areas. */
export const classSettings = {
  /** Neighbourhood radii, metres: the surveys hold 3 to 8 points a square metre. */
  radii: [1, 2, 3] as const,
  /** The widest radius only where the one before holds at most this many points. */
  sparseNeighbours: 40,
  /** Our ground keeps points within this band of the plane of our other ground within
   * `groundPlaneM` (below, above). */
  groundPlaneM: 1.5,
  groundBelowM: 0.3,
  groundAboveM: 0.05,
  groundSlope: 0.3,
  groundGrowPasses: 8,
  /** ... where our ground's plane is at least this steep. */
  groundGrowSlope: 0.3,
  /** Roofs: a return over `roofAboveM` within `roofReachM` of a footprint joins a roof if it lies
   * within `roofBandM` of the plane of the roof points within `roofPlaneM`. */
  roofAboveM: 1.6,
  roofReachM: 0.5,
  roofPlaneM: 1.5,
  roofBandM: 0.2,
  roofGrowPasses: 3,
  /** ... or, under canopy, it is a last return on a plane of `underPoints` or more last returns
   * within `underRadiusM`, `underInliers` of them within `roofBandM`, no steeper than `underSlope`. */
  underPoints: 6,
  underRadiusM: 1.5,
  underInliers: 0.8,
  underSlope: 1.5,
  /** ... or, with no roof near, its 2 m neighbourhood is a surface: planarity at least this,
   * surface variation under `roofVariation`, normal no flatter than `roofVerticality`. */
  roofPlanarity: 0.5,
  roofVariation: 0.02,
  roofVerticality: 0.8,
  /** Walls: within `wallReachM` of an outline, at least `wallAboveM` above ground and no higher
   * than the roof near it, with a normal this close to horizontal. */
  wallReachM: 1,
  wallAboveM: 0.5,
  wallVerticality: 0.7,
  /** Roof furniture: inside a footprint, from `furnitureMinM` to `furnitureMaxM` above the plane of
   * the roof points within `furnitureReachM`. */
  furnitureMinM: 0.3,
  furnitureMaxM: 5,
  furnitureReachM: 2.5,
  /** ... in clusters this small; larger solid ones are a roof level. */
  furnitureMaxPoints: 40,
  furnitureMinPoints: 3,
  /** A wall point needs this many other wall points within `wallSupportM`. */
  wallSupport: 2,
  wallSupportM: 1.5,
  furnitureMaxLengthM: 4,
  /** Returns the pulse went on from (not its last): at most this share of a solid object's. */
  solidThrough: 0.3,
  /** Vehicles: clusters of returns from `vehicleMinM` to `vehicleMaxM` above a carriageway or car
   * park (grown by `vehicleReachM`), of this size. */
  vehicleMinM: 0.3,
  vehicleMaxM: 4,
  vehicleReachM: 1.5,
  vehicleTopM: [1, 4] as const,
  vehicleArea: [2, 30] as const,
  vehicleLength: [2.2, 14] as const,
  vehicleWidth: [1, 3.2] as const,
  /** Poles: a column of returns `poleRadiusM` wide spanning `poleSpanM` or more, with the ring to
   * `poleRingM` around it nearly empty at the same heights. */
  poleRadiusM: 0.5,
  poleRingM: 2,
  /** ... in this many 1 m height bands, this far from an outline and any roof. */
  poleBands: 3,
  poleClearM: 2,
  poleSpanM: 3,
  poleTopM: 4,
  poleSpreadM: 0.25,
  poleMinPoints: 3,
  poleRingShare: 0.25,
  /** Wires: at least `wireAboveM` above ground, linear and level in their 2 or 3 m neighbourhood,
   * in chains of `wireLengthM` or more. */
  wireAboveM: 3,
  wireLinearity: 0.85,
  wireAxisZ: 0.35,
  wireMaxNeighbours: 20,
  wireLinkM: 2.5,
  wireLengthM: 6,
  /** Fences: clusters of returns `fenceMinM` to `fenceMaxM` above ground, at least `fenceLengthM`
   * long and at most `fenceWidthM` wide; vegetation by NDVI makes them hedges. */
  fenceMinM: 0.3,
  fenceMaxM: 2.6,
  fenceLengthM: 4,
  fenceWidthM: 0.7,
  /** Vegetation heights: low under `lowM`, shrub to `shrubM`, crown above, and crown points of a
   * found crown from `crownFromM`. */
  lowM: 1,
  shrubM: 5,
  crownFromM: 1.5,
};

export interface PointFeatures {
  /** Height above classify()'s terrain, every point. */
  height: Float32Array;
  /** Points the neighbourhood features describe: those off the ground, water and noise. */
  off: Uint8Array;
  radii: readonly number[];
  /** Per radius, off points only (NaN elsewhere): neighbours (self included), linearity
   * (l1 - l2) / l1, planarity (l2 - l3) / l1, scatter l3 / l1, surface variation
   * l3 / (l1 + l2 + l3), verticality 1 - |normal z|, and |z| of the main axis. */
  count: Uint16Array[];
  linearity: Float32Array[];
  planarity: Float32Array[];
  scatter: Float32Array[];
  variation: Float32Array[];
  verticality: Float32Array[];
  axisZ: Float32Array[];
  /** Intensity over the survey's median intensity of single ground returns (NaN without). */
  intensity: Float32Array;
}

/** Points of a set in square cells, ordered by cell (a counting sort). */
function cellIndex(
  cloud: Cloud,
  take: (i: number) => boolean,
  cellM: number,
  extent: [number, number, number, number],
) {
  const [x0, y0, x1, y1] = extent;
  const cols = Math.floor((x1 - x0) / cellM) + 1,
    rows = Math.floor((y1 - y0) / cellM) + 1;
  const cellOf = (x: number, y: number) => {
    const c = Math.floor((x - x0) / cellM),
      r = Math.floor((y - y0) / cellM);
    return c < 0 || r < 0 || c >= cols || r >= rows ? -1 : r * cols + c;
  };
  const start = new Int32Array(cols * rows + 1);
  const cell = new Int32Array(cloud.count).fill(-1);
  for (let i = 0; i < cloud.count; i++)
    if (take(i)) {
      const c = cellOf(cloud.x[i]!, cloud.y[i]!);
      cell[i] = c;
      if (c >= 0) start[c + 1]!++;
    }
  for (let c = 0; c < cols * rows; c++) start[c + 1]! += start[c]!;
  const fill = start.slice(0, cols * rows);
  const order = new Int32Array(start[cols * rows]!);
  for (let i = 0; i < cloud.count; i++) if (cell[i]! >= 0) order[fill[cell[i]!]!++] = i;
  // Each cell's points by height, for the searches in 3D.
  for (let c = 0; c < cols * rows; c++)
    for (let a = start[c]! + 1; a < start[c + 1]!; a++) {
      const k = order[a]!,
        z = cloud.z[k]!;
      let b = a - 1;
      while (b >= start[c]! && cloud.z[order[b]!]! > z) {
        order[b + 1] = order[b]!;
        b--;
      }
      order[b + 1] = k;
    }
  /** Calls `visit` for each indexed point within `radius` in 3D of (x, y, z). */
  const near3 = (x: number, y: number, z: number, radius: number, visit: (k: number) => void) => {
    const c0 = Math.max(0, Math.floor((x - radius - x0) / cellM)),
      c1 = Math.min(cols - 1, Math.floor((x + radius - x0) / cellM)),
      r0 = Math.max(0, Math.floor((y - radius - y0) / cellM)),
      r1 = Math.min(rows - 1, Math.floor((y + radius - y0) / cellM));
    const rr = radius * radius;
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        const cc = r * cols + c;
        let lo = start[cc]!,
          hi = start[cc + 1]!;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (cloud.z[order[mid]!]! < z - radius) lo = mid + 1;
          else hi = mid;
        }
        for (let s = lo; s < start[cc + 1]!; s++) {
          const k = order[s]!;
          const dz = cloud.z[k]! - z;
          if (dz > radius) break;
          const dx = cloud.x[k]! - x,
            dy = cloud.y[k]! - y;
          if (dx * dx + dy * dy + dz * dz <= rr) visit(k);
        }
      }
  };
  /** Calls `visit` for each indexed point within `radius` (in plan) of (x, y). */
  const near = (x: number, y: number, radius: number, visit: (k: number) => void) => {
    const c0 = Math.max(0, Math.floor((x - radius - x0) / cellM)),
      c1 = Math.min(cols - 1, Math.floor((x + radius - x0) / cellM)),
      r0 = Math.max(0, Math.floor((y - radius - y0) / cellM)),
      r1 = Math.min(rows - 1, Math.floor((y + radius - y0) / cellM));
    const rr = radius * radius;
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        const cc = r * cols + c;
        for (let s = start[cc]!; s < start[cc + 1]!; s++) {
          const k = order[s]!;
          const dx = cloud.x[k]! - x,
            dy = cloud.y[k]! - y;
          if (dx * dx + dy * dy <= rr) visit(k);
        }
      }
  };
  return { x0, y0, cols, rows, cellM, start, order, cellOf, near, near3 };
}

function extentOf(cloud: Cloud): [number, number, number, number] {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let i = 0; i < cloud.count; i++) {
    x0 = Math.min(x0, cloud.x[i]!);
    x1 = Math.max(x1, cloud.x[i]!);
    y0 = Math.min(y0, cloud.y[i]!);
    y1 = Math.max(y1, cloud.y[i]!);
  }
  return [x0, y0, x1, y1];
}

/** Eigenvalues l1 >= l2 >= l3 of a symmetric 3x3 (xx, xy, xz, yy, yz, zz), closed form, and the
 * eigenvectors of l1 (the main axis) and l3 (the normal), into `out`: l1, l2, l3, axis xyz, normal
 * xyz. */
function eigen(c: Float64Array, out: Float64Array) {
  const xx = c[0]!,
    xy = c[1]!,
    xz = c[2]!,
    yy = c[3]!,
    yz = c[4]!,
    zz = c[5]!;
  const p1 = xy * xy + xz * xz + yz * yz;
  const q = (xx + yy + zz) / 3;
  const p2 = (xx - q) ** 2 + (yy - q) ** 2 + (zz - q) ** 2 + 2 * p1;
  const p = Math.sqrt(p2 / 6);
  if (p < 1e-12) {
    out.fill(0);
    out[0] = out[1] = out[2] = q;
    out[5] = out[8] = 1;
    return;
  }
  const b0 = (xx - q) / p,
    b1 = xy / p,
    b2 = xz / p,
    b3 = (yy - q) / p,
    b4 = yz / p,
    b5 = (zz - q) / p;
  const det = b0 * (b3 * b5 - b4 * b4) - b1 * (b1 * b5 - b4 * b2) + b2 * (b1 * b4 - b3 * b2);
  const phi = Math.acos(Math.max(-1, Math.min(1, det / 2))) / 3;
  const l1 = q + 2 * p * Math.cos(phi);
  const l3 = q + 2 * p * Math.cos(phi + (2 * Math.PI) / 3);
  out[0] = l1;
  out[1] = 3 * q - l1 - l3;
  out[2] = l3;
  // An eigenvector of l: the longest cross product of two rows of (C - l I).
  const vector = (l: number, at: number) => {
    const a0 = xx - l,
      b1 = yy - l,
      c2 = zz - l;
    // Rows (a0, xy, xz), (xy, b1, yz), (xz, yz, c2); their pairwise cross products.
    const u0 = xy * yz - xz * b1,
      u1 = xz * xy - a0 * yz,
      u2 = a0 * b1 - xy * xy;
    const v0 = xy * c2 - xz * yz,
      v1 = xz * xz - a0 * c2,
      v2 = a0 * yz - xy * xz;
    const w0 = b1 * c2 - yz * yz,
      w1 = yz * xz - xy * c2,
      w2 = xy * yz - b1 * xz;
    const nu = u0 * u0 + u1 * u1 + u2 * u2,
      nv = v0 * v0 + v1 * v1 + v2 * v2,
      nw = w0 * w0 + w1 * w1 + w2 * w2;
    const [p0, p1, p2, nn] =
      nu >= nv && nu >= nw ? [u0, u1, u2, nu] : nv >= nw ? [v0, v1, v2, nv] : [w0, w1, w2, nw];
    const k = 1 / Math.sqrt(nn || 1);
    out[at] = p0 * k;
    out[at + 1] = p1 * k;
    out[at + 2] = p2 * k;
  };
  vector(l1, 3);
  vector(l3, 6);
}

/** The features of every point off the ground: one pass gathers the widest neighbourhood (in 3D)
 * and splits it by distance. */
export function pointFeatures(
  input: Pick<ClassInput, 'cloud' | 'classified'>,
  settings: typeof classSettings = classSettings,
): PointFeatures {
  const { cloud, classified } = input;
  const { classes, terrain } = classified;
  const n = cloud.count;
  const radii = settings.radii;
  const height = new Float32Array(n);
  const off = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    height[i] = cloud.z[i]! - gridAt(terrain, cloud.x[i]!, cloud.y[i]!);
    const c = classes[i]!;
    off[i] = c === Class.ground || c === Class.water || c === Class.noise ? 0 : 1;
  }
  const index = cellIndex(cloud, (i) => off[i] === 1, 2, extentOf(cloud));
  const make = <T>(f: () => T) => radii.map(f);
  const count = make(() => new Uint16Array(n));
  const linearity = make(() => new Float32Array(n).fill(NaN));
  const planarity = make(() => new Float32Array(n).fill(NaN));
  const scatter = make(() => new Float32Array(n).fill(NaN));
  const variation = make(() => new Float32Array(n).fill(NaN));
  const verticality = make(() => new Float32Array(n).fill(NaN));
  const axisZ = make(() => new Float32Array(n).fill(NaN));
  const S = radii.length;
  // Per radius: count, sums of x, y, z, and of the products (about the centre point).
  const sums = new Float64Array(S * 10);
  const cov = new Float64Array(6),
    e = new Float64Array(9);
  const r2 = radii.map((r) => r * r);
  // The widest radius is gathered only where the one before holds few points (wires, poles, sparse
  // edges); in canopy and on roofs it would cost most of the time and tell nothing new.
  const dense = (i: number) => S > 1 && count[S - 2]![i]! > settings.sparseNeighbours;
  // The indexed points' coordinates in cell order, so that neighbours lie close in memory.
  const { order, start, cols, rows } = index;
  const X = Float64Array.from(order, (k) => cloud.x[k]!),
    Y = Float64Array.from(order, (k) => cloud.y[k]!),
    Z = Float64Array.from(order, (k) => cloud.z[k]!);
  for (let pass = 0; pass < 2; pass++)
    for (let a = 0; a < order.length; a++) {
      const i = order[a]!;
      if (pass === 1 && dense(i)) continue;
      sums.fill(0);
      const xi = X[a]!,
        yi = Y[a]!,
        zi = Z[a]!;
      const R = pass === 0 && S > 1 ? radii[S - 2]! : radii[S - 1]!;
      const scales = pass === 0 && S > 1 ? S - 1 : S;
      const c0 = Math.max(0, Math.floor((xi - R - index.x0) / index.cellM)),
        c1 = Math.min(cols - 1, Math.floor((xi + R - index.x0) / index.cellM)),
        r0 = Math.max(0, Math.floor((yi - R - index.y0) / index.cellM)),
        r1 = Math.min(rows - 1, Math.floor((yi + R - index.y0) / index.cellM));
      const RR = r2[scales - 1]!;
      for (let r = r0; r <= r1; r++)
        for (let c = c0; c <= c1; c++) {
          const cc = r * cols + c;
          let lo = start[cc]!,
            hi = start[cc + 1]!;
          const end = hi;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (Z[mid]! < zi - R) lo = mid + 1;
            else hi = mid;
          }
          for (let b = lo; b < end; b++) {
            const dz = Z[b]! - zi;
            if (dz > R) break;
            const dx = X[b]! - xi,
              dy = Y[b]! - yi;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > RR) continue;
            let o = 0;
            while (d2 > r2[o / 10]!) o += 10;
            sums[o]!++;
            sums[o + 1]! += dx;
            sums[o + 2]! += dy;
            sums[o + 3]! += dz;
            sums[o + 4]! += dx * dx;
            sums[o + 5]! += dx * dy;
            sums[o + 6]! += dx * dz;
            sums[o + 7]! += dy * dy;
            sums[o + 8]! += dy * dz;
            sums[o + 9]! += dz * dz;
          }
        }
      for (let o = 10; o < scales * 10; o++) sums[o]! += sums[o - 10]!;
      for (let s = pass === 0 ? 0 : S - 1; s < scales; s++) {
        const o = s * 10;
        const m = sums[o]!;
        count[s]![i] = Math.min(65535, m);
        if (m < 3) continue;
        const mx = sums[o + 1]! / m,
          my = sums[o + 2]! / m,
          mz = sums[o + 3]! / m;
        cov[0] = sums[o + 4]! / m - mx * mx;
        cov[1] = sums[o + 5]! / m - mx * my;
        cov[2] = sums[o + 6]! / m - mx * mz;
        cov[3] = sums[o + 7]! / m - my * my;
        cov[4] = sums[o + 8]! / m - my * mz;
        cov[5] = sums[o + 9]! / m - mz * mz;
        eigen(cov, e);
        const l1 = Math.max(e[0]!, 1e-12),
          l2 = Math.max(e[1]!, 0),
          l3 = Math.max(e[2]!, 0);
        linearity[s]![i] = (l1 - l2) / l1;
        planarity[s]![i] = (l2 - l3) / l1;
        scatter[s]![i] = l3 / l1;
        variation[s]![i] = l3 / (l1 + l2 + l3);
        verticality[s]![i] = 1 - Math.abs(e[8]!);
        axisZ[s]![i] = Math.abs(e[5]!);
      }
    }
  const intensity = new Float32Array(n).fill(NaN);
  if (cloud.intensity) {
    const sample: number[] = [];
    for (let i = 0; i < n; i += 7)
      if (classes[i] === Class.ground && cloud.numberOfReturns[i]! <= 1)
        sample.push(cloud.intensity[i]!);
    sample.sort((a, b) => a - b);
    const scale = sample.length ? sample[sample.length >> 1]! : 1;
    for (let i = 0; i < n; i++) intensity[i] = cloud.intensity[i]! / (scale || 1);
  }
  return {
    height,
    off,
    radii,
    count,
    linearity,
    planarity,
    scatter,
    variation,
    verticality,
    axisZ,
    intensity,
  };
}

/** A 0.5 m raster over the cloud: inside a footprint, distance to the nearest outline (to 4 m), and
 * carriageway, car park or rail. */
function maskRaster(masks: ClassMasks, extent: [number, number, number, number]) {
  const cellM = 0.5,
    REACH = 4;
  const x0 = extent[0] - REACH,
    y0 = extent[1] - REACH;
  const cols = Math.ceil((extent[2] + REACH - x0) / cellM),
    rows = Math.ceil((extent[3] + REACH - y0) / cellM);
  const inside = new Uint8Array(cols * rows);
  const edge = new Float32Array(cols * rows).fill(REACH);
  const surface = new Uint8Array(cols * rows);
  const cx = (c: number) => x0 + (c + 0.5) * cellM,
    cy = (r: number) => y0 + (r + 0.5) * cellM;
  /** Even-odd scanline fill of the rings at cell centres. */
  const fill = (rings: Vec2[][], set: (i: number) => void) => {
    let ry0 = Infinity,
      ry1 = -Infinity;
    for (const ring of rings)
      for (const p of ring) {
        ry0 = Math.min(ry0, p.y);
        ry1 = Math.max(ry1, p.y);
      }
    const r0 = Math.max(0, Math.floor((ry0 - y0) / cellM)),
      r1 = Math.min(rows - 1, Math.floor((ry1 - y0) / cellM));
    const xs: number[] = [];
    for (let r = r0; r <= r1; r++) {
      const y = cy(r);
      xs.length = 0;
      for (const ring of rings)
        for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
          const a = ring[k]!,
            b = ring[j]!;
          if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
        }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil((xs[k]! - x0) / cellM - 0.5)),
          c1 = Math.min(cols - 1, Math.floor((xs[k + 1]! - x0) / cellM - 0.5));
        for (let c = c0; c <= c1; c++) set(r * cols + c);
      }
    }
  };
  /** Cells within `reach` of a polyline: `visit` gets the cell and its distance. */
  const along = (line: Vec2[], reach: number, visit: (i: number, d: number) => void) => {
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1]!,
        b = line[k]!;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        ll = dx * dx + dy * dy || 1;
      const c0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - reach - x0) / cellM)),
        c1 = Math.min(cols - 1, Math.floor((Math.max(a.x, b.x) + reach - x0) / cellM)),
        r0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - reach - y0) / cellM)),
        r1 = Math.min(rows - 1, Math.floor((Math.max(a.y, b.y) + reach - y0) / cellM));
      for (let r = r0; r <= r1; r++)
        for (let c = c0; c <= c1; c++) {
          const px = cx(c) - a.x,
            py = cy(r) - a.y;
          const t = Math.max(0, Math.min(1, (px * dx + py * dy) / ll));
          const d = Math.hypot(px - t * dx, py - t * dy);
          if (d <= reach) visit(r * cols + c, d);
        }
    }
  };
  for (const ring of masks.footprints) {
    fill([ring], (i) => (inside[i] = 1));
    along(ring, REACH, (i, d) => {
      if (d < edge[i]!) edge[i] = d;
    });
  }
  for (const road of masks.roads) along(road.line, road.widthM / 2, (i) => (surface[i] = 1));
  for (const ring of masks.parking) fill([ring], (i) => (surface[i] ||= 2));
  for (const line of masks.rail) along(line, 1.5, (i) => (surface[i] = 3));
  const cellOf = (x: number, y: number) => {
    const c = Math.floor((x - x0) / cellM),
      r = Math.floor((y - y0) / cellM);
    return c < 0 || r < 0 || c >= cols || r >= rows ? -1 : r * cols + c;
  };
  /** Distance to the nearest outline, negative inside a footprint (to −4 m and 4 m). */
  const outline = (x: number, y: number) => {
    const i = cellOf(x, y);
    return i < 0 ? REACH : inside[i] ? -edge[i]! : edge[i]!;
  };
  /** 1 carriageway, 2 car park, 3 rail, 0 none, within `grow` cells. */
  const surfaceAt = (x: number, y: number, grow = 0) => {
    const c = Math.floor((x - x0) / cellM),
      r = Math.floor((y - y0) / cellM);
    for (let dr = -grow; dr <= grow; dr++)
      for (let dc = -grow; dc <= grow; dc++) {
        if (c + dc < 0 || r + dr < 0 || c + dc >= cols || r + dr >= rows) continue;
        const v = surface[(r + dr) * cols + c + dc]!;
        if (v) return v;
      }
    return 0;
  };
  return { outline, surfaceAt };
}

/** Least squares plane z = a x + b y + c through points about (ox, oy); undefined when degenerate.
 * Returns the plane's height at (ox, oy) and its gradient. */
function planeThrough(px: number[], py: number[], pz: number[]) {
  const m = px.length;
  let sx = 0,
    sy = 0,
    sz = 0;
  for (let k = 0; k < m; k++) {
    sx += px[k]!;
    sy += py[k]!;
    sz += pz[k]!;
  }
  sx /= m;
  sy /= m;
  sz /= m;
  let xx = 0,
    xy = 0,
    yy = 0,
    xz = 0,
    yz = 0;
  for (let k = 0; k < m; k++) {
    const u = px[k]! - sx,
      v = py[k]! - sy,
      w = pz[k]! - sz;
    xx += u * u;
    xy += u * v;
    yy += v * v;
    xz += u * w;
    yz += v * w;
  }
  const d = xx * yy - xy * xy;
  if (d < 1e-6 * m * m) return undefined;
  const a = (yy * xz - xy * yz) / d,
    b = (xx * yz - xy * xz) / d;
  return { at0: sz - a * sx - b * sy, a, b };
}

export interface RefinedClasses {
  /** The code of each point (`Code`, `lidarClasses`). */
  code: Uint8Array;
  /** The index in `crowns` of the crown a point belongs to, −1 for none. */
  crown: Int32Array;
  /** Our own ground (TASK-580's method, refined), whatever the survey labels. */
  ground: Uint8Array;
  features: PointFeatures;
}

export function refineClasses(
  input: ClassInput,
  settings: typeof classSettings = classSettings,
): RefinedClasses {
  const { cloud, classified, masks, crowns = [], ndvi } = input;
  const { classes, ourGround } = classified;
  const n = cloud.count;
  const s = settings;
  const features = pointFeatures(input, s);
  const { height, off } = features;
  const extent = extentOf(cloud);
  const raster = maskRaster(masks, extent);
  const vegetationThreshold = input.ndviVegetation ?? Infinity;
  /** NDVI says vegetation (true), not (false), or there is no photograph (undefined). */
  const green = (i: number) => {
    const v = ndvi?.[i];
    return v === undefined || Number.isNaN(v) ? undefined : v >= vegetationThreshold;
  };
  const single = (i: number) => cloud.numberOfReturns[i]! <= 1;
  const lastReturn = (i: number) =>
    (cloud.returnNumber?.[i] ?? cloud.numberOfReturns[i]!) === cloud.numberOfReturns[i]!;
  const S1 = 0,
    S2 = 1,
    S3 = 2;

  // Our ground: TASK-580's points that also lie within a band of the plane of the others near
  // (wider on slopes by `groundSlope` times the plane's gradient), then points within the same
  // band of our ground's plane added in passes (steep ground the openings removed).
  const ground = new Uint8Array(n);
  {
    const px: number[] = [],
      py: number[] = [],
      pz: number[] = [];
    let growing = false;
    const residual = (index: ReturnType<typeof cellIndex>, i: number) => {
      px.length = py.length = pz.length = 0;
      const xi = cloud.x[i]!,
        yi = cloud.y[i]!;
      index.near(xi, yi, s.groundPlaneM, (k) => {
        if (k === i) return;
        px.push(cloud.x[k]! - xi);
        py.push(cloud.y[k]! - yi);
        pz.push(cloud.z[k]!);
      });
      const plane = px.length >= 5 ? planeThrough(px, py, pz) : undefined;
      if (!plane) return undefined;
      if (growing && Math.hypot(plane.a, plane.b) < s.groundGrowSlope) return false;
      const widen = s.groundSlope * Math.hypot(plane.a, plane.b) * s.groundPlaneM;
      const d = cloud.z[i]! - plane.at0;
      return d >= -s.groundBelowM - widen && d <= s.groundAboveM + widen;
    };
    const first = cellIndex(cloud, (i) => ourGround[i] === 1, 1, extent);
    for (let i = 0; i < n; i++) if (ourGround[i] && residual(first, i) !== false) ground[i] = 1;
    growing = true;
    let candidates: number[] = [];
    for (let i = 0; i < n; i++)
      if (
        !ground[i] &&
        classes[i] !== Class.noise &&
        lastReturn(i) &&
        Math.abs(cloud.z[i]! - gridAt(classified.terrain, cloud.x[i]!, cloud.y[i]!)) < 2
      )
        candidates.push(i);
    for (let pass = 0; pass < s.groundGrowPasses && candidates.length; pass++) {
      const index = cellIndex(cloud, (i) => ground[i] === 1, 1, extent);
      const add = candidates.filter((i) => residual(index, i) === true);
      if (!add.length) break;
      for (const i of add) ground[i] = 1;
      candidates = candidates.filter((i) => !ground[i]);
    }
  }

  // The codes classify()'s classes settle at once.
  const code = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const c = classes[i]!;
    if (c === Class.noise)
      code[i] = cloud.survey[i] === Class.highNoise ? Code.highNoise : Code.noise;
    else if (c === Class.bridge) code[i] = Code.bridge;
    else if (c === Class.water) code[i] = Code.water;
    else if (c === Class.ground) {
      const surface = raster.surfaceAt(cloud.x[i]!, cloud.y[i]!);
      code[i] = surface === 3 ? Code.rail : surface ? Code.road : Code.ground;
    } else if (c === Class.building) code[i] = Code.roof;
  }
  /** Not yet named, off the ground: classify()'s unresolved and vegetation. */
  const open = (i: number) => code[i] === 0;

  // Roofs classify() missed (under branches, too steep for its planes, too small for support):
  // single and last returns at a footprint that lie on the plane of roof points near, grown in
  // passes; or, with no roof near, on a surface of their own.
  const roofIndex = () => cellIndex(cloud, (i) => code[i] === Code.roof, 1, extent);
  const px: number[] = [],
    py: number[] = [],
    pz: number[] = [];
  const roofCandidate = (i: number) =>
    open(i) &&
    height[i]! > s.roofAboveM &&
    (single(i) || lastReturn(i)) &&
    raster.outline(cloud.x[i]!, cloud.y[i]!) <= s.roofReachM;
  const grow = () => {
    for (let pass = 0; pass < s.roofGrowPasses; pass++) {
      const roofs = roofIndex();
      let added = 0;
      for (let i = 0; i < n; i++) {
        if (!roofCandidate(i)) continue;
        px.length = py.length = pz.length = 0;
        const xi = cloud.x[i]!,
          yi = cloud.y[i]!;
        roofs.near(xi, yi, s.roofPlaneM, (k) => {
          px.push(cloud.x[k]! - xi);
          py.push(cloud.y[k]! - yi);
          pz.push(cloud.z[k]!);
        });
        if (px.length < 4) continue;
        const plane = planeThrough(px, py, pz);
        if (plane && Math.abs(cloud.z[i]! - plane.at0) <= s.roofBandM) {
          code[i] = Code.roof;
          added++;
        }
      }
      if (!added) break;
    }
  };
  grow();
  for (let i = 0; i < n; i++)
    if (
      roofCandidate(i) &&
      green(i) !== true &&
      features.count[S2]![i]! >= 6 &&
      features.planarity[S2]![i]! >= s.roofPlanarity &&
      features.variation[S2]![i]! <= s.roofVariation &&
      features.verticality[S2]![i]! <= s.roofVerticality
    )
      code[i] = Code.roof;
  // Under canopy the last returns alone may form the roof's plane, which the foliage hides from
  // the neighbourhood features; where nothing is above, a plane of last returns over roof seen
  // around it is left to the furniture rule.
  {
    const under = cellIndex(cloud, (i) => roofCandidate(i) && lastReturn(i), 1, extent);
    const canopy = cellIndex(cloud, (i) => !lastReturn(i), 1, extent);
    const known = roofIndex();
    const add: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!roofCandidate(i) || !lastReturn(i)) continue;
      px.length = py.length = pz.length = 0;
      const xi = cloud.x[i]!,
        yi = cloud.y[i]!;
      under.near(xi, yi, s.underRadiusM, (k) => {
        px.push(cloud.x[k]! - xi);
        py.push(cloud.y[k]! - yi);
        pz.push(cloud.z[k]!);
      });
      if (px.length < s.underPoints) continue;
      const plane = planeThrough(px, py, pz);
      if (!plane || Math.hypot(plane.a, plane.b) > s.underSlope) continue;
      if (Math.abs(cloud.z[i]! - plane.at0) > s.roofBandM) continue;
      let above = 0;
      canopy.near(xi, yi, s.underRadiusM, (k) => {
        if (cloud.z[k]! > cloud.z[i]! + 1) above++;
      });
      // A small top standing on a roof seen around it is furniture, not roof.
      let lower = 0;
      if (above < s.underPoints)
        known.near(xi, yi, s.underRadiusM, (k) => {
          if (cloud.z[k]! < cloud.z[i]! - s.furnitureMinM) lower++;
        });
      if (lower >= 3) continue;
      let inliers = 0;
      for (let k = 0; k < px.length; k++)
        if (Math.abs(pz[k]! - plane.at0 - plane.a * px[k]! - plane.b * py[k]!) <= s.roofBandM)
          inliers++;
      if (inliers >= s.underInliers * px.length) add.push(i);
    }
    for (const i of add) code[i] = Code.roof;
  }
  grow();

  // The roof near a point: the plane of the roof points within `reach`, its height there.
  const roofs = roofIndex();
  const roofAt = (i: number, reach: number) => {
    px.length = py.length = pz.length = 0;
    const xi = cloud.x[i]!,
      yi = cloud.y[i]!;
    let top = -Infinity;
    roofs.near(xi, yi, reach, (k) => {
      px.push(cloud.x[k]! - xi);
      py.push(cloud.y[k]! - yi);
      pz.push(cloud.z[k]!);
      top = Math.max(top, cloud.z[k]!);
    });
    if (px.length < 3) return { plane: NaN, top };
    const plane = planeThrough(px, py, pz);
    return { plane: plane ? plane.at0 : pz.reduce((a, b) => a + b, 0) / pz.length, top };
  };

  // Walls: by an outline, above the ground and under the roof, facing sideways.
  for (let i = 0; i < n; i++) {
    if (!open(i) || height[i]! < s.wallAboveM) continue;
    const d = raster.outline(cloud.x[i]!, cloud.y[i]!);
    if (Math.abs(d) > s.wallReachM || green(i) === true) continue;
    const vertical =
      features.verticality[S1]![i]! >= s.wallVerticality ||
      features.verticality[S2]![i]! >= s.wallVerticality;
    if (!vertical) continue;
    const { top } = roofAt(i, 3);
    if (top > -Infinity && cloud.z[i]! <= top + 0.2) code[i] = Code.wall;
  }

  // Ridges and hips, which no plane near fits, are roof where they reach the roofs' top near; roof
  // furniture stands above that top and the roof's plane, inside a footprint, and is not a tree.
  for (let i = 0; i < n; i++) {
    if (!open(i) || height[i]! <= s.roofAboveM || raster.outline(cloud.x[i]!, cloud.y[i]!) > 0)
      continue;
    const { plane } = roofAt(i, s.furnitureReachM);
    if (Number.isNaN(plane)) continue;
    const { top } = roofAt(i, 1);
    const z = cloud.z[i]!;
    if (
      Math.abs(z - top) <= s.roofBandM &&
      z - plane >= -s.roofBandM &&
      (single(i) || lastReturn(i))
    )
      code[i] = Code.roof;
    else if (
      z - plane >= s.furnitureMinM &&
      z - plane <= s.furnitureMaxM &&
      !(z - top < s.furnitureMinM) &&
      green(i) !== true
    )
      code[i] = Code.roofFurniture;
  }

  // Roof points after the passes above, for the tests below that keep objects off roofs.
  const roofsFinal = roofIndex();
  const roofNear = (x: number, y: number, reach: number, zMin = -Infinity, zMax = Infinity) => {
    let hit = false;
    roofsFinal.near(x, y, reach, (k) => {
      if (cloud.z[k]! >= zMin && cloud.z[k]! <= zMax) hit = true;
    });
    return hit;
  };
  const offIndex = cellIndex(cloud, (i) => off[i] === 1, 1, extent);

  // Crown ids: the crown whose disk holds a point (the nearest centre where disks overlap).
  const crown = new Int32Array(n).fill(-1);
  if (crowns.length) {
    const B = 8;
    const buckets = new Map<number, number[]>();
    const bucket = (x: number, y: number) => Math.floor(x / B) * 100003 + Math.floor(y / B);
    crowns.forEach((c, k) => {
      const r = c.crownM / 2;
      for (let bx = Math.floor((c.pos.x - r) / B); bx <= Math.floor((c.pos.x + r) / B); bx++)
        for (let by = Math.floor((c.pos.y - r) / B); by <= Math.floor((c.pos.y + r) / B); by++) {
          const key = bx * 100003 + by;
          const list = buckets.get(key);
          if (list) list.push(k);
          else buckets.set(key, [k]);
        }
    });
    for (let i = 0; i < n; i++) {
      if (!off[i] || height[i]! < s.crownFromM) continue;
      let best = -1,
        bestD = Infinity;
      for (const k of buckets.get(bucket(cloud.x[i]!, cloud.y[i]!)) ?? []) {
        const c = crowns[k]!;
        const d = Math.hypot(cloud.x[i]! - c.pos.x, cloud.y[i]! - c.pos.y);
        if (d <= c.crownM / 2 && d < bestD) {
          best = k;
          bestD = d;
        }
      }
      crown[i] = best;
    }
  }

  // Clusters on 0.5 m cells of the open points that pass `take`, 8-connected; `visit` gets each
  // cluster's points.
  const clusters = (take: (i: number) => boolean, visit: (points: number[]) => void) => {
    const index = cellIndex(cloud, take, 0.5, extent);
    const seen = new Uint8Array(index.cols * index.rows);
    const stack: number[] = [];
    const points: number[] = [];
    for (let start = 0; start < index.cols * index.rows; start++) {
      if (seen[start] || index.start[start] === index.start[start + 1]) continue;
      seen[start] = 1;
      stack.push(start);
      points.length = 0;
      while (stack.length) {
        const c = stack.pop()!;
        for (let k = index.start[c]!; k < index.start[c + 1]!; k++) points.push(index.order[k]!);
        const cc = c % index.cols,
          rr = (c - cc) / index.cols;
        for (let dr = -1; dr <= 1; dr++)
          for (let dc = -1; dc <= 1; dc++) {
            const r2 = rr + dr,
              c2 = cc + dc;
            if (r2 < 0 || c2 < 0 || r2 >= index.rows || c2 >= index.cols) continue;
            const q = r2 * index.cols + c2;
            if (seen[q] || index.start[q] === index.start[q + 1]) continue;
            seen[q] = 1;
            stack.push(q);
          }
      }
      visit(points);
    }
  };
  /** Length and width (four standard deviations along the main and minor axes) in plan. */
  const shape = (points: number[]) => {
    let mx = 0,
      my = 0;
    for (const k of points) {
      mx += cloud.x[k]!;
      my += cloud.y[k]!;
    }
    mx /= points.length;
    my /= points.length;
    let xx = 0,
      xy = 0,
      yy = 0;
    for (const k of points) {
      const u = cloud.x[k]! - mx,
        v = cloud.y[k]! - my;
      xx += u * u;
      xy += u * v;
      yy += v * v;
    }
    xx /= points.length;
    xy /= points.length;
    yy /= points.length;
    const t = (xx + yy) / 2,
      dd = Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy);
    return { length: 4 * Math.sqrt(t + dd), width: 4 * Math.sqrt(Math.max(0, t - dd)) };
  };

  // Roof furniture is small and solid: a larger solid cluster is a roof level, foliage is left to
  // the vegetation rules.
  clusters(
    (i) => code[i] === Code.roofFurniture,
    (points) => {
      let through = 0;
      for (const k of points) if (!lastReturn(k)) through++;
      const foliage = through > s.solidThrough * points.length;
      if (points.length < s.furnitureMinPoints) {
        for (const k of points) code[k] = 0;
        return;
      }
      if (
        !foliage &&
        points.length <= s.furnitureMaxPoints &&
        shape(points).length <= s.furnitureMaxLengthM
      )
        return;
      for (const k of points) code[k] = foliage ? 0 : Code.roof;
    },
  );

  // Walls are seen as a few returns each: a lone one is a hit on an edge, not a wall.
  {
    const walls = cellIndex(cloud, (i) => code[i] === Code.wall, 1, extent);
    const lone: number[] = [];
    for (let i = 0; i < n; i++) {
      if (code[i] !== Code.wall) continue;
      let near = 0;
      walls.near3(cloud.x[i]!, cloud.y[i]!, cloud.z[i]!, s.wallSupportM, () => near++);
      if (near - 1 < s.wallSupport) lone.push(i);
    }
    for (const i of lone) code[i] = 0;
  }

  // Vehicles: low clusters over carriageways and car parks, of a car's to a lorry's size.
  clusters(
    (i) =>
      open(i) &&
      height[i]! >= s.vehicleMinM &&
      height[i]! <= s.vehicleMaxM &&
      !(crown[i]! >= 0 && height[i]! > 2) &&
      raster.outline(cloud.x[i]!, cloud.y[i]!) > 0.5 &&
      raster.surfaceAt(cloud.x[i]!, cloud.y[i]!, Math.round(s.vehicleReachM / 0.5)) > 0,
    (points) => {
      let top = 0,
        through = 0;
      const cells = new Set<number>();
      for (const k of points) {
        top = Math.max(top, height[k]!);
        if (!lastReturn(k)) through++;
        cells.add(Math.floor(cloud.x[k]! * 2) * 100003 + Math.floor(cloud.y[k]! * 2));
      }
      const area = cells.size / 4;
      const { length, width } = shape(points);
      let cx = 0,
        cy = 0;
      for (const k of points) {
        cx += cloud.x[k]!;
        cy += cloud.y[k]!;
      }
      let over = 0;
      offIndex.near(cx / points.length, cy / points.length, length / 2, (k) => {
        if (height[k]! > top + 1) over++;
      });
      if (over >= 3) return;
      if (
        through <= s.solidThrough * points.length &&
        top >= s.vehicleTopM[0] &&
        top <= s.vehicleTopM[1] &&
        area >= s.vehicleArea[0] &&
        area <= s.vehicleArea[1] &&
        length >= s.vehicleLength[0] &&
        length <= s.vehicleLength[1] &&
        width >= s.vehicleWidth[0] &&
        width <= s.vehicleWidth[1]
      )
        for (const k of points) code[k] = Code.vehicle;
    },
  );

  // Poles: a narrow column of returns reaching `poleTopM` or more, with its ring empty at the same
  // heights and nothing over it.
  {
    const take = (i: number) =>
      open(i) && height[i]! > 0.5 && raster.outline(cloud.x[i]!, cloud.y[i]!) > s.poleClearM;
    const index = cellIndex(cloud, take, 1, extent);
    const done = new Uint8Array(n);
    const column: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!take(i) || done[i] || crown[i]! >= 0 || green(i) === true) continue;
      const xi = cloud.x[i]!,
        yi = cloud.y[i]!;
      column.length = 0;
      let lo = Infinity,
        hi = -Infinity,
        mx = 0,
        my = 0;
      index.near(xi, yi, s.poleRadiusM, (k) => {
        column.push(k);
        lo = Math.min(lo, height[k]!);
        hi = Math.max(hi, height[k]!);
        mx += cloud.x[k]!;
        my += cloud.y[k]!;
      });
      if (column.length < s.poleMinPoints || hi - lo < s.poleSpanM || hi < s.poleTopM) continue;
      const bands = new Set(column.map((k) => Math.floor(height[k]!)));
      if (bands.size < s.poleBands) continue;
      mx /= column.length;
      my /= column.length;
      if (roofNear(mx, my, s.poleClearM, cloud.z[i]! - height[i]! + lo - 0.5)) continue;
      let spread = 0;
      for (const k of column) spread += (cloud.x[k]! - mx) ** 2 + (cloud.y[k]! - my) ** 2;
      if (Math.sqrt(spread / column.length) > s.poleSpreadM) continue;
      let ring = 0,
        over = 0;
      index.near(mx, my, s.poleRingM, (k) => {
        const d = Math.hypot(cloud.x[k]! - mx, cloud.y[k]! - my);
        if (height[k]! > hi + 0.5) over++;
        else if (d > 1 && height[k]! >= lo && height[k]! <= hi - 1) ring++;
      });
      if (over > 0 || ring > s.poleRingShare * column.length) continue;
      for (const k of column) {
        code[k] = Code.pole;
        done[k] = 1;
      }
      // The head: a lamp, a cross arm, near the column's top.
      index.near(mx, my, 1.5, (k) => {
        if (open(k) && height[k]! >= hi - 1) code[k] = Code.pole;
      });
    }
  }

  // Wires: high, linear and level returns, in chains long enough to be a span.
  {
    const candidate = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (!open(i) || height[i]! < s.wireAboveM || raster.outline(cloud.x[i]!, cloud.y[i]!) <= 2)
        continue;
      if (green(i) === true) continue;
      if (roofNear(cloud.x[i]!, cloud.y[i]!, 2, cloud.z[i]! - 2, cloud.z[i]! + 2)) continue;
      for (const r of [S2, S3]) {
        const m = features.count[r]![i]!;
        if (
          m >= 3 &&
          m <= s.wireMaxNeighbours &&
          features.linearity[r]![i]! >= s.wireLinearity &&
          features.axisZ[r]![i]! <= s.wireAxisZ
        ) {
          candidate[i] = 1;
          break;
        }
      }
    }
    const index = cellIndex(cloud, (i) => candidate[i] === 1, 2, extent);
    const seen = new Uint8Array(n);
    const chain: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!candidate[i] || seen[i]) continue;
      chain.length = 0;
      const stack = [i];
      seen[i] = 1;
      while (stack.length) {
        const k = stack.pop()!;
        chain.push(k);
        index.near(cloud.x[k]!, cloud.y[k]!, s.wireLinkM, (q) => {
          if (seen[q] || Math.abs(cloud.z[q]! - cloud.z[k]!) > 1) return;
          seen[q] = 1;
          stack.push(q);
        });
      }
      if (shape(chain).length >= s.wireLengthM) for (const k of chain) code[k] = Code.wire;
    }
  }

  // Fences and hedges: long, narrow, low clusters away from buildings.
  clusters(
    (i) =>
      open(i) &&
      height[i]! >= s.fenceMinM &&
      height[i]! <= s.fenceMaxM &&
      crown[i]! < 0 &&
      raster.outline(cloud.x[i]!, cloud.y[i]!) > 1 &&
      !roofNear(cloud.x[i]!, cloud.y[i]!, 1.5),
    (points) => {
      const { length, width } = shape(points);
      if (length < s.fenceLengthM || width > s.fenceWidthM * (length > 10 ? 1.5 : 1)) return;
      let greens = 0,
        seen = 0;
      for (const k of points) {
        const g = green(k);
        if (g !== undefined) {
          seen++;
          if (g) greens++;
        }
      }
      const hedge = seen > 0 && greens > seen / 2;
      for (const k of points) code[k] = hedge ? Code.shrub : Code.fence;
    },
  );

  // Vegetation: crown points of a found crown, else by height.
  for (let i = 0; i < n; i++) {
    if (!open(i)) {
      if (code[i] !== Code.crown) crown[i] = -1;
      continue;
    }
    const c = classes[i]!;
    const h = height[i]!;
    if (crown[i]! >= 0) code[i] = Code.crown;
    else if (c === Class.low || c === Class.medium || c === Class.high)
      code[i] = h < s.lowM ? Code.lowVegetation : h <= s.shrubM ? Code.shrub : Code.crown;
    else code[i] = Code.unresolved;
  }
  return { code, crown, ground, features };
}
