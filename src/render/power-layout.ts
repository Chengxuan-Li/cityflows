import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';

// Power lines laid out for 3D (query version 17): each support's place, height, heading and the
// points its wires hang from, and each wire's ends and catenary. Pure: the city view, the tiled
// view and the tests share it. Heights are metres above the support's ground (`z0`, the lowest
// ground under its feet); wire ends are absolute.

type Line = Extract<ContextFeature, { kind: 'line' }>;
type Point = Extract<ContextFeature, { kind: 'point' }>;
export type SupportKind = 'tower' | 'portal' | 'pole';

/** One cross arm, top to bottom: its height and half-width as fractions of the support's height,
 * and its conductors a side (`n`; one side only when `right`). */
export interface Arm {
  z: number;
  halfWidth: number;
  n: number;
  /** A single conductor on the right only (the top of a delta). */
  right?: true;
}

/** A point a wire hangs from: across the support (m, + to the right of its heading) and up from
 * its ground (m). */
export interface Slot {
  lateral: number;
  z: number;
}

export interface PowerSupport {
  pos: Vec2;
  /** The lowest ground under the feet. */
  z0: number;
  /** The heading along the line (unit); the arms lie square to it. */
  dir: Vec2;
  heightM: number;
  kind: SupportKind;
  /** lattice, tubular, solid; a pole's concrete, wood or steel. */
  structure: string;
  arms: Arm[];
  /** Conductor attachment points, in fill order: the bottom arm first, inner pair outward,
   * left before right, then the arm above. */
  slots: Slot[];
  earth: Slot[];
  insulatorM: number;
  /** A portal's beam half-width (m). */
  beamM?: number;
  /** No support point was mapped: a bend of the line, drawn as its default kind. */
  implied: boolean;
  /** The shape's key: supports with one key share one model, scaled by height. */
  template: string;
}

export type WireKind = 'phase' | 'sub' | 'earth';
export interface PowerWire {
  /** The ends, absolute (x, y on the map, z up). */
  a: [number, number, number];
  b: [number, number, number];
  /** The catenary parameter (m): horizontal tension over weight a metre. */
  catenary: number;
  widthM: number;
  /** `phase`: a single conductor or a bundle's lead; `sub`: another of a bundle, offset by
   * `offset` (across the span, up) from the bundle's centre at `a` and `b`. */
  kind: WireKind;
  offset: [number, number];
  /** At least 60 kV: drawn from far. */
  high: boolean;
}

export interface PowerLayout {
  supports: PowerSupport[];
  wires: PowerWire[];
  spans: number;
}

const kvOf = (f: { voltageKv?: number; sub?: string }) =>
  f.voltageKv ?? (f.sub === 'minor_line' ? 0.4 : 20);
/** The band of a voltage: 380 kV, 220 kV, 110 kV, under 60 kV. */
const band = (kv: number) => (kv >= 300 ? 0 : kv >= 200 ? 1 : kv >= 60 ? 2 : 3);
const towerM = [60, 50, 38, 20];
const portalM = [24, 20, 14, 10];
const insulatorM = [5.0, 3.2, 1.8, 0.6];
const clearanceM = [8, 7, 6, 5];
const poleM = 12,
  minorPoleM = 9;
/** A portal's phase spacing (m) by band. */
const portalPhaseM = [6, 5, 3.5, 1.5];
const crossarmM = 1.6;

/** The most conductors a span set or a support carries: map data beyond it (a mistyped
 * `cables`, a summed list) draws no more. */
export const maxCables = 24;
/** A line's conductors, the default when untagged. */
export function defaultCables(f: { voltageKv?: number; sub?: string; cables?: number }) {
  return Math.min(maxCables, f.cables ?? (f.sub === 'minor_line' ? 4 : kvOf(f) >= 110 ? 6 : 3));
}

/** The arms of a tower's `design` (lowercased, `;` from top to bottom) carrying `cables`. Without
 * a design: delta up to 3 cables, donau up to 6, then donau over one level (two-level at 110 kV). */
