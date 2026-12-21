import { pointInPolygon } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';

// TASK-580: points to LAS classes. Ground and buildings port Gheospatial's LidarClassifier
// (EnvironmentalSystemsLab/Gheospatial 4a3eeb8, Reconstruction/Core/LidarClassifier.cs, by the
// owner's grant of 2026-12-21; see NOTICE). Vegetation, which Gheospatial lacks, and the OSM
// masks are ours. Coordinates are the city's local metres (x east, y south) and heights metres.

export const Class = {
  unresolved: 1,
  ground: 2,
  low: 3,
  medium: 4,
  high: 5,
  building: 6,
  noise: 7,
  water: 9,
  bridge: 17,
  highNoise: 18,
} as const;

export interface Cloud {
  count: number;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  numberOfReturns: Uint8Array;
  /** Absent: every point counts as a last return. */
  returnNumber?: Uint8Array;
  /** The survey's classes. */
  survey: Uint8Array;
}

export interface Masks {
  /** Building outlines (outer rings), which lower the support a roof plane needs. */
  footprints: Vec2[][];
  /** Road and rail bridges: never building or ground. */
  bridges: { line: Vec2[]; widthM: number }[];
  /** Water areas (outer ring, then holes): class 9, never ground. */
  water: Vec2[][][];
  /** Power lines: never building. */
  power: Vec2[][];
}

/** A grid of heights at cell centres, NaN where unknown. */
export interface Grid {
  x0: number;
  y0: number;
  cellM: number;
  cols: number;
  rows: number;
  z: Float64Array;
}

/** Bilinear between cell centres, clamped to the grid. */
export function gridAt(grid: Grid, x: number, y: number) {
  const u = Math.max(0, Math.min(grid.cols - 1, (x - grid.x0) / grid.cellM - 0.5));
  const v = Math.max(0, Math.min(grid.rows - 1, (y - grid.y0) / grid.cellM - 0.5));
  const c = Math.min(grid.cols - 2, Math.floor(u)),
    r = Math.min(grid.rows - 2, Math.floor(v));
  const dx = u - c,
    dy = v - r,
    i = r * grid.cols + c;
  const z = grid.z;
  return (
    (z[i]! * (1 - dx) + z[i + 1]! * dx) * (1 - dy) +
    (z[i + grid.cols]! * (1 - dx) + z[i + grid.cols + 1]! * dx) * dy
  );
}

export interface Plane {
  a: number;
  b: number;
  c: number;
}
export const planeAt = (p: Plane, x: number, y: number) => p.a * x + p.b * y + p.c;

/** Gheospatial's `Roofs.Refit` without snapping: vertical least squares on centred coordinates;
 * undefined where the points are nearly collinear in plan. */
export function refit(xs: ArrayLike<number>, ys: ArrayLike<number>, zs: ArrayLike<number>) {
  const n = xs.length;
  let x = 0,
    y = 0,
    z = 0;
  for (let i = 0; i < n; i++) {
    x += xs[i]!;
    y += ys[i]!;
    z += zs[i]!;
  }
  x /= n;
  y /= n;
  z /= n;
  let xx = 0,
    yy = 0,
    xy = 0,
    xz = 0,
    yz = 0;
  for (let i = 0; i < n; i++) {
    const u = xs[i]! - x,
      v = ys[i]! - y,
      w = zs[i]! - z;
    xx += u * u;
    yy += v * v;
    xy += u * v;
    xz += u * w;
    yz += v * w;
  }
  const d = xx * yy - xy * xy;
  if (d < 0.005 * n * (xx + yy) + 1e-10) return undefined;
  const a = (yy * xz - xy * yz) / d,
    b = (xx * yz - xy * xz) / d;
  return { a, b, c: z - a * x - b * y };
}

