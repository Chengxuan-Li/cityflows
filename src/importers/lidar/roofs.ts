import {
  areaD,
  booleanOpDWithPolyTree,
  ClipType,
  FillRule,
  PolyTreeD,
  type PathD,
} from 'clipper2-ts';
import { pointInPolygon } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { buildRoof, rectangle } from '../../render3d/roofs';
import type { ContextAreaFeature, RoofShape } from '../../schema';
import { Class, gridAt, type Cloud, type Grid } from './classify';

// TASK-580: a building's height and roof from its LiDAR points. Only the shapes the renderer's
// `buildRoof` draws on the footprint are fitted, each built by `buildRoof` itself: a shape's roof
// is wall + s(p) * rise, where s(p) in [0, 1] is the shape's own profile, which with the rise and
// walls given by `roof.heightM` and `heightM` does not depend on them (dome and onion do, and are
// not fitted). So each candidate is drawn once, its profile read at the points, and its eave and
// ridge fitted by robust least squares; what is fitted is what is drawn.

type Area = ContextAreaFeature;

export const roofSettings = {
  /** The registration search, metres either way, and its step. */
  shiftM: 2,
  shiftStepM: 0.25,
  /** Points nearer the outline than this are skipped (eave overhangs). */
  insetM: 0.5,
  /** Under this share of the footprint's 1 m cells holding a building point, no LiDAR value. */
  minCoverage: 0.3,
  huberM: 0.15,
  /** The score's cost per roof plane beyond the first, in mean Huber loss (m²); tuned on the
   * development areas only. */
  planeCost: 0.001,
  /** TASK-583: a further cost for shapes the fit chose where the photographs show another (a
   * skillion is a free tilted plane, so it wins on houses no shape fits well), tuned on the
   * development areas' audit. */
  shapeCost: {
    skillion: 0.01,
    gambrel: 0.005,
    'half-hipped': 0.005,
    mansard: 0.005,
    round: 0.01,
  } as Partial<Record<RoofShape, number>>,
  /** TASK-584: the score's cost per crease a drawn roof has beyond its shape's box form (the
   * straight skeleton's fans on notched outlines), tuned on the development areas only. */
  creaseCost: 0.005,
  /** TASK-583: the shapes a part may take. */
  partShapes: ['flat', 'skillion', 'gabled', 'hipped'] as RoofShape[],
  /** At most this many points are fitted (a seeded sample). */
  maxPoints: 4000,
  /** Pitched roofs less steep than this are flat. */
  minPitchDeg: 8,
  /** A storey: the walls the renderer keeps under a roof. A shape is chosen on a fit with free
   * walls (TASK-583: a garage's gable beats a flat top at the storey), then its walls are raised
   * to the storey where they are lower. */
  storeyM: 3,
  /** TASK-583, parts: the score's cost per part beyond the first, in mean Huber loss (m²), tuned
   * on the development areas only; at most `maxParts`, each at least `minPartWidthM` wide in
   * both directions of the building's box, `minPartM2` in area and `minPartPoints` points. */
  partCost: 0.01,
  maxParts: 6,
  minPartWidthM: 3,
  minPartM2: 15,
  minPartPoints: 20,
  /** A cut is tried where the median roof height of 1 m strips changes by this much. */
  stepM: 1.5,
  /** Cuts are also tried every this many metres across the box (0: only at corners and steps). */
  cutStepM: 1,
};

/** Roof planes in each shape's box form, for the complexity cost. */
const planes: Partial<Record<RoofShape, number>> = {
  flat: 1,
  skillion: 1,
  gabled: 2,
  hipped: 4,
  pyramidal: 4,
  'half-hipped': 4,
  gambrel: 4,
  mansard: 8,
  round: 12,
};
export const fittedShapes = Object.keys(planes) as RoofShape[];

export interface Candidate {
  shape: RoofShape;
  orientation?: 'along' | 'across';
  directionDeg?: number;
}

/** The candidate roofs `buildRoof` draws on this outline as asked: each shape along and across
 * the box's long side, a skillion falling to each side, without duplicates (an outline the
 * straight skeleton roofs has one way only). Returns each with its profile: triangles whose height
 * is s, the roof's height over the walls as a share of its rise. */
