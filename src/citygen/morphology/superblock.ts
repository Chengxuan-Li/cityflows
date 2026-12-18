import { PARKING_PRESETS } from './parking-presets';
import { attached, MIN_BUILDING_WIDTH_M, type Draft } from './footprints';
import {
  add,
  boxOf,
  cleanRing,
  clipConvex,
  contains,
  dist,
  signedArea,
  left,
  dot,
  meet,
  orientedBox,
  ringSegment,
  sub,
  unit,
  type Point,
} from './geometry';
import {
  box,
  clearOf,
  fillRun,
  estateNetwork,
  estateOf,
  estates,
  fits,
  framed,
  groupRows,
  onPlot,
  plan,
  planOnce,
  sideRole,
  STOREY_M,
  turned,
  type Estate,
  type EstateSpec,
} from './estate';
import { namer, ROLES } from './network';
import { themed } from './style';
import type {
  Block,
  BuildingRole,
  Context,
  Morphology,
  Network,
  NetworkStreet,
  Plot,
  StreetRole,
  Zoning,
} from './types';

/**
 * TASK-557: superblocks, in two forms (docs/tasks/TASK-557.md).
 *
 * The superilla (the default): Cerdà's Eixample grid, blocks 113 m between building lines on 20 m
 * streets, every corner cut by a 15 m chamfer, grouped three by three. The streets round each group
 * keep their through traffic (collectors); the two streets crossing it each way are calmed to
 * living streets, one lane at 10 km/h. Plots are perimeter strips; the apartment houses stand on
 * the building line the 20 m street gave them, so on a calmed street they stand 6.5 m behind its
 * lot line, and that strip is the plaza the superilla gave to people on foot. Each block's middle
 * is a courtyard.
 *
 * The microdistrict (`variant` 1): the Soviet mikrorayon or the Chinese work-unit superblock.
 * Arterials 400 m apart; inside each square a service road loops round, reached from the south
 * and north arterials. Between the loop and the arterials, slab blocks line the arterials; inside
 * the loop they stand in rows facing south, as far apart as the sun asks (the slab's height times
 * a ratio), with a school in the middle.
 */

const CALMED: StreetRole = 'lane';
const THROUGH: StreetRole = 'collector';
/** On a calmed street the building line stays where the 20 m street had it. */
const CALMED_SETBACK_M = ROLES[THROUGH].clearance - ROLES[CALMED].clearance;
const MICRO_ROAD: StreetRole = 'alley';
/** TASK-569: the residential street through each microdistrict, from its main gate to its service
 * gate along the cross's north-south road. */
const MICRO_STREET: StreetRole = 'street';
/** The light well left in the middle of a block whose interior is built over. */
const LIGHT_WELL_M = 14;
/** A passatge: a narrow street, 13 m between facades, built to its line. */
const PASSATGE: StreetRole = 'street';

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

const microSpec = (ctx: Context): EstateSpec => ({
  pitch: ctx.params.superblockSize!,
  strip: ctx.params.strip!,
  road: MICRO_ROAD,
  every: 1,
  median: ctx.params.median!,
  carriageway: 'collector',
  minor: 'local',
  slip: 0,
  openings: ctx.params.openings!,
  cross: true,
  vary: ctx.params.vary!,
  crossShift: 0.2,
  through: MICRO_STREET,
});

/** A block's passatge: a narrow street through its middle (or into it, a dead end). */
interface Passatge {
  /** The grid cell (column, row). */
  i: number;
  j: number;
  /** Runs north-south (between the cell's south and north streets) or east-west. */
  northSouth: boolean;
  /** Where it crosses the cell, a share of the pitch from the west or south street. */
  at: number;
  /** A dead end: from the first street, `reach` of the way across. */
  deadEnd: boolean;
  reach: number;
}

/** Which blocks get a passatge: a share of them, each with its own draw. */
function passatges(ctx: Context, n: number): Passatge[] {
  const p = ctx.params;
  const random = ctx.random('passatges');
  const out: Passatge[] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const has = random.next() < p.passatgeShare!;
      const northSouth = random.next() < 0.5;
      const at = Math.round(random.uniform(0.45, 0.55) * 100) / 100;
      const deadEnd = random.next() < p.deadEndShare!;
      const reach = Math.round(random.uniform(0.45, 0.6) * 100) / 100;
      if (has) out.push({ i, j, northSouth, at, deadEnd, reach });
    }
  return out;
}

/** The Cerdà grid, its superillas' inner streets calmed, a share of its blocks crossed by a
 * passatge. */
