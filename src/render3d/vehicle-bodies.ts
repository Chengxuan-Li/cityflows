import {
  archBottom,
  curve,
  Kit,
  paint,
  stationsOf,
  type Section,
  type SectionPoint,
  type V3,
  type WheelSpec,
} from './vehicle-kit';

/** TASK-533: the road vehicles' bodies, in metres (see vehicle-kit.ts for the frame). Every body
 * is a loft of one parametric section: a floor, wheel-well liners where an arch cuts the side,
 * the side from its bottom edge to the belt line, then the glasshouse (windows, rail, rounded
 * roof edge, crowned roof) where a roof line is given, else the bonnet or deck closing over the
 * belt. Windows, pillars, windscreens and rear glass are the section's bands painted over
 * station intervals, so the glass follows the body exactly; lamps, plates, grilles, doors and
 * door seams are thin decals on the end faces and sides. */

export type Detail = 'near' | 'mid';

const band = { under: 0, sill: 1, body: 2, side: 3, rail: 4, roof: 5, side2: 6, deck: 7 } as const;

type Range = readonly [number, number];
type Axle = {
  x: number;
  radius: number;
  width: number;
  rim?: number;
  spokes?: number;
  dish?: number;
};
type EndDecal = {
  z: Range;
  y: Range;
  p: number;
  mirrored?: boolean;
  proud?: number;
  near?: boolean;
};
type SideDecal = {
  x: Range;
  y: Range;
  p: number;
  kerb?: boolean;
  side?: 1 | -1;
  proud?: number;
  near?: boolean;
};

type BodySpec = {
  /** The loft's extent along the vehicle. */
  span: Range;
  /** Half width at the widest. */
  half: number;
  /** Axles whose arches cut this body's sides. */
  arches: readonly Axle[];
  archGap: number;
  sill: readonly Range[];
  edge: readonly Range[];
  roof?: readonly Range[];
  crown: number;
  bonnetCrown?: number;
  /** Half width at the roof edge. */
  top: number;
  /** The window top below the roof edge, and its highest point. */
  rail: number;
  windowTop?: number;
  roofRound: number;
  /** Half width at the side's bottom edge and at the belt, as shares of the widest. */
  tuck?: number;
  beltIn?: number;
  /** Inboard extent of the wheel-well liner from the side. */
  liner: number;
  plan: { front: number; frontRun: number; rear: number; rearRun: number };
  /** Rows between the belt and the window top (a double-decker's decks). */
  rows?: readonly (readonly [number, number])[];
  windows: readonly Range[];
  windows2?: readonly Range[];
  blackPillars?: readonly Range[];
  /** Glass in the roof band: windscreens and rear windows. */
  glass: readonly Range[];
  bed?: Range;
  /** The lower side band: painted `sillPaint` along the body, trim beyond the bumpers. */
  bumpers: Range;
  sillPaint?: number;
  railPaint?: number;
  caps?: { rear?: number; front?: number };
};

const inside = (ranges: readonly Range[] | undefined, x0: number, x1: number) =>
  !!ranges?.some(([a, b]) => x0 >= a - 1e-6 && x1 <= b + 1e-6);

function sectionOf(s: BodySpec, detail: Detail): Section {
  const near = detail === 'near';
  const [x0, x1] = s.span;
  const edge = curve(s.edge),
    sill = curve(s.sill);
  const roof = s.roof && curve(s.roof);
  const roofFrom = s.roof?.[0]![0] ?? Infinity,
    roofTo = s.roof?.at(-1)![0] ?? -Infinity;
  const roofTop = s.roof ? Math.max(...s.roof.map(([, y]) => y)) : 0;
  const bottom = archBottom(
    sill,
    s.arches.map(({ x, radius }) => ({ x, radius: radius + s.archGap, centre: radius })),
  );
  const tuck = s.tuck ?? 0.94,
    beltIn = s.beltIn ?? 0.955,
    rr = s.roofRound;
  // A rounded roof edge gets its own row where it is big enough to show.
  const rounded = near && rr >= 0.05;
  const shoulderRow = near || rr >= 0.05;
  const halfAt = (x: number) => {
    const front = Math.min(1, Math.max(0, (x - (x1 - s.plan.frontRun)) / s.plan.frontRun));
    const rear = Math.min(1, Math.max(0, (x0 + s.plan.rearRun - x) / s.plan.rearRun));
    return s.half * (1 - (1 - s.plan.front) * front ** 2 - (1 - s.plan.rear) * rear ** 2);
  };
  return (x) => {
    const hw = halfAt(x);
    const f = sill(x),
      b = bottom(x),
      e = edge(x);
    const g = roof && x >= roofFrom - 1e-6 && x <= roofTo + 1e-6 ? Math.max(e, roof(x)) : e;
    const belt = hw * beltIn,
      topZ = (s.top * hw) / s.half;
    const zg = (y: number) =>
      belt + (topZ - belt) * Math.min(1, Math.max(0, (y - e) / Math.max(1e-6, roofTop - e)));
    const zIn = hw - s.liner;
    const points: SectionPoint[] = [
      [f, 0, band.under],
      [f, zIn, band.under],
      [Math.max(b, f), zIn, band.under],
      [b, hw * tuck, band.sill],
      [b + 0.12 * (e - b), hw * 0.99, band.body],
    ];
    if (near) points.push([b + 0.5 * (e - b), hw, band.body], [e - 0.04, hw * 0.99, band.body]);
    points.push([e, belt, band.side]);
    if (g > e + 1e-4) {
      const wt = Math.max(e, Math.min(g - s.rail, s.windowTop ?? Infinity));
      for (const [y, rowBand] of s.rows ?? []) {
        const yy = Math.min(Math.max(y, e), wt);
        points.push([yy, zg(yy), rowBand]);
      }
      const shoulder = Math.max(wt, g - rr);
      points.push([wt, zg(wt), band.rail]);
      if (shoulderRow) points.push([shoulder, zg(g), band.roof]);
      if (rounded) points.push([g - 0.3 * rr, zg(g) - 0.3 * rr, band.roof]);
      points.push([g, zg(g) - rr, band.roof]);
      if (near) points.push([g + 0.7 * s.crown, 0.55 * (zg(g) - rr), band.roof]);
      points.push([g + s.crown, 0, band.roof]);
    } else {
      const crown = s.bonnetCrown ?? 0.025;
      for (const [, rowBand] of s.rows ?? []) points.push([e, belt, rowBand]);
      points.push([e, belt, band.rail]);
      if (shoulderRow) points.push([e, belt, band.roof]);
      if (rounded) points.push([e, belt, band.roof]);
      points.push([e, belt - rr, band.roof]);
      if (near) points.push([e + 0.7 * crown, 0.55 * (belt - rr), band.roof]);
      points.push([e + crown, 0, band.roof]);
    }
    return points;
  };
}

