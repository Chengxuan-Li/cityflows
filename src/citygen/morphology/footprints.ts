import type { Random } from '../../geo/random';
import {
  add,
  cleanRing,
  clipConvex,
  contains,
  dist,
  dot,
  isConvex,
  isSimple,
  left,
  lerp,
  meet,
  minWidth,
  overlapArea,
  orientedBox,
  scale,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import type { Block, BuildingRole, Footprint, Plot } from './types';

/**
 * TASK-556: the footprint rules a morphology picks from, each giving outlines inside one plot.
 *
 * - `attached`: a band along the plot's front, from a setback to a depth, its whole width, so that
 *   it shares its side walls with the neighbours' bands (a row, a perimeter block). On a corner plot
 *   the band turns the corner (an L).
 * - `detached`: a rectangle square to the front line behind a front setback, clear of the side
 *   lines by a side setback, its area held to a coverage; an attached garage beside it where the
 *   width allows.
 * - `alongBack`: a long building at the back of a whole plot, its front to a chosen side (the strip
 *   mall, its lot in front, `parking.ts`).
 * - `centred`: a rectangle in the middle of the plot along its long side (a church).
 */

export type Draft = Omit<Footprint, 'id' | 'tags'>;

/** No building narrower than this. */
export const MIN_BUILDING_WIDTH_M = 3.5;

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

/** A polyline moved `d` to its left (inward for a counter-clockwise ring); null where it turns
 * over. Its ends move square to their segments. */
function offsetLine(line: Point[], d: number): Point[] | null {
  const dirs = line.slice(1).map((p, i) => unit(sub(p, line[i]!)));
  const out = [add(line[0]!, left(dirs[0]!), d)];
  for (let i = 1; i + 1 < line.length; i++) {
    const u0 = dirs[i - 1]!,
      u1 = dirs[i]!;
    out.push(
      meet(add(line[i]!, left(u0), d), u0, add(line[i]!, left(u1), d), u1) ??
        add(line[i]!, left(u1), d),
    );
  }
  out.push(add(line.at(-1)!, left(dirs.at(-1)!), d));
  for (let i = 1; i < out.length; i++)
    if (dot(sub(out[i]!, out[i - 1]!), dirs[i - 1]!) <= 0) {
      // A short middle side (a chamfer) shrinks to nothing: the outer sides meet instead.
      if (line.length < 4) return null;
      const u0 = dirs[0]!,
        u1 = dirs.at(-1)!;
      const x = meet(add(line[0]!, left(u0), d), u0, add(line.at(-1)!, left(u1), d), u1);
      return x ? [out[0]!, x, out.at(-1)!] : null;
    }
  return out;
}

/** The band from `setback` to `setback + depth` behind the plot's front, its whole width. */
export function attached(
  plot: Plot,
  setback: number,
  depth: number,
  role: BuildingRole,
): Draft | null {
  if (!plot.front || !plot.back || plot.depth <= 0) return null;
  const t0 = Math.max(0, setback / plot.depth),
    t1 = Math.min(1, (setback + depth) / plot.depth);
  if (t1 - t0 < 0.05) return null;
  let ring: Point[];
  if (plot.kind === 'corner') {
    const near = setback > 0 ? offsetLine(plot.front, setback) : plot.front;
    const far = t1 >= 0.97 ? null : offsetLine(plot.front, setback + depth);
    if (!near) return null;
    ring = cleanRing(far ? [...near, ...far.reverse()] : [...near, ...plot.back]);
    // A corner trimmed where it meets the plots across its block (`parcels.ts`, TASK-566): the L
    // within what is left of it.
    if (
      plot.back.length > 1 &&
      isConvex(plot.ring) &&
      (!valid(ring, plot) || overlapArea(ring, plot.ring) < signedArea(ring) - 1e-3)
    )
      ring = clipConvex(ring, plot.ring);
  } else {
    const f = plot.front.map((p, i) => lerp(p, plot.back![i]!, t0));
    const b = plot.back.map((p, i) => lerp(plot.front![i]!, p, t1));
    ring = cleanRing([...f, ...b.reverse()]);
  }
  if (!valid(ring, plot)) return null;
  return {
    plot: plot.id,
    ring,
    role,
    attached: true,
    rules: [
      setback > 0 ? `Front setback ${fmt(setback)}` : 'On the build-to line',
      `Attached: the plot's whole width, ${fmt(Math.min(depth, plot.depth - setback))} deep`,
    ],
  };
}

/**
 * TASK-564: the attached band with a rear wing along one side wall, one L-shaped outline: the
 * back building of an old town house, the rear extension of a row house. The wing is `share` of
 * the plot's width (at least a room wide), `wingDepth` deep behind the band, on the `side` 0 (the
 * front's first end) or 1. Straight middle plots only; elsewhere, or where it does not fit, the
 * plain band.
 */
export function attachedWing(
  plot: Plot,
  setback: number,
  depth: number,
  wing: { depth: number; share: number; side: 0 | 1 },
  role: BuildingRole,
): Draft | null {
  const band = attached(plot, setback, depth, role);
  if (!band || plot.kind !== 'middle' || plot.front!.length !== plot.back!.length) return band;
  const reach = setback + depth + wing.depth;
  if (reach > plot.depth - 1 || wing.depth < MIN_BUILDING_WIDTH_M) return band;
  // TASK-566: on a plot of more than one piece (a bend, a trimmed back) the wing stands in the
  // piece at its side, a share of that piece wide.
  const front = plot.front!,
    back = plot.back!;
  const t0 = setback / plot.depth,
    t1 = (setback + depth) / plot.depth,
    t2 = reach / plot.depth;
  const F = front.map((f, k) => lerp(f, back[k]!, t0)),
    P = front.map((f, k) => lerp(f, back[k]!, t1)),
    Q = front.map((f, k) => lerp(f, back[k]!, t2));
  const m = front.length - 1;
  const [i, j] = wing.side === 0 ? [0, 1] : [m, m - 1];
  if (wing.share * Math.min(dist(P[i]!, P[j]!), dist(Q[i]!, Q[j]!)) < MIN_BUILDING_WIDTH_M)
    return band;
  const Ps = lerp(P[i]!, P[j]!, wing.share),
    Qs = lerp(Q[i]!, Q[j]!, wing.share);
  const ring = cleanRing(
    wing.side === 0
      ? [...F, ...P.slice(1).reverse(), Ps, Qs, Q[0]!]
      : [...F, Q[m]!, Qs, Ps, ...P.slice(0, m).reverse()],
  );
  if (!valid(ring, plot)) return band;
  band.ring = ring;
  band.rules.push(`Rear wing along a side wall, ${fmt(wing.depth)} deep`);
  return band;
}

/** An outline wide enough, simple and inside its plot. */
function valid(ring: Point[], plot: Plot): boolean {
  return (
    ring.length >= 3 &&
    signedArea(ring) >= 15 &&
    isSimple(ring) &&
    minWidth(ring) >= MIN_BUILDING_WIDTH_M &&
    contains(plot.ring, ring)
  );
}

/** The plot's frame: `u` along its front, `n` into it, and the front line's depth along `n`. */
function frameOf(plot: Plot, longestFront = false) {
  const front = plot.front ?? plot.ring;
  let u = unit(sub(front[1]!, front[0]!)),
    longest = 0,
    along = [front[0]!, front[1]!];
  for (let i = 1; i < front.length; i++) {
    const l = dist(front[i]!, front[i - 1]!);
    if (l > longest)
      [longest, u, along] = [l, unit(sub(front[i]!, front[i - 1]!)), [front[i - 1]!, front[i]!]];
  }
  if (!plot.front) {
    const box = orientedBox(plot.ring);
    u = box.u;
  }
  const n = left(u);
  const ns = plot.ring.map((p) => dot(p, n));
  const us = plot.ring.map((p) => dot(p, u));
  const frontN = plot.front
    ? Math.max(...(longestFront ? along : plot.front).map((p) => dot(p, n)))
    : Math.min(...ns);
  return { u, n, frontN, backN: Math.max(...ns), u0: Math.min(...us), u1: Math.max(...us) };
}

const rect = (u: Point, n: Point, a0: number, a1: number, b0: number, b1: number): Point[] => [
  add(scale(u, a0), n, b0),
  add(scale(u, a1), n, b0),
  add(scale(u, a1), n, b1),
  add(scale(u, a0), n, b1),
];

/** Whether the ring, grown by `margin` on every side, stays in the plot. */
function fitsWithMargin(ring: Point[], plot: Plot, margin: number): boolean {
  // A rectangle grown by its own frame: each corner moved out along both of its sides.
  const grown = ring.map((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length]!,
      next = ring[(i + 1) % ring.length]!;
    return add(add(p, unit(sub(p, prev)), margin), unit(sub(p, next)), margin);
  });
  return contains(plot.ring, grown);
}