export function towerArms(design: string | undefined, cables: number, kv: number): Arm[] {
  const parts = (design ?? '')
    .split(';')
    .map((p) => aliases[p.trim()] ?? p.trim())
    .filter((p) => p in shapes);
  if (!parts.length)
    parts.push(
      ...(cables <= 3
        ? ['delta']
        : cables <= 6
          ? ['donau']
          : band(kv) === 2
            ? ['two-level']
            : ['donau', 'one-level']),
    );
  const arms: Omit<Arm, 'z'>[] = [];
  parts.forEach((part, i) => {
    const before = arms.reduce((sum, arm) => sum + (arm.right ? 1 : arm.n * 2), 0);
    const later = parts.slice(i + 1).reduce((sum, p) => sum + fixedSlots(p), 0);
    arms.push(...shapes[part]!(Math.max(0, cables - before - later)));
  });
  return arms.map((arm, i) => ({ ...arm, z: 0.87 - 0.13 * i }));
}
const aliases: Record<string, string> = {
  'zwo-level': 'two-level',
  zweiebenen: 'two-level',
  triangle: 'delta',
  'nine-level': 'three-level',
};
/** Per side, from the cables left to it. */
const perSide = (cables: number, levels: number) =>
  Math.min(3, Math.max(1, Math.ceil(cables / (2 * levels))));
const shapes: Record<string, (cables: number) => Omit<Arm, 'z'>[]> = {
  donau: () => [
    { halfWidth: 0.18, n: 1 },
    { halfWidth: 0.3, n: 2 },
  ],
  'one-level': (cables) => [{ halfWidth: 0.3, n: perSide(cables, 1) }],
  'two-level': (cables) =>
    Array.from({ length: 2 }, () => ({ halfWidth: 0.24, n: perSide(cables, 2) })),
  'three-level': (cables) =>
    Array.from({ length: 3 }, () => ({ halfWidth: 0.2, n: perSide(cables, 3) })),
  barrel: () => [
    { halfWidth: 0.15, n: 1 },
    { halfWidth: 0.22, n: 1 },
    { halfWidth: 0.15, n: 1 },
  ],
  delta: () => [
    { halfWidth: 0.12, n: 1, right: true },
    { halfWidth: 0.22, n: 1 },
  ],
};
/** The slots a design part takes whatever the cables (0: it takes what is left). */
const fixedSlots = (part: string) => ({ donau: 6, barrel: 6, delta: 3 })[part] ?? 0;

/** The conductor slots of a set of arms (fractions of the height), in fill order. */
export function armSlots(arms: readonly Arm[]): { lateral: number; z: number }[] {
  const slots: { lateral: number; z: number }[] = [];
  for (const arm of [...arms].reverse()) {
    if (arm.right) {
      slots.push({ lateral: arm.halfWidth, z: arm.z });
      continue;
    }
    for (let j = 0; j < arm.n; j++) {
      const lateral = (arm.halfWidth * (j + 1)) / arm.n;
      slots.push({ lateral: -lateral, z: arm.z }, { lateral, z: arm.z });
    }
  }
  return slots;
}

/** The catenary through two points `length` apart horizontally, `rise` higher at the far end:
 * the horizontal distance from the near end to its lowest point (`x0`, may lie outside). */
export function catenaryX0(length: number, rise: number, a: number) {
  return length / 2 - a * Math.asinh(rise / (2 * a * Math.sinh(length / (2 * a))));
}
/** A catenary's height over its near end, `x` along it: a cosh((x - x0)/a) - a cosh(x0/a), in a
 * form that keeps its precision when `a` is large (cosh u - cosh v = 2 sinh((u+v)/2) sinh((u-v)/2)). */
export const catenaryDrop = (x: number, x0: number, a: number) =>
  2 * a * Math.sinh((x - 2 * x0) / (2 * a)) * Math.sinh(x / (2 * a));
/** A wire's height `t` (0 to 1) along it. */
export function wireZ(wire: Pick<PowerWire, 'a' | 'b' | 'catenary'>, t: number) {
  const { a, b, catenary } = wire;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return a[2] + catenaryDrop(t * length, catenaryX0(length, b[2] - a[2], catenary), catenary);
}
/** A catenary this flat is drawn straight. */
const straight = 1e5;

const keyOf = (p: Vec2) => `${Math.round(p.x * 10)},${Math.round(p.y * 10)}`;
const unit = (x: number, y: number): Vec2 => {
  const l = Math.hypot(x, y);
  return l ? { x: x / l, y: y / l } : { x: 1, y: 0 };
};

interface SpanSet {
  ends: [string, string];
  kv: number;
  cables: number;
  bundle: number;
  minor: boolean;
}

/**
 * The supports and wires of the power lines in `features`. A line vertex with a support point is
 * that support; any other inner vertex is a bend drawn as the line's default support (a lattice
 * tower, or a pole on a minor line); a line's end without one is an anchor, where its wires end at
 * the heights they have at the other end. Lines over the same pair of supports are one set of
 * conductors (cables summed). A support heads along its highest-voltage line, square to the
 * bisector of the spans in and out; a wire keeps its side of the span at both ends, so wires do
 * not cross at angle towers.
 */