/** Lofts a body and returns its section, for the decals that follow it. */
function body(kit: Kit, s: BodySpec, detail: Detail) {
  const near = detail === 'near';
  const section = sectionOf(s, detail);
  const [x0, x1] = s.span;
  const rounding = near ? [1, 0.5, 0.18] : [1, 0.3];
  const within = (x: number) => x >= x0 && x <= x1;
  const roof = s.roof ?? [];
  const required = [
    x0,
    x1,
    ...(roof.length ? [roof[0]![0], roof.at(-1)![0]] : []),
    ...[s.windows, s.windows2 ?? [], s.blackPillars ?? [], s.glass, s.bed ? [s.bed] : []].flat(2),
  ].filter(within);
  const optional = [
    ...rounding.map((t) => x1 - t * s.plan.frontRun),
    ...rounding.map((t) => x0 + t * s.plan.rearRun),
    ...[s.edge, roof, near ? s.sill : []].flatMap((points) => points.map(([x]) => x)),
  ].filter(within);
  const stations = stationsOf(
    required,
    optional,
    s.arches.map(({ x, radius }) => ({ x, radius: radius + s.archGap })),
    near ? 7 : 4,
    near ? 0.6 : 1.5,
    near ? 0.12 : 0.3,
  ).filter(within);
  const hasArch = (from: number, to: number) =>
    s.arches.some(
      ({ x, radius }) => to > x - radius - s.archGap - 0.01 && from < x + radius + s.archGap + 0.01,
    );
  kit.loft(
    stations,
    section,
    (b, from, to) => {
      switch (b) {
        case band.under:
          // The wheel wells' liners, near only; the floor is never seen.
          return near && hasArch(from, to) ? paint.trim : -1;
        case band.sill:
          return to <= s.bumpers[0] + 1e-6 || from >= s.bumpers[1] - 1e-6
            ? paint.trim
            : (s.sillPaint ?? paint.body);
        case band.side:
          return inside(s.windows, from, to)
            ? paint.glass
            : inside(s.blackPillars, from, to)
              ? paint.trim
              : paint.body;
        case band.side2:
          return inside(s.windows2, from, to) ? paint.glass : paint.body;
        case band.rail:
          return s.railPaint ?? paint.body;
        case band.roof:
          return inside(s.glass, from, to)
            ? paint.glass
            : s.bed && inside([s.bed], from, to)
              ? paint.trim
              : paint.body;
        default:
          return paint.body;
      }
    },
    { rear: s.caps?.rear ?? paint.body, front: s.caps?.front ?? paint.body },
  );
  return section;
}

function endDecals(
  kit: Kit,
  x: number,
  outward: 1 | -1,
  decals: readonly EndDecal[],
  detail: Detail,
) {
  for (const d of decals)
    if (!d.near || detail === 'near')
      kit.endDecal(x + outward * (0.003 + (d.proud ?? 0)), outward, d.z, d.y, d.p, d.mirrored);
}

function sideDecals(kit: Kit, section: Section, decals: readonly SideDecal[], detail: Detail) {
  for (const d of decals)
    if (!d.near || detail === 'near')
      kit.sideDecal(section, d.x, d.y, d.p, {
        side: d.side,
        kerb: d.kerb,
        proud: 0.004 + (d.proud ?? 0),
      });
}

function wheels(kit: Kit, axles: readonly Axle[], face: number, detail: Detail) {
  for (const a of axles) {
    const spec: WheelSpec = {
      radius: a.radius,
      width: a.width,
      rim: a.rim,
      dish: a.dish,
      sides: detail === 'near' ? (a.spokes ? 15 : 16) : 8,
      spokes: detail === 'near' ? a.spokes : 0,
    };
    kit.wheel(a.x, face, spec);
  }
}

/** Side mirrors: a housing on each side, the glass facing back. */
function mirrors(kit: Kit, x: Range, y: Range, z: Range, housing: number) {
  kit.box(x, y, z, housing, 'xXyYZ');
  kit.box(x, y, [-z[1], -z[0]], housing, 'xXyYz');
  kit.endDecal(
    x[0] - 0.003,
    -1,
    [z[0] + 0.02, z[1] - 0.015],
    [y[0] + 0.02, y[1] - 0.02],
    paint.glass,
    true,
  );
}

/** Door mirrors at the base of the A-pillar: a wedge housing (deep at the arm, shallower at its
 * outer end, its top and bottom drawn in towards the front) on a short arm from the door, the
 * glass facing back. `back` is the glass's x, `y` the housing's bottom, `body` the door's half
 * width there and `reach` how far the housing stands beyond it. */
function doorMirrors(
  kit: Kit,
  {
    back,
    y,
    body,
    reach,
    width = 0.22,
    height = 0.13,
    depth = 0.1,
    housing = paint.body,
    near = true,
  }: {
    back: number;
    y: number;
    body: number;
    reach: number;
    width?: number;
    height?: number;
    depth?: number;
    housing?: number;
    near?: boolean;
  },
) {
  const outer = body + reach,
    inner = outer - width;
  for (const s of [1, -1] as const) {
    const z = (v: number) => s * v;
    // Back face (x = back) is the full rectangle; the front face is drawn in.
    const b = (zz: number, yy: number): V3 => [back, yy, z(zz)];
    const frontDepth = (zz: number) => depth * (zz === inner ? 1 : 0.62);
    const f = (zz: number, yy: number, inset: number): V3 => [
      back + frontDepth(zz),
      yy + inset,
      z(zz),
    ];
    const top = y + height,
      tuck = height * 0.18;
    const bi0 = b(inner, y),
      bi1 = b(inner, top),
      bo0 = b(outer, y),
      bo1 = b(outer, top);
    const fi0 = f(inner, y, tuck),
      fi1 = f(inner, top, -tuck * 0.5),
      fo0 = f(outer, y, tuck * 1.6),
      fo1 = f(outer, top, -tuck);
    const g = kit.group();
    kit.quad(fi0, fo0, fo1, fi1, housing, g, 0, [1, 0, 0]);
    kit.quad(bi1, bo1, fo1, fi1, housing, g, 0, [0.3, 1, 0]);
    kit.quad(bi0, fi0, fo0, bo0, housing, g, 0, [0.3, -1, 0]);
    kit.quad(bo0, fo0, fo1, bo1, housing, g, 0, [0.2, 0, s]);
    kit.quad(bi0, bi1, fi1, fi0, housing, 0, 0, [0, 0, -s]);
    kit.quad(bi0, bo0, bo1, bi1, paint.trim, 0, 0, [-1, 0, 0]);
    if (near) {
      const e = 0.018;
      kit.quad(
        [back - 0.004, y + e, z(inner + e)],
        [back - 0.004, y + e, z(outer - e)],
        [back - 0.004, top - e, z(outer - e)],
        [back - 0.004, top - e, z(inner + e)],
        paint.glass,
        0,
        0,
        [-1, 0, 0],
      );
    }
    // The arm: a short flat stalk from the door to the housing, low on the housing.
    const ax: Range = [back + depth * 0.25, back + depth * 0.75];
    const ay: Range = [y + height * 0.12, y + height * 0.42];
    kit.box(
      ax,
      ay,
      s > 0 ? [body - 0.05, inner + 0.005] : [-inner - 0.005, -body + 0.05],
      housing,
      'xXyY',
    );
  }
}

