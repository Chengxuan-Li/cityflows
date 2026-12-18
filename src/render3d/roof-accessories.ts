import type { RoofShape } from '../schema';
import { industrialKinds } from './facade-style';
import { finishes, finishNames, roofHash, solarShare, type RoofRegion } from './roof-finish';

// TASK-541: what stands on the model city's pitched roofs: chimneys (the most common), dormers on
// the larger roofs and along a mansard's lower slopes, roof windows, solar panels on slopes facing
// the sun, and vent pipes. Each is placed on one planar face of the roof as it is drawn (its
// triangles), wholly inside it and clear of its eaves, ridges, hips and valleys, so nothing floats
// or pokes through; what stands into the roof reaches a few centimetres below its surface, so no
// seam opens. Placement is seeded by the building, so it is the same in every frame and rebuild.

type V3 = readonly [number, number, number];

/** A planar face of a roof: its plane (n · p = d, n up), its horizontal frame (`down` the fall
 * line, `across` it), its triangles and boundary edges seen from above, and its extent in s
 * (across) and t (down). */
interface Face {
  n: V3;
  d: number;
  down: { x: number; z: number };
  across: { x: number; z: number };
  tris: number[][];
  edges: number[][];
  area: number;
  slope: number;
  minS: number;
  maxS: number;
  minT: number;
  maxT: number;
}

/** Roof faces steeper than this hold nothing; flatter ones are flat roofs. */
const steepest = 0.3,
  flattest = 0.985;

function faces(roof: ArrayLike<number>) {
  const found: Face[] = [];
  // Corners to the centimetre, as one number; an edge's ends, the lower first.
  const keyOf = (x: number, z: number) => Math.round(x * 100) * 1e7 + Math.round(z * 100);
  const edgeCounts = new Map<Face, Map<number, Map<number, { e: number[]; n: number }>>>();
  for (let i = 0; i + 8 < roof.length; i += 9) {
    const ax = roof[i]!,
      ay = roof[i + 1]!,
      az = roof[i + 2]!;
    const ux = roof[i + 3]! - ax,
      uy = roof[i + 4]! - ay,
      uz = roof[i + 5]! - az;
    const vx = roof[i + 6]! - ax,
      vy = roof[i + 7]! - ay,
      vz = roof[i + 8]! - az;
    let nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) continue;
    [nx, ny, nz] = ny < 0 ? [-nx / l, -ny / l, -nz / l] : [nx / l, ny / l, nz / l];
    if (ny < steepest || ny > flattest) continue;
    const d = nx * ax + ny * ay + nz * az;
    let face = found.find(
      (f) =>
        Math.abs(f.n[0] - nx) + Math.abs(f.n[1] - ny) + Math.abs(f.n[2] - nz) < 0.01 &&
        Math.abs(f.d - d) < 0.03,
    );
    if (!face) {
      const h = Math.hypot(nx, nz);
      const down = { x: nx / h, z: nz / h };
      face = {
        n: [nx, ny, nz],
        d,
        down,
        across: { x: -down.z, z: down.x },
        tris: [],
        edges: [],
        area: 0,
        slope: h / ny,
        minS: Infinity,
        maxS: -Infinity,
        minT: Infinity,
        maxT: -Infinity,
      };
      found.push(face);
      edgeCounts.set(face, new Map());
    }
    const xz = [ax, az, roof[i + 3]!, roof[i + 5]!, roof[i + 6]!, roof[i + 8]!];
    face.tris.push(xz);
    face.area +=
      Math.abs((xz[2]! - xz[0]!) * (xz[5]! - xz[1]!) - (xz[4]! - xz[0]!) * (xz[3]! - xz[1]!)) / 2;
    const counts = edgeCounts.get(face)!;
    for (let k = 0; k < 3; k++) {
      const p = [xz[k * 2]!, xz[k * 2 + 1]!],
        q = [xz[((k + 1) % 3) * 2]!, xz[((k + 1) % 3) * 2 + 1]!];
      const a = keyOf(p[0]!, p[1]!),
        b = keyOf(q[0]!, q[1]!);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      let from = counts.get(lo);
      if (!from) counts.set(lo, (from = new Map()));
      const known = from.get(hi);
      if (known) known.n++;
      else from.set(hi, { e: [p[0]!, p[1]!, q[0]!, q[1]!], n: 1 });
      const s = p[0]! * face.across.x + p[1]! * face.across.z,
        t = p[0]! * face.down.x + p[1]! * face.down.z;
      face.minS = Math.min(face.minS, s);
      face.maxS = Math.max(face.maxS, s);
      face.minT = Math.min(face.minT, t);
      face.maxT = Math.max(face.maxT, t);
    }
  }
  for (const [face, counts] of edgeCounts)
    for (const from of counts.values())
      for (const { e, n } of from.values()) if (n === 1) face.edges.push(e);
  return found;
}