export function powerLayout(
  features: readonly ContextFeature[],
  groundAt: (x: number, y: number) => number,
): PowerLayout {
  const lines = features.filter((f): f is Line => f.kind === 'line' && f.class === 'power_line');
  if (!lines.length) return { supports: [], wires: [], spans: 0 };
  const points = new Map<string, Point>();
  for (const f of features)
    if (
      f.kind === 'point' &&
      (f.class === 'power_tower' || f.class === 'power_portal' || f.class === 'power_pole')
    )
      points.set(keyOf(f.pos), f);
  // The span sets, by their ends' keys in order.
  const sets = new Map<string, SpanSet>();
  /** Each vertex: its position, whether it is inside a line, the lines' defaults. */
  const vertices = new Map<string, { pos: Vec2; inner: boolean; minor: boolean; kv: number }>();
  for (const line of lines) {
    const kv = kvOf(line),
      minor = line.sub === 'minor_line';
    line.line.forEach((pos, i) => {
      const key = keyOf(pos);
      const v = vertices.get(key) ?? { pos, inner: false, minor: true, kv: 0 };
      v.inner ||= i > 0 && i < line.line.length - 1;
      v.minor &&= minor;
      v.kv = Math.max(v.kv, kv);
      vertices.set(key, v);
      if (!i) return;
      const ends = [keyOf(line.line[i - 1]!), key].sort() as [string, string];
      if (ends[0] === ends[1]) return;
      const id = ends.join('|');
      const set = sets.get(id);
      const cables = defaultCables(line),
        bundle = Math.min(8, line.bundle ?? 1);
      if (set) {
        set.cables = Math.min(maxCables, set.cables + cables);
        set.kv = Math.max(set.kv, kv);
        set.bundle = Math.max(set.bundle, bundle);
        set.minor &&= minor;
      } else sets.set(id, { ends, kv, cables, bundle, minor });
    });
  }
  const at = new Map<string, SpanSet[]>();
  for (const set of sets.values())
    for (const end of set.ends) at.set(end, [...(at.get(end) ?? []), set]);
  const supports = new Map<string, PowerSupport>();
  const anchors = new Set<string>();
  for (const [key, v] of vertices) {
    const point = points.get(key);
    if (!point && !v.inner) {
      anchors.add(key);
      continue;
    }
    const here = at.get(key) ?? [];
    const kv = Math.max(...here.map((s) => s.kv));
    // The heading: the most opposed pair of the highest-voltage spans here.
    const away = here
      .filter((s) => s.kv === kv)
      .map((s) => {
        const other = vertices.get(s.ends[0] === key ? s.ends[1] : s.ends[0])!.pos;
        return unit(other.x - v.pos.x, other.y - v.pos.y);
      });
    let dir = away[0]!;
    let best = Infinity;
    for (let i = 0; i < away.length; i++)
      for (let j = i + 1; j < away.length; j++) {
        const dot = away[i]!.x * away[j]!.x + away[i]!.y * away[j]!.y;
        if (dot < best) {
          best = dot;
          dir = unit(away[j]!.x - away[i]!.x, away[j]!.y - away[i]!.y);
        }
      }
    // The conductors it carries: the most on either side.
    let ahead = 0,
      behind = 0;
    for (const s of here) {
      const other = vertices.get(s.ends[0] === key ? s.ends[1] : s.ends[0])!.pos;
      if ((other.x - v.pos.x) * dir.x + (other.y - v.pos.y) * dir.y >= 0) ahead += s.cables;
      else behind += s.cables;
    }
    const cables = Math.min(maxCables, Math.max(ahead, behind, 1));
    supports.set(key, support(v.pos, dir, point, v.minor, kv, cables, groundAt));
  }
  // Each support's slots are dealt out to its span sets, the most cables first, so two sets on
  // one side of it hang from different arms.
  const dealt = new Map<SpanSet, Map<string, number>>();
  for (const [key, s] of supports) {
    const here = [...(at.get(key) ?? [])].sort((a, b) => b.cables - a.cables);
    let ahead = 0,
      behind = 0;
    for (const set of here) {
      const other = vertices.get(set.ends[0] === key ? set.ends[1] : set.ends[0])!.pos;
      const forward = (other.x - s.pos.x) * s.dir.x + (other.y - s.pos.y) * s.dir.y >= 0;
      const first = forward ? ahead : behind;
      if (forward) ahead += set.cables;
      else behind += set.cables;
      const map = dealt.get(set) ?? new Map<string, number>();
      map.set(key, first);
      dealt.set(set, map);
    }
  }
  const wires: PowerWire[] = [];
  let spans = 0;
  for (const set of sets.values()) {
    const [p, q] = set.ends.map((k) => vertices.get(k)!.pos) as [Vec2, Vec2];
    const [sp, sq] = set.ends.map((k) => supports.get(k));
    if (!sp && !sq) continue;
    spans++;
    const along = unit(q.x - p.x, q.y - p.y);
    const right = { x: -along.y, y: along.x };
    /** A support's slots as seen along this span: the lateral sign is the span's right. */
    const ends = (s: PowerSupport | undefined, pos: Vec2, key: string, other: PowerSupport) => {
      const base = s ?? other;
      const sign = base.dir.x * along.x + base.dir.y * along.y >= 0 ? 1 : -1;
      const sideX = s ? -s.dir.y * sign : right.x,
        sideY = s ? s.dir.x * sign : right.y;
      const z0 = s ? s.z0 : groundAt(pos.x, pos.y);
      const first = s ? (dealt.get(set)?.get(key) ?? 0) : (dealt.get(set)?.get(otherKey(key)) ?? 0);
      const place = (slot: Slot): [number, number, number] => [
        pos.x + sideX * slot.lateral,
        pos.y + sideY * slot.lateral,
        z0 + slot.z,
      ];
      return { slots: base.slots, earth: base.earth, first, place };
    };
    const otherKey = (key: string) => (key === set.ends[0] ? set.ends[1] : set.ends[0]);
    const A = ends(sp, p, set.ends[0], sq!),
      B = ends(sq, q, set.ends[1], sp!);
    const kv = set.kv;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    const high = kv >= 60 && !set.minor;
    const widthM = set.minor ? 0.012 : kv >= 60 ? 0.032 : 0.016;
    const a = set.minor ? 300 : kv >= 110 ? 1400 : 700;
    const clear = clearanceM[band(kv)]!;
    const offsets = bundleOffsets(set.bundle);
    // This set's slots at each end, matched left to right (then low to high) across the span,
    // so its wires do not cross where the two ends' arms differ (a tower into a portal).
    const n = Math.min(maxCables, set.cables, A.slots.length - A.first, B.slots.length - B.first);
    const order = (slots: readonly Slot[], first: number) =>
      slots.slice(first, first + Math.max(0, n)).sort((u, w) => u.lateral - w.lateral || u.z - w.z);
    const from = order(A.slots, A.first),
      to = order(B.slots, B.first);
    for (let c = 0; c < n; c++) {
      const ea = A.place(from[c]!),
        eb = B.place(to[c]!);
      const catenary = clearCatenary(ea, eb, a, clear, groundAt, length);
      offsets.forEach((offset, k) =>
        wires.push({
          a: ea,
          b: eb,
          catenary,
          widthM,
          kind: k ? 'sub' : 'phase',
          offset,
          high,
        }),
      );
    }
    const earth = Math.min(A.earth.length, B.earth.length);
    for (let e = 0; e < earth; e++) {
      const ea = A.place(A.earth[e]!),
        eb = B.place(B.earth[e]!);
      wires.push({
        a: ea,
        b: eb,
        catenary: clearCatenary(ea, eb, 1700, clear, groundAt, length),
        widthM: 0.02,
        kind: 'earth',
        offset: [0, 0],
        high,
      });
    }
  }
  return { supports: [...supports.values()], wires, spans };
}