export function candidates(feature: Area, only?: RoofShape) {
  const box = rectangle(feature.rings[0]!.slice(0, -1));
  const bearing = (v: Vec2) => ((Math.atan2(v.x, -v.y) * 180) / Math.PI + 360) % 360;
  const asked: Candidate[] = [];
  for (const shape of only ? [only] : fittedShapes) {
    if (shape === 'flat') asked.push({ shape });
    else if (shape === 'skillion')
      for (const v of [box.v, box.u, { x: -box.v.x, y: -box.v.y }, { x: -box.u.x, y: -box.u.y }])
        asked.push({ shape, directionDeg: Math.round(bearing(v) * 10) / 10 });
    else asked.push({ shape, orientation: 'along' }, { shape, orientation: 'across' });
  }
  const built: (Candidate & { surface: Surface; slopePerRise: number; extraCreases: number })[] =
    [];
  for (const c of asked) {
    const unit = buildRoof(roofed(feature, c, 100, 10));
    const rise = c.shape === 'flat' ? 0 : 10;
    if (unit.shape !== c.shape || unit.fallbackReason || Math.abs(unit.roofHeightM - rise) > 1e-6)
      continue;
    // The profile s in [0, 1]: the roof's height over the walls, as a share of its rise.
    const triangles = Float32Array.from(
      unit.roof.getAttribute('position').array as Float32Array,
      (v, k) => (k % 3 === 1 ? (rise ? (v - unit.wallHeightM) / rise : 0) : v),
    );
    const surface = surfaceOf(triangles);
    if (built.some((b) => b.shape === c.shape && sameSurface(b.surface, surface))) continue;
    const extraCreases = extraCreasesOf(feature, c, unit.roof.getAttribute('position').array);
    built.push({ ...c, surface, slopePerRise: slopeOf(triangles), extraCreases });
  }
  return built;
}

/** TASK-584: the creases `buildRoof` draws for `c` on this outline beyond those it draws for `c`
 * on the outline's oriented box (`drawn`: the outline's roof triangles, where already built). */
export function extraCreasesOf(feature: Area, c: Candidate, drawn?: ArrayLike<number>) {
  if (c.shape === 'flat' || c.shape === 'skillion') return 0;
  const box = rectangle(feature.rings[0]!.slice(0, -1));
  const corner = (a: number, b: number) => ({
    x: a * box.u.x + b * box.v.x,
    y: a * box.u.y + b * box.v.y,
  });
  const ring = [
    corner(box.minU, box.minV),
    corner(box.maxU, box.minV),
    corner(box.maxU, box.maxV),
    corner(box.minU, box.maxV),
    corner(box.minU, box.minV),
  ];
  const on = (rings: Vec2[][]) =>
    buildRoof(roofed({ ...feature, rings }, c, 100, 10)).roof.getAttribute('position').array;
  return Math.max(0, creases(drawn ?? on(feature.rings)) - creases(on([ring])));
}

/** TASK-584: a drawn roof's creases: edges shared by two triangles whose normals differ by more
 * than 10° (ridges, hips, valleys). A gable has one, a hipped box five; a straight skeleton on a
 * notched outline can have twenty. */
export function creases(v: ArrayLike<number>) {
  const key = (k: number) =>
    `${Math.round(v[k]! * 100)},${Math.round(v[k + 1]! * 100)},${Math.round(v[k + 2]! * 100)}`;
  const normals = new Map<string, number[][]>();
  for (let t = 0; t + 8 < v.length; t += 9) {
    const ux = v[t + 3]! - v[t]!,
      uy = v[t + 4]! - v[t + 1]!,
      uz = v[t + 5]! - v[t + 2]!,
      wx = v[t + 6]! - v[t]!,
      wy = v[t + 7]! - v[t + 1]!,
      wz = v[t + 8]! - v[t + 2]!;
    let n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    const length = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (length < 1e-9) continue;
    n = n.map((c) => c / length);
    if (n[1]! < 0) n = n.map((c) => -c);
    for (const [i, j] of [
      [0, 3],
      [3, 6],
      [6, 0],
    ] as const) {
      const a = key(t + i),
        b = key(t + j);
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      const list = normals.get(edge);
      if (list) list.push(n);
      else normals.set(edge, [n]);
    }
  }
  const cos = Math.cos((10 * Math.PI) / 180);
  let count = 0;
  for (const list of normals.values())
    if (list.length >= 2 && list[0]!.reduce((s, c, k) => s + c * list[1]![k]!, 0) < cos) count++;
  return count;
}