/** Door seams: a thin dark line per x over the given heights. */
const seams = (xs: readonly number[], y: Range, extra: Partial<SideDecal> = {}): SideDecal[] =>
  xs.map((x) => ({ x: [x - 0.0045, x + 0.0045], y, p: paint.trim, near: true, ...extra }));

// --- Cars: 4.5 x 1.8 x 1.5 m, the class's size. ---------------------------------------------

type CarSpec = {
  axles: readonly [number, number];
  radius: number;
  body: Omit<
    BodySpec,
    'span' | 'half' | 'arches' | 'archGap' | 'liner' | 'bumpers' | 'rail' | 'roofRound'
  > &
    Partial<Pick<BodySpec, 'rail' | 'roofRound'>>;
  front: readonly EndDecal[];
  rear: readonly EndDecal[];
  side: readonly SideDecal[];
  /** The mirror glass's x and the housing's bottom, at the beltline by the A-pillar. */
  mirror: { back: number; y: number };
  roofRails?: { x: Range; y: Range; z: number };
};

const carLength = 4.5,
  carHalf = 0.9;

/** Lamps, plate and grille shared by the cars, with the heights each car sets. */
function carFront(head: Range, grille: Range, plate: number, wide = 0.36): EndDecal[] {
  return [
    { z: [0.43, 0.75], y: head, p: paint.head, mirrored: true },
    {
      z: [0.41, 0.45],
      y: [head[0] - 0.035, head[0] - 0.005],
      p: paint.amber,
      mirrored: true,
      near: true,
    },
    { z: [-wide, wide], y: grille, p: paint.trim },
    { z: [-0.26, 0.26], y: [plate - 0.055, plate + 0.055], p: paint.plate, proud: 0.002 },
  ];
}
function carRear(tail: Range, plate: number, z: Range = [0.48, 0.76]): EndDecal[] {
  return [
    { z, y: tail, p: paint.tail, mirrored: true },
    {
      z: [z[0], z[0] + 0.1],
      y: [tail[0], tail[0] + 0.03],
      p: paint.head,
      mirrored: true,
      near: true,
    },
    { z: [-0.26, 0.26], y: [plate - 0.055, plate + 0.055], p: paint.plate },
    { z: [-0.66, 0.66], y: [0.3, 0.36], p: paint.trim, near: true },
  ];
}
/** The head and tail lamps' wrap onto the corners. */
const lampWraps = (head: Range, tail: Range, length = carLength): SideDecal[] => [
  { x: [length - 0.13, length - 0.012], y: head, p: paint.head },
  { x: [0.012, 0.13], y: tail, p: paint.tail },
];