function superillaStreets(ctx: Context): Network {
  const p = ctx.params;
  const pitch = p.blockPitch!;
  const per = Math.round(p.blocksPerSuperilla!);
  const n = Math.max(per, Math.floor(ctx.sizeM / pitch + 1e-6));
  const groups = Math.floor(n / per);
  const offset = Math.floor((n - per * groups) / 2);
  const end = offset + per * groups;
  const coords = Array.from({ length: n + 1 }, (_, i) => (i - n / 2) * pitch);
  /** A line inside a superilla that is not its ring. */
  const interior = (i: number) => i > offset && i < end && (i - offset) % per !== 0;
  const name = namer(ctx.random('names'));
  const points: Point[] = [];
  const index = new Map<string, number>();
  const at = (x: number, y: number) => {
    const key = `${x.toFixed(3)},${y.toFixed(3)}`;
    let i = index.get(key);
    if (i === undefined) {
      i = points.push({ x, y }) - 1;
      index.set(key, i);
    }
    return i;
  };
  const cuts = passatges(ctx, n);
  // Where passatges leave each line: extra stops on it, by line (vertical lines by x index).
  const stops = new Map<string, number[]>();
  const addStop = (vertical: boolean, line: number, d: number) => {
    const key = `${vertical ? 'v' : 'h'}${line}`;
    stops.set(key, [...(stops.get(key) ?? []), d]);
  };
  const streets: NetworkStreet[] = [];
  for (const c of cuts) {
    // A north-south passatge leaves the cell's south (and north) street, a horizontal line.
    const along = c.northSouth ? coords[c.i]! + c.at * pitch : coords[c.j]! + c.at * pitch;
    const from = c.northSouth ? coords[c.j]! : coords[c.i]!;
    const to = from + (c.deadEnd ? c.reach : 1) * pitch;
    addStop(!c.northSouth, c.northSouth ? c.j : c.i, along);
    if (!c.deadEnd) addStop(!c.northSouth, (c.northSouth ? c.j : c.i) + 1, along);
    const node = (d: number) => (c.northSouth ? at(along, d) : at(d, along));
    streets.push({ role: PASSATGE, nodes: [node(from), node(to)], name: name(' Passatge') });
  }
  for (const vertical of [true, false])
    for (const [i, c] of coords.entries()) {
      const title = name(' Carrer');
      // Pieces of the line between crossings, calmed inside a superilla.
      const roleOf = (d: number): StreetRole => {
        const j = Math.min(n - 1, Math.floor((d - coords[0]!) / pitch + 1e-9));
        return p.calmed === 1 && interior(i) && j >= offset && j < end ? CALMED : THROUGH;
      };
      const ds = [
        ...new Set([...coords, ...(stops.get(`${vertical ? 'v' : 'h'}${i}`) ?? [])]),
      ].sort((a, b) => a - b);
      let run: number[] = [];
      let role = roleOf((ds[0]! + ds[1]!) / 2);
      for (const [k, d] of ds.entries()) {
        const node = vertical ? at(c, d) : at(d, c);
        run.push(node);
        if (k + 1 < ds.length) {
          const next = roleOf((d + ds[k + 1]!) / 2);
          if (next !== role) {
            streets.push({ role, nodes: run, name: title });
            run = [node];
            role = next;
          }
        }
      }
      if (run.length > 1) streets.push({ role, nodes: run, name: title });
    }
  return { points, streets };
}

/**
 * A corner plot's building: a band turning the corner, each arm behind its own street's setback,
 * its corner cut by `chamfer` along both building lines where the lot is chamfered; divided into
 * the corner house and a house on each arm where the arms are long enough.
 */
function cornerBand(
  plot: Plot,
  block: Block,
  setbackOf: (role: StreetRole, a: Point, b: Point) => number,
  depth: number,
  chamfer: number,
  interior: boolean,
  frontage: number,
): Draft[] {
  const f = plot.front;
  if (!f || f.length < 3) return [];
  const a = f[0]!,
    c = f.at(-1)!;
  const u0 = unit(sub(f[1]!, a)),
    u1 = unit(sub(c, f.at(-2)!));
  const n0 = left(u0),
    n1 = left(u1);
  const r0 = sideRole(block, a, f[1]!) ?? THROUGH,
    r1 = sideRole(block, f.at(-2)!, c) ?? THROUGH;
  const s0 = setbackOf(r0, a, f[1]!),
    s1 = setbackOf(r1, f.at(-2)!, c);
  const cut = f.length >= 4 ? chamfer : 0;
  for (const d of [depth, depth * 0.85, depth * 0.7]) {
    const near = meet(add(a, n0, s0), u0, add(c, n1, s1), u1);
    const far = meet(add(a, n0, s0 + d), u0, add(c, n1, s1 + d), u1);
    if (!near || !far) return [];
    const corner = cut > 0 ? [add(near, u0, -cut), add(near, u1, cut)] : [near];
    const ring = cleanRing([
      add(a, n0, s0),
      ...corner,
      add(c, n1, s1),
      add(c, n1, s1 + d),
      far,
      add(a, n0, s0 + d),
    ]);
    if (!fits(ring, plot)) continue;
    const head = [
      s0 > 0 || s1 > 0
        ? `On the old building line: ${fmt(Math.max(s0, s1))} behind a calmed street's lot line`
        : 'On the build-to line',
    ];
    const whole: Draft = {
      plot: plot.id,
      ring,
      role: 'apartments',
      attached: true,
      rules: [
        ...head,
        cut > 0 ? `Corner cut by the ${fmt(cut)} chamfer (xamfrà)` : 'Square corner',
        `Attached, turning the corner, ${fmt(d)} deep`,
      ],
    };
    // Arms longer than a narrow house: the corner house on the chamfer and a house on each arm,
    // as the Eixample's corners are divided.
    const a1 = add(a, n0, s0),
      a2 = add(a, n0, s0 + d),
      c1 = add(c, n1, s1),
      c2 = add(c, n1, s1 + d);
    const t0 = dot(sub(far, a2), u0),
      t1 = dot(sub(c2, far), u1);
    // Behind the band, the corner plot's back, where the block's interior is built over.
    const back = plot.back?.[0];
    const rear: Draft[] = [];
    if (interior && back) {
      const r = cleanRing([a2, far, c2, back]);
      if (fits(r, plot))
        rear.push({
          plot: plot.id,
          ring: r,
          role: 'workshop',
          attached: true,
          rules: ["The block's interior built over: one storey behind the corner houses"],
        });
    }
    if (t0 < 6 || t1 < 6) return [whole, ...rear];
    const p0 = add(a1, u0, t0),
      p1 = add(c1, u1, -t1);
    // Each arm cut into houses of about the plots' frontage.
    const arm = (from: Point, back: Point, u: Point, t: number) => {
      const k = Math.max(1, Math.round(t / frontage));
      return Array.from({ length: k }, (_, i) => ({
        ring: [
          add(from, u, (t * i) / k),
          add(from, u, (t * (i + 1)) / k),
          add(back, u, (t * (i + 1)) / k),
          add(back, u, (t * i) / k),
        ],
        what: `House on the corner's arm, ${fmt(t / k)} wide`,
      }));
    };
    const pieces = [
      ...arm(a1, a2, u0, t0),
      {
        ring: [p0, ...corner, p1, far],
        what: cut > 0 ? 'Corner house on the chamfer (xamfrà)' : 'Corner house',
      },
      ...arm(p1, far, u1, t1),
    ].map(({ ring: r, what }) => ({ ring: cleanRing(r), what }));
    if (!pieces.every((x) => fits(x.ring, plot))) return [whole, ...rear];
    return [
      ...pieces.map(({ ring: r, what }) => ({
        plot: plot.id,
        ring: r,
        role: 'apartments' as const,
        attached: true,
        rules: [...head, what, `Attached, ${fmt(d)} deep`],
      })),
      ...rear,
    ];
  }
  return [];
}