export interface DetachedRule {
  front: number;
  side: number;
  rear: number;
  /** House width and depth ranges. */
  width: readonly [number, number];
  depth: readonly [number, number];
  /** The most of the plot the buildings may cover. */
  coverage: number;
  /** Share of houses with an attached two-car garage. */
  garage: number;
  /** The garage drawn in the house's own outline (one footprint, as most US houses are mapped),
   * not as a building beside it (TASK-564); absent, beside it. */
  joinGarage?: boolean;
  /** The front setback taken from the plot's longest front side only: a corner plot's other
   * front is a side (TASK-564); absent, from the deepest point of every front. */
  longestFront?: boolean;
  /** Where the house does not fit behind the front setback, it moves deeper or to one side
   * (TASK-566); absent, the plot stays empty. */
  slide?: boolean;
}

/** Moves tried for `slide`: metres deeper, and a share of the plot's width aside. */
const SLIDES: [number, number][] = [
  [0, -0.2],
  [0, 0.2],
  [4, 0],
  [4, -0.2],
  [4, 0.2],
  [8, 0],
  [8, -0.25],
  [8, 0.25],
  [12, 0],
  [12, -0.25],
  [12, 0.25],
  [16, 0],
  [20, 0],
  [24, 0],
];

/** A detached house, and its garage, on the plot. */
export function detached(plot: Plot, rule: DetachedRule, random: Random): Draft[] {
  const { u, n, frontN, backN, u0, u1 } = frameOf(plot, rule.longestFront);
  const area = signedArea(plot.ring);
  // No wider than the plot's front less its side setbacks.
  const span = u1 - u0 - 2 * rule.side - 0.1;
  const w0 = Math.min(span, random.uniform(rule.width[0], rule.width[1]));
  const front0 = frontN + rule.front;
  const d0 = Math.min(random.uniform(rule.depth[0], rule.depth[1]), backN - rule.rear - front0);
  if (d0 < MIN_BUILDING_WIDTH_M + 2) return [];
  const withGarage = random.next() < rule.garage;
  const gw = 6.5,
    gd = 6.5;
  const mid0 = (u0 + u1) / 2 + random.uniform(-0.1, 0.1) * (u1 - u0);
  const garageLeft = random.next() < 0.5;
  const place = (front: number, mid: number, w: number, d: number): Draft[] => {
    for (let attempt = 0; attempt < 8; attempt++) {
      // Joined, where the plot is too narrow for both side by side, the garage stands in front
      // of one side of the house, 3 m forward of it: one outline, the house as wide as drawn.
      if (withGarage && rule.joinGarage && attempt < 5 && w + gw > span && w >= gw + 4) {
        const ahead = 3,
          dd = Math.min(d, backN - rule.rear - front - ahead);
        const a0 = mid - w / 2;
        const [g0, g1] = garageLeft ? [a0, a0 + gw] : [a0 + w - gw, a0 + w];
        const pt = (a: number, b: number) => add(scale(u, a), n, b);
        const f = front + ahead;
        const outline = garageLeft
          ? [
              pt(g0, front),
              pt(g1, front),
              pt(g1, f),
              pt(a0 + w, f),
              pt(a0 + w, f + dd),
              pt(a0, f + dd),
            ]
          : [pt(a0, f), pt(g0, f), pt(g0, front), pt(g1, front), pt(g1, f + dd), pt(a0, f + dd)];
        const box = rect(u, n, a0, a0 + w, front, f + dd);
        if (
          dd >= MIN_BUILDING_WIDTH_M + 2 &&
          w * dd + gw * ahead <= rule.coverage * area &&
          fitsWithMargin(box, plot, rule.side)
        ) {
          const ring = cleanRing(outline);
          if (isSimple(ring) && signedArea(ring) > 0)
            return [
              {
                plot: plot.id,
                ring,
                role: 'house',
                attached: false,
                rules: [
                  `Front setback ${fmt(rule.front)} to the garage, the house 3 m behind it`,
                  `Side setbacks ${fmt(rule.side)} or more`,
                  `Coverage at most ${Math.round(rule.coverage * 100)} %`,
                  `${fmt(w)} × ${fmt(dd)}, its two-car garage in front of one side`,
                ],
              },
            ];
        }
      }
      const garage = withGarage && attempt < 5 && w + gw <= span;
      const total = w + (garage ? gw : 0);
      if (w * d + (garage ? gw * gd : 0) > rule.coverage * area) {
        w *= 0.9;
        d = Math.max(MIN_BUILDING_WIDTH_M + 2, d * 0.95);
        continue;
      }
      const a0 = mid - total / 2;
      const houseA = garage && garageLeft ? a0 + gw : a0;
      const house = rect(u, n, houseA, houseA + w, front, front + d);
      const garageRing = garage
        ? rect(
            u,
            n,
            garageLeft ? a0 : houseA + w,
            garageLeft ? a0 + gw : houseA + w + gw,
            front - 1,
            front - 1 + gd,
          )
        : null;
      const ok =
        fitsWithMargin(house, plot, rule.side) &&
        (!garageRing || fitsWithMargin(garageRing, plot, rule.side));
      if (!ok) {
        w *= 0.88;
        if (w < MIN_BUILDING_WIDTH_M + 1) return [];
        continue;
      }
      if (garageRing && rule.joinGarage) {
        // One outline: the house and the garage stepped a metre forward on its side.
        const g0 = garageLeft ? a0 : houseA + w,
          g1 = g0 + gw;
        const f = front,
          g = front - 1;
        const joined = garageLeft
          ? [
              add(scale(u, g0), n, g),
              add(scale(u, g1), n, g),
              add(scale(u, g1), n, f),
              add(scale(u, houseA + w), n, f),
              add(scale(u, houseA + w), n, f + d),
              add(scale(u, g1), n, f + d),
              add(scale(u, g1), n, g + gd),
              add(scale(u, g0), n, g + gd),
            ]
          : [
              add(scale(u, houseA), n, f),
              add(scale(u, g0), n, f),
              add(scale(u, g0), n, g),
              add(scale(u, g1), n, g),
              add(scale(u, g1), n, g + gd),
              add(scale(u, houseA + w), n, g + gd),
              add(scale(u, houseA + w), n, f + d),
              add(scale(u, houseA), n, f + d),
            ];
        const ring = cleanRing(joined);
        if (isSimple(ring) && signedArea(ring) > 0)
          return [
            {
              plot: plot.id,
              ring,
              role: 'house',
              attached: false,
              rules: [
                `Front setback ${fmt(rule.front)} behind the deepest point of the front`,
                `Side setbacks ${fmt(rule.side)} or more`,
                `Coverage at most ${Math.round(rule.coverage * 100)} %`,
                `${fmt(w)} × ${fmt(d)}, its two-car garage in the same outline`,
              ],
            },
          ];
      }
      const rules = [
        `Front setback ${fmt(rule.front)} behind the deepest point of the front`,
        `Side setbacks ${fmt(rule.side)} or more`,
        `Coverage at most ${Math.round(rule.coverage * 100)} %`,
      ];
      const out: Draft[] = [
        {
          plot: plot.id,
          ring: house,
          role: 'house',
          attached: false,
          rules: [...rules, `${fmt(w)} × ${fmt(d)}`],
        },
      ];
      if (garageRing)
        out.push({
          plot: plot.id,
          ring: garageRing,
          role: 'garage',
          attached: true,
          rules: ['Two-car garage beside the house, a metre forward of it'],
        });
      return out;
    }
    return [];
  };
  const first = place(front0, mid0, w0, d0);
  if (first.length || !rule.slide) return first;
  // TASK-566: a lot narrow at its front (a pie lot on the outside of a curve, a lot fanning out
  // behind a corner) takes its house deeper or to one side, where it is wide enough.
  for (const [dn, du] of SLIDES) {
    const front = front0 + dn;
    const d = Math.min(d0, backN - rule.rear - front);
    if (d < MIN_BUILDING_WIDTH_M + 2) continue;
    const out = place(front, mid0 + du * (u1 - u0), w0, d);
    if (out.length) return out;
  }
  return [];
}