const carSpecs = {
  sedan: {
    axles: [0.9, 3.6],
    radius: 0.315,
    body: {
      sill: [
        [0, 0.3],
        [0.3, 0.2],
        [0.55, 0.17],
        [3.95, 0.17],
        [4.25, 0.2],
        [4.5, 0.26],
      ],
      edge: [
        [0, 0.86],
        [0.05, 0.95],
        [0.18, 0.995],
        [0.62, 1.0],
        [3.0, 0.965],
        [3.55, 0.9],
        [4.1, 0.83],
        [4.38, 0.76],
        [4.5, 0.67],
      ],
      roof: [
        [0.62, 1.0],
        [1.25, 1.43],
        [1.55, 1.465],
        [1.85, 1.475],
        [2.05, 1.47],
        [2.2, 1.455],
        [3.0, 0.965],
      ],
      crown: 0.025,
      top: 0.66,
      plan: { front: 0.86, frontRun: 0.42, rear: 0.88, rearRun: 0.32 },
      windows: [
        [1.32, 1.98],
        [2.07, 3.0],
      ],
      blackPillars: [[1.98, 2.07]],
      glass: [
        [0.62, 1.25],
        [2.2, 3.0],
      ],
    },
    front: carFront([0.57, 0.64], [0.42, 0.56], 0.35),
    rear: carRear([0.8, 0.9], 0.62),
    side: [...lampWraps([0.57, 0.64], [0.8, 0.9]), ...seams([1.3, 2.02, 3.15], [0.22, 0.95])],
    mirror: { back: 2.8, y: 0.97 },
  },
  hatchback: {
    axles: [0.82, 3.6],
    radius: 0.31,
    body: {
      sill: [
        [0, 0.32],
        [0.25, 0.21],
        [0.5, 0.17],
        [3.95, 0.17],
        [4.25, 0.2],
        [4.5, 0.26],
      ],
      edge: [
        [0, 0.9],
        [0.04, 0.97],
        [0.12, 1.03],
        [0.5, 1.03],
        [3.0, 0.97],
        [3.55, 0.91],
        [4.1, 0.84],
        [4.38, 0.77],
        [4.5, 0.68],
      ],
      roof: [
        [0.12, 1.03],
        [0.36, 1.44],
        [0.6, 1.465],
        [1.4, 1.475],
        [2.05, 1.47],
        [2.22, 1.455],
        [3.0, 0.97],
      ],
      crown: 0.025,
      top: 0.67,
      plan: { front: 0.86, frontRun: 0.42, rear: 0.9, rearRun: 0.22 },
      windows: [
        [0.8, 1.16],
        [1.26, 1.98],
        [2.07, 3.0],
      ],
      blackPillars: [
        [1.98, 2.07],
        [1.16, 1.26],
      ],
      glass: [
        [0.12, 0.36],
        [2.22, 3.0],
      ],
    },
    front: carFront([0.58, 0.65], [0.43, 0.57], 0.36, 0.34),
    rear: carRear([0.76, 0.9], 0.62, [0.5, 0.78]),
    side: [...lampWraps([0.58, 0.65], [0.76, 0.9]), ...seams([1.23, 2.02, 3.15], [0.22, 0.98])],
    mirror: { back: 2.8, y: 0.98 },
  },
  estate: {
    axles: [0.9, 3.6],
    radius: 0.315,
    body: {
      sill: [
        [0, 0.3],
        [0.3, 0.2],
        [0.55, 0.17],
        [3.95, 0.17],
        [4.25, 0.2],
        [4.5, 0.26],
      ],
      edge: [
        [0, 0.88],
        [0.05, 0.96],
        [0.16, 1.01],
        [0.5, 1.01],
        [3.0, 0.965],
        [3.55, 0.9],
        [4.1, 0.83],
        [4.38, 0.76],
        [4.5, 0.67],
      ],
      roof: [
        [0.16, 1.01],
        [0.32, 1.41],
        [0.5, 1.43],
        [1.6, 1.44],
        [2.05, 1.435],
        [2.2, 1.42],
        [3.0, 0.965],
      ],
      crown: 0.02,
      top: 0.66,
      plan: { front: 0.86, frontRun: 0.42, rear: 0.9, rearRun: 0.24 },
      windows: [
        [0.5, 1.2],
        [1.3, 1.98],
        [2.07, 3.0],
      ],
      blackPillars: [
        [1.98, 2.07],
        [1.2, 1.3],
      ],
      glass: [
        [0.16, 0.32],
        [2.2, 3.0],
      ],
    },
    front: carFront([0.57, 0.64], [0.42, 0.56], 0.35),
    rear: carRear([0.78, 0.92], 0.62, [0.5, 0.78]),
    side: [...lampWraps([0.57, 0.64], [0.78, 0.92]), ...seams([1.28, 2.02, 3.15], [0.22, 0.95])],
    mirror: { back: 2.8, y: 0.97 },
    roofRails: { x: [0.45, 2.15], y: [1.445, 1.5], z: 0.56 },
  },
  suv: {
    axles: [0.86, 3.6],
    radius: 0.345,
    body: {
      sill: [
        [0, 0.38],
        [0.3, 0.27],
        [0.55, 0.23],
        [3.95, 0.23],
        [4.25, 0.27],
        [4.5, 0.32],
      ],
      edge: [
        [0, 0.95],
        [0.05, 1.01],
        [0.18, 1.05],
        [0.5, 1.05],
        [3.0, 1.02],
        [3.6, 0.98],
        [4.15, 0.93],
        [4.4, 0.88],
        [4.5, 0.8],
      ],
      roof: [
        [0.18, 1.05],
        [0.3, 1.41],
        [0.5, 1.43],
        [1.6, 1.44],
        [2.2, 1.435],
        [2.4, 1.42],
        [3.0, 1.02],
      ],
      crown: 0.02,
      top: 0.7,
      tuck: 0.95,
      plan: { front: 0.9, frontRun: 0.36, rear: 0.92, rearRun: 0.24 },
      windows: [
        [0.48, 1.22],
        [1.3, 1.98],
        [2.07, 3.0],
      ],
      blackPillars: [
        [1.98, 2.07],
        [1.22, 1.3],
      ],
      glass: [
        [0.18, 0.3],
        [2.4, 3.0],
      ],
      sillPaint: paint.trim,
    },
    front: carFront([0.66, 0.75], [0.46, 0.64], 0.38, 0.4),
    rear: carRear([0.82, 0.96], 0.66, [0.52, 0.8]),
    side: [...lampWraps([0.66, 0.75], [0.82, 0.96]), ...seams([1.28, 2.02, 3.15], [0.3, 1.0])],
    mirror: { back: 2.8, y: 1.02 },
    roofRails: { x: [0.45, 2.25], y: [1.445, 1.5], z: 0.6 },
  },
  pickup: {
    axles: [0.92, 3.62],
    radius: 0.35,
    body: {
      sill: [
        [0, 0.42],
        [0.25, 0.3],
        [0.5, 0.27],
        [3.95, 0.27],
        [4.25, 0.3],
        [4.5, 0.36],
      ],
      edge: [
        [0, 1.0],
        [0.03, 1.05],
        [1.5, 1.05],
        [2.95, 1.04],
        [3.6, 1.0],
        [4.2, 0.97],
        [4.42, 0.93],
        [4.5, 0.86],
      ],
      roof: [
        [1.5, 1.05],
        [1.56, 1.44],
        [1.75, 1.475],
        [2.3, 1.475],
        [2.45, 1.465],
        [2.95, 1.04],
      ],
      crown: 0.025,
      bonnetCrown: 0.012,
      top: 0.7,
      tuck: 0.96,
      plan: { front: 0.92, frontRun: 0.3, rear: 0.96, rearRun: 0.1 },
      windows: [
        [1.62, 1.96],
        [2.05, 2.95],
      ],
      blackPillars: [[1.96, 2.05]],
      glass: [
        [1.5, 1.56],
        [2.45, 2.95],
      ],
      bed: [0.03, 1.5],
    },
    front: [
      { z: [0.46, 0.8], y: [0.72, 0.82], p: paint.head, mirrored: true },
      { z: [-0.44, 0.44], y: [0.5, 0.8], p: paint.trim },
      { z: [-0.153, 0.153], y: [0.38, 0.46], p: paint.plate, proud: 0.002 },
      { z: [-0.84, 0.84], y: [0.36, 0.47], p: paint.metal, near: true },
    ],
    rear: [
      { z: [0.74, 0.85], y: [0.74, 1.0], p: paint.tail, mirrored: true },
      { z: [-0.153, 0.153], y: [0.55, 0.63], p: paint.plate },
      { z: [-0.86, 0.86], y: [0.38, 0.48], p: paint.metal, near: true },
      { z: [-0.6, 0.6], y: [0.98, 1.0], p: paint.trim, near: true },
    ],
    side: [
      ...lampWraps([0.72, 0.82], [0.74, 1.0]),
      ...seams([1.52], [0.3, 1.04]),
      ...seams([2.0, 3.12], [0.3, 1.0]),
    ],
    mirror: { back: 2.76, y: 1.04 },
  },
} satisfies Record<string, CarSpec>;

export type CarName = keyof typeof carSpecs;

export function buildCar(name: CarName, detail: Detail) {
  const spec: CarSpec = carSpecs[name];
  const kit = new Kit();
  const axles = spec.axles.map((x) => ({
    x,
    radius: spec.radius,
    width: 0.205,
    rim: 0.6,
    spokes: 5,
  }));
  const section = body(
    kit,
    {
      rail: 0.07,
      roofRound: 0.015,
      ...spec.body,
      span: [0, carLength],
      half: carHalf,
      arches: axles,
      archGap: 0.045,
      liner: 0.3,
      bumpers: [0.32, carLength - 0.32],
    },
    detail,
  );
  endDecals(kit, carLength, 1, spec.front, detail);
  endDecals(kit, 0, -1, spec.rear, detail);
  sideDecals(kit, section, spec.side, detail);
  wheels(kit, axles, carHalf - 0.03, detail);
  if (spec.roofRails)
    for (const s of [1, -1]) {
      const { x, y, z } = spec.roofRails;
      kit.box(
        x,
        y,
        s > 0 ? [z - 0.016, z + 0.016] : [-z - 0.016, -z + 0.016],
        paint.metal,
        'xXYzZ',
      );
    }
  kit.endBody();
  doorMirrors(kit, { ...spec.mirror, body: carHalf - 0.02, reach: 0.2, near: detail === 'near' });
  return kit.finish(name, carLength, 1.5, 1.8);
}