/** Whether a whole block's interior is built over (workshops, stores, garages on the ground
 * floor), its own draw; else its interior is an open garden. Half blocks beside a passatge are
 * built back to back either way. */
const interiorBuilt = (ctx: Context, block: Block) =>
  // A whole block only: its lot the chamfered square, eight corners (not one a passatge ends in).
  (block.lot?.length ?? 0) <= 8 &&
  ctx.random(`interior:${block.id}`).next() < ctx.params.interiorBuilt!;

/** The ends of the dead-end passatges inside a block: the tip of each spike in its face (the
 * street runs in and back out), with the passatge's direction into it. */
function deadEnds(block: Block): { end: Point; u: Point }[] {
  const f = block.face;
  const out: { end: Point; u: Point }[] = [];
  for (let k = 0; k < f.length; k++) {
    const prev = f[(k - 1 + f.length) % f.length]!,
      next = f[(k + 1) % f.length]!;
    if (dist(prev, next) < 1e-6 && dist(prev, f[k]!) > 1)
      out.push({ end: f[k]!, u: unit(sub(f[k]!, prev)) });
  }
  return out;
}

/**
 * A dead-end passatge is a straight cul-de-sac: its houses line both sides in straight rows and
 * stop at its end line; nothing is built round the street's end (the plots facing it stay yards).
 */
function stopAtDeadEnds(drafts: Draft[], plot: Plot, block: Block): Draft[] {
  if (plot.frontRole !== PASSATGE) return drafts;
  const ends = deadEnds(block);
  if (!ends.length) return drafts;
  const B = 1e4;
  const out: Draft[] = [];
  for (const d of drafts) {
    let ring: Point[] = d.ring;
    for (const { end, u } of ends) {
      const n = left(u);
      const at = (a: number, b: number) => add(add(end, u, a), n, b);
      // The half-plane short of the end line, as a large counter-clockwise square.
      ring = ring.length >= 3 ? clipConvex(ring, [at(-B, -B), at(0, -B), at(0, B), at(-B, B)]) : [];
    }
    if (ring.length < 3) continue;
    if (ring.length === d.ring.length && ring.every((q, i) => dist(q, d.ring[i]!) < 1e-6)) {
      out.push(d);
      continue;
    }
    if (Math.abs(signedArea(ring)) < 40 || orientedBox(ring).width < MIN_BUILDING_WIDTH_M + 1)
      continue;
    out.push({ ...d, ring, rules: [...d.rules, "Stops at the dead-end passatge's end line"] });
  }
  return out;
}

function superillaFootprints(ctx: Context, plot: Plot, block: Block): Draft[] {
  return stopAtDeadEnds(superillaDrafts(ctx, plot, block), plot, block);
}

function superillaDrafts(ctx: Context, plot: Plot, block: Block): Draft[] {
  const p = ctx.params;
  // On a calmed street the facade keeps the 20 m street's building line, measured from the
  // centreline (the lot line can stand further back where a passatge leaves the junction).
  const setbackOf = (role: StreetRole, a: Point, b: Point) => {
    if (role !== CALMED) return 0;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return Math.max(0, ROLES[THROUGH].clearance - ringSegment(block.face, mid, mid));
  };
  if (plot.kind === 'corner') {
    const full = plot.depth - CALMED_SETBACK_M <= p.buildingDepth! + 6;
    const depth = full
      ? plot.depth - CALMED_SETBACK_M
      : Math.min(p.buildingDepth!, plot.depth - CALMED_SETBACK_M - 2);
    return cornerBand(
      plot,
      block,
      setbackOf,
      depth,
      p.chamfer!,
      !full && interiorBuilt(ctx, block),
      (p.frontageMin! + p.frontageMax!) / 2,
    );
  }
  const f = plot.front ?? [];
  const s = f.length >= 2 ? setbackOf(plot.frontRole ?? THROUGH, f[0]!, f[1]!) : 0;
  // A plot hardly deeper than the building (back to back) is built to its back line.
  const full = plot.depth - s <= p.buildingDepth! + 6;
  const depth = full ? plot.depth - s : Math.min(p.buildingDepth!, plot.depth - s - 2);
  const b = attached(plot, s, depth, 'apartments');
  if (!b) return [];
  if (s > 0) b.rules[0] = `On the old building line: ${fmt(s)} behind the calmed street's lot line`;
  if (full) b.rules.push("Back to back: built to the plot's back line, no yard");
  if (full || !interiorBuilt(ctx, block)) return [b];
  // The block's interior built over: a one-storey workshop from the house's back to the plot's.
  const rear = attached(plot, s + depth, plot.depth - s - depth, 'workshop');
  if (!rear) return [b];
  rear.rules = ["The block's interior built over: one storey from the house's back to the plot's"];
  return [b, rear];
}