/** The sloping faces' mean gradient of s, weighted by their area in plan: a roof's pitch is its
 * rise times this. */
function slopeOf(v: Float32Array) {
  let sum = 0,
    weight = 0;
  for (let t = 0; t < v.length; t += 9) {
    const [ax, as, ay, bx, bs, by, cx, cs, cy] = v.subarray(t, t + 9) as unknown as number[];
    const d = (bx! - ax!) * (cy! - ay!) - (cx! - ax!) * (by! - ay!);
    if (Math.abs(d) < 1e-9) continue;
    const gx = ((bs! - as!) * (cy! - ay!) - (cs! - as!) * (by! - ay!)) / d;
    const gy = ((bx! - ax!) * (cs! - as!) - (cx! - ax!) * (bs! - as!)) / d;
    const g = Math.hypot(gx, gy);
    if (g < 1e-9) continue;
    sum += g * Math.abs(d);
    weight += Math.abs(d);
  }
  return weight ? sum / weight : 0;
}

/** The feature with this roof, ridge at `topM` above the base and the roof `riseM` tall. */
export function roofed(feature: Area, c: Candidate, topM: number, riseM: number): Area {
  const rest: Area = { ...feature };
  delete rest.parts;
  delete rest.levels;
  return {
    ...rest,
    heightM: topM,
    roof: {
      ...(feature.roof?.colour && { colour: feature.roof.colour }),
      ...(feature.roof?.material && { material: feature.roof.material }),
      shape: c.shape,
      ...(c.shape !== 'flat' && { heightM: riseM }),
      ...(c.orientation && { orientation: c.orientation }),
      ...(c.directionDeg !== undefined && { directionDeg: c.directionDeg }),
    },
  };
}

/** The roof's triangles (x, height, y in the city's frame), indexed by 2 m cells, read as the
 * highest roof over a point. */
export interface Surface {
  triangles: Float32Array;
  cells: Map<number, number[]>;
}
const cellKey = (cx: number, cy: number) => cx * 100003 + cy;

export function surfaceOf(triangles: Float32Array): Surface {
  const cells = new Map<number, number[]>();
  for (let t = 0; t < triangles.length; t += 9) {
    const xs = [triangles[t]!, triangles[t + 3]!, triangles[t + 6]!],
      ys = [triangles[t + 2]!, triangles[t + 5]!, triangles[t + 8]!];
    for (let cy = Math.floor(Math.min(...ys) / 2); cy <= Math.floor(Math.max(...ys) / 2); cy++)
      for (let cx = Math.floor(Math.min(...xs) / 2); cx <= Math.floor(Math.max(...xs) / 2); cx++) {
        const key = cellKey(cx, cy);
        let list = cells.get(key);
        if (!list) cells.set(key, (list = []));
        list.push(t);
      }
  }
  return { triangles, cells };
}

export function surfaceAt({ triangles: v, cells }: Surface, x: number, y: number) {
  let best = NaN;
  for (const t of cells.get(cellKey(Math.floor(x / 2), Math.floor(y / 2))) ?? []) {
    const ax = v[t]!,
      ay = v[t + 2]!,
      bx = v[t + 3]!,
      by = v[t + 5]!,
      cx = v[t + 6]!,
      cy = v[t + 8]!;
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-12) continue;
    const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
    const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
    const l3 = 1 - l1 - l2;
    if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
    const h = l1 * v[t + 1]! + l2 * v[t + 4]! + l3 * v[t + 7]!;
    if (!(h <= best)) best = h;
  }
  return best;
}

function sameSurface(a: Surface, b: Surface) {
  if (a.triangles.length !== b.triangles.length) return false;
  for (let i = 0; i < a.triangles.length; i++)
    if (Math.abs(a.triangles[i]! - b.triangles[i]!) > 1e-4) return false;
  return true;
}

const huber = (r: number, d: number) =>
  Math.abs(r) <= d ? (r * r) / 2 : d * (Math.abs(r) - d / 2);

/** Eave e and rise d >= 0 of z = e + d s by Huber-weighted least squares, e at least `floor`.
 * Returns the mean Huber loss with them. */