/** Settings, defaults from Gheospatial where it has them, else tuned on the development areas. */
export const classifySettings = {
  groundCellM: 2,
  openings: [
    [1, 0.4],
    [4, 0.85],
    [12, 1.65],
  ] as const,
  fillCells: 24,
  /** Each opening's threshold grows by this times the ground's slope times its radius (0:
   * Gheospatial's fixed thresholds). */
  slopeThreshold: 1,
  groundBandM: 0.32,
  roofAboveM: 1.6,
  planeInlierM: 0.18,
  planeSlope: 1.3,
  roofBandM: 0.25,
  /** Vegetation: at least this far above the ground. */
  vegetationAboveM: 0.5,
  /** The neighbourhood for the eigenvalues, and the planarity under which points scatter. */
  scatterRadiusM: 1,
  scatterPlanarity: 0.35,
  /** A power line's reach on either side, metres. */
  powerReachM: 2,
  /** Ground points lie within the band of the ground between cell centres (bilinear), not of
   * their cell's value as in Gheospatial: on steep slopes a 2 m cell spans more than the band. */
  groundBilinear: true,
  /** Inside a mapped footprint the last of several returns may be roof too (a roof under a
   * tree), as Gheospatial does not; off: it classified 1.5 to 2 points more of the footprints'
   * cells on the development areas but fitted roofs 0.02 to 0.05 m worse. */
  lastReturnsInFootprints: false,
};

/** Cells of side `cellM` over the points, with each cell's points chained (head, next). */
function bins(cloud: Cloud, use: Uint8Array, cellM: number, pad = 0) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let i = 0; i < cloud.count; i++) {
    if (!use[i]) continue;
    x0 = Math.min(x0, cloud.x[i]!);
    x1 = Math.max(x1, cloud.x[i]!);
    y0 = Math.min(y0, cloud.y[i]!);
    y1 = Math.max(y1, cloud.y[i]!);
  }
  x0 = Math.floor(x0 / cellM) * cellM - pad * cellM;
  y0 = Math.floor(y0 / cellM) * cellM - pad * cellM;
  const cols = Math.floor((x1 - x0) / cellM) + 1 + pad,
    rows = Math.floor((y1 - y0) / cellM) + 1 + pad;
  const head = new Int32Array(cols * rows).fill(-1);
  const next = new Int32Array(cloud.count).fill(-1);
  const cellOf = (x: number, y: number) =>
    Math.floor((y - y0) / cellM) * cols + Math.floor((x - x0) / cellM);
  for (let i = cloud.count - 1; i >= 0; i--) {
    if (!use[i]) continue;
    const c = cellOf(cloud.x[i]!, cloud.y[i]!);
    next[i] = head[c]!;
    head[c] = i;
  }
  return { x0, y0, cols, rows, cellM, head, next, cellOf };
}

/** A raster of where each mask lies, at 1 m. */
function rasterize(
  x0: number,
  y0: number,
  cols: number,
  rows: number,
  cellM: number,
  test: (p: Vec2) => boolean,
  boxes: [number, number, number, number][],
) {
  const hit = new Uint8Array(cols * rows);
  for (const [bx0, by0, bx1, by1] of boxes)
    for (
      let r = Math.max(0, Math.floor((by0 - y0) / cellM));
      r <= Math.min(rows - 1, (by1 - y0) / cellM);
      r++
    )
      for (
        let c = Math.max(0, Math.floor((bx0 - x0) / cellM));
        c <= Math.min(cols - 1, (bx1 - x0) / cellM);
        c++
      )
        if (!hit[r * cols + c] && test({ x: x0 + (c + 0.5) * cellM, y: y0 + (r + 0.5) * cellM }))
          hit[r * cols + c] = 1;
  return hit;
}

function box(points: Vec2[], reach = 0): [number, number, number, number] {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  return [x0 - reach, y0 - reach, x1 + reach, y1 + reach];
}

function distanceToLine(line: Vec2[], p: Vec2) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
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

/** The smallest eigenvalue's share is the surface variation; planarity is (l2 - l3) / l1 of the
 * covariance's eigenvalues l1 >= l2 >= l3 (closed form for a symmetric 3x3). */
function planarity(c: number[]) {
  const [xx, xy, xz, yy, yz, zz] = c as [number, number, number, number, number, number];
  const p1 = xy * xy + xz * xz + yz * yz;
  const q = (xx + yy + zz) / 3;
  const p2 = (xx - q) ** 2 + (yy - q) ** 2 + (zz - q) ** 2 + 2 * p1;
  const p = Math.sqrt(p2 / 6);
  if (p < 1e-12) return 0;
  const b = [(xx - q) / p, xy / p, xz / p, (yy - q) / p, yz / p, (zz - q) / p] as const;
  const det =
    b[0] * (b[3] * b[5] - b[4] * b[4]) -
    b[1] * (b[1] * b[5] - b[4] * b[2]) +
    b[2] * (b[1] * b[4] - b[3] * b[2]);
  const phi = Math.acos(Math.max(-1, Math.min(1, det / 2))) / 3;
  const l1 = q + 2 * p * Math.cos(phi);
  const l3 = q + 2 * p * Math.cos(phi + (2 * Math.PI) / 3);
  const l2 = 3 * q - l1 - l3;
  return l1 > 0 ? (l2 - l3) / l1 : 0;
}