const heightOn = (f: Face, x: number, z: number) => (f.d - f.n[0] * x - f.n[2] * z) / f.n[1];
const toXZ = (f: Face, s: number, t: number) => ({
  x: f.across.x * s + f.down.x * t,
  z: f.across.z * s + f.down.z * t,
});

function insideFace(f: Face, x: number, z: number) {
  for (const [ax, az, bx, bz, cx, cz] of f.tris) {
    const d1 = (bx! - ax!) * (z - az!) - (bz! - az!) * (x - ax!);
    const d2 = (cx! - bx!) * (z - bz!) - (cz! - bz!) * (x - bx!);
    const d3 = (ax! - cx!) * (z - cz!) - (az! - cz!) * (x - cx!);
    if ((d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0)) return true;
  }
  return false;
}

/** Whether segments ab and cd cross (touching counts). */
function crosses(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
) {
  const o = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px));
  return (
    o(ax, az, bx, bz, cx, cz) !== o(ax, az, bx, bz, dx, dz) &&
    o(cx, cz, dx, dz, ax, az) !== o(cx, cz, dx, dz, bx, bz)
  );
}

/** Whether the rectangle s0..s1 by t0..t1, grown by `margin`, lies wholly inside the face. */
function fits(f: Face, s0: number, s1: number, t0: number, t1: number, margin: number) {
  const { across: a, down: d } = f;
  const ss = [s0 - margin, s1 + margin, s1 + margin, s0 - margin],
    ts = [t0 - margin, t0 - margin, t1 + margin, t1 + margin];
  const xs = ss.map((s, i) => a.x * s + d.x * ts[i]!),
    zs = ss.map((s, i) => a.z * s + d.z * ts[i]!);
  for (let i = 0; i < 4; i++) if (!insideFace(f, xs[i]!, zs[i]!)) return false;
  for (let i = 0; i < 4; i++) {
    const k = (i + 1) % 4;
    for (const e of f.edges)
      if (crosses(xs[i]!, zs[i]!, xs[k]!, zs[k]!, e[0]!, e[1]!, e[2]!, e[3]!)) return false;
  }
  return true;
}

/** Geometry under construction: the building material's attributes, a vertex at a time. */
export class Parts {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly windowInfo: number[] = [];
  readonly facade: number[] = [];
  readonly windowSeed: number[] = [];
  /** Triangles facing up, for the snow (roof-snow.ts). */
  readonly tops: number[] = [];
  /** The building's seed, for the walls' finish (`windowSeed`). */
  seed = 0;

  /** A convex planar polygon, wound to face `out`; `info` gives each corner's windowInfo. */
  poly(points: V3[], out: V3, facade: readonly number[], info?: (i: number) => V3) {
    const [a, b, c] = points as [V3, V3, V3];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [
      u[1]! * v[2]! - u[2]! * v[1]!,
      u[2]! * v[0]! - u[0]! * v[2]!,
      u[0]! * v[1]! - u[1]! * v[0]!,
    ];
    const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    const flip = n[0]! * out[0] + n[1]! * out[1] + n[2]! * out[2] < 0;
    n = n.map((x) => (flip ? -x : x) / l);
    const order = points.map((_, i) => i);
    if (flip) order.reverse();
    for (let k = 1; k + 1 < order.length; k++)
      for (const i of [order[0]!, order[k]!, order[k + 1]!]) {
        this.position.push(...points[i]!);
        this.normal.push(...n);
        this.windowInfo.push(...(info?.(i) ?? [0, 0, 0]));
        this.facade.push(...facade);
        this.windowSeed.push(this.seed);
        if (n[1]! > 0.3) this.tops.push(...points[i]!);
      }
  }