// --- The panel van: 5.5 x 2.0 x 2.2 m. ------------------------------------------------------

export function buildVan(detail: Detail) {
  const kit = new Kit();
  const length = 5.5,
    half = 1;
  const axles: Axle[] = [
    { x: 1.0, radius: 0.34, width: 0.215, rim: 0.56 },
    { x: 4.55, radius: 0.34, width: 0.215, rim: 0.56 },
  ];
  const section = body(
    kit,
    {
      span: [0, length],
      half,
      arches: axles,
      archGap: 0.05,
      sill: [
        [0, 0.44],
        [0.3, 0.37],
        [0.6, 0.35],
        [4.9, 0.35],
        [5.2, 0.38],
        [5.5, 0.42],
      ],
      edge: [
        [0, 1.08],
        [4.62, 1.15],
        [5.0, 1.07],
        [5.3, 1.0],
        [5.45, 0.94],
        [5.5, 0.88],
      ],
      roof: [
        [0, 2.12],
        [3.9, 2.12],
        [4.06, 2.07],
        [4.62, 1.15],
      ],
      crown: 0.08,
      bonnetCrown: 0.03,
      top: 0.92,
      rail: 0.1,
      roofRound: 0.08,
      tuck: 0.96,
      beltIn: 0.975,
      liner: 0.32,
      plan: { front: 0.88, frontRun: 0.38, rear: 0.96, rearRun: 0.12 },
      windows: [[3.74, 4.62]],
      glass: [[4.06, 4.62]],
      bumpers: [0.2, 5.25],
    },
    detail,
  );
  endDecals(
    kit,
    length,
    1,
    [
      { z: [0.5, 0.86], y: [0.74, 0.86], p: paint.head, mirrored: true },
      { z: [-0.46, 0.46], y: [0.56, 0.84], p: paint.trim },
      { z: [-0.26, 0.26], y: [0.46, 0.57], p: paint.plate, proud: 0.002 },
      { z: [0.46, 0.5], y: [0.74, 0.86], p: paint.amber, mirrored: true, near: true },
    ],
    detail,
  );
  endDecals(
    kit,
    0,
    -1,
    [
      { z: [0.84, 0.95], y: [0.52, 1.12], p: paint.tail, mirrored: true },
      { z: [-0.006, 0.006], y: [0.5, 2.0], p: paint.trim },
      { z: [0.1, 0.76], y: [1.46, 1.96], p: paint.glass, mirrored: true },
      { z: [-0.26, 0.26], y: [0.5, 0.61], p: paint.plate },
      { z: [0.03, 0.12], y: [1.2, 1.25], p: paint.trim, near: true },
    ],
    detail,
  );
  sideDecals(
    kit,
    section,
    [
      { x: [5.38, 5.488], y: [0.74, 0.86], p: paint.head },
      { x: [0.012, 0.1], y: [0.52, 1.12], p: paint.tail },
      // The sliding door, on the kerb side.
      { x: [2.38, 2.392], y: [0.46, 1.98], p: paint.trim, kerb: true },
      { x: [3.662, 3.674], y: [0.46, 1.98], p: paint.trim, kerb: true },
      { x: [2.38, 3.674], y: [1.968, 1.98], p: paint.trim, kerb: true },
      { x: [0.35, 2.38], y: [1.6, 1.614], p: paint.trim, kerb: true },
      { x: [3.42, 3.56], y: [1.18, 1.23], p: paint.trim, kerb: true, near: true },
      ...seams([3.74], [0.46, 1.98], { near: false }),
      ...seams([4.6], [1.0, 1.98]),
      { x: [3.82, 3.95], y: [1.18, 1.22], p: paint.trim, near: true },
    ],
    detail,
  );
  wheels(kit, axles, half - 0.03, detail);
  kit.endBody();
  doorMirrors(kit, {
    back: 4.46,
    y: 1.2,
    body: half - 0.02,
    reach: 0.2,
    width: 0.2,
    height: 0.24,
    depth: 0.11,
    housing: paint.trim,
    near: detail === 'near',
  });
  return kit.finish('van', length, 2.2, 2);
}

// --- Buses: 12 x 2.55 m, 3.2 m single deck, 4.3 m double deck (the UK rule). ---------------

const busLength = 12,
  busHalf = 1.275;

/** A bus's window pillars, the doors on the kerb side and its mirrors. */
function busSides(
  doors: readonly Range[],
  decks: readonly Range[],
  mullions: readonly number[],
): SideDecal[] {
  const decals: SideDecal[] = [];
  for (const y of decks)
    for (const x of mullions) decals.push({ x: [x - 0.045, x + 0.045], y, p: paint.trim });
  const top = decks[0]![1] + 0.02;
  for (const [x0, x1] of doors) {
    const middle = (x0 + x1) / 2;
    decals.push(
      { x: [x0, x1], y: [0.3, top], p: paint.trim, kerb: true, proud: 0.003 },
      {
        x: [x0 + 0.05, middle - 0.012],
        y: [0.38, top - 0.07],
        p: paint.glass,
        kerb: true,
        proud: 0.006,
      },
      {
        x: [middle + 0.012, x1 - 0.05],
        y: [0.38, top - 0.07],
        p: paint.glass,
        kerb: true,
        proud: 0.006,
      },
    );
  }
  return decals;
}