export interface Classified {
  classes: Uint8Array;
  /** Our own ground (Gheospatial's method), whether or not the output keeps the survey's. */
  ourGround: Uint8Array;
  /** The ground surface every height above ground is measured from (2 m cells). */
  terrain: Grid;
  surveyGround: boolean;
}

export function classify(
  cloud: Cloud,
  masks: Masks,
  settings: typeof classifySettings = classifySettings,
): Classified {
  const n = cloud.count;
  const { x, y, z, survey } = cloud;
  const usable = new Uint8Array(n);
  let surveyGround = false;
  for (let i = 0; i < n; i++) {
    const s = survey[i]!;
    usable[i] = s === Class.noise || s === Class.highNoise ? 0 : 1;
    if (s === Class.ground) surveyGround = true;
  }

  // 1 m rasters of the masks.
  const raster = bins(cloud, usable, 1);
  const ras = (test: (p: Vec2) => boolean, boxes: [number, number, number, number][]) =>
    rasterize(raster.x0, raster.y0, raster.cols, raster.rows, 1, test, boxes);
  const bridgeMask = ras(
    (p) => masks.bridges.some((b) => distanceToLine(b.line, p) <= b.widthM / 2),
    masks.bridges.map((b) => box(b.line, b.widthM / 2)),
  );
  const waterMask = ras(
    (p) =>
      masks.water.some(
        (rings) =>
          pointInPolygon(p, rings[0]!) && !rings.slice(1).some((h) => pointInPolygon(p, h)),
      ),
    masks.water.map((rings) => box(rings[0]!)),
  );
  const powerMask = ras(
    (p) => masks.power.some((line) => distanceToLine(line, p) <= settings.powerReachM),
    masks.power.map((line) => box(line, settings.powerReachM)),
  );
  const maskAt = (mask: Uint8Array, i: number) => mask[raster.cellOf(x[i]!, y[i]!)] === 1;

  // Ground, Gheospatial's way: a low point in each 2 m cell outside mapped buildings, isolated
  // lows removed, objects removed by square openings of growing radius, gaps filled from the
  // remaining ground within 24 cells, and points within 0.32 m of it.
  const g = bins(cloud, usable, settings.groundCellM);
  const count = g.cols * g.rows;
  const X = (i: number) => g.x0 + ((i % g.cols) + 0.5) * g.cellM;
  const Y = (i: number) => g.y0 + (Math.floor(i / g.cols) + 0.5) * g.cellM;
  const mapped = new Uint8Array(count);
  for (const ring of masks.footprints) {
    const [bx0, by0, bx1, by1] = box(ring);
    for (let r = Math.max(0, Math.floor((by0 - g.y0) / g.cellM)); r < g.rows; r++) {
      if (g.y0 + r * g.cellM > by1) break;
      for (let c = Math.max(0, Math.floor((bx0 - g.x0) / g.cellM)); c < g.cols; c++) {
        if (g.x0 + c * g.cellM > bx1) break;
        const i = r * g.cols + c;
        if (!mapped[i] && pointInPolygon({ x: X(i), y: Y(i) }, ring)) mapped[i] = 1;
      }
    }
  }
  const neighbours = (i: number, visit: (k: number) => void) => {
    const cx = i % g.cols,
      cy = Math.floor(i / g.cols);
    for (let row = Math.max(0, cy - 1); row <= Math.min(g.rows - 1, cy + 1); row++)
      for (let col = Math.max(0, cx - 1); col <= Math.min(g.cols - 1, cx + 1); col++)
        visit(row * g.cols + col);
  };
  const low = new Float64Array(count).fill(NaN);
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    if (mapped[i] || g.head[i]! < 0) continue;
    values.length = 0;
    for (let j = g.head[i]!; j >= 0; j = g.next[j]!) values.push(z[j]!);
    values.sort((a, b) => a - b);
    low[i] = values[Math.floor(values.length / 8)]!;
  }
  const seeds = Float64Array.from(low);
  for (let i = 0; i < count; i++) {
    if (Number.isNaN(low[i]!)) continue;
    let adjacent = 0,
      higher = 0;
    neighbours(i, (k) => {
      if (k === i || Number.isNaN(low[k]!)) return;
      adjacent++;
      if (low[k]! > low[i]! + 0.6) higher++;
    });
    if (adjacent < 2 || higher === adjacent) seeds[i] = NaN;
  }
  // Separable min and max filters, NaN ignored unless a window holds nothing else.
  const filter = (
    src: Float64Array,
    dst: Float64Array,
    radius: number,
    horizontal: boolean,
    min: boolean,
  ) => {
    const stride = horizontal ? 1 : g.cols,
      length = horizontal ? g.cols : g.rows;
    for (let i = 0; i < count; i++) {
      const pos = horizontal ? i % g.cols : Math.floor(i / g.cols);
      const end = i + Math.min(radius, length - 1 - pos) * stride;
      let best = NaN;
      for (let k = i - Math.min(radius, pos) * stride; k <= end; k += stride) {
        const v = src[k]!;
        if (Number.isNaN(best) || (min ? v < best : v > best)) best = v;
      }
      dst[i] = best;
    }
  };
  const oursGrid = Float64Array.from(seeds);
  const work = new Float64Array(count),
    opened = new Float64Array(count);
  const open = (radius: number) => {
    filter(seeds, work, radius, true, true);
    filter(work, opened, radius, false, true);
    filter(opened, work, radius, true, false);
    filter(work, opened, radius, false, false);
  };
  // The slope of the widest opening, for thresholds that grow with it on steep ground.
  const slope = new Float64Array(count);
  if (settings.slopeThreshold > 0) {
    open(settings.openings.at(-1)![0]);
    for (let i = 0; i < count; i++) {
      const cx = i % g.cols,
        cy = Math.floor(i / g.cols);
      const at = (dx: number, dy: number) =>
        opened[
          Math.min(g.rows - 1, Math.max(0, cy + dy)) * g.cols +
            Math.min(g.cols - 1, Math.max(0, cx + dx))
        ]!;
      const gx = (at(2, 0) - at(-2, 0)) / (4 * g.cellM),
        gy = (at(0, 2) - at(0, -2)) / (4 * g.cellM);
      slope[i] = Number.isFinite(gx) && Number.isFinite(gy) ? Math.hypot(gx, gy) : 0;
    }
  }
  for (const [radius, threshold] of settings.openings) {
    open(radius);
    for (let i = 0; i < count; i++)
      if (
        seeds[i]! >
        opened[i]! + threshold + settings.slopeThreshold * slope[i]! * radius * g.cellM
      )
        oursGrid[i] = NaN;
  }
  const interpolate = (ground: Float64Array, i: number, reach: number) => {
    const cx = i % g.cols,
      cy = Math.floor(i / g.cols);
    let sum = 0,
      weights = 0;
    const visit = (dx: number, dy: number) => {
      if (cx + dx < 0 || cx + dx >= g.cols || cy + dy < 0 || cy + dy >= g.rows) return;
      const v = ground[i + dx + dy * g.cols]!;
      if (Number.isNaN(v)) return;
      const w = 1 / (dx * dx + dy * dy);
      sum += v * w;
      weights += w;
    };
    for (let r = 1; r <= reach; r++) {
      for (let d = -r; d <= r; d++) {
        visit(d, r);
        visit(d, -r);
        if (Math.abs(d) < r) {
          visit(r, d);
          visit(-r, d);
        }
      }
      if (weights > 0) return sum / weights;
    }
    return NaN;
  };
  const oursTerrain = Float64Array.from(oursGrid);
  for (let i = 0; i < count; i++)
    if (g.head[i]! >= 0 && Number.isNaN(oursTerrain[i]!))
      oursTerrain[i] = interpolate(oursGrid, i, settings.fillCells);
  const ourGround = new Uint8Array(n);
  const oursSurface: Grid = {
    x0: g.x0,
    y0: g.y0,
    cellM: g.cellM,
    cols: g.cols,
    rows: g.rows,
    z: oursTerrain,
  };
  for (let j = 0; j < n; j++) {
    if (!usable[j]) continue;
    const own = oursTerrain[g.cellOf(x[j]!, y[j]!)]!;
    const between = settings.groundBilinear ? gridAt(oursSurface, x[j]!, y[j]!) : NaN;
    const t = Number.isNaN(between) ? own : between;
    if (Math.abs(z[j]! - t) <= settings.groundBandM) ourGround[j] = 1;
  }

  // The output's ground: the survey's where it labels ground, else ours; never on a bridge or in
  // water.
  const classes = new Uint8Array(n).fill(Class.unresolved);
  const isGround = new Uint8Array(n);
  for (let j = 0; j < n; j++) {
    const s = survey[j]!;
    if (s === Class.noise || s === Class.highNoise) classes[j] = Class.noise;
    else if (s === Class.bridge) classes[j] = Class.bridge;
    else if (surveyGround ? s === Class.ground : ourGround[j] && !maskAt(bridgeMask, j))
      isGround[j] = 1;
  }

  // The ground surface: the median ground height in each 2 m cell, gaps filled as above and
  // then from as far as needed, so every cell has a height.
  const terrainZ = new Float64Array(count).fill(NaN);
  for (let i = 0; i < count; i++) {
    values.length = 0;
    for (let j = g.head[i]!; j >= 0; j = g.next[j]!) if (isGround[j]) values.push(z[j]!);
    if (!values.length) continue;
    values.sort((a, b) => a - b);
    terrainZ[i] = values[Math.floor((values.length - 1) / 2)]!;
  }
  const filled = Float64Array.from(terrainZ);
  for (let i = 0; i < count; i++)
    if (Number.isNaN(filled[i]!)) filled[i] = interpolate(terrainZ, i, Math.max(g.cols, g.rows));
  const terrain: Grid = {
    x0: g.x0,
    y0: g.y0,
    cellM: g.cellM,
    cols: g.cols,
    rows: g.rows,
    z: filled,
  };

  // Buildings, Gheospatial's way: single returns over 1.6 m above ground in and around each
  // 2 m cell fit a plane; a plane holding 80% of them within 0.18 m and no steeper than 1.3 is
  // supported where neighbouring planes agree with it (one neighbour in a mapped footprint, two
  // elsewhere); points within 0.25 m of a supported plane nearby are building.
  const single = cloud.numberOfReturns;
  /** Single returns, and inside a footprint the last of several. */
  const roofReturn = (j: number, cell: number) =>
    single[j]! <= 1 ||
    (settings.lastReturnsInFootprints &&
      mapped[cell] === 1 &&
      (cloud.returnNumber?.[j] ?? single[j]!) === single[j]!);
  const planes: (Plane | undefined)[] = new Array(count);
  const lx: number[] = [],
    ly: number[] = [],
    lz: number[] = [];
  const addHigh = (cell: number, floor: number) => {
    for (let j = g.head[cell]!; j >= 0; j = g.next[j]!)
      if (roofReturn(j, cell) && z[j]! > floor + settings.roofAboveM && classes[j] === 1) {
        lx.push(x[j]!);
        ly.push(y[j]!);
        lz.push(z[j]!);
      }
  };
  for (let i = 0; i < count; i++) {
    if (g.head[i]! < 0) continue;
    const floor = filled[i]!;
    lx.length = ly.length = lz.length = 0;
    addHigh(i, floor);
    if (!lx.length) continue;
    if (lx.length < 6) neighbours(i, (k) => k !== i && addHigh(k, floor));
    if (lx.length < 6) continue;
    const plane = refit(lx, ly, lz);
    if (!plane || Math.hypot(plane.a, plane.b) > settings.planeSlope) continue;
    let hits = 0;
    for (let k = 0; k < lx.length; k++)
      if (Math.abs(lz[k]! - planeAt(plane, lx[k]!, ly[k]!)) <= settings.planeInlierM) hits++;
    if (hits >= lx.length * 0.8) planes[i] = plane;
  }
  const supported = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const plane = planes[i];
    if (!plane) continue;
    let votes = 0;
    neighbours(i, (k) => {
      const q = planes[k];
      if (k !== i && q && Math.abs(planeAt(plane, X(k), Y(k)) - planeAt(q, X(k), Y(k))) <= 0.4)
        votes++;
    });
    supported[i] = votes >= (mapped[i] ? 1 : 2) ? 1 : 0;
  }
  const nearby: Plane[] = [];
  for (let i = 0; i < count; i++) {
    if (g.head[i]! < 0) continue;
    nearby.length = 0;
    neighbours(i, (k) => {
      if (supported[k]) nearby.push(planes[k]!);
    });
    for (let j = g.head[i]!; j >= 0; j = g.next[j]!) {
      if (isGround[j]) classes[j] = Class.ground;
      if (classes[j] !== Class.unresolved) continue;
      if (!(z[j]! - filled[i]! > settings.roofAboveM) || !roofReturn(j, i)) continue;
      if (nearby.some((p) => Math.abs(z[j]! - planeAt(p, x[j]!, y[j]!)) <= settings.roofBandM))
        classes[j] = maskAt(bridgeMask, j)
          ? Class.bridge
          : maskAt(powerMask, j)
            ? Class.unresolved
            : Class.building;
    }
  }

  // Water: what lies on its surface is class 9.
  for (let j = 0; j < n; j++)
    if (
      maskAt(waterMask, j) &&
      (classes[j] === Class.ground ||
        (classes[j] === Class.unresolved &&
          z[j]! - gridAt(terrain, x[j]!, y[j]!) < settings.vegetationAboveM))
    )
      classes[j] = Class.water;

  // Vegetation: unresolved points over half a metre above ground that are a multiple return
  // or scatter (low planarity of their 1 m neighbourhood among the points off the ground), by
  // height: low under 2 m, medium to 5 m, high above.
  const off = new Uint8Array(n);
  for (let j = 0; j < n; j++)
    off[j] = usable[j] && classes[j] !== Class.ground && classes[j] !== Class.water ? 1 : 0;
  const near = bins(cloud, off, settings.scatterRadiusM);
  const r2 = settings.scatterRadiusM ** 2;
  const cov = [0, 0, 0, 0, 0, 0];
  for (let j = 0; j < n; j++) {
    if (classes[j] !== Class.unresolved) continue;
    const h = z[j]! - gridAt(terrain, x[j]!, y[j]!);
    if (h <= settings.vegetationAboveM) continue;
    let vegetation = single[j]! > 1;
    if (!vegetation) {
      const cx = Math.floor((x[j]! - near.x0) / near.cellM),
        cy = Math.floor((y[j]! - near.y0) / near.cellM);
      let m = 0,
        sx = 0,
        sy = 0,
        sz = 0;
      const members: number[] = [];
      for (let row = Math.max(0, cy - 1); row <= Math.min(near.rows - 1, cy + 1); row++)
        for (let col = Math.max(0, cx - 1); col <= Math.min(near.cols - 1, cx + 1); col++)
          for (let k = near.head[row * near.cols + col]!; k >= 0; k = near.next[k]!) {
            const dx = x[k]! - x[j]!,
              dy = y[k]! - y[j]!,
              dz = z[k]! - z[j]!;
            if (dx * dx + dy * dy + dz * dz > r2) continue;
            members.push(k);
            m++;
            sx += x[k]!;
            sy += y[k]!;
            sz += z[k]!;
          }
      // Too few neighbours to measure is scatter too: no surface returns so sparsely.
      if (m < 4) vegetation = true;
      else {
        sx /= m;
        sy /= m;
        sz /= m;
        cov.fill(0);
        for (const k of members) {
          const u = x[k]! - sx,
            v = y[k]! - sy,
            w = z[k]! - sz;
          cov[0]! += u * u;
          cov[1]! += u * v;
          cov[2]! += u * w;
          cov[3]! += v * v;
          cov[4]! += v * w;
          cov[5]! += w * w;
        }
        vegetation = planarity(cov) < settings.scatterPlanarity;
      }
    }
    if (vegetation && !(maskAt(powerMask, j) && h > 4))
      classes[j] = h < 2 ? Class.low : h <= 5 ? Class.medium : Class.high;
  }
  return { classes, ourGround, terrain, surveyGround };
}