  /** An upright box over the horizontal rectangle `corners` (four, in order), from `y0` to `y1`,
   * without a bottom; its walls brick or render as the building's (`walls`). */
  box(
    corners: { x: number; z: number }[],
    y0: number,
    y1: number,
    facade: readonly number[],
    walls = false,
  ) {
    const cx = corners.reduce((s, p) => s + p.x, 0) / 4,
      cz = corners.reduce((s, p) => s + p.z, 0) / 4;
    let along = 0;
    for (let i = 0; i < 4; i++) {
      const p = corners[i]!,
        q = corners[(i + 1) % 4]!;
      const l = Math.hypot(q.x - p.x, q.z - p.z);
      const mx = (p.x + q.x) / 2 - cx,
        mz = (p.z + q.z) / 2 - cz;
      // Brick courses without windows: a storey far taller than the wall (context.ts windowInfo).
      const u0 = along;
      this.poly(
        [
          [p.x, y0, p.z],
          [q.x, y0, q.z],
          [q.x, y1, q.z],
          [p.x, y1, p.z],
        ],
        [mx, 0, mz],
        facade,
        walls
          ? (k) => [k === 0 || k === 3 ? u0 : u0 + l, 10 + (k < 2 ? 0 : y1 - y0), 100]
          : undefined,
      );
      along += l;
    }
    this.poly(
      corners.map((p) => [p.x, y1, p.z] as V3),
      [0, 1, 0],
      facade,
    );
  }
}

/** A rectangle in the face's frame lifted off its plane: from `below` under it to `lift` over it,
 * along the plane's normal; its top carries its own frame (`info`, windowInfo.z = -1). */
function slab(
  out: Parts,
  f: Face,
  s0: number,
  s1: number,
  t0: number,
  t1: number,
  below: number,
  lift: number,
  facade: readonly number[],
  info: (s: number, t: number) => [number, number],
) {
  const at = (s: number, t: number, off: number): V3 => {
    const p = toXZ(f, s, t);
    const y = heightOn(f, p.x, p.z);
    return [p.x + f.n[0] * off, y + f.n[1] * off, p.z + f.n[2] * off];
  };
  const ring: [number, number][] = [
    [s0, t0],
    [s1, t0],
    [s1, t1],
    [s0, t1],
  ];
  out.poly(
    ring.map(([s, t]) => at(s, t, lift)),
    f.n,
    facade,
    (i) => [...info(ring[i]![0], ring[i]![1]), -1],
  );
  for (let i = 0; i < 4; i++) {
    const [sa, ta] = ring[i]!,
      [sb, tb] = ring[(i + 1) % 4]!;
    const mid = toXZ(f, (sa + sb) / 2 - (s0 + s1) / 2, (ta + tb) / 2 - (t0 + t1) / 2);
    out.poly(
      [at(sa, ta, below), at(sb, tb, below), at(sb, tb, lift), at(sa, ta, lift)],
      [mid.x, 0, mid.z],
      facade,
      () => [0, 0, -1],
    );
  }
}

/** Kinds that are not homes: no chimneys, dormers, roof windows or vents on them. */
const notHomes = new Set([
  'roof',
  'garage',
  'garages',
  'shed',
  'industrial',
  'warehouse',
  'retail',
  'commercial',
  'office',
  'supermarket',
  'church',
  'cathedral',
  'chapel',
  'hospital',
  'school',
  'university',
  'college',
  'parking',
  'train_station',
  'transportation',
  'hangar',
  'stadium',
  'sports_hall',
  'public',
  'civic',
  'government',
  'barn',
  'farm_auxiliary',
  'greenhouse',
  'service',
  'kiosk',
]);

const share = {
  chimney: { tile: 0.65, slate: 0.85, shingle: 0.45, neutral: 0.55 },
  dormer: { tile: 0.3, slate: 0.2, shingle: 0.3, neutral: 0.22 },
  window: { tile: 0.35, slate: 0.18, shingle: 0.12, neutral: 0.22 },
} satisfies Record<string, Record<RoofRegion, number>>;

export interface AccessoryRoof {
  /** The roof as drawn: triangles, nine numbers each, in the scene's frame. */
  triangles: ArrayLike<number>;
  shape: RoofShape;
  sub?: string | undefined;
  /** The building's seed (its walls'), and the roof's `facade` values (its finish). */
  seed: number;
  finish: readonly number[];
  /** 1 where the sun stands to the south (the northern hemisphere), -1 to the north. */
  sun: 1 | -1;
  /** How many of each to place, times: 0 places none. */
  density: number;
  /** TASK-570: a design theme's shares in place of the region's (themes/index.ts `ThemeRoof`). */
  theme?: { chimney?: number; dormer?: number; window?: number; dormerBayM?: number } | undefined;
}

