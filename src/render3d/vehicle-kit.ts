import { BufferGeometry, Float32BufferAttribute } from 'three';

/** TASK-533: the road vehicle kit. Bodies are written in metres, with the rear at x = 0, the front
 * at x = length, y up from the road and z across (+z the right-hand side), and scaled into the
 * unit box the instances share (front bumper at x = 0, rear at x = -1) when finished.
 *
 * Every vertex carries a paint (what it is drawn as) and a kerb side (0 on both sides; ±1 only
 * when the city's kerb is on that side: a bus's doors, a van's sliding door). */
export const paint = {
  body: 0,
  glass: 1,
  tyre: 2,
  rim: 3,
  trim: 4,
  head: 5,
  tail: 6,
  amber: 7,
  plate: 8,
  metal: 9,
  sign: 10,
  signText: 11,
  roofKit: 12,
  shade: 13,
} as const;

export type V3 = [number, number, number];
/** A point of a half cross-section, from the bottom centre round the right side to the top
 * centre: height, offset across, and the band of the segment to the next point. */
export type SectionPoint = readonly [y: number, z: number, band: number];
export type Section = (x: number) => readonly SectionPoint[];
/** The paint of a band over the station interval [x0, x1]. */
export type BandPaint = (band: number, x0: number, x1: number) => number;

const cosSmooth = Math.cos((38 * Math.PI) / 180);

export class Kit {
  private readonly positions: number[] = [];
  private readonly paints: number[] = [];
  private readonly groups: number[] = [];
  private nextGroup = 1;
  /** Triangles after this index stand out of the body's quoted size (mirrors). */
  bodyTriangles = -1;

  group() {
    return this.nextGroup++;
  }