/** A long building at the back of the plot from the side `faceU` runs along, `depth` deep. */
export function alongBack(
  plot: Plot,
  faceU: Point,
  depth: number,
  margin: number,
  role: BuildingRole,
): Draft | null {
  const u = unit(faceU),
    n = left(u);
  const us = plot.ring.map((p) => dot(p, u));
  const ns = plot.ring.map((p) => dot(p, n));
  const backN = Math.max(...ns);
  let a0 = Math.min(...us) + margin,
    a1 = Math.max(...us) - margin;
  for (let attempt = 0; attempt < 10 && a1 - a0 > 20; attempt++) {
    const ring = rect(u, n, a0, a1, backN - margin - depth, backN - margin);
    if (valid(ring, plot))
      return {
        plot: plot.id,
        ring,
        role,
        attached: false,
        rules: [
          `Along the back of the plot, ${fmt(margin)} from its line`,
          `${fmt(a1 - a0)} long, ${fmt(depth)} deep, its front to the lot`,
        ],
      };
    a0 += 4;
    a1 -= 4;
  }
  return null;
}

/** A rectangle in the plot's middle along its long side, `margin` clear of its line. */
export function centred(
  plot: Plot,
  length: number,
  width: number,
  margin: number,
  role: BuildingRole,
): Draft | null {
  const box = orientedBox(plot.ring);
  let l = Math.min(length, box.length - 2 * margin),
    w = Math.min(width, box.width - 2 * margin);
  for (let attempt = 0; attempt < 8 && l > 8 && w > 6; attempt++) {
    const c = box.centre;
    const ring = [
      add(add(c, box.u, -l / 2), box.v, -w / 2),
      add(add(c, box.u, l / 2), box.v, -w / 2),
      add(add(c, box.u, l / 2), box.v, w / 2),
      add(add(c, box.u, -l / 2), box.v, w / 2),
    ];
    const ccw = signedArea(ring) < 0 ? ring.reverse() : ring;
    if (valid(ccw, plot) && fitsWithMargin(ccw, plot, margin - 0.5))
      return {
        plot: plot.id,
        ring: ccw,
        role,
        attached: false,
        rules: [`In the middle of its block, ${fmt(l)} × ${fmt(w)}, along its long side`],
      };
    l *= 0.9;
    w *= 0.9;
  }
  return null;
}

/** A block's lot-line edge of the given role, the longest. */
export function longestEdge(block: Block, roles: readonly string[]): { a: Point; b: Point } | null {
  const lot = block.lot;
  if (!lot) return null;
  let best: { a: Point; b: Point } | null = null;
  for (let i = 0; i < lot.length; i++) {
    if (!roles.includes(block.edgeRoles[i]!)) continue;
    const a = lot[i]!,
      b = lot[(i + 1) % lot.length]!;
    if (!best || dist(a, b) > dist(best.a, best.b)) best = { a, b };
  }
  return best;
}