/** Chimneys, dormers, roof windows, solar panels and vents on one roof, into `out`. TASK-543:
 * returns each one's footprint on the plan (its corners, x and z); no two come within
 * `accessoryClearanceM` of each other. */
export function roofAccessories(roof: AccessoryRoof, region: RoofRegion, out: Parts) {
  const placed: { x: number; z: number }[][] = [];
  if (roof.density <= 0) return placed;
  const all = faces(roof.triangles);
  if (!all.length) return placed;
  let k = roof.seed * 0.37 + roof.triangles.length * 0.011;
  const rand = () => roofHash(roof.seed, k++);
  const home = !notHomes.has(roof.sub ?? '');
  const taken: { x: number; z: number; r: number }[] = [];
  const free = (x: number, z: number, r: number) =>
    taken.every((o) => Math.hypot(o.x - x, o.z - z) > o.r + r + accessoryClearanceM);
  // `pad`: the reach kept clear round it besides (a chimney's flashing, a vent's).
  const take = (f: Face, s0: number, s1: number, t0: number, t1: number, pad = 0) => {
    const c = toXZ(f, (s0 + s1) / 2, (t0 + t1) / 2);
    taken.push({ x: c.x, z: c.z, r: Math.hypot(s1 - s0 + 2 * pad, t1 - t0 + 2 * pad) / 2 });
    placed.push([toXZ(f, s0, t0), toXZ(f, s1, t0), toXZ(f, s1, t1), toXZ(f, s0, t1)]);
  };
  const clear = (f: Face, s0: number, s1: number, t0: number, t1: number, margin: number) => {
    const c = toXZ(f, (s0 + s1) / 2, (t0 + t1) / 2);
    return free(c.x, c.z, Math.hypot(s1 - s0, t1 - t0) / 2) && fits(f, s0, s1, t0, t1, margin);
  };
  let top = -Infinity;
  for (let i = 1; i < roof.triangles.length; i += 3) top = Math.max(top, roof.triangles[i]!);
  const byArea = [...all].sort((a, b) => b.area - a.area);
  const chance = (p: number) => rand() < Math.min(1, p * roof.density);
  const walls = [0, 0, 0, 0];

  // Chimneys, in the upper third of a face, rising past the ridge.
  const t = roof.theme;
  if (home && roof.shape !== 'skillion' && chance(t?.chimney ?? share.chimney[region])) {
    const count =
      byArea[0]!.maxS - byArea[0]!.minS > 12 && rand() < (region === 'slate' ? 0.6 : 0.3) ? 2 : 1;
    for (let c = 0, tries = 0; c < count && tries < 12; tries++) {
      const f = byArea[Math.floor(rand() * Math.min(2, byArea.length))]!;
      const w = (region === 'slate' ? 0.9 : 0.55) + rand() * 0.3,
        d = 0.5 + rand() * 0.25;
      const s = f.minS + w / 2 + 0.4 + rand() * Math.max(0, f.maxS - f.minS - w - 0.8);
      const t = f.minT + d / 2 + 0.35 + rand() * 0.35 * (f.maxT - f.minT);
      const [s0, s1, t0, t1] = [s - w / 2, s + w / 2, t - d / 2, t + d / 2];
      if (!clear(f, s0, s1, t0, t1, 0.15)) continue;
      const corners = [toXZ(f, s0, t0), toXZ(f, s1, t0), toXZ(f, s1, t1), toXZ(f, s0, t1)];
      const heights = corners.map((p) => heightOn(f, p.x, p.z));
      const low = Math.min(...heights) - 0.2,
        high = Math.max(...heights);
      const y1 = Math.min(high + 3, Math.max(high + 0.8, top + 0.35)) + rand() * 0.3;
      out.box(corners, low, y1, walls, true);
      // A concrete cap, a little proud of the stack.
      const cap = [
        toXZ(f, s0 - 0.05, t0 - 0.05),
        toXZ(f, s1 + 0.05, t0 - 0.05),
        toXZ(f, s1 + 0.05, t1 + 0.05),
        toXZ(f, s0 - 0.05, t1 + 0.05),
      ];
      out.box(cap, y1, y1 + 0.1, [0, finishes.plain, 0x8a8681, 0]);
      take(f, s0, s1, t0, t1, 0.3);
      c++;
    }
  }

  // Dormers: a row along the lower part of the broadest faces (along each lower slope of a
  // mansard), gabled, with a window in front.
  const mansard = roof.shape === 'mansard' || roof.shape === 'gambrel';
  if (home && chance(t?.dormer ?? (mansard ? 0.85 : share.dormer[region]))) {
    const candidates = byArea.filter(
      (f) => f.area >= (mansard ? 10 : 25) && f.slope >= 0.55 && f.maxS - f.minS >= 4,
    );
    const rows = candidates.slice(0, mansard ? 4 : 1 + (rand() < 0.4 ? 1 : 0));
    const w = 1.3 + rand() * 0.5,
      hw = 1.25 + rand() * 0.2,
      rise = (w / 2) * 0.84;
    for (const f of rows) {
      const width = f.maxS - f.minS;
      // TASK-570: a theme's dormers stand one to each window bay of `dormerBayM`.
      const n = t?.dormerBayM
        ? Math.max(1, Math.floor(width / t.dormerBayM))
        : Math.min(4, Math.max(1, Math.floor((width - 1.5) / 3.2)));
      const gap = width / n;
      // The front a metre or so up from the eave; on a mansard's steep slope, low on it.
      const tf = f.maxT - (mansard ? 0.4 : 0.9 + rand() * 0.6);
      const back = (hw + rise + 0.05) / f.slope;
      for (let i = 0; i < n; i++) {
        const s = f.minS + gap * (i + 0.5);
        const [s0, s1, t0, t1] = [s - w / 2, s + w / 2, tf - back, tf + 0.12];
        if (!clear(f, s0, s1, t0, t1, 0.25)) continue;
        dormer(out, f, s, tf, w, hw, rise, roof.finish, walls);
        take(f, s0, s1, t0, t1);
      }
    }
  }

  // Solar panels: an array of 1 by 1.75 m panels low on a face toward the sun. TASK-544: how
  // likely by region, roof and how squarely the face turns to the sun (roof-finish.ts
  // `solarShare`); bigger arrays on sheds and barns.
  const sunny = byArea.find(
    (f) => f.down.z * roof.sun > 0.45 && f.area >= 12 && f.slope >= 0.2 && f.slope <= 1.4,
  );
  const big =
    industrialKinds.has(roof.sub ?? '') || ['barn', 'farm_auxiliary'].includes(roof.sub ?? '');
  const solar = solarShare(region, {
    pitched: true,
    sub: roof.sub,
    finish: finishNames[roof.finish[1] ?? 0],
    areaM2: sunny?.area ?? 0,
    facing: sunny ? sunny.down.z * roof.sun : 0,
  });
  if (rand() < Math.min(1, solar * roof.density)) {
    const f = sunny;
    if (f)
      for (let fitted = false, rows = big ? 5 : 3; rows >= 1 && !fitted; rows--)
        for (let cols = big ? 16 : 8; cols >= 2 && !fitted; cols--) {
          const sw = cols * 1.05,
            tw = rows * 1.75;
          const s = (f.minS + f.maxS) / 2,
            t = f.maxT - 0.7 - tw / 2 - (f.maxT - f.minT - tw) * 0.2;
          const [s0, s1, t0, t1] = [s - sw / 2, s + sw / 2, t - tw / 2, t + tw / 2];
          if (!clear(f, s0, s1, t0, t1, 0.4)) continue;
          slab(out, f, s0, s1, t0, t1, -0.05, 0.14, [0, finishes.solar, 0x222c3a, 0], (ps, pt) => [
            (ps - s0) / 1.05,
            (pt - t0) / 1.75,
          ]);
          take(f, s0, s1, t0, t1);
          fitted = true;
        }
  }

  // Roof windows, flush with the slope, on homes' larger faces.
  if (home && chance(t?.window ?? share.window[region]))
    for (const f of byArea.slice(0, 2)) {
      if (f.area < 12 || f.slope < 0.35 || f.slope > 1.7) continue;
      const n = 1 + Math.floor(rand() * 2);
      for (let i = 0, tries = 0; i < n && tries < 6; tries++) {
        const s = f.minS + 1 + rand() * Math.max(0, f.maxS - f.minS - 2);
        const t = f.minT + (0.3 + rand() * 0.4) * (f.maxT - f.minT);
        const [s0, s1, t0, t1] = [s - 0.39, s + 0.39, t - 0.59, t + 0.59];
        if (!clear(f, s0, s1, t0, t1, 0.25)) continue;
        slab(out, f, s0, s1, t0, t1, -0.05, 0.08, [0, finishes.glass, 0x2c3640, 0], (ps, pt) => [
          (ps - s0) / 0.78,
          (pt - t0) / 1.18,
        ]);
        take(f, s0, s1, t0, t1);
        i++;
      }
    }

  // A vent pipe or two.
  if (home && chance(0.4))
    for (let i = 0, n = 1 + Math.floor(rand() * 2), tries = 0; i < n && tries < 6; tries++) {
      const f = byArea[Math.floor(rand() * byArea.length)]!;
      const s = f.minS + 0.6 + rand() * Math.max(0, f.maxS - f.minS - 1.2);
      const t = f.minT + (0.2 + rand() * 0.5) * (f.maxT - f.minT);
      const [s0, s1, t0, t1] = [s - 0.08, s + 0.08, t - 0.08, t + 0.08];
      if (!clear(f, s0, s1, t0, t1, 0.2)) continue;
      const corners = [toXZ(f, s0, t0), toXZ(f, s1, t0), toXZ(f, s1, t1), toXZ(f, s0, t1)];
      const heights = corners.map((p) => heightOn(f, p.x, p.z));
      out.box(corners, Math.min(...heights) - 0.1, Math.max(...heights) + 0.45, [
        0,
        finishes.plain,
        0x4b4d50,
        0,
      ]);
      take(f, s0, s1, t0, t1, 0.3);
      i++;
    }
  return placed;
}