  /** One triangle, wound so its normal leans towards `outward` when one is given. */
  tri(a: V3, b: V3, c: V3, p: number, group = 0, kerb = 0, outward?: V3) {
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2];
    const vx = c[0] - a[0],
      vy = c[1] - a[1],
      vz = c[2] - a[2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz < 1e-12) return;
    if (outward && nx * outward[0] + ny * outward[1] + nz * outward[2] < 0) [b, c] = [c, b];
    this.positions.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) this.paints.push(p, kerb);
    this.groups.push(group);
  }

  quad(a: V3, b: V3, c: V3, d: V3, p: number, group = 0, kerb = 0, outward?: V3) {
    this.tri(a, b, c, p, group, kerb, outward);
    this.tri(a, c, d, p, group, kerb, outward);
  }

  /** A convex polygon as a fan. */
  poly(points: readonly V3[], p: number, outward: V3, kerb = 0, group = 0) {
    for (let i = 1; i + 1 < points.length; i++)
      this.tri(points[0]!, points[i]!, points[i + 1]!, p, group, kerb, outward);
  }

  /** Lofts the mirrored section through the stations, with flat end caps when asked. Each
   * segment's paint comes from its band over the interval. */
  loft(
    stations: readonly number[],
    section: Section,
    bands: BandPaint,
    caps: { rear?: number; front?: number } = {},
  ) {
    const group = this.group();
    // Up the right side to the top centre, then down the left side; each point carries the band
    // of the segment that leaves it.
    const rings = stations.map((x) => {
      const half = section(x);
      const n = half.length - 1;
      const ring: { p: V3; band: number }[] = half.map(([y, z, band], i) => ({
        p: [x, y, z],
        band: i === n ? half[n - 1]![2] : band,
      }));
      for (let i = n - 1; i >= 1; i--)
        ring.push({ p: [x, half[i]![0], -half[i]![1]], band: half[i - 1]![2] });
      return ring;
    });
    for (let s = 0; s + 1 < rings.length; s++) {
      const a = rings[s]!,
        b = rings[s + 1]!;
      const x0 = stations[s]!,
        x1 = stations[s + 1]!;
      for (let j = 0; j < a.length; j++) {
        const k = (j + 1) % a.length;
        const p = bands(a[j]!.band, x0, x1);
        if (p < 0) continue;
        // Outward in the section plane: the segment's direction turned a quarter outwards.
        const dy = a[k]!.p[1] - a[j]!.p[1] + b[k]!.p[1] - b[j]!.p[1],
          dz = a[k]!.p[2] - a[j]!.p[2] + b[k]!.p[2] - b[j]!.p[2];
        this.quad(a[j]!.p, a[k]!.p, b[k]!.p, b[j]!.p, p, group, 0, [0, -dz, dy]);
      }
    }
    const cap = (ring: { p: V3 }[], p: number, outward: V3) => {
      let y = 0;
      for (const { p } of ring) y += p[1];
      const centre: V3 = [ring[0]!.p[0], y / ring.length, 0];
      for (let j = 0; j < ring.length; j++)
        this.tri(centre, ring[j]!.p, ring[(j + 1) % ring.length]!.p, p, 0, 0, outward);
    };
    if (caps.rear !== undefined) cap(rings[0]!, caps.rear, [-1, 0, 0]);
    if (caps.front !== undefined) cap(rings.at(-1)!, caps.front, [1, 0, 0]);
  }

  /** A box with its faces outward; `faces` leaves out the ones never seen. */
  box(
    [x0, x1]: readonly [number, number],
    [y0, y1]: readonly [number, number],
    [z0, z1]: readonly [number, number],
    p: number,
    faces = 'xXyYzZ',
  ) {
    const c = (x: number, y: number, z: number): V3 => [x, y, z];
    if (faces.includes('x'))
      this.quad(c(x0, y0, z0), c(x0, y0, z1), c(x0, y1, z1), c(x0, y1, z0), p, 0, 0, [-1, 0, 0]);
    if (faces.includes('X'))
      this.quad(c(x1, y0, z0), c(x1, y0, z1), c(x1, y1, z1), c(x1, y1, z0), p, 0, 0, [1, 0, 0]);
    if (faces.includes('y'))
      this.quad(c(x0, y0, z0), c(x1, y0, z0), c(x1, y0, z1), c(x0, y0, z1), p, 0, 0, [0, -1, 0]);
    if (faces.includes('Y'))
      this.quad(c(x0, y1, z0), c(x1, y1, z0), c(x1, y1, z1), c(x0, y1, z1), p, 0, 0, [0, 1, 0]);
    if (faces.includes('z'))
      this.quad(c(x0, y0, z0), c(x1, y0, z0), c(x1, y1, z0), c(x0, y1, z0), p, 0, 0, [0, 0, -1]);
    if (faces.includes('Z'))
      this.quad(c(x0, y0, z1), c(x1, y0, z1), c(x1, y1, z1), c(x0, y1, z1), p, 0, 0, [0, 0, 1]);
  }

  /** A flat rectangle on an end face at x, in (z, y); `outward` is ±1 along x. */
  endDecal(
    x: number,
    outward: 1 | -1,
    [z0, z1]: readonly [number, number],
    [y0, y1]: readonly [number, number],
    p: number,
    mirrored = false,
  ) {
    const one = (a: number, b: number) =>
      this.quad([x, y0, a], [x, y0, b], [x, y1, b], [x, y1, a], p, 0, 0, [outward, 0, 0]);
    one(z0, z1);
    if (mirrored) one(-z1, -z0);
  }

  /** A decal on the body's side over [x0, x1] and [y0, y1], following the section's outer
   * profile and standing `proud` metres off it; both sides unless `side` names one. */
  sideDecal(
    section: Section,
    [x0, x1]: readonly [number, number],
    [y0, y1]: readonly [number, number],
    p: number,
    { side, kerb = false, proud = 0.006 }: { side?: 1 | -1; kerb?: boolean; proud?: number } = {},
  ) {
    const column = (x: number) => {
      const profile = outerProfile(section(x));
      const ys = [y0, ...profile.map(([y]) => y).filter((y) => y > y0 + 0.01 && y < y1 - 0.01), y1];
      return ys.map((y) => [y, zOnProfile(profile, y) + proud] as const);
    };
    const a = column(x0),
      b = column(x1);
    const rows = Math.min(a.length, b.length);
    for (const s of side ? [side] : ([1, -1] as const)) {
      const k = kerb ? s : 0;
      for (let i = 0; i + 1 < rows; i++)
        this.quad(
          [x0, a[i]![0], s * a[i]![1]],
          [x1, b[i]![0], s * b[i]![1]],
          [x1, b[i + 1]![0], s * b[i + 1]![1]],
          [x0, a[i + 1]![0], s * a[i + 1]![1]],
          p,
          0,
          k,
          [0, 0, s],
        );
    }
  }

  /** A wheel at axle x with its outer face at z = ±face: tread, sidewall, rim and cap. Rims are
   * painted as `spokes` alloy spokes when given, else as a steel disc with a dark ring. */
  wheel(
    x: number,
    face: number,
    { radius, width, sides, rim = 0.62, spokes = 0, dish = 0.035 }: WheelSpec,
  ) {
    for (const s of [1, -1] as const) {
      const group = this.group();
      const at = (i: number, r: number, z: number): V3 => {
        const angle = (2 * Math.PI * i) / sides;
        return [x + r * Math.sin(angle), radius + r * Math.cos(angle), s * z];
      };
      const zo = face,
        zi = face - width;
      const rimR = radius * rim;
      for (let i = 0; i < sides; i++) {
        const j = i + 1;
        const radial = (i + 0.5) / sides;
        const out: V3 = [Math.sin(2 * Math.PI * radial), Math.cos(2 * Math.PI * radial), 0];
        this.quad(
          at(i, radius, zi),
          at(j, radius, zi),
          at(j, radius, zo - 0.03),
          at(i, radius, zo - 0.03),
          paint.tyre,
          group,
          0,
          out,
        );
        this.quad(
          at(i, radius, zo - 0.03),
          at(j, radius, zo - 0.03),
          at(j, rimR, zo),
          at(i, rimR, zo),
          paint.tyre,
          0,
          0,
          [0, 0, s],
        );
        if (sides <= 8) {
          // Far enough that a dish does not show: one flat disc.
          this.tri(
            [x, radius, s * (zo - dish * 0.5)],
            at(i, rimR, zo),
            at(j, rimR, zo),
            paint.rim,
            0,
            0,
            [0, 0, s],
          );
          continue;
        }
        const window = spokes > 0 && i % (sides / spokes) === sides / spokes - 1;
        this.quad(
          at(i, rimR, zo),
          at(j, rimR, zo),
          at(j, rimR * 0.36, zo - dish),
          at(i, rimR * 0.36, zo - dish),
          window ? paint.trim : paint.rim,
          0,
          0,
          [0, 0, s],
        );
        this.tri(
          [x, radius, s * (zo - dish * 0.6)],
          at(i, rimR * 0.36, zo - dish),
          at(j, rimR * 0.36, zo - dish),
          spokes ? paint.rim : paint.metal,
          0,
          0,
          [0, 0, s],
        );
      }
    }
  }

  finish(name: string, lengthM: number, heightM: number, widthM: number) {
    const count = this.positions.length / 3;
    const unit = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      unit[3 * i] = this.positions[3 * i]! / lengthM - 1;
      unit[3 * i + 1] = this.positions[3 * i + 1]! / heightM;
      unit[3 * i + 2] = this.positions[3 * i + 2]! / widthM;
    }
    const geometry = new BufferGeometry();
    geometry.name = name;
    geometry.setAttribute('position', new Float32BufferAttribute(unit, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normals(unit), 3));
    geometry.setAttribute('paint', new Float32BufferAttribute(this.paints, 2));
    geometry.userData.bodyTriangles = this.bodyTriangles < 0 ? count / 3 : this.bodyTriangles;
    return geometry;
  }

  /** Marks the end of the parts inside the quoted size; what follows (mirrors) stands out. */
  endBody() {
    this.bodyTriangles = this.positions.length / 9;
  }

  /** Face normals in the unit box, averaged over corners of the same smoothing group and paint
   * whose faces meet at under 38 degrees; group 0 stays flat. */
  private normals(unit: Float32Array) {
    const triangles = unit.length / 9;
    const face = new Float32Array(triangles * 3);
    for (let t = 0; t < triangles; t++) {
      const o = 9 * t;
      const ux = unit[o + 3]! - unit[o]!,
        uy = unit[o + 4]! - unit[o + 1]!,
        uz = unit[o + 5]! - unit[o + 2]!;
      const vx = unit[o + 6]! - unit[o]!,
        vy = unit[o + 7]! - unit[o + 1]!,
        vz = unit[o + 8]! - unit[o + 2]!;
      const nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz) || 1;
      face[3 * t] = nx / length;
      face[3 * t + 1] = ny / length;
      face[3 * t + 2] = nz / length;
    }
    const corners = new Map<string, number[]>();
    const key = (t: number, c: number) => {
      const o = 9 * t + 3 * c;
      return `${this.groups[t]}:${this.paints[6 * t]}:${Math.round(unit[o]! * 1e5)}:${Math.round(unit[o + 1]! * 1e5)}:${Math.round(unit[o + 2]! * 1e5)}`;
    };
    for (let t = 0; t < triangles; t++) {
      if (!this.groups[t]) continue;
      for (let c = 0; c < 3; c++) {
        const k = key(t, c);
        const list = corners.get(k);
        if (list) list.push(t);
        else corners.set(k, [t]);
      }
    }
    const normals = new Float32Array(unit.length);
    for (let t = 0; t < triangles; t++)
      for (let c = 0; c < 3; c++) {
        let nx = face[3 * t]!,
          ny = face[3 * t + 1]!,
          nz = face[3 * t + 2]!;
        if (this.groups[t]) {
          nx = ny = nz = 0;
          for (const other of corners.get(key(t, c))!) {
            const dot =
              face[3 * t]! * face[3 * other]! +
              face[3 * t + 1]! * face[3 * other + 1]! +
              face[3 * t + 2]! * face[3 * other + 2]!;
            if (dot < cosSmooth) continue;
            nx += face[3 * other]!;
            ny += face[3 * other + 1]!;
            nz += face[3 * other + 2]!;
          }
          const length = Math.hypot(nx, ny, nz) || 1;
          nx /= length;
          ny /= length;
          nz /= length;
        }
        normals.set([nx, ny, nz], 9 * t + 3 * c);
      }
    return normals;
  }
}

