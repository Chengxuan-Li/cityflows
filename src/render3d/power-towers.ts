import { BufferGeometry, Float32BufferAttribute } from 'three';
import type { PowerSupport } from '../render/power-layout';

// The models of power line supports (power-layout.ts places them): one per template key, in
// metres, x across the line (to the support's right), y up from its ground, z along it. A lattice
// tower is four tapering legs braced panel by panel, its arms triangular trusses, its insulator
// strings hanging under them; the far model keeps the legs, arms and strings only, twice as thick,
// so a lattice seen from kilometres away does not shimmer. Tubular and solid towers are a tapered
// octagonal shaft with solid arms; poles a concrete, wooden or steel shaft under a crossarm with
// pins; a portal two legs and a beam.

type P = [number, number, number];

/** Triangles of boxes between pairs of points, gathered into one geometry. */
class Parts {
  positions: number[] = [];
  normals: number[] = [];
  /** A box of square section `w` from `p` to `q`. */
  member(p: P, q: P, w: number) {
    const u: P = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const l = Math.hypot(...u);
    if (!l) return;
    const d: P = [u[0] / l, u[1] / l, u[2] / l];
    // Two directions across the member.
    const ref: P = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const a = norm(cross(d, ref)),
      b = cross(d, a);
    const h = w / 2;
    const corner = (base: P, s: number, t: number): P => [
      base[0] + (a[0] * s + b[0] * t) * h,
      base[1] + (a[1] * s + b[1] * t) * h,
      base[2] + (a[2] * s + b[2] * t) * h,
    ];
    const ring = [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ] as const;
    for (let i = 0; i < 4; i++) {
      const [s0, t0] = ring[i]!,
        [s1, t1] = ring[(i + 1) % 4]!;
      const n = norm([
        a[0] * (s0 + s1) + b[0] * (t0 + t1),
        a[1] * (s0 + s1) + b[1] * (t0 + t1),
        a[2] * (s0 + s1) + b[2] * (t0 + t1),
      ]);
      this.quad(corner(p, s0, t0), corner(p, s1, t1), corner(q, s1, t1), corner(q, s0, t0), n);
    }
    const back: P = [-d[0], -d[1], -d[2]];
    this.quad(corner(p, 1, 1), corner(p, 1, -1), corner(p, -1, -1), corner(p, -1, 1), back);
    this.quad(corner(q, 1, 1), corner(q, -1, 1), corner(q, -1, -1), corner(q, 1, -1), d);
  }
  /** A tapered prism of `sides` round the y axis from `y0` (radius `r0`) to `y1` (`r1`), turned
   * by `turn` radians, its ends closed. */
  shaft(y0: number, y1: number, r0: number, r1: number, sides: number, turn = 0, x = 0, z = 0) {
    const at = (i: number, y: number, r: number): P => {
      const angle = turn + (i * 2 * Math.PI) / sides;
      return [x + Math.cos(angle) * r, y, z + Math.sin(angle) * r];
    };
    const slope = (r0 - r1) / (y1 - y0);
    for (let i = 0; i < sides; i++) {
      const mid = turn + ((i + 0.5) * 2 * Math.PI) / sides;
      const n = norm([Math.cos(mid), slope, Math.sin(mid)]);
      this.quad(at(i + 1, y0, r0), at(i, y0, r0), at(i, y1, r1), at(i + 1, y1, r1), n);
      this.tri([x, y1, z], at(i + 1, y1, r1), at(i, y1, r1), [0, 1, 0]);
    }
  }
  /** A quad, counter-clockwise seen from where `n` points. */
  quad(a: P, b: P, c: P, d: P, n: P) {
    this.tri(a, b, c, n);
    this.tri(a, c, d, n);
  }
  tri(a: P, b: P, c: P, n: P) {
    // Wound to face `n`.
    const e = cross(
      [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
    );
    const flip = e[0] * n[0] + e[1] * n[1] + e[2] * n[2] < 0;
    for (const p of flip ? [a, c, b] : [a, b, c]) {
      this.positions.push(...p);
      this.normals.push(...n);
    }
  }
  geometry() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    return g;
  }
}
const cross = (a: P, b: P): P => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (v: P): P => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

export type SupportModel = Pick<
  PowerSupport,
  'kind' | 'structure' | 'heightM' | 'arms' | 'slots' | 'earth' | 'insulatorM' | 'beamM'
>;

/** The legs reach this far below the support's ground, into the slope. */
const footM = 1;