export function buildBus(detail: Detail) {
  const kit = new Kit();
  const axles: Axle[] = [
    { x: 3.35, radius: 0.5, width: 0.58, rim: 0.5, dish: 0.08 },
    { x: 9.3, radius: 0.5, width: 0.3, rim: 0.5, dish: 0.06 },
  ];
  const belt = 1.15,
    windowTop = 2.58;
  const section = body(
    kit,
    {
      span: [0, busLength],
      half: busHalf,
      arches: axles,
      archGap: 0.04,
      sill: [
        [0, 0.42],
        [0.4, 0.33],
        [11.6, 0.3],
        [12, 0.34],
      ],
      edge: [
        [0, belt + 0.03],
        [12, belt],
      ],
      roof: [
        [0, 2.9],
        [12, 2.9],
      ],
      crown: 0.06,
      top: 1.235,
      rail: 2.9 - windowTop,
      roofRound: 0.14,
      tuck: 0.985,
      beltIn: 0.995,
      liner: 0.45,
      plan: { front: 0.9, frontRun: 0.24, rear: 0.93, rearRun: 0.2 },
      windows: [[0.55, busLength]],
      glass: [],
      bumpers: [0.25, 11.8],
      sillPaint: paint.shade,
    },
    detail,
  );
  endDecals(
    kit,
    busLength,
    1,
    [
      { z: [-1.08, 1.08], y: [0.88, windowTop + 0.02], p: paint.glass },
      { z: [-0.95, 0.95], y: [2.64, 2.86], p: paint.sign },
      { z: [-0.62, 0.62], y: [2.7, 2.8], p: paint.signText, proud: 0.002 },
      { z: [0.72, 1.02], y: [0.4, 0.58], p: paint.head, mirrored: true },
      { z: [-1.12, 1.12], y: [0.3, 0.37], p: paint.trim },
      { z: [-0.26, 0.26], y: [0.42, 0.53], p: paint.plate },
    ],
    detail,
  );
  endDecals(
    kit,
    0,
    -1,
    [
      { z: [-0.95, 0.95], y: [1.95, 2.72], p: paint.glass },
      { z: [-0.85, 0.85], y: [0.62, 1.55], p: paint.trim },
      { z: [-0.8, 0.8], y: [0.9, 0.93], p: paint.metal, proud: 0.002, near: true },
      { z: [-0.8, 0.8], y: [1.2, 1.23], p: paint.metal, proud: 0.002, near: true },
      { z: [0.92, 1.1], y: [0.45, 1.6], p: paint.tail, mirrored: true },
      { z: [-0.26, 0.26], y: [0.42, 0.53], p: paint.plate },
    ],
    detail,
  );
  sideDecals(
    kit,
    section,
    [
      { x: [11.86, 11.99], y: [0.4, 0.58], p: paint.head },
      { x: [0.01, 0.15], y: [0.45, 1.6], p: paint.tail },
      ...busSides(
        [
          [5.55, 6.85],
          [10.25, 11.55],
        ],
        [[belt, windowTop]],
        [1.9, 3.25, 4.6, 7.3, 8.65, 10.0],
      ),
    ],
    detail,
  );
  wheels(kit, axles, busHalf - 0.03, detail);
  kit.box([4.6, 8.4], [2.94, 3.2], [-0.85, 0.85], paint.roofKit, 'xXYzZ');
  if (detail === 'near') kit.box([2.2, 2.9], [2.94, 3.0], [-0.35, 0.35], paint.roofKit, 'xXYzZ');
  kit.endBody();
  mirrors(kit, [11.6, 11.78], [2.25, 2.6], [busHalf, busHalf + 0.18], paint.trim);
  return kit.finish('bus', busLength, 3.2, 2.55);
}

export const doubleDeckHeightM = 4.3;

export function buildDoubleDecker(detail: Detail) {
  const kit = new Kit();
  const axles: Axle[] = [
    { x: 3.6, radius: 0.5, width: 0.58, rim: 0.5, dish: 0.08 },
    { x: 9.45, radius: 0.5, width: 0.3, rim: 0.5, dish: 0.06 },
  ];
  const belt = 1.08,
    lowerTop = 2.02,
    upperBottom = 2.5,
    windowTop = 3.92;
  const section = body(
    kit,
    {
      span: [0, busLength],
      half: busHalf,
      arches: axles,
      archGap: 0.04,
      sill: [
        [0, 0.42],
        [0.4, 0.33],
        [11.6, 0.3],
        [12, 0.34],
      ],
      edge: [
        [0, belt + 0.03],
        [12, belt],
      ],
      roof: [
        [0, 4.2],
        [12, 4.2],
      ],
      crown: 0.1,
      top: 1.22,
      rail: 4.2 - windowTop,
      roofRound: 0.18,
      tuck: 0.985,
      beltIn: 0.995,
      liner: 0.45,
      plan: { front: 0.9, frontRun: 0.24, rear: 0.93, rearRun: 0.2 },
      rows: [
        [lowerTop, band.deck],
        [upperBottom, band.side2],
      ],
      windows: [[0.5, busLength]],
      windows2: [[0.25, busLength]],
      glass: [],
      bumpers: [0.25, 11.8],
      sillPaint: paint.shade,
    },
    detail,
  );
  endDecals(
    kit,
    busLength,
    1,
    [
      { z: [-1.08, 1.08], y: [0.86, lowerTop], p: paint.glass },
      { z: [-1.0, 1.0], y: [2.08, 2.42], p: paint.sign },
      { z: [-0.7, 0.7], y: [2.17, 2.33], p: paint.signText, proud: 0.002 },
      { z: [-1.1, 1.1], y: [upperBottom, windowTop], p: paint.glass },
      { z: [-0.03, 0.03], y: [upperBottom, windowTop], p: paint.trim, proud: 0.002 },
      { z: [0.72, 1.02], y: [0.4, 0.58], p: paint.head, mirrored: true },
      { z: [-1.12, 1.12], y: [0.3, 0.37], p: paint.trim },
      { z: [-0.26, 0.26], y: [0.42, 0.53], p: paint.plate },
    ],
    detail,
  );
  endDecals(
    kit,
    0,
    -1,
    [
      { z: [-1.0, 1.0], y: [2.66, 3.85], p: paint.glass },
      { z: [-0.95, 0.95], y: [0.58, 1.45], p: paint.trim },
      { z: [-0.8, 0.8], y: [0.9, 0.93], p: paint.metal, proud: 0.002, near: true },
      { z: [-0.8, 0.8], y: [1.15, 1.18], p: paint.metal, proud: 0.002, near: true },
      { z: [0.92, 1.1], y: [0.45, 1.8], p: paint.tail, mirrored: true },
      { z: [-0.26, 0.26], y: [0.42, 0.53], p: paint.plate },
    ],
    detail,
  );
  sideDecals(
    kit,
    section,
    [
      { x: [11.86, 11.99], y: [0.4, 0.58], p: paint.head },
      { x: [0.01, 0.15], y: [0.45, 1.8], p: paint.tail },
      ...busSides(
        [
          [5.6, 6.8],
          [10.35, 11.6],
        ],
        [
          [belt, lowerTop],
          [upperBottom, windowTop],
        ],
        [1.85, 3.15, 4.45, 7.4, 8.7, 10.0],
      ),
    ],
    detail,
  );
  wheels(kit, axles, busHalf - 0.03, detail);
  kit.endBody();
  mirrors(kit, [11.62, 11.8], [1.75, 2.1], [busHalf, busHalf + 0.18], paint.trim);
  return kit.finish('double-decker', busLength, doubleDeckHeightM, 2.55);
}

// --- Rigid trucks: 12 x 2.5 x 3.5 m, three axles. ------------------------------------------

const truckLength = 12,
  truckHalf = 1.25;