export function fitProfile(
  s: ArrayLike<number>,
  z: ArrayLike<number>,
  delta: number,
  floor: number,
) {
  const n = s.length;
  let e = 0,
    d = 0;
  const w = new Float64Array(n).fill(1);
  for (let iteration = 0; iteration < 12; iteration++) {
    let sw = 0,
      ss = 0,
      sz = 0,
      sss = 0,
      ssz = 0;
    for (let i = 0; i < n; i++) {
      sw += w[i]!;
      ss += w[i]! * s[i]!;
      sz += w[i]! * z[i]!;
      sss += w[i]! * s[i]! * s[i]!;
      ssz += w[i]! * s[i]! * z[i]!;
    }
    const det = sw * sss - ss * ss;
    if (det > 1e-9 * sw * sw) {
      d = (sw * ssz - ss * sz) / det;
      e = (sz - d * ss) / sw;
    } else {
      d = 0;
      e = sz / sw;
    }
    if (d < 0) {
      d = 0;
      e = sz / sw;
    }
    if (e < floor) {
      e = floor;
      d = sss > 0 ? Math.max(0, (ssz - e * ss) / sss) : 0;
    }
    for (let i = 0; i < n; i++) {
      const r = Math.abs(z[i]! - e - d * s[i]!);
      w[i] = r <= delta ? 1 : delta / r;
    }
  }
  let loss = 0;
  for (let i = 0; i < n; i++) loss += huber(z[i]! - e - d * s[i]!, delta);
  return { eave: e, rise: d, loss: loss / n };
}

/** The shift (metres, the outline moved onto the LiDAR) within ±2 m in 0.25 m steps that puts
 * the most building points inside the outline; where several do (a roof wider than its walls),
 * their middle. */
export function registration(
  ring: Vec2[],
  points: Vec2[],
  settings: typeof roofSettings = roofSettings,
) {
  const step = settings.shiftStepM,
    reach = Math.round(settings.shiftM / step);
  const xs = ring.map((p) => p.x),
    ys = ring.map((p) => p.y);
  const x0 = Math.min(...xs) - settings.shiftM - step,
    y0 = Math.min(...ys) - settings.shiftM - step;
  const cols = Math.ceil((Math.max(...xs) + settings.shiftM + step - x0) / step),
    rows = Math.ceil((Math.max(...ys) + settings.shiftM + step - y0) / step);
  const counts = new Uint32Array(cols * rows);
  for (const p of points) {
    const c = Math.floor((p.x - x0) / step),
      r = Math.floor((p.y - y0) / step);
    if (c >= 0 && c < cols && r >= 0 && r < rows) counts[r * cols + c]!++;
  }
  const mask: number[] = [];
  for (let r = reach; r < rows - reach; r++)
    for (let c = reach; c < cols - reach; c++)
      if (pointInPolygon({ x: x0 + (c + 0.5) * step, y: y0 + (r + 0.5) * step }, ring))
        mask.push(r * cols + c);
  const found: { dx: number; dy: number; n: number }[] = [];
  for (let j = -reach; j <= reach; j++)
    for (let i = -reach; i <= reach; i++) {
      let n = 0;
      const offset = j * cols + i;
      for (const k of mask) n += counts[k + offset]!;
      found.push({ dx: i * step, dy: j * step, n });
    }
  return { ...plateau(found), found };
}

/** The middle of the shifts that put within 2% of the most points inside. */
export function plateau(found: { dx: number; dy: number; n: number }[]) {
  const most = Math.max(0, ...found.map((f) => f.n));
  const best = found.filter((f) => f.n >= most * 0.98 && most > 0);
  if (!best.length) return { dx: 0, dy: 0, inside: 0, tied: 0 };
  return {
    dx: best.reduce((s, f) => s + f.dx, 0) / best.length,
    dy: best.reduce((s, f) => s + f.dy, 0) / best.length,
    inside: most,
    /** How many shifts tie: many where the outline slides along a row of roofs. */
    tied: best.length,
  };
}