/** TASK-543: the clearance between accessories on a pitched roof, in metres. */
export const accessoryClearanceM = 0.2;

/** A gabled dormer whose front stands at `tf` down the face, `w` wide, its eaves `hw` over the
 * roof there and its ridge `rise` over them. Its cheeks and roof run back into the slope, their
 * lower edges 5 cm under it; its roof overhangs the front a little. */
function dormer(
  out: Parts,
  f: Face,
  s: number,
  tf: number,
  w: number,
  hw: number,
  rise: number,
  finish: readonly number[],
  walls: readonly number[],
) {
  const base = heightOn(f, toXZ(f, s, tf).x, toXZ(f, s, tf).z);
  const p = (ps: number, pt: number, y: number): V3 => {
    const q = toXZ(f, ps, pt);
    return [q.x, y, q.z];
  };
  const left = s - w / 2,
    right = s + w / 2;
  const eave = base + hw,
    ridge = eave + rise;
  // Where the eaves and the ridge meet the slope (5 cm under it).
  const tEave = tf - (hw + 0.05) / f.slope,
    tRidge = tf - (hw + rise + 0.05) / f.slope;
  const front = tf + 0.12;
  const outward: V3 = [f.down.x, 0, f.down.z];
  // The front: the wall with its window (a storey of 3 m whose window row falls in the wall's
  // middle; context.ts windowInfo), and the gable over it.
  const row = (y: number) => 3 * (0.31 + ((y - base) / hw - 0.2) * (0.45 / 0.65));
  const wall: V3[] = [
    p(left, tf, base - 0.05),
    p(right, tf, base - 0.05),
    p(right, tf, eave),
    p(left, tf, eave),
  ];
  out.poly(wall, outward, walls, (i) => [i === 0 || i === 3 ? 0 : 2.8, row(wall[i]![1]), 3]);
  out.poly([p(left, tf, eave), p(right, tf, eave), p(s, tf, ridge)], outward, walls, (i) => [
    i === 0 ? 0 : i === 1 ? 2.8 : 1.4,
    row(eave),
    3,
  ]);
  // The cheeks.
  for (const side of [left, right]) {
    const away = side === left ? -1 : 1;
    const out3: V3 = [f.across.x * away, 0, f.across.z * away];
    out.poly(
      [p(side, tf, base - 0.05), p(side, tf, eave), p(side, tEave, eave)],
      out3,
      walls,
      (i) => [i === 2 ? tf - tEave : 0, 10 + (i === 0 ? 0 : hw), 100],
    );
    // The roof's half on this side, from the front's overhang back into the slope.
    out.poly(
      [p(side, front, eave), p(s, front, ridge), p(s, tRidge, ridge), p(side, tEave, eave)],
      [out3[0], 1, out3[2]],
      finish,
    );
  }
}