/** The model of a support, near (`far` false) or far. */
export function supportGeometry(s: SupportModel, far: boolean): BufferGeometry {
  const parts = new Parts();
  if (s.kind === 'pole') pole(parts, s);
  else if (s.kind === 'portal') portal(parts, s, far);
  else if (s.structure === 'tubular' || s.structure === 'solid') tubular(parts, s, far);
  else lattice(parts, s, far);
  return parts.geometry();
}

/**
 * The model of a support kilometres away (the tiled region's, beyond its wires' reach): a tower's
 * body a square frustum to its waist and on to its top, a little slimmer than its legs' square
 * (the lattice between them shows the sky), each arm one bar across; a tubular tower its shaft in
 * four sides and its arms; a portal its far model. No strings or earth peaks. A pole, a fraction
 * of a pixel wide from there, has none (null).
 */
export function distantSupportGeometry(s: SupportModel): BufferGeometry | null {
  if (s.kind === 'pole') return null;
  if (s.kind === 'portal') return supportGeometry(s, true);
  const parts = new Parts();
  const H = s.heightM;
  const arms = s.arms;
  const top = s.earth.length === 1 ? H : Math.max(...arms.map((a) => a.z)) * H + 0.04 * H;
  // A square's corner radius from its half-width.
  const r = (half: number) => half * Math.SQRT2;
  if (s.structure === 'tubular' || s.structure === 'solid')
    parts.shaft(-footM, top, 0.045 * H, 0.015 * H, 4, Math.PI / 4);
  else {
    const waist = Math.min(...arms.map((a) => a.z)) * H;
    const slim = 0.7;
    parts.shaft(-footM, waist, r(0.085 * H * slim), r(0.03 * H * slim), 4, Math.PI / 4);
    parts.shaft(waist, top, r(0.03 * H * slim), r(0.02 * H * slim), 4, Math.PI / 4);
  }
  const bar = 0.012 * H;
  for (const arm of arms) {
    const y = arm.z * H + 0.02 * H;
    const w = arm.halfWidth * H;
    parts.member([arm.right ? 0 : -w, y, 0], [w, y, 0], bar);
  }
  return parts.geometry();
}

/** The insulator strings under each slot, and the earth wires' peaks' tips. */
function strings(parts: Parts, s: SupportModel, w: number) {
  for (const slot of s.slots)
    parts.member([slot.lateral, slot.z, 0], [slot.lateral, slot.z + s.insulatorM, 0], w);
}

function lattice(parts: Parts, s: SupportModel, far: boolean) {
  const H = s.heightM;
  const k = far ? 2 : 1;
  const leg = 0.006 * H * k,
    brace = 0.0022 * H * k,
    chord = 0.0035 * H * k;
  const arms = s.arms;
  const waist = Math.min(...arms.map((a) => a.z)) * H;
  /** The body's half-width at height y: tapering to the lowest arm, then slimmer to the top. */
  const half = (y: number) =>
    y <= waist
      ? 0.085 * H + ((0.03 * H - 0.085 * H) * y) / waist
      : 0.03 * H - (0.01 * H * (y - waist)) / (H - waist || 1);
  const top = s.earth.length === 1 ? H : Math.max(...arms.map((a) => a.z)) * H + 0.04 * H;
  // Panel levels: eight up to the waist, then one at each arm and the top; far, the legs bend
  // only at the waist.
  const levels = (
    far
      ? [-footM, waist, top]
      : [
          -footM,
          ...Array.from({ length: 8 }, (_, i) => (waist * (i + 1)) / 8),
          ...arms.map((a) => a.z * H + 0.04 * H).filter((y) => y > waist + 0.5),
          top,
        ]
  )
    .sort((a, b) => a - b)
    .filter((y, i, all) => i === 0 || y > all[i - 1]! + 0.3);
  const corners = (y: number): P[] => {
    const h = half(Math.max(0, y));
    return [
      [h, y, h],
      [-h, y, h],
      [-h, y, -h],
      [h, y, -h],
    ];
  };
  for (let i = 1; i < levels.length; i++) {
    const lo = corners(levels[i - 1]!),
      hi = corners(levels[i]!);
    for (let c = 0; c < 4; c++) parts.member(lo[c]!, hi[c]!, leg);
    if (far) continue;
    for (let c = 0; c < 4; c++) {
      const d = (c + 1) % 4;
      parts.member(hi[c]!, hi[d]!, brace);
      if (levels[i - 1]! >= 0) {
        parts.member(lo[c]!, hi[d]!, brace);
        parts.member(lo[d]!, hi[c]!, brace);
      }
    }
  }
  // Arms: a truss each side, its lower chords from the body's front and back corners to the tip,
  // its upper chord from higher on the body.
  for (const arm of arms) {
    const y = arm.z * H;
    const depth = 0.04 * H;
    const h = half(y);
    for (const side of arm.right ? [1] : [-1, 1]) {
      const tip: P = [side * arm.halfWidth * H, y, 0];
      if (far) {
        parts.member([0, y + depth / 2, 0], tip, chord * 1.5);
        continue;
      }
      parts.member([side * h, y, h], tip, chord);
      parts.member([side * h, y, -h], tip, chord);
      parts.member([side * h, y + depth, 0], tip, chord);
      // Struts along the arm.
      const steps = Math.max(2, Math.round((arm.halfWidth * H - h) / (0.05 * H)));
      for (let j = 1; j < steps; j++) {
        const t = j / steps;
        const x = side * (h + (arm.halfWidth * H - h) * t);
        const zz = h * (1 - t);
        parts.member([x, y, zz], [x, y, -zz], brace);
        parts.member([x, y, 0], [x, y + depth * (1 - t), 0], brace);
      }
    }
  }
  // Earth wire peaks: one atop the body, or two on the arm of a one-level tower.
  if (s.earth.length > 1) {
    const y = Math.max(...arms.map((a) => a.z)) * H;
    for (const e of s.earth) {
      parts.member([Math.sign(e.lateral) * half(y), y + 0.04 * H, 0], [e.lateral, e.z, 0], chord);
      parts.member([e.lateral, y, 0], [e.lateral, e.z, 0], chord);
    }
  } else if (s.earth.length) parts.member([0, top - 0.04 * H, 0], [0, H + 0.5, 0], chord);
  strings(parts, s, (far ? 0.5 : 0.3) * Math.min(1, H / 40));
}