/** The load body: a box from the rear to `front`, its floor at `floor`; rails top and bottom. */
function cargoBox(kit: Kit, front: number, floor: number, detail: Detail, curtains: boolean) {
  const height = 3.5,
    h = truckHalf;
  const rail = curtains ? 0.14 : 0.12;
  const section: Section = () => [
    [floor, 0, 0],
    [floor, h - 0.03, 0],
    [floor + 0.03, h, 1],
    [floor + rail, h, 2],
    [height - rail, h, 1],
    [height - 0.03, h, 3],
    [height, h - 0.03, 3],
    [height, 0, 3],
  ];
  const paints = [paint.trim, paint.metal, paint.body, paint.roofKit];
  kit.loft([0, front], section, (b) => paints[b]!, { rear: paint.body, front: paint.body });
  if (curtains) {
    const straps: SideDecal[] = [];
    for (let x = 0.45; x < front - 0.2; x += 0.62)
      straps.push({
        x: [x - 0.022, x + 0.022],
        y: [floor + rail, height - rail],
        p: paint.shade,
        proud: 0.002,
      });
    sideDecals(kit, section, straps, detail);
  }
  const markers: SideDecal[] = [];
  for (let x = 1; x < front - 0.5; x += 3)
    markers.push({
      x: [x - 0.05, x + 0.05],
      y: [floor + 0.035, floor + 0.09],
      p: paint.amber,
      proud: 0.002,
      near: true,
    });
  sideDecals(kit, section, markers, detail);
  return section;
}

/** Frame rails, mudguards over the tandem, the rear bar and its lamps, and the rear doors. */
function chassis(
  kit: Kit,
  frameTo: number,
  tandem: Range,
  floor: number,
  detail: Detail,
  american: boolean,
) {
  kit.box([0.25, frameTo], [0.78, floor], [-0.48, 0.48], paint.trim, 'xXyzZ');
  kit.box(
    [tandem[0] - 0.62, tandem[1] + 0.62],
    [floor - 0.08, floor - 0.03],
    [0.66, truckHalf - 0.02],
    paint.trim,
    'xXyYZ',
  );
  kit.box(
    [tandem[0] - 0.62, tandem[1] + 0.62],
    [floor - 0.08, floor - 0.03],
    [-truckHalf + 0.02, -0.66],
    paint.trim,
    'xXyYz',
  );
  for (const s of [1, -1])
    kit.box(
      [tandem[0] - 0.64, tandem[0] - 0.62],
      [0.32, floor - 0.08],
      s > 0 ? [0.68, 1.22] : [-1.22, -0.68],
      paint.trim,
      'xX',
    );
  kit.box([0.06, 0.2], [0.44, 0.58], [-1.15, 1.15], paint.metal);
  const lamps = american ? [floor + 0.1, floor + 0.24] : ([0.61, 0.74] as const);
  if (!american) kit.box([0.06, 0.16], [0.6, 0.75], [-1.15, 1.15], paint.trim, 'xXyY');
  const decals: EndDecal[] = [
    { z: american ? [0.92, 1.18] : [0.72, 1.08], y: lamps as Range, p: paint.tail, mirrored: true },
    { z: [-0.26, 0.26], y: american ? [0.6, 0.71] : [0.6, 0.73], p: paint.plate },
  ];
  endDecals(kit, american ? 0 : 0.06, -1, decals, detail);
  const doors: EndDecal[] = american
    ? [
        { z: [-1.17, 1.17], y: [floor + 0.06, 3.38], p: paint.metal },
        ...Array.from({ length: 7 }, (_, i): EndDecal => ({
          z: [-1.12, 1.12],
          y: [floor + 0.4 + i * 0.3, floor + 0.415 + i * 0.3],
          p: paint.shade,
          proud: 0.002,
          near: true,
        })),
        { z: [-0.15, 0.15], y: [floor + 0.12, floor + 0.17], p: paint.trim, proud: 0.002 },
      ]
    : [
        { z: [-0.008, 0.008], y: [floor + 0.05, 3.44], p: paint.trim },
        ...[0.32, 0.88].flatMap((z): EndDecal[] => [
          {
            z: [z - 0.016, z + 0.016],
            y: [floor + 0.12, 3.36],
            p: paint.metal,
            mirrored: true,
            proud: 0.003,
          },
        ]),
        { z: [-1.2, 1.2], y: [3.42, 3.46], p: paint.trim, near: true },
      ];
  endDecals(kit, 0, -1, doors, detail);
}