/** The tallest slab, metres: the height the rows' sun spacing is measured from. */
const slabHeight = () => superblock.styles.slab!.levels[1] * STOREY_M;

const NORTH_DIR: Point = { x: 0, y: 1 };

/**
 * TASK-567: a microdistrict drawn whole, once (`planOnce`), each building then given to the plot
 * it lies in. Read from Cheryomushki (fixtures/reference `moscow-cheryomushki`) and the Soviet
 * norms:
 *
 * - The avenues' strip: an L-shaped block turning each corner (`cornerShare`), its arms 40-90 m;
 *   along each side five-storey slabs, or a long nine- to fourteen-storey slab, or a U (Π) block
 *   whose wings reach into the strip, drawn side by side; slabs 11-14 m deep, 15 m behind the lot
 *   line, ends `blockGap` apart, clear of the entrances.
 * - The courts: the cross off the middle (`crossShift`) so they differ in size; one a park, one the
 *   school's (an H or Π school, SNiP 2.07.01-89's grounds round it), two of housing: five-storey
 *   rows in groups of one to four (the sun spacing between rows of a group, a yard between groups),
 *   each court's rows turned to its own direction (`turn`), the last row's slab the tall one;
 *   a kindergarten (H or Π, two storeys) in its own corner of a court; garages and a boiler house.
 */
function microPlan(ctx: Context, e: Estate): Draft[] {
  return planOnce(ctx, `micro:${e.centre.x},${e.centre.y}`, () => [
    ...stripPlan(ctx, e),
    ...courtsPlan(ctx, e),
  ]);
}

/** The ring of buildings along the avenues. */
function stripPlan(ctx: Context, e: Estate): Draft[] {
  const p = ctx.params;
  const random = ctx.random(`strip:${e.centre.x},${e.centre.y}`);
  const S = 15;
  const fire = p.blockGap!;
  const r = ROLES[MICRO_ROAD].clearance;
  const { lot, loop } = e;
  const length = [Math.min(p.slabMin!, p.slabMax!), Math.max(p.slabMin!, p.slabMax!)] as const;
  // The sides, counter-clockwise from the south-west corner: origin, along, inward, length, the
  // strip's depth, the entrances along it.
  const E = { x: 1, y: 0 },
    W = { x: -1, y: 0 },
    N = NORTH_DIR,
    Sd = { x: 0, y: -1 };
  const sides = [
    {
      o: { x: lot.x0, y: lot.y0 },
      u: E,
      v: N,
      len: lot.x1 - lot.x0,
      deep: loop.y0 - r - lot.y0,
      gates: [e.southGate - lot.x0],
    },
    {
      o: { x: lot.x1, y: lot.y0 },
      u: N,
      v: W,
      len: lot.y1 - lot.y0,
      deep: lot.x1 - loop.x1 - r,
      gates: [] as number[],
    },
    {
      o: { x: lot.x1, y: lot.y1 },
      u: W,
      v: Sd,
      len: lot.x1 - lot.x0,
      deep: lot.y1 - loop.y1 - r,
      gates: [lot.x1 - e.northGate],
    },
    {
      o: { x: lot.x0, y: lot.y1 },
      u: Sd,
      v: E,
      len: lot.y1 - lot.y0,
      deep: loop.x0 - r - lot.x0,
      gates: [] as number[],
    },
  ];
  const out: Draft[] = [];
  const depthOf = () => Math.round(random.uniform(11, 14) * 2) / 2;
  // Corner blocks: an L at the start of each side, its arms along this side and the one before.
  const corners = sides.map((side, k) => {
    const prev = sides[(k + 3) % 4]!;
    const D = depthOf();
    const has = random.next() < p.cornerShare!;
    const a1 = Math.round(random.uniform(40, 90)),
      a2 = Math.round(random.uniform(40, 90));
    const tall = random.next() < 0.5;
    if (!has || side.deep < S + D + 4 || prev.deep < S + D + 4) return null;
    const A1 = Math.min(a1, side.len / 2 - S - fire),
      A2 = Math.min(a2, prev.len / 2 - S - fire);
    if (A1 < D + 20 || A2 < D + 20) return null;
    out.push({
      plot: -1,
      ring: framed(
        side.o,
        side.u,
        side.v,
        plan('L', A1, A2, D).map(([s, t]) => [s + S, t + S]),
      ),
      role: tall ? 'apartments' : 'slab',
      attached: false,
      rules: [
        "L-shaped block turning the avenues' corner",
        `Arms ${fmt(A1)} and ${fmt(A2)}, ${fmt(D)} deep, ${fmt(S)} behind both lot lines`,
      ],
    });
    return { A1, A2 };
  });
  for (const [k, side] of sides.entries()) {
    const next = corners[(k + 1) % 4];
    const here = corners[k];
    const D = depthOf();
    if (side.deep < S + D + 3) continue;
    const from = here ? S + here.A1 + fire : S;
    const to = side.len - (next ? S + next.A2 + fire : S + 14 + fire);
    // The free runs between the entrances (their spurs and 12 m each side).
    let runs: [number, number][] = [[from, to]];
    for (const g of side.gates)
      runs = runs.flatMap(([a, b]): [number, number][] =>
        [
          [a, Math.min(b, g - r - 12)] as [number, number],
          [Math.max(a, g + r + 12), b] as [number, number],
        ].filter(([x, y]) => y - x > 0),
      );
    const kind = random.next();
    for (const [ri, [a, b]] of runs.entries()) {
      let at = a;
      // The shop (universam) by the main entrance, on the avenue, one storey.
      if (k === 0 && ri === 1 && b - at >= 60) {
        const l = Math.round(random.uniform(30, 42));
        out.push({
          plot: -1,
          ring: framed(
            side.o,
            side.u,
            side.v,
            plan('rect', l, 20, 20).map(([s, t]) => [s + at, t + 8]),
          ),
          role: 'workshop',
          attached: false,
          rules: [
            'Shop by the main entrance, on the avenue',
            `${fmt(l)} × 20 m, one storey, 8 m behind the lot line`,
          ],
        });
        at += l + fire;
      }
      // A U block (wings into the strip), or a long slab, at the start of the run; slabs after.
      const wing = Math.min(24, side.deep - S - 4);
      const uW = Math.round(random.uniform(70, 110));
      if (kind < 0.3 && wing >= D + 8 && b - at >= uW) {
        out.push({
          plot: -1,
          ring: framed(
            side.o,
            side.u,
            side.v,
            plan('U', uW, wing, D).map(([s, t]) => [s + at, t + S]),
          ),
          role: 'slab',
          attached: false,
          rules: [
            'U (Π) block on the avenue, its wings into the strip',
            `${fmt(uW)} × ${fmt(wing)}, ${fmt(D)} deep`,
          ],
        });
        at += uW + fire;
      } else if (kind < 0.55 && b - at >= 90) {
        const l = Math.min(150, Math.round(random.uniform(90, 150)), b - at);
        out.push({
          plot: -1,
          ring: framed(
            side.o,
            side.u,
            side.v,
            plan('rect', l, D, D).map(([s, t]) => [s + at, t + S]),
          ),
          role: 'apartments',
          attached: false,
          rules: [
            'Long slab on the avenue',
            `${fmt(l)} × ${fmt(D)}, ${fmt(S)} behind the lot line`,
          ],
        });
        at += l + fire;
      }
      const lengths = fillRun(b - at, random.uniform(length[0], length[1]), length, fire);
      for (const l of lengths) {
        out.push({
          plot: -1,
          ring: framed(
            side.o,
            side.u,
            side.v,
            plan('rect', l, D, D).map(([s, t]) => [s + at, t + S]),
          ),
          role: 'slab',
          attached: false,
          rules: ['Slab lining the avenue, 15 m behind its lot line', `Ends ${fmt(fire)} apart`],
        });
        at += l + fire;
      }
    }
  }
  return out;
}