export type WheelSpec = {
  radius: number;
  width: number;
  sides: number;
  /** The rim's radius as a share of the tyre's. */
  rim?: number;
  spokes?: number;
  dish?: number;
};

/** The outer side of a half section, bottom to top: its points within three quarters of the
 * widest, which leaves out the wheel-well liner, the floor and the roof's middle. */
function outerProfile(half: readonly SectionPoint[]) {
  const widest = Math.max(...half.map(([, z]) => z));
  const points: [number, number][] = [];
  for (const [y, z] of half) {
    if (z < 0.75 * widest || (points.length && y <= points.at(-1)![0] + 1e-6)) continue;
    points.push([y, z]);
  }
  return points;
}

function zOnProfile(profile: readonly (readonly [number, number])[], y: number) {
  if (y <= profile[0]![0]) return profile[0]![1];
  for (let i = 1; i < profile.length; i++) {
    const [y1, z1] = profile[i]!,
      [y0, z0] = profile[i - 1]!;
    if (y <= y1) return z0 + ((z1 - z0) * (y - y0)) / (y1 - y0);
  }
  return profile.at(-1)![1];
}

/** Piecewise linear interpolation through [x, y] points sorted by x, held at the ends. */
export function curve(points: readonly (readonly [number, number])[]) {
  return (x: number) => {
    if (x <= points[0]![0]) return points[0]![1];
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i]!;
      if (x <= x1) {
        const [x0, y0] = points[i - 1]!;
        return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
      }
    }
    return points.at(-1)![1];
  };
}