function distanceToRing(ring: Vec2[], p: Vec2) {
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

/** The ground a building stands on, as the renderer sets it (render3d/footing.ts): the uphill
 * ground along its outline while the drop is a storey or less, else a storey above the lowest or
 * the middle of the drop, whichever is higher. */
export function footingGround(rings: Vec2[][], terrain: Grid) {
  let low = Infinity,
    high = -Infinity;
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!,
        b = ring[i]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
      for (let k = 0; k <= steps; k++) {
        const h = gridAt(terrain, a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
        low = Math.min(low, h);
        high = Math.max(high, h);
      }
    }
  const drop = high - low;
  return low + (drop <= 3 ? drop : Math.max(3, drop / 2));
}

export interface RoofFit extends Candidate {
  /** Ridge (or flat top) and eave above the footing ground. */
  topM: number;
  eaveM: number;
  loss: number;
  /** The next best shape's score less this one's, where there was one. */
  gap?: number;
  /** TASK-584: the part of `loss` that is a prior on the drawn roof (shape and crease costs),
   * not the data's. */
  prior?: number;
  medianResidualM: number;
  stepped: boolean;
}

export interface BuildingFit {
  shift: Vec2;
  ground: number;
  coverage: number;
  /** Building points used, and held out. */
  points: number;
  /** Why there is no LiDAR value: too few building points, under canopy or missing. */
  unsupported?: 'canopy' | 'missing';
  fit?: RoofFit;
  /** TASK-583: the parts the footprint is split into, each with its own roof; absent when one
   * roof over the whole footprint scores best. */
  parts?: PartFit[];
  confidence?: { height: number; roof: number };
}

export interface PartFit {
  /** Outer ring, then holes, closed, in the city's frame. */
  rings: Vec2[][];
  fit: RoofFit;
  points: number;
}

/** A seeded hash in [0, 1) for withholding and sampling points by index. */
export const hash01 = (i: number) => {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Fits one building. `members` are the indices of the points near it; `held` withholds points
 * from the fit (the evaluation's 20%); `shift` is the registration to use. */
export function fitBuilding(
  feature: Area,
  cloud: Cloud,
  classes: Uint8Array,
  terrain: Grid,
  members: number[],
  shift: Vec2,
  options: { held?: (i: number) => boolean; shape?: RoofShape } = {},
  settings: typeof roofSettings = roofSettings,
): BuildingFit {
  const outer = feature.rings[0]!;
  const ground = footingGround(feature.rings, terrain);
  // The footprint's 1 m cells, and which hold a building or a vegetation point above the roofs'
  // height band.
  const xs = outer.map((p) => p.x),
    ys = outer.map((p) => p.y);
  const x0 = Math.floor(Math.min(...xs)),
    y0 = Math.floor(Math.min(...ys));
  const cols = Math.ceil(Math.max(...xs)) - x0,
    rows = Math.ceil(Math.max(...ys)) - y0;
  const building = new Uint8Array(cols * rows),
    canopy = new Uint8Array(cols * rows);
  const xsFit: number[] = [],
    ysFit: number[] = [],
    zsFit: number[] = [];
  for (const j of members) {
    const p = { x: cloud.x[j]! - shift.x, y: cloud.y[j]! - shift.y };
    const c = Math.floor(p.x - x0),
      r = Math.floor(p.y - y0);
    if (c < 0 || c >= cols || r < 0 || r >= rows) continue;
    const cls = classes[j]!;
    if (cls === Class.building) {
      building[r * cols + c] = 1;
      if (options.held?.(j) || !pointInPolygon(p, outer)) continue;
      if (feature.rings.slice(1).some((hole) => pointInPolygon(p, hole))) continue;
      if (distanceToRing(outer, p) < settings.insetM) continue;
      xsFit.push(p.x);
      ysFit.push(p.y);
      zsFit.push(cloud.z[j]! - ground);
    } else if (cls === Class.medium || cls === Class.high) canopy[r * cols + c] = 1;
  }
  let inside = 0,
    covered = 0,
    shaded = 0;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      if (pointInPolygon({ x: x0 + c + 0.5, y: y0 + r + 0.5 }, outer)) {
        inside++;
        covered += building[r * cols + c]!;
        if (!building[r * cols + c]) shaded += canopy[r * cols + c]!;
      }
  const coverage = inside ? covered / inside : 0;
  const result: BuildingFit = { shift, ground, coverage, points: xsFit.length };
  if (coverage < settings.minCoverage || xsFit.length < 8) {
    result.unsupported = shaded >= 0.5 * (inside - covered) ? 'canopy' : 'missing';
    return result;
  }
  // A seeded sample bounds the work on large roofs.
  let order = xsFit.map((_, i) => i);
  if (order.length > settings.maxPoints)
    order = order
      .map((i) => [hash01(i * 7919 + 17), i] as const)
      .sort((a, b) => a[0] - b[0])
      .slice(0, settings.maxPoints)
      .map(([, i]) => i);
  const floor = new Set(['roof', 'carport', 'canopy']).has(feature.sub ?? '')
    ? 0
    : settings.storeyM;
  const pts = {
    x: order.map((i) => xsFit[i]!),
    y: order.map((i) => ysFit[i]!),
    z: order.map((i) => zsFit[i]!),
  };
  const all = pts.x.map((_, i) => i);
  const fits = fitShapes(feature, pts, all, floor, settings, options.shape);
  if (!fits.length) {
    result.unsupported = 'missing';
    return result;
  }
  const best = fits[0]!;
  const next = fits.find((f) => f.shape !== best.shape);
  // The gap is the data's: the shape costs choose between near ties, they do not settle them.
  const prior = (f: RoofFit) => f.prior ?? 0;
  if (next) best.gap = Math.max(0, next.loss - prior(next) - (best.loss - prior(best)));
  // TASK-583: parts, where OSM names no roof shape.
  if (!options.shape && settings.maxParts > 1) {
    const parts = splitParts(feature, pts, best.loss, floor, settings);
    if (parts) result.parts = parts;
  }
  result.fit = best;
  // Confidence: coverage and the residual for the height; for the roof also, where much of it
  // is hidden, how far the next shape is behind.
  const seen = Math.min(1, coverage / 0.7);
  const fitTerm = Math.max(0, 1 - best.medianResidualM / 0.5);
  const height = seen * fitTerm;
  const gapTerm = coverage < 0.7 && best.gap !== undefined ? Math.min(1, best.gap / 0.01) : 1;
  result.confidence = { height, roof: height * gapTerm };
  return result;
}

interface Points {
  x: number[];
  y: number[];
  z: number[];
}

/** The shapes fitted to the points `idx` on this outline, best first. Each is scored on a fit with
 * free walls; its heights are then fitted again with the walls at `floor` or above. */
function fitShapes(
  feature: Area,
  pts: Points,
  idx: number[],
  floor: number,
  settings: typeof roofSettings,
  only?: RoofShape,
  allowed?: RoofShape[],
): RoofFit[] {
  const fits: RoofFit[] = [];
  for (const c of candidates(feature, only)) {
    if (allowed && !allowed.includes(c.shape)) continue;
    const s: number[] = [],
      z: number[] = [];
    for (const i of idx) {
      const h = surfaceAt(c.surface, pts.x[i]!, pts.y[i]!);
      if (Number.isNaN(h)) continue;
      s.push(h);
      z.push(pts.z[i]!);
    }
    if (s.length < 8) continue;
    const free = fitProfile(s, z, settings.huberM, 0);
    // Under the least pitch a roof is flat, as OSM tags low-pitched roofs.
    if (
      c.shape !== 'flat' &&
      free.rise * c.slopePerRise < Math.tan((settings.minPitchDeg * Math.PI) / 180)
    )
      continue;
    const { eave, rise } = free.eave >= floor ? free : fitProfile(s, z, settings.huberM, floor);
    const residuals = z.map((v, i) => Math.abs(v - eave - rise * s[i]!));
    fits.push({
      shape: c.shape,
      ...(c.orientation && { orientation: c.orientation }),
      ...(c.directionDeg !== undefined && { directionDeg: c.directionDeg }),
      topM: eave + rise,
      eaveM: eave,
      loss:
        free.loss +
        settings.planeCost * ((planes[c.shape] ?? 1) - 1) +
        (settings.shapeCost[c.shape] ?? 0) +
        settings.creaseCost * c.extraCreases,
      prior: (settings.shapeCost[c.shape] ?? 0) + settings.creaseCost * c.extraCreases,
      medianResidualM: residuals.sort((a, b) => a - b)[Math.floor((residuals.length - 1) / 2)]!,
      stepped: stepped(z, residuals),
    });
  }
  return fits.sort((a, b) => a.loss - b.loss);
}

/** TASK-583: the footprint split into parts by straight cuts along or across its box, greedily,
 * each cut where it lowers the summed loss (points times mean loss, over all points) by more than
 * `partCost`. Cuts are tried at the outline's corners and where the roof height steps. Returns
 * undefined when one roof scores best. */
function splitParts(
  feature: Area,
  pts: Points,
  wholeLoss: number,
  floor: number,
  settings: typeof roofSettings,
): PartFit[] | undefined {
  const outer = feature.rings[0]!;
  const box = rectangle(outer.slice(0, -1));
  const { u, v } = box;
  const pu = pts.x.map((x, i) => x * u.x + pts.y[i]! * u.y),
    pv = pts.x.map((x, i) => x * v.x + pts.y[i]! * v.y);
  const corners = outer.map((p) => ({ u: p.x * u.x + p.y * u.y, v: p.x * v.x + p.y * v.y }));
  const N = pts.x.length;
  interface Region {
    lo: [number, number];
    hi: [number, number];
    idx: number[];
    rings: Vec2[][];
    fit: RoofFit;
    cost: number;
  }
  const region = (lo: [number, number], hi: [number, number]): Region | undefined => {
    const rings = clipToBox(feature.rings, u, v, lo, hi);
    if (!rings) return undefined;
    const ring = rings[0]!;
    if (
      Math.abs(ringAreaOf(ring)) - rings.slice(1).reduce((a, h) => a + Math.abs(ringAreaOf(h)), 0) <
      settings.minPartM2
    )
      return undefined;
    const ru = ring.map((p) => p.x * u.x + p.y * u.y),
      rv = ring.map((p) => p.x * v.x + p.y * v.y);
    if (
      Math.max(...ru) - Math.min(...ru) < settings.minPartWidthM ||
      Math.max(...rv) - Math.min(...rv) < settings.minPartWidthM
    )
      return undefined;
    const idx: number[] = [];
    for (let i = 0; i < N; i++)
      if (pu[i]! >= lo[0] && pu[i]! < hi[0] && pv[i]! >= lo[1] && pv[i]! < hi[1]) idx.push(i);
    if (idx.length < settings.minPartPoints) return undefined;
    const fit = fitShapes(
      { ...feature, rings },
      pts,
      idx,
      floor,
      settings,
      undefined,
      settings.partShapes,
    )[0];
    if (!fit) return undefined;
    // The data's loss weighs by the part's points; a shape's cost is a prior on each roof drawn,
    // in full whatever the part's size.
    const prior = fit.prior ?? 0;
    return { lo, hi, idx, rings, fit, cost: ((fit.loss - prior) * idx.length) / N + prior };
  };
  /** The best cut of a region and what it saves. */
  const bestCut = (r: Region) => {
    let best: { saving: number; parts: [Region, Region] } | undefined;
    for (const axis of [0, 1] as const) {
      const proj = axis === 0 ? pu : pv;
      const lo = r.lo[axis],
        hi = r.hi[axis];
      const at = new Set<number>();
      for (const c of corners) at.add(Math.round((axis === 0 ? c.u : c.v) * 2) / 2);
      // Steps in the median height of 1 m strips.
      const strips = new Map<number, number[]>();
      for (const i of r.idx) {
        const k = Math.floor(proj[i]!);
        const list = strips.get(k);
        if (list) list.push(pts.z[i]!);
        else strips.set(k, [pts.z[i]!]);
      }
      const keys = [...strips.keys()]
        .filter((k) => strips.get(k)!.length >= 3)
        .sort((a, b) => a - b);
      const med = (k: number) => {
        const list = strips.get(k)!.toSorted((a, b) => a - b);
        return list[list.length >> 1]!;
      };
      if (settings.cutStepM > 0)
        for (
          let c = Math.ceil(lo / settings.cutStepM) * settings.cutStepM;
          c < hi;
          c += settings.cutStepM
        )
          at.add(Math.round(c * 2) / 2);
      for (let k = 1; k < keys.length; k++)
        if (
          keys[k] === keys[k - 1]! + 1 &&
          Math.abs(med(keys[k]!) - med(keys[k - 1]!)) >= settings.stepM
        )
          at.add(keys[k]!);
      for (const cut of at) {
        if (cut < lo + settings.minPartWidthM || cut > hi - settings.minPartWidthM) continue;
        const aHi: [number, number] = [...r.hi];
        aHi[axis] = cut;
        const bLo: [number, number] = [...r.lo];
        bLo[axis] = cut;
        const a = region(r.lo, aHi),
          b = region(bLo, r.hi);
        if (!a || !b) continue;
        const saving = r.cost - a.cost - b.cost - settings.partCost;
        if (saving > 0 && (!best || saving > best.saving)) best = { saving, parts: [a, b] };
      }
    }
    return best;
  };
  const pad = 1;
  const whole: Region = {
    lo: [box.minU - pad, box.minV - pad],
    hi: [box.maxU + pad, box.maxV + pad],
    idx: pts.x.map((_, i) => i),
    rings: feature.rings,
    fit: undefined as unknown as RoofFit,
    cost: wholeLoss,
  };
  let leaves: Region[] = [whole];
  const cuts = new Map<Region, ReturnType<typeof bestCut>>();
  while (leaves.length < settings.maxParts) {
    let pick: { leaf: Region; cut: NonNullable<ReturnType<typeof bestCut>> } | undefined;
    for (const leaf of leaves) {
      if (!cuts.has(leaf)) cuts.set(leaf, bestCut(leaf));
      const cut = cuts.get(leaf);
      if (cut && (!pick || cut.saving > pick.cut.saving)) pick = { leaf, cut };
    }
    if (!pick) break;
    leaves = [...leaves.filter((l) => l !== pick.leaf), ...pick.cut.parts];
  }
  if (leaves.length < 2) return undefined;
  return leaves.map((l) => ({ rings: l.rings, fit: l.fit, points: l.idx.length }));
}

const ringAreaOf = (ring: Vec2[]) => {
  let a = 0;
  for (let i = 1; i < ring.length; i++)
    a += ring[i - 1]!.x * ring[i]!.y - ring[i]!.x * ring[i - 1]!.y;
  return a / 2;
};

/** The rings clipped to the box [lo, hi] in the (u, v) frame: one outer ring with its holes,
 * closed, or undefined when the clip leaves nothing or several pieces. */
function clipToBox(
  rings: Vec2[][],
  u: Vec2,
  v: Vec2,
  lo: [number, number],
  hi: [number, number],
): Vec2[][] | undefined {
  const at = (a: number, b: number) => ({ x: a * u.x + b * v.x, y: a * u.y + b * v.y });
  const rect: PathD = [at(lo[0], lo[1]), at(hi[0], lo[1]), at(hi[0], hi[1]), at(lo[0], hi[1])];
  const subject: PathD[] = rings.map((r) => r.slice(0, -1).map(({ x, y }) => ({ x, y })));
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(ClipType.Intersection, subject, [rect], tree, FillRule.EvenOdd, 2);
  const outers = Array.from({ length: tree.count }, (_, i) => tree.child(i)).filter(
    (c) => Math.abs(areaD(c.poly!)) > 0.5,
  );
  if (outers.length !== 1) return undefined;
  const outerNode = outers[0]!;
  const close = (path: PathD) => [
    ...path.map(({ x, y }) => ({ x, y })),
    { x: path[0]!.x, y: path[0]!.y },
  ];
  return [
    close(outerNode.poly!),
    ...Array.from({ length: outerNode.count }, (_, i) => close(outerNode.child(i).poly!)),
  ];
}

/** A roof the fit leaves far from many points, which split into two levels at least 2 m apart,
 * each tight: a stepped building, flagged and not split. */
function stepped(z: number[], residuals: number[]) {
  const far = residuals.filter((r) => r > 1).length;
  if (far < 0.2 * z.length) return false;
  const sorted = z.toSorted((a, b) => a - b);
  const n = sorted.length;
  const prefix = [0];
  for (const v of sorted) prefix.push(prefix.at(-1)! + v);
  let best = { gap: 0, spread: Infinity };
  for (let k = Math.ceil(0.15 * n); k <= n - Math.ceil(0.15 * n); k++) {
    const lowMean = prefix[k]! / k,
      highMean = (prefix[n]! - prefix[k]!) / (n - k);
    const spread = Math.max(
      sorted[k - 1]! - sorted[Math.floor(k / 2)]!,
      sorted[n - 1]! - sorted[k]!,
    );
    if (highMean - lowMean > best.gap) best = { gap: highMean - lowMean, spread };
  }
  return best.gap >= 2 && best.spread < best.gap;
}