/** The four courts inside the loop: south-west, south-east, north-west, north-east. */
function courtsOf(e: Estate) {
  const r = ROLES[MICRO_ROAD].clearance;
  const xs = [e.loop.x0 + r, e.cross.x - r, e.cross.x + r, e.loop.x1 - r];
  const ys = [e.loop.y0 + r, e.cross.y - r, e.cross.y + r, e.loop.y1 - r];
  return [0, 1, 2, 3].map((q) => ({
    x0: xs[(q % 2) * 2]!,
    x1: xs[(q % 2) * 2 + 1]!,
    y0: ys[(q >> 1) * 2]!,
    y1: ys[(q >> 1) * 2 + 1]!,
  }));
}

/** A court's ground: 6 m in from its service roads, its corners cut clear of the lot's chamfer. */
function courtGround(c: { x0: number; y0: number; x1: number; y1: number }, cut: number): Point[] {
  const x0 = c.x0 + 6,
    y0 = c.y0 + 6,
    x1 = c.x1 - 6,
    y1 = c.y1 - 6;
  return [
    { x: x0 + cut, y: y0 },
    { x: x1 - cut, y: y0 },
    { x: x1, y: y0 + cut },
    { x: x1, y: y1 - cut },
    { x: x1 - cut, y: y1 },
    { x: x0 + cut, y: y1 },
    { x: x0, y: y1 - cut },
    { x: x0, y: y0 + cut },
  ];
}

/** Which court is the school's (the largest: its grounds) and which the park (drawn among the
 * rest), by their index in `courtsOf`. */
function courtRoles(ctx: Context, e: Estate) {
  const random = ctx.random(`courts:${e.centre.x},${e.centre.y}`);
  const area = courtsOf(e).map((c) => (c.x1 - c.x0) * (c.y1 - c.y0));
  const school = area.indexOf(Math.max(...area));
  const park = (school + 1 + Math.floor(random.next() * 3)) % 4;
  return { park, school };
}