/** Stations: the required breaks, each axle's arch sampled round its top, the optional breaks
 * that are at least `gap` from those and each other, and fill so no interval is longer than
 * `step`. */
export function stationsOf(
  required: readonly number[],
  optional: readonly number[],
  arches: readonly { x: number; radius: number }[],
  archSamples: number,
  step: number,
  gap: number,
) {
  const fixed = [...required];
  for (const { x, radius } of arches) {
    fixed.push(x - radius - 0.002, x + radius + 0.002);
    for (let i = 0; i < archSamples; i++)
      fixed.push(x - radius * Math.cos((Math.PI * i) / (archSamples - 1)));
  }
  const xs = [...fixed];
  for (const x of [...optional].sort((a, b) => a - b))
    if (xs.every((other) => Math.abs(other - x) >= gap)) xs.push(x);
  xs.sort((a, b) => a - b);
  const unique = xs.filter((x, i) => i === 0 || x - xs[i - 1]! > 0.0005);
  const filled: number[] = [];
  for (let i = 0; i < unique.length; i++) {
    const x = unique[i]!;
    if (i) {
      const previous = unique[i - 1]!;
      const parts = Math.ceil((x - previous) / step);
      for (let k = 1; k < parts; k++) filled.push(previous + ((x - previous) * k) / parts);
    }
    filled.push(x);
  }
  return filled;
}

/** The side's bottom edge over the arches: the sill outside them, a half circle round the axle
 * above the wheel's centre inside them. */
export function archBottom(
  sill: (x: number) => number,
  arches: readonly { x: number; radius: number; centre: number }[],
) {
  return (x: number) => {
    for (const { x: ax, radius, centre } of arches) {
      const d = x - ax;
      if (Math.abs(d) <= radius + 1e-6)
        return centre + Math.sqrt(Math.max(0, radius * radius - d * d));
    }
    return sill(x);
  };
}