/** A bundle's sub-conductors round its centre (across, up), 0.4 m apart; the first leads. */
export function bundleOffsets(bundle: number): [number, number][] {
  if (bundle <= 1) return [[0, 0]];
  if (bundle === 2)
    return [
      [-0.2, 0],
      [0.2, 0],
    ];
  if (bundle === 4)
    return [
      [-0.2, -0.2],
      [0.2, -0.2],
      [0.2, 0.2],
      [-0.2, 0.2],
    ];
  const r = 0.2 / Math.sin(Math.PI / bundle);
  return Array.from({ length: bundle }, (_, k) => {
    const angle = Math.PI / 2 + (2 * Math.PI * k) / bundle;
    return [r * Math.cos(angle), r * Math.sin(angle)];
  });
}

/** The catenary parameter for a wire between `a` and `b`: `start`, grown until the wire clears
 * the ground by `clear` at 16 points along it, else straight. */
export function clearCatenary(
  a: [number, number, number],
  b: [number, number, number],
  start: number,
  clear: number,
  groundAt: (x: number, y: number) => number,
  length = Math.hypot(b[0] - a[0], b[1] - a[1]),
) {
  let catenary = start;
  const low = (c: number) => {
    const x0 = catenaryX0(length, b[2] - a[2], c);
    for (let i = 1; i < 16; i++) {
      const t = i / 16;
      const z = a[2] + catenaryDrop(t * length, x0, c);
      if (z - groundAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) < clear) return true;
    }
    return false;
  };
  for (let n = 0; n < 12 && low(catenary); n++) catenary *= 1.5;
  return low(catenary) ? straight : catenary;
}