function courtsPlan(ctx: Context, e: Estate): Draft[] {
  const p = ctx.params;
  const fire = p.blockGap!;
  const sun = Math.max(fire, p.sunRatio! * slabHeight());
  const { park, school } = courtRoles(ctx, e);
  const random = ctx.random(`courts-plan:${e.centre.x},${e.centre.y}`);
  const cut = 12;
  const out: Draft[] = [];
  // A kindergarten in one housing court, a second in the school's court where it is large.
  const housing = [0, 1, 2, 3].filter((q) => q !== park && q !== school);
  const kgCourt = housing[Math.floor(random.next() * housing.length)]!;
  for (const [q, c] of courtsOf(e).entries()) {
    if (q === park) continue;
    const ground = courtGround(c, cut);
    const g = boxOf(ground);
    const keep: Point[][] = [];
    const add1 = (d: Draft) => {
      out.push(d);
      keep.push(d.ring);
    };
    const clear = (ring: Point[], gap: number) =>
      contains(ground, ring) && keep.every((k) => clearOf(ring, k, gap));
    if (q === school) {
      // The school in its grounds: an H (two classroom wings and the hall between) or a Π.
      const h = random.next() < 0.5;
      const [W, L] = h ? [52, 66] : [72, 44];
      const shape = h ? plan('H', W, L, 14, 12) : plan('U', W, L, 14);
      const cx = (g.minX + g.maxX) / 2 + random.uniform(-0.15, 0.15) * (g.maxX - g.minX - W),
        cy = (g.minY + g.maxY) / 2 + random.uniform(-0.15, 0.15) * (g.maxY - g.minY - L);
      const flip = random.next() < 0.5;
      const ring = framed(
        { x: cx + (flip ? W / 2 : -W / 2), y: cy + (flip ? L / 2 : -L / 2) },
        flip ? { x: -1, y: 0 } : { x: 1, y: 0 },
        flip ? { x: 0, y: -1 } : NORTH_DIR,
        shape,
      );
      if (contains(ground, ring))
        add1({
          plot: -1,
          ring,
          role: 'school',
          attached: false,
          rules: [
            `The school in the middle of its court, its grounds round it`,
            h
              ? `H plan: two classroom wings ${fmt(L)} long and the hall between`
              : `Π plan, ${fmt(W)} × ${fmt(L)}`,
          ],
        });
    }
    const large = (c.x1 - c.x0) * (c.y1 - c.y0) > 24_000;
    if (q === kgCourt || (q === school && large)) {
      // In the court's corner away from the school or the rows' start: its own fenced plot.
      const h = random.next() < 0.5;
      const [W, L] = h ? [36, 40] : [44, 30];
      const shape = h ? plan('H', W, L, 11, 10) : plan('U', W, L, 11);
      const east = random.next() < 0.5,
        north = random.next() < 0.5;
      const o = { x: east ? g.maxX - W : g.minX, y: north ? g.maxY - L : g.minY };
      // Off the cut corner by its own size along one side.
      const ring = framed(
        add(o, east ? { x: 0, y: 0 } : { x: 0, y: 0 }),
        { x: 1, y: 0 },
        NORTH_DIR,
        shape,
      ).map((pt) => ({ x: pt.x + (east ? -cut : cut), y: pt.y }));
      if (clear(ring, fire))
        add1({
          plot: -1,
          ring,
          role: 'school',
          attached: false,
          rules: [
            'Kindergarten in its own corner of the court',
            h ? 'H plan, two storeys' : 'Π plan, two storeys',
          ],
        });
    }
    if (q === school) continue;
    // The rows: east-west or north-south, the court's own turn off them.
    const turn = turned(random, 1 - p.turn!, 0.15, 0.45);
    const u = random.next() < 0.5 ? turn : left(turn);
    const depth = Math.round(random.uniform(11, 13) * 2) / 2;
    const rows = groupRows(
      ground,
      u,
      {
        length: [Math.min(p.slabMin!, p.slabMax!), Math.max(p.slabMin!, p.slabMax!) + 15],
        depth,
        rowGap: sun,
        yard: [30, 46],
        sizes: [0.15, 0.4, 0.3, 0.15],
        endGap: fire,
      },
      random,
    );
    let tall = p.tallSlab === 1;
    for (const row of rows) {
      if (!clear(row.ring, 6)) continue;
      const isTall = tall && row.last;
      if (isTall) tall = false;
      add1({
        plot: -1,
        ring: row.ring,
        role: isTall ? 'apartments' : 'slab',
        attached: false,
        rules: [
          u.x === 1 || u.y === 1
            ? 'Row of five-storey slabs'
            : 'Row of slabs turned with its court',
          isTall
            ? 'The tall slab, in the last row so it shades no other'
            : `Rows of a group ${fmt(sun)} apart: ${p.sunRatio} × the tallest slab's ${fmt(slabHeight())}`,
          `Group ${row.group + 1} of the court; ends ${fmt(fire)} apart`,
        ],
      });
    }
    // Garages along one side, a boiler house in a corner.
    // Service buildings along the court's edges where they find room: one or two rows of
    // garage boxes, the boiler house, a transformer substation.
    const service: [number, number, BuildingRole, string, string][] = [
      [
        Math.round(random.uniform(30, 48)),
        6,
        'garage',
        'A row of garage boxes at the edge of the court',
        'One storey',
      ],
      [
        Math.round(random.uniform(24, 42)),
        6,
        'garage',
        'A second row of garage boxes',
        'One storey',
      ],
      [12, 9, 'workshop', "The court's boiler house", '12 m × 9 m, one storey'],
      [6, 4.5, 'workshop', 'Transformer substation', '6 m × 4.5 m'],
    ];
    const at = [0.2, 0.8, 0.5, 0.35, 0.65];
    const start = Math.floor(random.next() * 4);
    for (const [k, [a, d, role, what, size]] of service.entries()) {
      found: for (let side = 0; side < 4; side++)
        for (const f of at) {
          const e2 = (start + side + k) % 4;
          const along = e2 % 2 === 0;
          const span = along ? g.maxX - g.minX : g.maxY - g.minY;
          const c = (along ? g.minX : g.minY) + f * span;
          const ring = along
            ? box(
                c - a / 2,
                e2 === 0 ? g.minY : g.maxY - d,
                c + a / 2,
                e2 === 0 ? g.minY + d : g.maxY,
              )
            : box(
                e2 === 1 ? g.maxX - d : g.minX,
                c - a / 2,
                e2 === 1 ? g.maxX : g.minX + d,
                c + a / 2,
              );
          if (!clear(ring, 6)) continue;
          add1({ plot: -1, ring, role, attached: false, rules: [what, size] });
          break found;
        }
    }
  }
  return out;
}

