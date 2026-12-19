import { themed } from './style';
import { GREEN_FORMS } from './greenery-species';
import { PARKING_PRESETS } from './parking-presets';
import { bodies } from './bodies';
import { attached, MIN_BUILDING_WIDTH_M, type Draft } from './footprints';
import {
  add,
  cleanRing,
  clipConvex,
  isSimple,
  overlapArea,
  cross,
  dist,
  dot,
  left,
  lerp,
  minWidth,
  orientedBox,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { namer, ROLES } from './network';
import { across, behind, frameOf, outline } from './plot-frame';
import { ringDistance } from './site';
import {
  clipSegment,
  direction,
  fillPatch,
  layout,
  patches,
  recoverLots,
  type FabricRule,
} from './patchwork';
import { cleanGraph, planarize, toNetwork, type Line } from './planar';
import type { Block, Context, Morphology, Network, Plot, StreetRole, Zoning } from './types';
import type { Random } from '../../geo/random';

/**
 * TASK-558: Victorian and Edwardian by-law terraces. One or two main roads cross the area and a
 * few older lanes run off them; between them lie estates, each laid out on its own at its own
 * angle (as Walthamstow's and Harehills' were, field by field): long parallel terrace streets (36
 * ft by-law streets, here 13 m between the lot lines) lined on both sides by rows of narrow
 * plots, back to back with a back alley between their yards where `alleys` is on, and cross
 * streets every `terraceLength` metres, mostly staggered so that they meet the terrace streets in
 * Ts; a share (`deadEnds`) stop short of their estate's edge. The frame street runs just outside
 * the area, so that the area is a window on the fabric.
 *
 * Each house is two or three storeys (the references mix both, three where attics were built
 * into or rows built taller) on the street line or behind a small front garden (most streets have
 * them), the main body two rooms deep across the plot's whole width, and a narrower rear
 * outrigger (the back kitchen and scullery) along one party wall, paired with the neighbour's so
 * that the two share a wall and their yards open beside them; the yard behind is at least 10 ft
 * deep as the by-laws asked. The main roads are shopping parades; the terraces' end houses on them
 * are corner shops or pubs, and a share of those on the cross streets. A share (`works`) of the
 * small blocks among the terraces are built over whole: a works, a depot or a board school.
 */

const FRONTING: StreetRole[] = ['street', 'local', 'collector'];
/** The by-law rear yard: 10 ft deep at least. */
const YARD_MIN_M = 3;
/** No house shallower than this, front to back (two rooms of 3.5 m). */
export const MIN_HOUSE_DEPTH_M = 7;
/** A back-to-back is one room deep: 4-5 m (Leeds' through-less houses, 1787-1937). */
const MIN_BACK_TO_BACK_DEPTH_M = 4;
/** A face this large (m²) among the terraces is a recreation ground, where `parks` asks for one:
 * open grass, unplanted (Harehills' are mapped without trees), not a park with tree rows. */
const PARK_M2 = 8000;
/** Back-to-back estates: the share of cross streets offset from one street to the next. */
const B2B_STAGGER = 0.7;
/** A back-to-back's front garden, at the least. */
const MIN_GARDEN_M = 2;
/** A corner plot's frontage on its two streets, at most, for a house: the usual corner's two
 * plot depths and the corner (56-73 m); past it the corner is sharp and the plot runs on. */
const MAX_CORNER_FRONTAGE_M = 75;

/** The area's frame runs this far outside it, so that the area is a window on the fabric. */
const FRAME_MARGIN_M = 15;
/** A face smaller than this, or narrower, is merged with a neighbour. */
const MIN_LOT_M2 = 600;
const MIN_LOT_WIDTH_M = 8;
/** Street pieces shorter than this (a jog between staggered cross streets) collapse. */
const MIN_EDGE_M = 16;
/** Blocks of this size (m²) may be a works or a school built over whole (the references'
 * large footprints among the terraces: 500 m² and more, 30-100 m long). */
const WORKS_M2 = [600, 3000] as const;
/** A works' sheds or a school's wings: one roof each (m², m). */
const WORKS_BODY_M2 = 1200;
const WORKS_BODY_WIDTH_M = 25;

/**
 * The streets: one or two main roads (collectors) across the area, and between them and the
 * area's frame, patches of terraces laid out estate by estate, each at its own angle: terrace
 * streets `period` apart (two plots back to back, an alley between where `alleys` is on), cross
 * streets every `terraceLength`, mostly staggered so that they meet the terrace streets in Ts, a
 * few terrace streets stopping short of the patch's edge (dead ends).
 */
function streets(ctx: Context): Network {
  const p = ctx.params;
  const random = ctx.random('estates');
  const name = namer(ctx.random('names'));
  const half = ctx.sizeM / 2 + FRAME_MARGIN_M;
  const corners = [
    { x: -half, y: -half },
    { x: half, y: -half },
    { x: half, y: half },
    { x: -half, y: half },
  ];
  const fixed: Line[] = corners.map((c, k) => ({
    points: [c, corners[(k + 1) % 4]!],
    role: 'local',
    name: name(' Street'),
    fixed: true,
  }));
  // Main roads: through the middle third of the area, the second at a fair angle to the first.
  if (p.highRoad === 1) {
    const roads = random.next() < 0.6 ? 2 : 1;
    const first = random.uniform(0, 4);
    for (let k = 0; k < roads; k++) {
      const u = direction(first + (k ? random.uniform(0.6, 1.4) : 0));
      const through = {
        x: random.uniform(-0.15, 0.15) * ctx.sizeM,
        y: random.uniform(-0.15, 0.15) * ctx.sizeM,
      };
      const piece = clipSegment(
        corners,
        add(through, u, -2 * ctx.sizeM),
        add(through, u, 2 * ctx.sizeM),
      )[0];
      if (piece) fixed.push({ points: piece, role: 'collector', name: name(' Road'), fixed: true });
    }
  }
  // Estate boundaries: older lanes the estates were laid out between, local streets crossing
  // the area, each ending where it meets the first street across its way (a T, as a lane meets a
  // road), so that the estates are many and each its own shape.
  for (let k = 0; k < p.estates!; k++) {
    const u = direction(random.uniform(0, 4));
    const from = {
      x: random.uniform(-0.35, 0.35) * ctx.sizeM,
      y: random.uniform(-0.35, 0.35) * ctx.sizeM,
    };
    for (const sign of [-1, 1]) {
      const end = add(from, u, sign * 2 * ctx.sizeM);
      // Where the half line first meets a line already there.
      let t = 1;
      for (const line of fixed)
        for (let i = 1; i < line.points.length; i++) {
          const x = meetSegments(from, end, line.points[i - 1]!, line.points[i]!);
          if (x !== null && x > 1e-6) t = Math.min(t, x);
        }
      if (t < 1)
        fixed.push({
          points: [from, lerp(from, end, t)],
          role: 'local',
          name: name(' Lane'),
          fixed: true,
        });
    }
  }
  // Back-to-backs share their rear wall: no alley between the rows.
  const alleys = p.alleys === 1 && p.backToBack !== 1;
  const period =
    2 * (ROLES.street.clearance + p.plotDepth!) + (alleys ? 2 * ROLES.alley.clearance : 0);
  const lines: Line[] = [...fixed];
  // Recreation grounds: whole estates left open (Harehills' park and cemetery among the rows),
  // `parks` of the area at most, the larger estates first among those that fit.
  const all = patches(fixed);
  const total = all.reduce((t, q) => t + Math.abs(signedArea(q.ring)), 0);
  let open = p.parks! * total;
  const parks = new Set<number>();
  for (const k of all
    .map((_, k) => k)
    .sort((a, b) => Math.abs(signedArea(all[b]!.ring)) - Math.abs(signedArea(all[a]!.ring)))) {
    const area = Math.abs(signedArea(all[k]!.ring));
    if (area >= PARK_M2 && area <= open) {
      parks.add(k);
      open -= area;
    }
  }
  for (const [k, patch] of all.entries()) {
    if (parks.has(k)) continue;
    // The estate's terrace streets: square to one of its sides (a main road's more often, the
    // shops at their ends) or along it, each estate laid out on its own.
    const n = patch.ring.length;
    const weights = patch.ring.map(
      (q, k) => dist(q, patch.ring[(k + 1) % n]!) * (patch.edges[k]!.role === 'collector' ? 3 : 1),
    );
    let pick = random.uniform(
        0,
        weights.reduce((x, y) => x + y, 0),
      ),
      side = 0;
    while (side < n - 1 && pick > weights[side]!) pick -= weights[side++]!;
    const along = unit(sub(patch.ring[(side + 1) % n]!, patch.ring[side]!));
    const turn = random.uniform(-0.25, 0.25);
    const u = unit(
      random.next() < 0.65 ? add(left(along), along, turn) : add(along, left(along), turn),
    );
    const rule: FabricRule = {
      u,
      rowSpacing: period,
      crossSpacing: p.terraceLength! + 2 * ROLES.local.clearance,
      // Back-to-back streets mostly run on across their cross streets (Harehills: a quarter of
      // the junctions four-way, against a tenth among through terraces).
      stagger: p.backToBack === 1 ? B2B_STAGGER : 0.85,
      jitter: 0,
      alley: alleys,
      row: {
        role: 'street',
        name: () => name(random.pick([' Street', ' Terrace', ' Grove', ' Road'])),
      },
      cross: { role: 'local', name: () => name(' Street') },
    };
    const fabric = layout(
      patch.ring,
      rule,
      random,
      0,
      add(patch.ring[0]!, left(u), random.uniform(0, period)),
    );
    for (const line of fillPatch(patch.ring, rule, fabric)) {
      // A few terrace streets stop short of the patch's edge at one end.
      if (line.role === 'street' && random.next() < p.deadEnds!) {
        const [a, b] = line.points as [Point, Point];
        const cut = ROLES.local.clearance + p.plotDepth! + ROLES.street.clearance;
        if (dist(a, b) > 3 * cut) {
          const d = unit(sub(b, a));
          line.points = random.next() < 0.5 ? [a, add(b, d, -cut)] : [add(a, d, cut), b];
          line.deadEnd = true;
        }
      }
      lines.push(line);
    }
  }
  const graph = planarize(lines, 0.5);
  cleanGraph(graph, MIN_EDGE_M, (block) =>
    block.lot
      ? signedArea(block.lot) < MIN_LOT_M2 || minWidth(block.lot) < MIN_LOT_WIDTH_M
      : block.area < 4 * MIN_LOT_M2,
  );
  return toNetwork(graph);
}

/** Where segment a→b meets segment c→d, as a share of a→b; null where they do not meet. */
function meetSegments(a: Point, b: Point, c: Point, d: Point): number | null {
  const r = sub(b, a),
    q = sub(d, c);
  const den = cross(r, q);
  if (Math.abs(den) < 1e-12) return null;
  const t = cross(sub(c, a), q) / den,
    u = cross(sub(c, a), r) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/** The plot's end on a cross street, if it has one: that street's role. */
function endRole(plot: Plot, block: Block): StreetRole | null {
  const lot = block.lot;
  if (!lot || !plot.front) return null;
  const n = lot.length;
  for (let i = 0; i < n; i++) {
    const v = lot[i]!;
    // The run starts at v: the edge before v is the cross street; it ends at v: the edge after.
    if (dist(plot.front[0]!, v) < 0.01) return block.edgeRoles[(i + n - 1) % n]!;
    if (dist(plot.front.at(-1)!, v) < 0.01) return block.edgeRoles[i]!;
  }
  return null;
}

/** The street the plot fronts: the lot-line edge under its front's middle. */
function frontStreet(plot: Plot, block: Block): number {
  const lot = block.lot!;
  const f = plot.front!;
  const mid = { x: (f[0]!.x + f.at(-1)!.x) / 2, y: (f[0]!.y + f.at(-1)!.y) / 2 };
  let best = 0,
    bestD = Infinity;
  for (let i = 0; i < lot.length; i++) {
    const a = lot[i]!,
      b = lot[(i + 1) % lot.length]!;
    const u = unit(sub(b, a));
    const t = Math.min(dist(a, b), Math.max(0, dot(sub(mid, a), u)));
    const d = dist(mid, { x: a.x + u.x * t, y: a.y + u.y * t });
    if (d < bestD) [best, bestD] = [i, d];
  }
  return block.edgeStreets[best]!;
}

/** A terraced house: the main body across the plot behind the garden, the outrigger behind it
 * along one party wall; a plain band where the outrigger does not fit. */
function house(
  plot: Plot,
  garden: number,
  p: Record<string, number>,
  role: 'townhouse' | 'shop',
): Draft | null {
  const frame = frameOf(plot);
  const main = p.houseDepth!;
  if (frame) {
    const t0 = behind(frame, garden),
      t1 = behind(frame, garden + main);
    const room = frame.depth - garden - main - YARD_MIN_M;
    const back = Math.min(p.outriggerDepth!, room);
    const wing = across(frame, p.outriggerWidth!);
    if (back >= 2 && wing <= 0.8) {
      const t2 = behind(frame, garden + main + back);
      // Paired: an even plot's outrigger on its far side, an odd plot's on its near side, so the
      // two meet at their party wall.
      const st: [number, number][] =
        plot.id % 2 === 0
          ? [
              [0, t0],
              [1, t0],
              [1, t2],
              [1 - wing, t2],
              [1 - wing, t1],
              [0, t1],
            ]
          : [
              [0, t0],
              [1, t0],
              [1, t1],
              [wing, t1],
              [wing, t2],
              [0, t2],
            ];
      const ring = outline(plot, frame, st);
      if (ring)
        return {
          plot: plot.id,
          ring,
          role,
          attached: true,
          rules: [
            garden > 0 ? `Front garden ${fmt(garden)}` : 'On the street line',
            `Main body ${fmt(main)} deep across the plot`,
            `Rear outrigger ${fmt(p.outriggerWidth!)} × ${fmt(back)} along the party wall, paired with the neighbour's`,
          ],
        };
    }
  }
  // A plain band where the outrigger does not fit: the garden goes before the house is made
  // shallower than a house; a plot too shallow for one stays a yard.
  for (const g of garden > 0 ? [garden, 0] : [0]) {
    const depth = Math.min(main, plot.depth - g - YARD_MIN_M);
    if (depth >= MIN_HOUSE_DEPTH_M) return attached(plot, g, depth, role);
  }
  return null;
}

/** A small block among the terraces is a works, a depot or a board school, built over whole.
 * (Compact blocks only: a strip between a terrace street and an alley stays houses.) */
function isWorks(ctx: Context, b: Block): boolean {
  if (!b.lot) return false;
  const area = signedArea(b.lot),
    width = minWidth(b.lot);
  return (
    area >= WORKS_M2[0] &&
    area <= WORKS_M2[1] &&
    width >= 2 * MIN_BUILDING_WIDTH_M &&
    area <= 3 * width * width &&
    ctx.random(`works:${b.id}`).next() < ctx.params.works!
  );
}

/**
 * A row of back-to-backs, the whole row one plot: pairs of houses along its middle line, each two
 * houses `houseDepth` (one room) deep back to back under one roof (as Harehills' are mapped, one
 * outline a pair), 4.5-5 m wide (`frontageMin`-`frontageMax`), wall to wall; a front garden each
 * between them and their streets; no yard. A row too shallow for a pair takes single houses; a
 * house the row's end cuts to less than three quarters of its width is left out.
 */
function rowOfPairs(plot: Plot, p: Record<string, number>, random: Random): Draft[] {
  const box = orientedBox(plot.ring);
  const d = p.houseDepth!;
  const pair = box.width >= 2 * d + 2;
  const reach = pair ? d : Math.min(d, box.width - 2) / 2;
  if (2 * reach < MIN_BACK_TO_BACK_DEPTH_M) return [];
  const lo = Math.min(p.frontageMin!, p.frontageMax!),
    hi = Math.max(p.frontageMin!, p.frontageMax!);
  const out: Draft[] = [];
  // Rows along the lot's middle line; a lot deep enough for two rows and their gardens, two,
  // a quarter of the way in from each side.
  const rows =
    box.width >= 2 * (2 * reach + 2 * MIN_GARDEN_M) + 6 ? [-box.width / 4, box.width / 4] : [0];
  for (const row of rows)
    for (let s = -box.length / 2; s < box.length / 2;) {
      const w = random.uniform(lo, hi);
      const s0 = s;
      s += w;
      // On the row's line or, where the lot's edge cuts it (a skewed or tapering lot), up to 4 m
      // to either side of it.
      for (const shift of [0, -2, 2, -4, 4]) {
        const v0 = row + shift - reach,
          v1 = row + shift + reach;
        const rect = [
          add(add(box.centre, box.u, s0), box.v, v0),
          add(add(box.centre, box.u, s0 + w), box.v, v0),
          add(add(box.centre, box.u, s0 + w), box.v, v1),
          add(add(box.centre, box.u, s0), box.v, v1),
        ];
        const ccw = signedArea(rect) > 0 ? rect : rect.reverse();
        const ring = cleanRing(clipConvex(plot.ring, ccw));
        if (
          ring.length < 3 ||
          signedArea(ring) < 0.75 * w * 2 * reach ||
          minWidth(ring) < MIN_BUILDING_WIDTH_M ||
          !isSimple(ring) ||
          out.some((o) => overlapArea(o.ring, ring) > 0.01)
        )
          continue;
        out.push({
          plot: plot.id,
          ring,
          role: 'townhouse',
          attached: true,
          rules: pair
            ? [
                'Back-to-back pair: two houses one room deep, back to back across the row, one roof',
                `${fmt(2 * d)} across the row, ${fmt(w)} wide; a front garden each`,
              ]
            : [
                'Back-to-back: a single house where the row is too shallow for a pair',
                `${fmt(2 * reach)} deep`,
              ],
        });
        break;
      }
    }
  // Houses side by side share their walls; a lone one does not.
  for (const b of out) b.attached = out.some((o) => o !== b && ringDistance(b.ring, o.ring) < 0.01);
  return out;
}

/** A shed or garden room at the foot of the back garden, 3.6 × 4.2 m (the smallest outline a
 * building may have), 0.6 m in from the back and side fences, on the yard's side away from the
 * outrigger, a metre or more clear of the house. */
function gardenShed(plot: Plot, house: Draft): Draft | null {
  const frame = frameOf(plot);
  if (!frame || !plot.front || plot.front.length !== 2) return null;
  if (frame.depth < 0.6 + 4.2 + MIN_HOUSE_DEPTH_M + 1) return null;
  const t0 = behind(frame, frame.depth - 4.8),
    t1 = behind(frame, frame.depth - 0.6);
  // An even plot's outrigger is on its far side, an odd plot's on its near side (`house`).
  const near = plot.id % 2 === 0;
  const a0 = across(frame, 0.6),
    a1 = across(frame, 4.2);
  if (a1 > 1) return null;
  const st: [number, number][] = near
    ? [
        [a0, t0],
        [a1, t0],
        [a1, t1],
        [a0, t1],
      ]
    : [
        [1 - a1, t0],
        [1 - a0, t0],
        [1 - a0, t1],
        [1 - a1, t1],
      ];
  const ring = outline(plot, frame, st);
  if (!ring || ringDistance(ring, house.ring) < 1) return null;
  return {
    plot: plot.id,
    ring,
    role: 'workshop',
    attached: false,
    rules: [
      'Shed or garden room at the foot of the back garden',
      '3.6 × 4.2 m, 0.6 m in from the back fence',
    ],
  };
}

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

/** Whether a house's outline is one: 30 m² or more and, in a row, `MIN_HOUSE_DEPTH_M` deep from
 * its front (a plot cut at a block's edge can leave less). */
function aHouse(plot: Plot, ring: Point[]): boolean {
  if (signedArea(ring) < 30) return false;
  if (plot.kind !== 'middle' || !plot.front || plot.front.length < 2) return true;
  const f0 = plot.front[0]!,
    f1 = plot.front[plot.front.length - 1]!;
  const n = left(unit(sub(f1, f0)));
  const ds = ring.map((q) => dot(sub(q, f0), n));
  return Math.max(...ds) - Math.min(...ds) >= MIN_HOUSE_DEPTH_M - 1e-6;
}

export const ukTerrace: Morphology = {
  id: 'uk-terrace',
  name: 'UK row houses',
  country: 'gb',
  sizeM: 600,
  reference: {
    blockM: '100-150 long × 35-45 deep: two rows back to back with an alley between',
    streetsM: '36 ft (11 m) by-law streets; back alleys 3-4.5; ginnels every 4 houses',
    plotM: 'Frontage 4.5-5.5, depth 15-25',
    setbackM:
      '0 or a 1.8 m (6 ft) front garden; rear yard at least 150 sq ft and 10 ft deep (Manchester 1890)',
    coverage: '50-70 %; 40-60 homes a hectare',
    storeys: '2, many 3 (attics, larger rows), with a rear outrigger',
    roofs: 'Dual pitch about 35° in grey Welsh slate; red or buff brick',
    parking: 'On-street only',
    greenery: 'No street trees; yards',
  },
  params: [
    { key: 'terraceLength', label: 'Terrace length', min: 50, max: 220, step: 1, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 6, max: 32, step: 0.5, unit: ' m' },
    { key: 'alleys', label: 'Back alleys', min: 0, max: 1, step: 1, toggle: true },
    { key: 'backToBack', label: 'Back-to-backs', min: 0, max: 1, step: 1, toggle: true },
    { key: 'highRoad', label: 'Main roads', min: 0, max: 1, step: 1, toggle: true },
    { key: 'deadEnds', label: 'Dead-end terraces', min: 0, max: 0.5, step: 0.05 },
    { key: 'estates', label: 'Estate boundary lanes', min: 0, max: 6, step: 1 },
    { key: 'frontageMin', label: 'Plot frontage from', min: 4, max: 8, step: 0.1, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 4, max: 9, step: 0.1, unit: ' m' },
    { key: 'gardenShare', label: 'Streets with front gardens', min: 0, max: 1, step: 0.05 },
    { key: 'gardenDepth', label: 'Front garden depth', min: 0.5, max: 4, step: 0.1, unit: ' m' },
    { key: 'houseDepth', label: 'Main body depth', min: 4, max: 11, step: 0.1, unit: ' m' },
    { key: 'outriggerDepth', label: 'Outrigger depth', min: 0, max: 10, step: 0.5, unit: ' m' },
    { key: 'outriggerWidth', label: 'Outrigger width', min: 2.5, max: 4.5, step: 0.1, unit: ' m' },
    { key: 'cornerShops', label: 'Corner shops on side streets', min: 0, max: 1, step: 0.05 },
    { key: 'works', label: 'Small blocks as works or schools', min: 0, max: 1, step: 0.05 },
    { key: 'parks', label: 'Recreation grounds', min: 0, max: 0.4, step: 0.05 },
    { key: 'sheds', label: 'Garden sheds', min: 0, max: 1, step: 0.05 },
    { key: 'treeSpacing', label: 'Street tree spacing', min: 6, max: 40, step: 1, unit: ' m' },
  ],
  defaults: {
    terraceLength: 120,
    plotDepth: 21,
    alleys: 1,
    backToBack: 0,
    highRoad: 1,
    deadEnds: 0.2,
    estates: 3,
    frontageMin: 4.6,
    frontageMax: 5.4,
    gardenShare: 0.75,
    gardenDepth: 2.5,
    houseDepth: 8.5,
    outriggerDepth: 5.5,
    outriggerWidth: 2.9,
    cornerShops: 0.25,
    works: 0.3,
    parks: 0,
    sheds: 0.2,
    treeSpacing: 24,
  },
  presets: {
    'Through terraces': {},
    // Leeds (Harehills, 1890-1909): rows of back-to-backs, two houses one room deep (4.5 m) sharing
    // a rear wall, 4.5-5 m wide, a 4.5 m front garden, no yard; streets about every 31 m; a
    // recreation ground and a cemetery among the rows.
    'Leeds back-to-back': {
      backToBack: 1,
      alleys: 0,
      plotDepth: 9,
      houseDepth: 4.5,
      frontageMin: 4.5,
      frontageMax: 5,
      terraceLength: 140,
      deadEnds: 0.5,
      estates: 3,
      parks: 0.3,
      // Harehills maps no street trees: few, far apart.
      treeSpacing: 40,
    },
  },
  styles: {
    townhouse: {
      tags: {
        building: { house: 4, terrace: 1 },
        'roof:shape': { gabled: 9, hipped: 1 },
        'roof:material': { slate: 9, roof_tiles: 1 },
        'roof:colour': { '#4e5257': 4, '#5a5f66': 3, '#3f4347': 2 },
        // TASK-573: no walls here, so that the theme's palette applies (yellow stock, red brick).
        'building:material': { '-': 1 },
        'building:colour': { '-': 1 },
      },
      levels: [2, 3],
      built: [1870, 1914],
    },
    shop: {
      tags: {
        building: { retail: 3, commercial: 1 },
        'roof:shape': { gabled: 6, hipped: 4 },
        'roof:material': { slate: 1 },
        'roof:colour': { '#4e5257': 3, '#5a5f66': 2 },
        'building:material': { '-': 1 },
        'building:colour': { '-': 1 },
      },
      levels: [2, 3],
      built: [1870, 1914],
    },
    // Garden sheds: timber, a felt pent roof, one storey.
    workshop: {
      tags: {
        building: { shed: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { roof_felt: 1 },
        'roof:colour': { '#3f4347': 1 },
        'building:material': { wood: 1 },
        'building:colour': { '#7a6a55': 2, '#5e6b52': 1 },
      },
      levels: [1, 1],
      built: [1950, 2020],
    },
    works: {
      tags: {
        building: { industrial: 3, warehouse: 2, school: 2 },
        'roof:shape': { gabled: 3, flat: 2 },
        'roof:material': { slate: 2, metal: 1 },
        'roof:colour': { '#4e5257': 3, '#5a5f66': 2 },
        'building:material': { brick: 1 },
        'building:colour': { '#8c4a3a': 3, '#a35d43': 2, '#b89a6a': 1 },
      },
      levels: [1, 3],
      built: [1870, 1914],
    },
  },
  build: {
    streets,
    zone(ctx, blocks, network) {
      const p = ctx.params;
      recoverLots(blocks, network, (role) => ROLES[role].clearance, MIN_LOT_M2);
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (p.parks! > 0 && signedArea(b.lot) >= PARK_M2)
          return { use: 'open', subdivision: { kind: 'none' } };
        // A small block among the terraces is a works, a depot or a board school, built over.
        // (Compact blocks only: a strip between a terrace street and an alley stays houses.)
        if (isWorks(ctx, b)) return { use: 'perimeter', subdivision: { kind: 'whole' } };
        // Back-to-backs: the row is one plot, the pairs of houses along its middle (`rowOfPairs`).
        if (p.backToBack === 1) return { use: 'perimeter', subdivision: { kind: 'whole' } };
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            // The whole lot's depth to the alley, or half of it back to back.
            depth: p.plotDepth! - 0.01,
            frontage: [lo, hi],
            fronting: FRONTING,
          },
        };
      });
    },
    footprints(ctx, plot, block) {
      const p = ctx.params;
      if (plot.kind === 'whole' && p.backToBack === 1 && !isWorks(ctx, block))
        return rowOfPairs(plot, p, ctx.random(`row:${plot.id}`));
      if (plot.kind === 'whole') {
        const ring = cleanRing(plot.ring);
        if (minWidth(ring) < MIN_BUILDING_WIDTH_M) return [];
        // In sheds or wings no wider than one roof spans, wall to wall.
        const parts = bodies(ring, {
          maxArea: WORKS_BODY_M2,
          maxWidth: WORKS_BODY_WIDTH_M,
          minWidth: MIN_BUILDING_WIDTH_M,
          minArea: 30,
        });
        return parts.map((body) => ({
          plot: plot.id,
          ring: body,
          role: 'works' as const,
          attached: parts.length > 1,
          rules: [
            'A small block built over: a works, a depot or a board school, in sheds or wings',
          ],
        }));
      }
      if (!plot.front) return [];
      // A corner plot drawn far along both streets (a sharp corner) would take a house bent
      // round the block's end like a hook; it stays a yard.
      if (plot.kind === 'corner' && plot.frontage > MAX_CORNER_FRONTAGE_M) return [];
      const end = endRole(plot, block);
      // The main roads are shopping parades; the terraces' ends on them corner shops and pubs.
      const parade = plot.frontRole === 'collector';
      const shop =
        parade ||
        end === 'collector' ||
        (end === 'local' && ctx.random(`corner:${plot.id}`).next() < p.cornerShops!);
      const street = frontStreet(plot, block);
      const garden =
        !shop && ctx.random(`garden:${street}`).next() < p.gardenShare! ? p.gardenDepth! : 0;
      const b = house(plot, garden, p, shop ? 'shop' : 'townhouse');
      if (!b || !aHouse(plot, b.ring)) return [];
      if (parade) b.rules.unshift('A shop in the parade on the main road');
      else if (shop) b.rules.unshift('Corner shop or pub at the end of the terrace');
      else if (end) b.rules.unshift('End of terrace: its side wall on the cross street');
      const shed =
        plot.kind === 'middle' && ctx.random(`shed:${plot.id}`).next() < p.sheds!
          ? gardenShed(plot, b)
          : null;
      return shed ? [b, shed] : [b];
    },
    ...PARKING_PRESETS['uk-terrace'],
    // TASK-558: no trees in the yards and gardens: the references map next to none (Harehills 0,
    // Walthamstow 76 a km², most of them street trees), and TASK-561's yard trees came to 250-900.
    greenery: GREEN_FORMS['uk-terrace'].filter((form) => form !== 'yard-trees'),
  },
};

// TASK-573: the through terraces are London's, the back-to-back rows (the preset's `backToBack`) are
// Leeds's; sheds and works keep the Model city's own look.
themed(ukTerrace.styles, (role, p) =>
  role === 'townhouse' || role === 'shop'
    ? p.backToBack === 1
      ? 'back-to-back'
      : 'uk-terrace'
    : undefined,
);