/** A support at `pos` heading `dir`: its kind, height, arms and slots from its point (if mapped)
 * and the lines through it. */
function support(
  pos: Vec2,
  dir: Vec2,
  point: Point | undefined,
  minor: boolean,
  kv: number,
  cables: number,
  groundAt: (x: number, y: number) => number,
): PowerSupport {
  const kind: SupportKind =
    point?.class === 'power_portal'
      ? 'portal'
      : point?.class === 'power_pole' || (!point && minor)
        ? 'pole'
        : 'tower';
  const b = band(kv);
  const pole = kind === 'pole';
  const heightM =
    point?.heightM ??
    (kind === 'portal' ? portalM[b]! : pole ? (minor ? minorPoleM : poleM) : towerM[b]!);
  const structure = pole ? (point?.sub ?? 'concrete') : (point?.structure ?? 'lattice');
  const insulator = pole ? 0.3 : insulatorM[b]!;
  let arms: Arm[];
  let beamM: number | undefined;
  if (kind === 'portal') {
    const spacing = portalPhaseM[b]!;
    beamM = (spacing * (cables + 1)) / 2;
    arms = [{ z: 1, halfWidth: (spacing * Math.floor((cables + 1) / 2)) / heightM, n: 0 }];
  } else if (pole) {
    // One crossarm 0.3 m under the top, another 0.8 m lower for more than four.
    const top = Math.min(cables, 4);
    arms = [{ z: 1 - 0.3 / heightM, halfWidth: crossarmM / 2 / heightM, n: Math.ceil(top / 2) }];
    if (cables > 4)
      arms.push({
        z: 1 - 1.1 / heightM,
        halfWidth: crossarmM / 2 / heightM,
        n: Math.ceil(Math.min(cables - 4, 4) / 2),
      });
  } else arms = towerArms(point?.sub, cables, kv);
  let slots: Slot[];
  if (kind === 'portal') {
    // Evenly across the beam, from the middle outward, left before right.
    const spacing = portalPhaseM[b]!;
    slots = Array.from({ length: cables }, (_, i) => i)
      .map((i) => (i - (cables - 1) / 2) * spacing)
      .sort((x, y) => Math.abs(x) - Math.abs(y) || x - y)
      .map((lateral) => ({ lateral, z: heightM - insulator }));
  } else
    slots = armSlots(arms).map((s) => ({
      lateral: s.lateral * heightM,
      // A pole's pins stand on the crossarm; a tower's strings hang under its arms.
      z: s.z * heightM + (pole ? 0.15 : -insulator),
    }));
  const earth: Slot[] =
    b <= 2 && !pole
      ? kind === 'portal'
        ? [-1, 1].map((side) => ({ lateral: side * beamM! * 0.8, z: heightM + 2 }))
        : arms.length === 1
          ? [-1, 1].map((side) => ({
              lateral: side * arms[0]!.halfWidth * 0.6 * heightM,
              z: heightM,
            }))
          : [{ lateral: 0, z: heightM }]
      : [];
  // The lowest ground under the feet (a tower's base is 0.17 of its height across).
  const half = pole ? 0 : kind === 'portal' ? beamM! : 0.085 * heightM;
  const side = { x: -dir.y, y: dir.x };
  const z0 = Math.min(
    groundAt(pos.x, pos.y),
    ...(half
      ? [
          [1, 1],
          [1, -1],
          [-1, 1],
          [-1, -1],
        ].map(([u, w]) =>
          groundAt(
            pos.x + (dir.x * u! * (kind === 'portal' ? 1 : half) + side.x * w! * half),
            pos.y + (dir.y * u! * (kind === 'portal' ? 1 : half) + side.y * w! * half),
          ),
        )
      : []),
  );
  const template = [
    kind,
    structure,
    heightM.toFixed(1),
    insulator,
    beamM?.toFixed(1) ?? '',
    arms
      .map((a) => `${a.z.toFixed(3)}:${a.halfWidth.toFixed(3)}:${a.n}${a.right ? 'r' : ''}`)
      .join(' '),
    earth.length,
  ].join('|');
  return {
    pos,
    z0,
    dir,
    heightM,
    kind,
    structure,
    arms,
    slots,
    earth,
    insulatorM: insulator,
    ...(beamM !== undefined && { beamM }),
    implied: !point,
    template,
  };
}