function microFootprints(ctx: Context, plot: Plot, block: Block): Draft[] {
  const e = estateOf(estates(ctx, microSpec(ctx)), block);
  return e ? onPlot(microPlan(ctx, e), plot) : [];
}

/** An inner court of a microdistrict: inside the loop, between its roads and the street through. */
const isMicroCourt = (b: Block) =>
  b.edgeRoles.some((r) => r === MICRO_ROAD) &&
  b.edgeRoles.every((r) => r === MICRO_ROAD || r === MICRO_STREET);

/** What an inner court of a microdistrict holds: each microdistrict draws one court a park and
 * one the school, the others housing. */
function courtOf(ctx: Context, block: Block): 'park' | 'school' | 'housing' {
  const estate = estateOf(estates(ctx, microSpec(ctx)), block);
  if (!estate) return 'housing';
  const c = boxOf(block.lot ?? block.face);
  const q = (c.minX + c.maxX) / 2 > estate.cross.x ? 1 : 0;
  const r = (c.minY + c.maxY) / 2 > estate.cross.y ? 2 : 0;
  const { park, school } = courtRoles(ctx, estate);
  return q + r === park ? 'park' : q + r === school ? 'school' : 'housing';
}

export const superblock: Morphology = {
  id: 'superblock',
  name: 'Superblocks',
  country: 'de',
  sizeM: 800,
  reference: {
    blockM:
      'Barcelona superilla about 400 × 400 (3 × 3 Eixample blocks of 113 × 113, 133.3 street to street); Soviet mikrorayon 10-60 ha; Chinese superblock 300-500 a side',
    streetsM:
      'Eixample streets 20 between building lines; superilla inner streets one lane, 10-20 km/h, the rest plaza; microdistrict arterials 30-50, service roads 3.5-6',
    plotM: 'Eixample plots 14-22 frontage; a microdistrict is one plot a group of slabs',
    setbackM: 'Eixample 0 (build-to), corners chamfered 15 along each side; slabs free-standing',
    coverage: 'Eixample 60-70 %, FAR 4-5; microdistrict 15-30 %, FAR 1-2',
    storeys: '5-8 (Eixample); 5, 9, 12-16 (microdistrict); 5-6 (Chinese work-unit)',
    roofs: 'Flat (Eixample terraces); flat concrete panels, grey or white',
    parking:
      'Underground under the Eixample blocks; on the superilla ring only; surface lots in the microdistrict yards',
    greenery:
      'Eixample courtyards; superilla plazas with planters; microdistrict lawns, a school in the middle',
  },
  params: [
    {
      key: 'variant',
      label: 'Microdistrict (not the superilla)',
      min: 0,
      max: 1,
      step: 1,
      toggle: true,
    },
    { key: 'blockPitch', label: 'Block pitch', min: 90, max: 200, step: 0.1, unit: ' m' },
    { key: 'blocksPerSuperilla', label: 'Blocks a superilla side', min: 2, max: 4, step: 1 },
    { key: 'calmed', label: 'Inner streets calmed', min: 0, max: 1, step: 1, toggle: true },
    { key: 'passatgeShare', label: 'Blocks with a passatge', min: 0, max: 1, step: 0.05 },
    { key: 'deadEndShare', label: 'Passatges ending inside', min: 0, max: 1, step: 0.05 },
    { key: 'interiorBuilt', label: 'Block interiors built over', min: 0, max: 1, step: 0.05 },
    { key: 'chamfer', label: 'Corner chamfer', min: 0, max: 20, step: 0.5, unit: ' m' },
    { key: 'frontageMin', label: 'Plot frontage from', min: 6, max: 40, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 6, max: 60, step: 0.5, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 20, max: 60, step: 1, unit: ' m' },
    { key: 'buildingDepth', label: 'Building depth', min: 10, max: 30, step: 0.5, unit: ' m' },
    { key: 'minLevels', label: 'Storeys from (superilla)', min: 1, max: 20, step: 1 },
    { key: 'maxLevels', label: 'Storeys to (superilla)', min: 1, max: 20, step: 1 },
    { key: 'treeSpacing', label: 'Street trees every', min: 5, max: 30, step: 0.5, unit: ' m' },
    {
      key: 'superblockSize',
      label: 'Microdistrict: arterial spacing',
      min: 250,
      max: 600,
      step: 10,
      unit: ' m',
    },
    {
      key: 'median',
      label: 'Microdistrict: carriageways apart',
      min: 0,
      max: 40,
      step: 1,
      unit: ' m',
    },
    {
      key: 'openings',
      label: 'Microdistrict: median openings every',
      min: 0,
      max: 400,
      step: 10,
      unit: ' m',
    },
    {
      key: 'tallSlab',
      label: 'Microdistrict: a tall slab a court',
      min: 0,
      max: 1,
      step: 1,
      toggle: true,
    },
    {
      key: 'strip',
      label: 'Microdistrict: strip along the arterials',
      min: 15,
      max: 80,
      step: 1,
      unit: ' m',
    },
    {
      key: 'slabDepth',
      label: 'Microdistrict: slab depth',
      min: 10,
      max: 16,
      step: 0.5,
      unit: ' m',
    },
    {
      key: 'slabMin',
      label: 'Microdistrict: slab length from',
      min: 24,
      max: 150,
      step: 1,
      unit: ' m',
    },
    {
      key: 'slabMax',
      label: 'Microdistrict: slab length to',
      min: 24,
      max: 200,
      step: 1,
      unit: ' m',
    },
    {
      key: 'blockGap',
      label: 'Microdistrict: gap between slab ends',
      min: 6,
      max: 40,
      step: 1,
      unit: ' m',
    },
    { key: 'sunRatio', label: 'Microdistrict: row spacing (× height)', min: 0, max: 3, step: 0.05 },
    {
      key: 'vary',
      label: 'Microdistrict: sizes vary by',
      min: 0,
      max: 0.3,
      step: 0.01,
    },
    {
      key: 'cornerShare',
      label: 'Microdistrict: L blocks at the corners',
      min: 0,
      max: 1,
      step: 0.05,
    },
    { key: 'turn', label: 'Microdistrict: courts with turned rows', min: 0, max: 1, step: 0.05 },
  ],
  defaults: {
    variant: 0,
    blockPitch: 133.3,
    blocksPerSuperilla: 3,
    calmed: 1,
    passatgeShare: 0.6,
    deadEndShare: 0.35,
    interiorBuilt: 0.6,
    chamfer: 15,
    frontageMin: 7,
    frontageMax: 16,
    plotDepth: 28,
    buildingDepth: 24,
    minLevels: 3,
    maxLevels: 9,
    treeSpacing: 5.5,
    superblockSize: 400,
    median: 28,
    openings: 110,
    tallSlab: 1,
    strip: 40,
    slabDepth: 12,
    slabMin: 45,
    slabMax: 65,
    blockGap: 18,
    sunRatio: 2,
    vary: 0.15,
    cornerShare: 0.75,
    turn: 0.5,
  },
  presets: {
    'Superilla (Barcelona)': {},
    'Eixample, not calmed': { calmed: 0 },
    Microdistrict: { variant: 1, minLevels: 9, maxLevels: 14 },
    'Work-unit superblock (China)': {
      variant: 1,
      superblockSize: 300,
      median: 0,
      strip: 25,
      chamfer: 0,
      slabMin: 40,
      slabMax: 60,
      blockGap: 10,
      sunRatio: 1.7,
    },
  },
  styles: {
    apartments: {
      tags: {
        building: { apartments: 7, residential: 3 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 1 },
        'building:material': { '-': 1 },
        'building:colour': { '-': 1 },
      },
      levels: [5, 8],
      built: [1870, 1935],
    },
    workshop: {
      tags: {
        building: { commercial: 3, retail: 2, industrial: 1, yes: 2 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 3, gravel: 1, concrete: 1 },
        'roof:colour': { '-': 3, '#8f8a82': 1 },
        'building:material': { plaster: 3, brick: 2, concrete: 1 },
        'building:colour': { '-': 3, '#d9c3a0': 1, '#c9b8a0': 1 },
      },
      levels: [1, 1],
      built: [1890, 1970],
    },
    slab: {
      tags: {
        building: { apartments: 9, residential: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 1 },
        'building:material': { '-': 1 },
        'building:colour': { '-': 1 },
      },
      levels: [4, 5],
      built: [1960, 1990],
    },
    garage: {
      tags: {
        building: { garages: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 2, '#6f6f6f': 1 },
        'building:material': { brick: 2, concrete: 2 },
        'building:colour': { '-': 2, '#9c8f80': 1 },
      },
      levels: [1, 1],
      built: [1960, 1990],
    },
    school: {
      tags: {
        building: { school: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 1 },
        'building:material': { brick: 4, plaster: 4, concrete: 2 },
        'building:colour': { '-': 2, '#d7b98e': 2, '#e4ddd0': 2 },
      },
      levels: [2, 4],
      built: [1960, 1990],
    },
  },
  build: {
    streets(ctx) {
      return ctx.params.variant === 1
        ? estateNetwork(ctx, microSpec(ctx), ' Prospekt')
        : superillaStreets(ctx);
    },
    zone(ctx, blocks) {
      const p = ctx.params;
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (p.variant === 1)
          // A corridor's median is planted, not built.
          return orientedBox(b.lot).width < 20
            ? { use: 'none', subdivision: { kind: 'none' } }
            : isMicroCourt(b) && courtOf(ctx, b) === 'park'
              ? { use: 'park', subdivision: { kind: 'none' } }
              : { use: 'perimeter', subdivision: { kind: 'whole' } };
        // A block too narrow for two plot depths and a yard (a half block beside a passatge) is
        // built back to back: its plots meet in its middle.
        // A whole block whose interior is built over has plots running nearly to its middle,
        // round a light well (pati de llums) LIGHT_WELL_M across.
        const width = orientedBox(b.lot).width;
        const depth =
          width < 2 * p.plotDepth! + 12
            ? width / 2 - 0.05
            : interiorBuilt(ctx, b)
              ? (width - LIGHT_WELL_M) / 2
              : p.plotDepth!;
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            depth,
            frontage: [lo, hi],
            fronting: [THROUGH, CALMED, PASSATGE],
          },
        };
      });
    },
    footprints(ctx, plot, block) {
      return ctx.params.variant === 1
        ? microFootprints(ctx, plot, block)
        : superillaFootprints(ctx, plot, block);
    },
    ...PARKING_PRESETS.superblock,
    greenery: ['park', 'courtyard', 'street-trees', 'yard-trees'],
  },
};

// TASK-572: the superilla's blocks are the Eixample's, the microdistrict's slabs Soviet panel
// housing; workshops, garages and schools keep the Model city's own look.
themed(superblock.styles, (role, p) =>
  role === 'slab' || (role === 'apartments' && p.variant === 1)
    ? 'microdistrict'
    : role === 'apartments'
      ? 'eixample'
      : undefined,
);
