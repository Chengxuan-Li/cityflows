import { pointInPolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { AircraftType } from '../schema/aircraft';
import { aircraftLayout, wingtipKind, type WingtipKind } from './aircraft-outline';

// TASK-539: aircraft in the 2D view from above, one plan per family parametrised by the type's
// length, span and the 3D model's features (wingtip devices, T-tails, high wings, engine mounts).
// Local metres: +x forward (the nose at +length/2), +y to starboard.

export type AircraftFamily =
  'narrowbody' | 'widebody' | 'quad' | 'regional-rear' | 'business' | 'turboprop' | 'helicopter';

export function aircraftFamily(type: AircraftType): AircraftFamily {
  if (type.class === 'helicopter') return 'helicopter';
  if (type.class === 'propeller') return 'turboprop';
  if (type.class === 'private') return 'business';
  if (type.engines.mount === 'rear') return 'regional-rear';
  if (type.engines.count === 4) return 'quad';
  return type.class === 'widebody' ? 'widebody' : 'narrowbody';
}

/** A surface, as fractions: `le` the leading edge on the centreline and `chord` the root chord
 * from the nose, in lengths; `half` its half span in half spans; `tip` the tip chord in lengths;
 * `kink` where the trailing edge turns outboard, in half spans (0: straight). */
interface Surface {
  le: number;
  chord: number;
  tip: number;
  sweepDeg: number;
  half: number;
  kink: number;
}

interface FamilyPlan {
  /** Nose and tail cone lengths and the tail's end width, in lengths and body radii. */
  nose: number;
  tailCone: number;
  tailEnd: number;
  /** 0.5 is an elliptic nose; more is pointier. */
  nosePower: number;
  wing: Surface;
  tailplane: Surface;
  /** The fin's root leading edge and its tip's trailing edge, from the nose in lengths. */
  fin: [number, number];
  /** Engines: spanwise stations in half spans (wing) or from the nose in lengths (rear), with
   * the nacelle's length and radius in lengths. */
  engines: { at: number[]; length: number; radius: number };
}

// Proportions from the types' published three-views (A320neo, 777-300ER, A380, CRJ900,
// Citation CJ4, ATR 72), rounded; the other types of a family take its shape at their size.
const families: Record<Exclude<AircraftFamily, 'helicopter'>, FamilyPlan> = {
  narrowbody: {
    nose: 0.1,
    tailCone: 0.27,
    tailEnd: 0.14,
    nosePower: 0.55,
    wing: { le: 0.35, chord: 0.18, tip: 0.04, sweepDeg: 27, half: 1, kink: 0.33 },
    tailplane: { le: 0.8, chord: 0.105, tip: 0.035, sweepDeg: 32, half: 0.35, kink: 0 },
    fin: [0.74, 0.985],
    engines: { at: [0.32], length: 0.13, radius: 0.031 },
  },
  widebody: {
    nose: 0.085,
    tailCone: 0.23,
    tailEnd: 0.12,
    nosePower: 0.55,
    wing: { le: 0.37, chord: 0.2, tip: 0.03, sweepDeg: 33, half: 1, kink: 0.3 },
    tailplane: { le: 0.8, chord: 0.085, tip: 0.03, sweepDeg: 35, half: 0.33, kink: 0 },
    fin: [0.78, 0.985],
    engines: { at: [0.3], length: 0.1, radius: 0.028 },
  },
  quad: {
    nose: 0.09,
    tailCone: 0.23,
    tailEnd: 0.12,
    nosePower: 0.55,
    wing: { le: 0.33, chord: 0.24, tip: 0.045, sweepDeg: 35, half: 1, kink: 0.35 },
    tailplane: { le: 0.79, chord: 0.1, tip: 0.035, sweepDeg: 35, half: 0.36, kink: 0 },
    fin: [0.78, 0.985],
    engines: { at: [0.39, 0.65], length: 0.09, radius: 0.022 },
  },
  'regional-rear': {
    nose: 0.1,
    tailCone: 0.22,
    tailEnd: 0.16,
    nosePower: 0.6,
    wing: { le: 0.45, chord: 0.14, tip: 0.035, sweepDeg: 28, half: 1, kink: 0.35 },
    tailplane: { le: 0.86, chord: 0.08, tip: 0.035, sweepDeg: 33, half: 0.34, kink: 0 },
    fin: [0.75, 0.97],
    engines: { at: [0.8], length: 0.1, radius: 0.022 },
  },
  business: {
    nose: 0.17,
    tailCone: 0.3,
    tailEnd: 0.16,
    nosePower: 0.75,
    wing: { le: 0.43, chord: 0.15, tip: 0.05, sweepDeg: 20, half: 1, kink: 0 },
    tailplane: { le: 0.83, chord: 0.09, tip: 0.045, sweepDeg: 30, half: 0.42, kink: 0 },
    fin: [0.72, 0.97],
    engines: { at: [0.74], length: 0.16, radius: 0.032 },
  },
  turboprop: {
    nose: 0.11,
    tailCone: 0.32,
    tailEnd: 0.14,
    nosePower: 0.55,
    wing: { le: 0.4, chord: 0.105, tip: 0.055, sweepDeg: 3, half: 1, kink: 0.36 },
    tailplane: { le: 0.85, chord: 0.085, tip: 0.05, sweepDeg: 15, half: 0.3, kink: 0 },
    fin: [0.74, 0.97],
    engines: { at: [0.31], length: 0.21, radius: 0.024 },
  },
};

/** Leading-edge sweeps where the family's would mislead: the A380's and 747's wings differ by
 * four degrees, and the business jets range from a near-straight wing to the G650's. */
const sweepDeg: Partial<Record<string, number>> = {
  A388: 33.5,
  B748: 37.5,
  C25C: 14,
  PC24: 10,
  GLF6: 34,
};

export type PlanPolygon = 'fuselage' | 'wing' | 'tailplane' | 'fin' | 'engine';
export type AircraftPlanPart =
  | { kind: PlanPolygon; points: Vec2[] }
  /** A propeller or rotor: its disc, as an ellipse seen from above, and its blades at rest. */
  | { kind: 'propeller' | 'rotor'; center: Vec2; rx: number; ry: number; blades: Vec2[][] };

const mirror = (points: Vec2[]) => [
  ...points,
  ...points.toReversed().map((p) => ({ x: p.x, y: -p.y })),
];

/** A symmetric shape along x from its starboard half widths, front to back. */
const symmetric = (half: [x: number, width: number][]) =>
  mirror(half.map(([x, y]) => ({ x, y }))).filter(
    // Points on the axis appear once.
    (p, i, all) => p.y !== 0 || all.findIndex((q) => q.x === p.x && q.y === 0) === i,
  );

function fuselage(length: number, radius: number, plan: FamilyPlan) {
  const nose = plan.nose * length,
    tail = plan.tailCone * length;
  const front = length / 2,
    back = -length / 2;
  const half: [number, number][] = [];
  for (const t of [0, 0.06, 0.15, 0.28, 0.42, 0.58, 0.75, 0.9, 1])
    half.push([front - nose * t, radius * (1 - (1 - t) ** 2) ** plan.nosePower]);
  for (const s of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
    const taper = 1 - s ** 1.6;
    half.push([back + tail * (1 - s), radius * (plan.tailEnd + (1 - plan.tailEnd) * taper)]);
  }
  half.push([back, 0]);
  return symmetric(half);
}

/** A lifting surface's plan, both sides, with the type's wingtip device on a wing. */
function surface(
  length: number,
  halfSpan: number,
  s: Surface,
  sweep: number,
  tip: WingtipKind = 'none',
) {
  const x0 = length / 2 - s.le * length,
    b = s.half * halfSpan;
  const tan = Math.tan((sweep * Math.PI) / 180);
  const tipChord = s.tip * length;
  const rootTE = x0 - s.chord * length;
  const tipLE = x0 - b * tan;
  const half: Vec2[] = [{ x: x0, y: 0 }];
  if (tip === 'raked') {
    // The outer tenth sweeps back another 20 degrees to a narrow tip.
    const at = 0.88 * b;
    half.push({ x: x0 - at * tan, y: at });
    const rake = Math.tan(((sweep + 20) * Math.PI) / 180);
    half.push({ x: x0 - at * tan - (b - at) * rake, y: b });
    half.push({ x: x0 - at * tan - (b - at) * rake - tipChord * 0.45, y: b });
  } else {
    if (tip === 'fence') {
      // A fence stands above and below the tip: from above, a sliver ahead and behind it.
      half.push({ x: x0 - (b - 0.4) * tan, y: b - 0.4 });
      half.push({ x: tipLE + tipChord * 0.3, y: b });
    } else half.push({ x: tipLE, y: b });
    // A winglet stands up from the tip: from above, a sliver swept back past the trailing edge.
    if (tip !== 'none') half.push({ x: tipLE - tipChord * 1.35, y: b });
    half.push({ x: tipLE - tipChord, y: tip === 'none' ? b : b - Math.min(0.4, b * 0.02) });
  }
  if (s.kink) half.push({ x: rootTE - s.kink * b * Math.tan(Math.PI / 36), y: s.kink * b });
  half.push({ x: rootTE, y: 0 });
  // Starboard from the root's leading edge round to its trailing edge, then port back.
  return [
    ...half,
    ...half
      .slice(1, -1)
      .toReversed()
      .map((p) => ({ x: p.x, y: -p.y })),
  ];
}

/** A jet nacelle from above: intake lip, fan cowl, then the core and its cone. */
function nacelle(cx: number, cy: number, length: number, radius: number): Vec2[] {
  const f = cx + length / 2;
  const half: [number, number][] = [
    [f, 0.86],
    [f - 0.12 * length, 1],
    [f - 0.45 * length, 0.97],
    [f - 0.7 * length, 0.75],
    [f - 0.9 * length, 0.5],
    [f - length, 0.22],
  ];
  return [
    ...half.map(([x, w]) => ({ x, y: cy + w * radius })),
    ...half.toReversed().map(([x, w]) => ({ x, y: cy - w * radius })),
  ];
}

/** A turboprop nacelle from above, its spinner at the front. */
function propNacelle(front: number, cy: number, length: number, radius: number): Vec2[] {
  const half: [number, number][] = [
    [front, 0.08],
    [front - 0.04 * length, 0.45],
    [front - 0.09 * length, 0.62],
    [front - 0.12 * length, 0.92],
    [front - 0.3 * length, 1],
    [front - 0.65 * length, 0.9],
    [front - length, 0.3],
  ];
  return [
    ...half.map(([x, w]) => ({ x, y: cy + w * radius })),
    ...half.toReversed().map(([x, w]) => ({ x, y: cy - w * radius })),
  ];
}

/** Blades from a hub along the given angles (0 is across, to starboard), as thin quads. */
function blades(center: Vec2, rx: number, ry: number, width: number, angles: number[]) {
  return angles.map((angle) => {
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const tip = { x: center.x + s * rx, y: center.y + c * ry };
    const back = { x: center.x - s * rx, y: center.y - c * ry };
    const nx = -c * (width / 2),
      ny = s * (width / 2);
    return [
      { x: tip.x + nx, y: tip.y + ny },
      { x: tip.x - nx, y: tip.y - ny },
      { x: back.x - nx, y: back.y - ny },
      { x: back.x + nx, y: back.y + ny },
    ];
  });
}

function helicopterPlan(type: AircraftType): AircraftPlanPart[] {
  const { lengthM: length, spanM: span } = type;
  const { body, radius, rotorX, tailplane } = aircraftLayout(type);
  // The 3D model's body from above (its stations run tail to nose).
  const half = body.map(({ x, width }) => [x, width] as [number, number]).toReversed();
  const tailX = -length / 2;
  const stab = tailplane[1]!;
  const stabRoot = tailplane[0]!;
  // A tail rotor a fifth of the main rotor's diameter (the AW139's 2.7 m), port of the fin.
  const tailRotor = span * 0.1;
  const tailHub = { x: tailX + tailRotor + 0.1, y: -radius * 0.16 - 0.25 };
  return [
    {
      kind: 'tailplane',
      points: [
        { x: stabRoot.x, y: -stab.z },
        { x: stabRoot.x, y: stab.z },
        { x: stabRoot.x - stabRoot.chord, y: stab.z },
        { x: stabRoot.x - stabRoot.chord, y: -stab.z },
      ],
    },
    { kind: 'fuselage', points: symmetric(half) },
    {
      kind: 'fin',
      points: [
        { x: tailX + length * 0.08, y: 0 },
        { x: tailX + length * 0.05, y: radius * 0.16 },
        { x: tailX, y: radius * 0.12 },
        { x: tailX, y: -radius * 0.12 },
        { x: tailX + length * 0.05, y: -radius * 0.16 },
      ],
    },
    {
      // The tail rotor on the port side of the fin, its disc edge-on.
      kind: 'rotor',
      center: tailHub,
      rx: tailRotor,
      ry: 0.12,
      blades: blades(tailHub, tailRotor, 0, 0.2, [Math.PI / 2]),
    },
    {
      kind: 'rotor',
      center: { x: rotorX, y: 0 },
      rx: span / 2,
      ry: span / 2,
      blades: blades({ x: rotorX, y: 0 }, span / 2, span / 2, span * 0.024, [
        Math.PI / 4,
        (3 * Math.PI) / 4,
      ]),
    },
  ];
}

/** The parts of a type from above, in paint order. */
export function buildAircraftPlan(type: AircraftType): AircraftPlanPart[] {
  const family = aircraftFamily(type);
  if (family === 'helicopter') return helicopterPlan(type);
  const plan = families[family];
  const { lengthM: length, spanM: span } = type;
  const halfSpan = span / 2;
  const { radius } = aircraftLayout(type);
  const highWing = type.id === 'AT76' || type.id === 'DH8D';
  const tTail = type.engines.mount === 'rear' || highWing;
  const sweep = sweepDeg[type.id] ?? plan.wing.sweepDeg;
  const wing: AircraftPlanPart = {
    kind: 'wing',
    points: surface(length, halfSpan, plan.wing, sweep, wingtipKind(type)),
  };
  // A T-tail sits on the fin's top, further back than one on the fuselage.
  const tailSurface = tTail ? plan.tailplane : { ...plan.tailplane, le: plan.tailplane.le - 0.02 };
  const tailplane: AircraftPlanPart = {
    kind: 'tailplane',
    points: surface(length, halfSpan, tailSurface, tailSurface.sweepDeg),
  };
  const leAt = (y: number) =>
    length / 2 - plan.wing.le * length - y * Math.tan((sweep * Math.PI) / 180);
  const { at, length: engineFraction, radius: engineRadiusFraction } = plan.engines;
  const engineLength = engineFraction * length,
    engineRadius = engineRadiusFraction * length;
  const sides = [1, -1];
  const parts: AircraftPlanPart[] = [];
  const propellers: AircraftPlanPart[] = [];
  const engines: AircraftPlanPart[] = [];
  if (family === 'turboprop') {
    const propRadius = span * 0.075;
    for (const station of at)
      for (const side of sides) {
        const y = station * halfSpan * side;
        const front = leAt(Math.abs(y)) + 0.11 * length;
        engines.push({
          kind: 'engine',
          points: propNacelle(front, y, engineLength, engineRadius),
        });
        const center = { x: front - 0.03 * engineLength, y };
        propellers.push({
          kind: 'propeller',
          center,
          rx: propRadius * 0.08,
          ry: propRadius,
          blades: blades(center, propRadius * 0.05, propRadius, propRadius * 0.12, [0]),
        });
      }
  } else if (type.engines.mount === 'rear') {
    const cx = length / 2 - at[0]! * length;
    const y = radius + engineRadius * 1.35;
    for (const side of sides) {
      engines.push({
        // The pylon from the fuselage side.
        kind: 'wing',
        points: [
          { x: cx + engineLength * 0.15, y: 0 },
          { x: cx + engineLength * 0.05, y: y * side },
          { x: cx - engineLength * 0.3, y: y * side },
          { x: cx - engineLength * 0.3, y: 0 },
        ],
      });
      engines.push({ kind: 'engine', points: nacelle(cx, y * side, engineLength, engineRadius) });
    }
  } else {
    for (const station of at)
      for (const side of sides) {
        const y = station * halfSpan;
        // The intake hangs well ahead of the leading edge, the nozzle under the wing.
        const cx = leAt(y) + engineLength * 0.12;
        parts.push({ kind: 'engine', points: nacelle(cx, y * side, engineLength, engineRadius) });
      }
  }
  const [finLE, finEnd] = plan.fin;
  const finX = length / 2 - finLE * length,
    finEndX = length / 2 - finEnd * length;
  const finWidth = radius * 0.16;
  const fin: AircraftPlanPart = {
    kind: 'fin',
    points: [
      { x: finX, y: 0 },
      { x: finX - (finX - finEndX) * 0.25, y: finWidth },
      { x: finEndX, y: finWidth * 0.35 },
      { x: finEndX, y: -finWidth * 0.35 },
      { x: finX - (finX - finEndX) * 0.25, y: -finWidth },
    ],
  };
  const body: AircraftPlanPart = { kind: 'fuselage', points: fuselage(length, radius, plan) };
  if (!highWing) parts.push(wing);
  if (!tTail) parts.push(tailplane);
  parts.push(body);
  if (highWing) parts.push(wing);
  parts.push(...engines, fin);
  if (tTail) parts.push(tailplane);
  parts.push(...propellers);
  return parts;
}

const plans = new Map<string, AircraftPlanPart[]>();
/** A type's plan, built once. */
export function aircraftPlan(type: AircraftType) {
  let parts = plans.get(type.id);
  if (!parts) plans.set(type.id, (parts = buildAircraftPlan(type)));
  return parts;
}

/** True when a point in the aircraft's local metres lies on its plan: a surface, a nacelle or
 * the fuselage (at least `bodyHalfWidthM` either side of the axis and `endMarginM` past the nose
 * and tail, so a click on a stand's point, where a parked nose stops, still finds it), or a
 * helicopter's main rotor disc. */
export function planHolds(type: AircraftType, local: Vec2, bodyHalfWidthM = 1.5, endMarginM = 0.5) {
  if (Math.abs(local.x) <= type.lengthM / 2 + endMarginM && Math.abs(local.y) <= bodyHalfWidthM)
    return true;
  for (const part of aircraftPlan(type)) {
    if ('points' in part) {
      if (pointInPolygon(local, [...part.points, part.points[0]!])) return true;
    } else if (part.kind === 'rotor' && part.rx === part.ry) {
      const dx = local.x - part.center.x,
        dy = local.y - part.center.y;
      if (dx * dx + dy * dy <= part.rx * part.rx) return true;
    }
  }
  return false;
}