function tubular(parts: Parts, s: SupportModel, far: boolean) {
  const H = s.heightM;
  const top = s.earth.length === 1 ? H + 0.5 : Math.max(...s.arms.map((a) => a.z)) * H + 0.5;
  parts.shaft(-footM, top, 0.045 * H, 0.015 * H, far ? 6 : 8, Math.PI / 8);
  for (const arm of s.arms) {
    const y = arm.z * H;
    for (const side of arm.right ? [1] : [-1, 1])
      parts.member([0, y + 0.01 * H, 0], [side * arm.halfWidth * H, y, 0], 0.012 * H);
  }
  for (const e of s.earth)
    if (e.lateral) parts.member([0, e.z - 0.04 * H, 0], [e.lateral, e.z, 0], 0.01 * H);
  strings(parts, s, far ? 0.5 : 0.3);
}

function pole(parts: Parts, s: SupportModel) {
  const H = s.heightM;
  const [sides, r0, r1, turn] =
    s.structure === 'wood'
      ? [6, 0.15, 0.12, 0]
      : s.structure === 'steel'
        ? [8, 0.17, 0.1, 0]
        : [4, 0.2, 0.12, Math.PI / 4];
  parts.shaft(-footM, H, r0, r1, sides, turn);
  for (const arm of s.arms) {
    const y = arm.z * H;
    const w = arm.halfWidth * H;
    parts.member([-w - 0.1, y, 0], [w + 0.1, y, 0], 0.1);
  }
  // Pins (insulators) on the crossarm under each slot.
  for (const slot of s.slots)
    parts.member([slot.lateral, slot.z - 0.2, 0], [slot.lateral, slot.z, 0], 0.08);
}

function portal(parts: Parts, s: SupportModel, far: boolean) {
  const H = s.heightM;
  const beam = s.beamM!;
  const w = Math.max(0.4, 0.03 * H) * (far ? 1.5 : 1);
  for (const side of [-1, 1])
    parts.member([side * beam, -footM, 0], [side * beam, H + w / 2, 0], w);
  parts.member([-beam - w / 2, H, 0], [beam + w / 2, H, 0], w);
  if (!far)
    for (const side of [-1, 1]) {
      // Knee braces.
      parts.member([side * beam, H - 0.15 * H, 0], [side * (beam - 0.15 * H), H, 0], w * 0.5);
    }
  for (const e of s.earth) parts.member([e.lateral, H, 0], [e.lateral, e.z, 0], w * 0.5);
  strings(parts, s, far ? 0.5 : 0.3);
}