export function buildTruck(kind: 'box' | 'curtain' | 'conventional', detail: Detail) {
  const kit = new Kit();
  const near = detail === 'near';
  const american = kind === 'conventional';
  const front: Axle = {
    x: american ? 11.0 : 10.55,
    radius: 0.5,
    width: 0.3,
    rim: 0.52,
    dish: 0.07,
  };
  const tandem: Axle[] = (american ? [3.65, 4.95] : [3.55, 4.9]).map((x) => ({
    x,
    radius: 0.5,
    width: 0.6,
    rim: 0.52,
    dish: 0.11,
  }));
  const floor = american ? 1.25 : 1.2;
  // A cab-over's face stands 3 cm behind its bumper.
  const cabFront = truckLength - 0.03;
  const boxFront = american ? 7.82 : 9.42;
  if (american) {
    // The bonnet, narrower than the cab; the front wheels sit under fenders beside it.
    body(
      kit,
      {
        span: [10.0, 11.86],
        half: 0.9,
        arches: [],
        archGap: 0,
        sill: [
          [10, 0.8],
          [11.86, 0.8],
        ],
        edge: [
          [10.0, 1.74],
          [10.5, 1.7],
          [11.4, 1.62],
          [11.75, 1.54],
          [11.86, 1.44],
        ],
        crown: 0,
        bonnetCrown: 0.05,
        top: 0.9,
        rail: 0,
        roofRound: 0.02,
        tuck: 0.97,
        beltIn: 0.96,
        liner: 0.2,
        plan: { front: 0.93, frontRun: 0.22, rear: 1, rearRun: 0.01 },
        windows: [],
        glass: [],
        bumpers: [9, 13],
        caps: { front: paint.body },
      },
      detail,
    );
    endDecals(
      kit,
      11.86,
      1,
      [
        { z: [-0.56, 0.56], y: [0.84, 1.42], p: paint.metal },
        { z: [-0.5, 0.5], y: [0.9, 1.36], p: paint.trim, proud: 0.002 },
        { z: [0.6, 0.8], y: [1.06, 1.24], p: paint.head, mirrored: true },
      ],
      detail,
    );
    fenders(kit, front.x, detail);
    kit.box([11.86, 12.0], [0.5, 0.82], [-1.22, 1.22], paint.metal);
    endDecals(kit, 12.0, 1, [{ z: [-0.26, 0.26], y: [0.52, 0.63], p: paint.plate }], detail);
    const cab = body(
      kit,
      {
        span: [8.02, 10.02],
        half: 1.2,
        arches: [],
        archGap: 0,
        sill: [
          [8.02, 0.98],
          [10.02, 0.98],
        ],
        edge: [
          [8.02, 1.82],
          [10.02, 1.78],
        ],
        roof: [
          [8.02, 2.82],
          [9.5, 2.82],
          [9.62, 2.79],
          [10.02, 1.78],
        ],
        crown: 0.05,
        top: 1.12,
        rail: 0.1,
        windowTop: 2.68,
        roofRound: 0.06,
        tuck: 0.98,
        beltIn: 0.98,
        liner: 0.2,
        plan: { front: 1, frontRun: 0.01, rear: 0.97, rearRun: 0.06 },
        windows: [[8.9, 10.02]],
        glass: [[9.62, 10.02]],
        bumpers: [7, 13],
        sillPaint: paint.body,
      },
      detail,
    );
    sideDecals(
      kit,
      cab,
      [
        ...seams([8.88, 9.98], [1.0, 2.68]),
        { x: [8.98, 9.12], y: [1.66, 1.71], p: paint.trim, near: true },
      ],
      detail,
    );
    for (const s of [1, -1]) {
      kit.box(
        [8.85, 9.75],
        [0.52, 0.98],
        s > 0 ? [1.0, 1.18] : [-1.18, -1.0],
        paint.trim,
        s > 0 ? 'xXyYZ' : 'xXyYz',
      );
      if (near)
        for (const z of [-0.3, 0, 0.3])
          kit.box([9.46, 9.54], [2.86, 2.9], [z - 0.05, z + 0.05], paint.amber, 'xXYzZ');
    }
    kit.box([6.6, 7.8], [0.52, 1.02], [-1.15, -0.72], paint.metal, 'xXyYz');
    kit.box([6.8, 7.6], [0.55, 1.0], [0.72, 1.1], paint.trim, 'xXyYZ');
  } else {
    const cab = body(
      kit,
      {
        span: [9.72, cabFront],
        half: truckHalf,
        arches: [front],
        archGap: 0.06,
        sill: [
          [9.72, 0.62],
          [11.6, 0.62],
          [12, 0.66],
        ],
        edge: [
          [9.72, 1.78],
          [12, 1.74],
        ],
        roof: [
          [9.72, 3.32],
          [10.45, 3.3],
          [11.45, 2.92],
          [11.83, 2.84],
          [cabFront, 1.74],
        ],
        crown: 0.05,
        top: 1.18,
        rail: 0.1,
        windowTop: 2.72,
        roofRound: 0.08,
        tuck: 0.98,
        beltIn: 0.975,
        liner: 0.33,
        plan: { front: 0.94, frontRun: 0.16, rear: 1, rearRun: 0.01 },
        windows: [[10.75, cabFront]],
        glass: [[11.83, cabFront]],
        bumpers: [9, 11.84],
        caps: { rear: paint.shade },
      },
      detail,
    );
    endDecals(
      kit,
      cabFront,
      1,
      [
        { z: [-0.85, 0.85], y: [1.0, 1.62], p: paint.trim },
        { z: [-0.8, 0.8], y: [1.2, 1.24], p: paint.metal, proud: 0.002, near: true },
        { z: [-0.8, 0.8], y: [1.4, 1.44], p: paint.metal, proud: 0.002, near: true },
      ],
      detail,
    );
    kit.box([11.84, truckLength], [0.42, 0.78], [-1.24, 1.24], paint.trim, 'xXyYzZ');
    endDecals(
      kit,
      truckLength,
      1,
      [
        { z: [0.75, 1.1], y: [0.5, 0.67], p: paint.head, mirrored: true },
        { z: [-0.26, 0.26], y: [0.48, 0.59], p: paint.plate },
      ],
      detail,
    );
    sideDecals(
      kit,
      cab,
      [
        { x: [11.0, 11.55], y: [0.64, 1.3], p: paint.trim },
        ...seams([10.78], [0.66, 2.72]),
        ...seams([11.78], [1.32, 2.72]),
        { x: [10.9, 11.05], y: [1.64, 1.69], p: paint.trim, near: true },
        { x: [11.85, 11.95], y: [1.58, 1.65], p: paint.amber, near: true },
      ],
      detail,
    );
    // Side guards between the axles (EU rule for rigid trucks), and the fuel tank.
    for (const s of [1, -1]) {
      for (const y of [0.55, 0.86])
        kit.box(
          [5.6, 9.95],
          [y, y + 0.07],
          s > 0 ? [1.17, 1.21] : [-1.21, -1.17],
          paint.metal,
          s > 0 ? 'xXyYZ' : 'xXyYz',
        );
    }
    kit.box([7.4, 8.6], [0.55, 1.05], [-1.12, -0.72], paint.metal, 'xXyYz');
  }
  cargoBox(kit, boxFront, floor, detail, kind === 'curtain');
  chassis(kit, american ? 10.0 : 9.72, [tandem[0]!.x, tandem[1]!.x], floor, detail, american);
  wheels(kit, [front, ...tandem], truckHalf - 0.03, detail);
  kit.endBody();
  if (american) mirrors(kit, [9.78, 9.88], [1.8, 2.5], [1.2, 1.44], paint.trim);
  else {
    mirrors(kit, [11.62, 11.74], [1.9, 2.45], [truckHalf, 1.43], paint.trim);
    if (near) mirrors(kit, [11.62, 11.74], [1.62, 1.82], [truckHalf, 1.38], paint.trim);
  }
  return kit.finish(american ? 'truck-conventional' : `truck-${kind}`, truckLength, 3.5, 2.5);
}

/** A conventional truck's front fenders: a shell over each front wheel, open beneath. */
function fenders(kit: Kit, axle: number, detail: Detail) {
  const steps = detail === 'near' ? 12 : 6;
  const radius = 0.62,
    centre = 0.5;
  for (const s of [1, -1]) {
    const inner = 0.86,
      outer = 1.24;
    const at = (i: number, z: number, drop = 0): [number, number, number] => {
      const angle = (Math.PI * i) / steps;
      return [axle + radius * Math.cos(angle), centre + radius * Math.sin(angle) - drop, s * z];
    };
    for (let i = 0; i < steps; i++) {
      const mid = (Math.PI * (i + 0.5)) / steps;
      kit.quad(at(i, inner), at(i + 1, inner), at(i + 1, outer), at(i, outer), paint.body, 0, 0, [
        Math.cos(mid),
        Math.sin(mid),
        0,
      ]);
      kit.quad(
        at(i, outer),
        at(i + 1, outer),
        at(i + 1, outer, 0.1),
        at(i, outer, 0.1),
        paint.body,
        0,
        0,
        [0, 0, s],
      );
    }
  }
}
