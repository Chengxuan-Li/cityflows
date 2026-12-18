import { GREEN_FORMS } from './greenery-species';
import { PARKING_PRESETS } from './parking-presets';
import { pseudoAngle } from '../streets';
import type { Random } from '../../geo/random';
import { bodies, onEdge } from './bodies';
import { attached, MIN_BUILDING_WIDTH_M, type Draft } from './footprints';
import {
  add,
  cleanRing,
  contains,
  dist,
  dot,
  inside,
  left,
  minWidth,
  polylineLength,
  segmentDistance,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { faces, lotLine, namer, ROLES } from './network';
import {
  clipSegment,
  direction,
  fillPatch,
  layout,
  patches,
  recoverLots,
  type FabricRule,
  type Layout,
} from './patchwork';
import { cleanGraph, planarize, toNetwork, type Line } from './planar';
import { subdivide } from './parcels';
import { themed } from './style';
import { across, behind, frameOf, outline, widthBetween } from './plot-frame';
import type { Context, Morphology, Network, Plot, StreetRole, Zoning } from './types';

/**
 * TASK-558: Paris under Haussmann. Straight boulevards (arms radiating from a star, a round place
 * whose ring is a boulevard too, and one more boulevard crossing elsewhere) divide the area into
 * patches; an older fabric fills each patch: long streets along the boulevard the patch lies along
 * (the blocks the percements left run beside it), cross streets between them, square or leaning.
 * Patches lying along the same boulevard share one fabric, so their cross streets run on across it
 * (four-way crossings); elsewhere fabric meets boulevard in Ts. Short pieces collapse, slivers and
 * strips too narrow for a lot go, scraps beside a boulevard merge with a neighbour, so the blocks
 * are the long ilots, wedges and triangles of the references (Paris 8e and 17e). The frame street
 * runs just outside the area, so that the area is a window on the fabric, as a reference area is.
 * Boulevards are `boulevardWidth` from front to front.
 *
 * Plots are perimeter strips round each block, corners cut (pans coupés). Buildings stand on the
 * street line. The 1859 and 1884 rules capped cornices (20 m on streets over 20 m) but the
 * reference districts (8e, 17e) mix four to seven storeys and many flat roofs behind the
 * mansards, so heights vary per building, five to seven on the boulevards, four to seven on the
 * streets, under a zinc or slate mansard or a flat roof. A middle plot's building is a body on the street, a wing along one
 * party wall and a rear body across the back round a light court that meets the neighbour's (the
 * cour fermée), or on a shallow plot a U or an L open to the back; a corner plot's turns the
 * corner. Ground floors on the boulevards are shops. The place is a square with trees; scraps too
 * small for a building are small squares; boulevards carry tree rows.
 */

const FRONTING: StreetRole[] = ['arterial', 'street'];
/** A lot smaller than this is a small square, not a block of buildings. */
const MIN_LOT_M2 = 1500;
/** A lot up to this size that strips do not divide cleanly is built over whole. */
const MAX_WHOLE_M2 = 3000;
/** Fabric edges shorter than this, with an end off the boulevards, collapse. */
const MIN_EDGE_M = 12;
/** The frame street runs this far outside the area. */
const FRAME_MARGIN_M = 15;
/** The street body is never shallower than this to make room for a rear one. */
const MIN_BODY_M = 8;
/** A boulevard leaves no patch of fabric smaller than this between it and the others. */
const MIN_PATCH_M2 = 4000;
/** An arm meeting the area's edge this near a corner runs into the corner. */
const CORNER_SNAP_M = 30;
/** A light court no narrower than this (the 1884 rules' courts: 30 m², 4 m or more across). */
const COURT_MIN_M = 4;

/** Unit directions blended from `a` to `b` in `steps` steps, ends excluded. */
function blend(a: Point, b: Point, steps: number): Point[] {
  const out: Point[] = [];
  for (let k = 1; k < steps; k++) {
    const t = k / steps;
    out.push(unit({ x: a.x * (1 - t) + b.x * t, y: a.y * (1 - t) + b.y * t }));
  }
  return out;
}

/** The star's centre and its arms' directions, from the stream both stages read. */
function star(ctx: Context): { centre: Point; arms: Point[] } {
  const random = ctx.random('star');
  const reach = ctx.sizeM * 0.12;
  const centre = { x: random.uniform(-reach, reach), y: random.uniform(-reach, reach) };
  const n = ctx.params.arms!;
  const turn = random.uniform(0, 4);
  const arms = Array.from({ length: n }, (_, k) =>
    direction(turn + (4 * k) / n + random.uniform(-0.25, 0.25) * (4 / n)),
  );
  return { centre, arms };
}

function streets(ctx: Context): Network {
  const p = ctx.params;
  const random = ctx.random('fabric');
  const name = namer(ctx.random('names'));
  // The frame: a street round the fabric, just outside the area, so that the area is a window on
  // a fabric that runs on (as a reference area is) rather than a town with a ring road.
  const half = ctx.sizeM / 2 + FRAME_MARGIN_M;
  const fixed: Line[] = [];

  const corners = [
    { x: -half, y: -half },
    { x: half, y: -half },
    { x: half, y: half },
    { x: -half, y: half },
  ];
  for (let k = 0; k < 4; k++)
    fixed.push({
      points: [corners[k]!, corners[(k + 1) % 4]!],
      role: 'street',
      name: `Rue ${name('')}`,
      fixed: true,
    });

  // The star: a ring round the place, its vertices at the arms and between them.
  const { centre, arms } = star(ctx);
  const r = p.placeRadius!;
  const order = [...arms].sort((a, b) => pseudoAngle(a) - pseudoAngle(b));
  const placeName = `Place ${name('')}`;
  for (let k = 0; k < order.length; k++) {
    const a = order[k]!,
      b = order[(k + 1) % order.length]!;
    fixed.push({
      points: [a, ...blend(a, b, 4), b].map((d) => add(centre, d, r)),
      role: 'arterial',
      name: placeName,
      fixed: true,
    });
  }
  const far = ctx.sizeM * 2;
  // An arm leaving the area a few metres from a corner leaves a sliver there: it runs into the
  // corner instead.
  const boulevards: Line[] = arms.map((d) => {
    const from = add(centre, d, r);
    const exit = clipSegment(corners, from, add(from, d, far)).at(-1)?.[1];
    const corner = exit && corners.find((c) => dist(c, exit) < CORNER_SNAP_M);
    const u = corner ? unit(sub(corner, from)) : d;
    return {
      points: [from, add(from, u, far)],
      role: 'arterial',
      name: `${random.next() < 0.5 ? 'Avenue' : 'Boulevard'} ${name('')}`,
      fixed: true,
    };
  });
  const clipped = (line: Line) => {
    const piece = clipSegment(corners, line.points[0]!, line.points[1]!)[0];
    return piece ? [{ ...line, points: piece }] : [];
  };
  fixed.push(...boulevards.flatMap(clipped));
  // A boulevard crossing elsewhere: a straight line clear of the place, drawn again while it
  // would leave a scrap between it and another boulevard or the area's edge.
  if (p.crossBoulevard === 1) {
    const title = `Boulevard ${name('')}`;
    for (let attempt = 0; attempt < 8; attempt++) {
      const u = direction(random.uniform(0, 4));
      const offset =
        (r + 70 + random.uniform(0, ctx.sizeM * 0.15)) * (random.next() < 0.5 ? 1 : -1);
      const through = add(centre, left(u), offset);
      if (Math.abs(through.x) > ctx.sizeM * 0.4 || Math.abs(through.y) > ctx.sizeM * 0.4) continue;
      const line = clipped({
        points: [add(through, u, -far), add(through, u, far)],
        role: 'arterial',
        name: title,
        fixed: true,
      });
      if (!patches([...fixed, ...line]).every((f) => Math.abs(signedArea(f.ring)) >= MIN_PATCH_M2))
        continue;
      fixed.push(...line);
      break;
    }
  }

  // The older fabric, patch by patch: long streets along the patch's longest boulevard (the
  // blocks the percements left run along them), cross streets between them. Patches that take
  // the same boulevard for their rows share one fabric, so their cross streets run on across it.
  const lines: Line[] = [...fixed];
  const fabrics = new Map<number, Layout>();
  // Their own stream, so that the fabric is the same with them or without.
  const links = ctx.random('connectors');
  const rule = (u: Point): FabricRule => ({
    u,
    rowSpacing: p.blockDepth!,
    crossSpacing: p.blockLength!,
    stagger: p.stagger!,
    jitter: p.irregularity! * 0.15,
    row: { role: 'street', name: () => `Rue ${name('')}` },
    cross: { role: 'street', name: () => `Rue ${name('')}` },
  });
  for (const patch of patches(fixed)) {
    if (inside(centre, patch.ring)) continue;
    const n = patch.ring.length;
    let longest = -1,
      along = { x: 1, y: 0 },
      through = { x: 0, y: 0 },
      street = -1;
    for (let k = 0; k < n; k++) {
      const a = patch.ring[k]!,
        b = patch.ring[(k + 1) % n]!;
      const l = dist(a, b) * (patch.edges[k]!.role === 'arterial' ? 2 : 1);
      if (l > longest)
        [longest, along, through, street] = [l, unit(sub(b, a)), a, patch.edges[k]!.street];
    }
    let fabric = fabrics.get(street);
    if (!fabric) {
      // One way along the boulevard whichever side the patch is on.
      const d =
        along.x > 0 || (along.x === 0 && along.y > 0) ? along : { x: -along.x, y: -along.y };
      fabric = layout(
        corners,
        rule(d),
        random,
        random.uniform(-0.7, 0.7) * p.irregularity!,
        through,
      );
      fabrics.set(street, fabric);
    }
    lines.push(...fillPatch(patch.ring, rule(fabric.u), fabric));
    if (p.connectors! > 0)
      lines.push(...connectors(patch.ring, rule(fabric.u), fabric, p.connectors!, links, name));
  }

  const graph = planarize(lines, 0.5);
  // The place is open.
  graph.edges = graph.edges.filter((e) => {
    const m = add(graph.points[e.a]!, sub(graph.points[e.b]!, graph.points[e.a]!), 0.5);
    return graph.lines[e.line]!.fixed || dist(m, centre) > r - 1;
  });
  cleanGraph(
    graph,
    MIN_EDGE_M,
    (block) =>
      !block.lot ||
      (signedArea(block.lot) < MIN_LOT_M2 && block.edgeRoles.includes('arterial')) ||
      minWidth(block.lot) < 12,
  );

  const network = toNetwork(graph);
  // Each boulevard runs on past the area's edge, from where it meets the frame.
  const outside = (q: Point) => Math.abs(q.x) > half + 0.01 || Math.abs(q.y) > half + 0.01;
  const onFrame = (q: Point) =>
    Math.abs(Math.abs(q.x) - half) < 0.01 || Math.abs(Math.abs(q.y) - half) < 0.01;
  for (const e of graph.edges) {
    const line = graph.lines[e.line]!;
    if (line.role !== 'arterial' || line.name === placeName) continue;
    const u = unit(sub(line.points[1]!, line.points[0]!));
    for (const [at, sign] of [
      [e.a, -1],
      [e.b, 1],
    ] as const) {
      const q = graph.points[at]!;
      if (!onFrame(q) || !outside(add(q, u, sign))) continue;
      const end = add(q, u, sign * 60);
      // Two boulevards that would meet past the edge: the second ends at the frame.
      const crossing = network.streets.some(
        (s) =>
          s.stub &&
          segmentDistance(q, end, network.points[s.nodes[0]!]!, network.points[s.nodes[1]!]!) < 1,
      );
      if (crossing) continue;
      const out = network.points.push(end) - 1;
      network.streets.push({ role: 'arterial', nodes: [at, out], name: line.name, stub: true });
    }
  }
  return network;
}

/** Connectors keep this far from a cross street where they meet a row. */
const CONNECTOR_CLEAR_M = 30;

/**
 * Short angled streets across the fabric's bands (TASK-568): the passages and older lanes the
 * percements left (rue de Miromesnil's and rue de la Bienfaisance's turns in the 8e, the angled
 * streets of the Batignolles in the 17e) that break the grid of rows and cross streets. Each band
 * of the patch, the open ones at its edges too, takes about `share` of a street a cross-street
 * spacing of its length: one leaving a row (or the patch's edge) and reaching the next row (or
 * the edge) 35-45° off the cross streets, running on over the next band a third of the time. It
 * keeps `CONNECTOR_CLEAR_M` from the band's cross streets and from the others where it meets a row.
 */
function connectors(
  poly: Point[],
  rule: FabricRule,
  fabric: Layout,
  share: number,
  random: Random,
  name: (suffix: string) => string,
): Line[] {
  const u = fabric.u,
    v = left(u);
  const us = poly.map((q) => dot(q, u)),
    vs = poly.map((q) => dot(q, v));
  const u0 = Math.min(...us),
    u1 = Math.max(...us);
  const v0 = Math.min(...vs),
    v1 = Math.max(...vs);
  const at = (a: number, b: number) => add({ x: u.x * a, y: u.y * a }, v, b);
  const cs = rule.crossSpacing;
  // Band k lies between bands[k] and bands[k + 1]; the first and last are open to the patch's
  // edge, which a street there runs to (a row beyond the patch stands in for it).
  const rows = fabric.rows;
  const depth = rule.rowSpacing;
  const bands = [
    Math.min(v0, (rows[0] ?? v1) - depth),
    ...rows,
    Math.max(v1, (rows.at(-1) ?? v0) + depth),
  ];
  /** Where a band's cross streets meet the line `b`, and the connectors already there. */
  const taken = new Map<number, number[]>();
  const clearOf = (k: number, a: number, b: number) => {
    const lo = bands[k]!,
      hi = bands[k + 1]!;
    const at0 = fabric.offsets[k]! + fabric.skew * (b - (lo + hi) / 2);
    const r = (((a - at0) % cs) + cs) % cs;
    const others = taken.get(b) ?? [];
    return Math.min(r, cs - r, ...others.map((o) => Math.abs(o - a)));
  };
  const out: Line[] = [];
  for (let k = 0; k + 1 < bands.length; k++) {
    if (bands[k + 1]! <= v0 || bands[k]! >= v1) continue;
    const count = Math.floor((share * (u1 - u0)) / cs + random.next());
    for (let c = 0; c < count; c++) {
      const runs = random.next() < 1 / 3 ? 1 : 0;
      const sign = random.next() < 0.5 ? 1 : -1;
      let a = random.uniform(u0, u1);
      const title = `Rue ${name('')}`;
      const pieces: [Point, Point][] = [];
      const ends: [number, number][] = [];
      for (let j = k; j <= Math.min(k + runs, bands.length - 2); j++) {
        const lo = bands[j]!,
          hi = bands[j + 1]!;
        const run = sign * random.uniform(0.7, 1) * (hi - lo);
        if (clearOf(j, a, lo) < CONNECTOR_CLEAR_M || clearOf(j, a + run, hi) < CONNECTOR_CLEAR_M)
          break;
        // Inside the patch in one piece, or it would leave a scrap by the patch's edge.
        const clipped = clipSegment(poly, at(a, lo), at(a + run, hi));
        if (clipped.length !== 1 || dist(clipped[0]![0], clipped[0]![1]) < 30) break;
        pieces.push(clipped[0]!);
        ends.push([lo, a], [hi, a + run]);
        a += run;
      }
      for (const [b, x] of ends) taken.set(b, [...(taken.get(b) ?? []), x]);
      for (const [q, r] of pieces) out.push({ points: [q, r], role: rule.cross.role, name: title });
    }
  }
  return out;
}

/** A plot whose back has shrunk to under a quarter of its front: one of a fan inside a bend. */
const fanned = (plot: Pick<Plot, 'kind' | 'front' | 'back'>) =>
  plot.kind === 'middle' &&
  !!plot.front &&
  !!plot.back &&
  polylineLength(plot.back) < 0.25 * polylineLength(plot.front);

/**
 * The building of a middle plot: a body on the street, a wing back along one party wall and, where
 * the plot is deep enough, a rear body across its back (the bâtiment sur cour), round a light court
 * open on the other party wall. Neighbours turn their wings away from each other, so that two
 * courts meet across the party wall and close into one. On a plot too shallow for the rear body:
 * wings along both party walls (a U) or one (an L), courts open to the back; else a band. Null
 * where nothing fits.
 */
function courtBuilding(plot: Plot, role: 'apartments' | 'shop', p: Record<string, number>) {
  const frame = frameOf(plot);
  if (!frame) return null;
  // On a shallow plot the court keeps its 4 m; the bodies round it give way, the rear one first.
  const room = frame.depth - COURT_MIN_M;
  const body = Math.min(p.bodyDepth!, Math.max(MIN_BODY_M, room - p.rearDepth!));
  const rear = Math.min(p.rearDepth!, room - body);
  const closed = rear >= MIN_BUILDING_WIDTH_M;
  const tb = behind(frame, body);
  const wing = across(frame, p.wingWidth!);
  const deep = frame.depth - body >= 6;
  const tr = 1 - behind(frame, rear);
  const width = Math.min(frame.front, frame.back);
  const even = plot.id % 2 === 0;
  const shapes: { st: [number, number][]; rule: string }[] = [];
  if (closed && width - p.wingWidth! >= COURT_MIN_M)
    shapes.push({
      st: even
        ? [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
            [0, tr],
            [1 - wing, tr],
            [1 - wing, tb],
            [0, tb],
          ]
        : [
            [0, 0],
            [1, 0],
            [1, tb],
            [wing, tb],
            [wing, tr],
            [1, tr],
            [1, 1],
            [0, 1],
          ],
      rule: `A wing along one party wall and a rear body round a light court ${fmt(widthBetween(frame, 0, 1 - wing))} across, shared with the neighbour`,
    });
  if (deep && width - 2 * p.wingWidth! >= COURT_MIN_M)
    shapes.push({
      st: [
        [0, 0],
        [1, 0],
        [1, 1],
        [1 - wing, 1],
        [1 - wing, tb],
        [wing, tb],
        [wing, 1],
        [0, 1],
      ],
      rule: `Wings along both party walls round a light court ${fmt(widthBetween(frame, wing, 1 - wing))} across`,
    });
  if (deep && width - p.wingWidth! >= COURT_MIN_M)
    shapes.push({
      st: even
        ? [
            [0, 0],
            [1, 0],
            [1, 1],
            [1 - wing, 1],
            [1 - wing, tb],
            [0, tb],
          ]
        : [
            [0, 0],
            [1, 0],
            [1, tb],
            [wing, tb],
            [wing, 1],
            [0, 1],
          ],
      rule: `A wing along one party wall beside a light court ${fmt(widthBetween(frame, 0, 1 - wing))} across`,
    });
  shapes.push({
    st: [
      [0, 0],
      [1, 0],
      [1, deep ? tb : 1],
      [0, deep ? tb : 1],
    ],
    rule: deep ? 'A body on the street, its court behind' : 'The whole plot built over',
  });
  for (const { st, rule } of shapes) {
    const ring = outline(plot, frame, st);
    if (ring)
      return {
        plot: plot.id,
        ring,
        role,
        attached: true,
        rules: ['On the street line, four to seven storeys', rule],
      } satisfies Draft;
  }
  return null;
}

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

/** No building over this (m²): the references' largest tenth starts at 555 (17e) and 818 m² (8e). */
export const MAX_BODY_M2 = 1200;
/** No roof wider than this (m) over a convex body: a mansard over a wider one rises to a point. */
export const MAX_ROOF_WIDTH_M = 25;
/** A small ilot's bodies: a house's size. */
const ILOT_BODY_M2 = 450;
const ILOT_BODY_WIDTH_M = 18;

/** A building too large for one body cut into bodies along party walls. */
function split(draft: Draft): Draft[] {
  const parts = bodies(draft.ring, {
    maxArea: MAX_BODY_M2,
    maxWidth: MAX_ROOF_WIDTH_M,
    minWidth: MIN_BUILDING_WIDTH_M,
    minArea: 30,
  });
  if (parts.length === 1) return [draft];
  return parts.map((ring) => ({
    ...draft,
    ring,
    attached: true,
    rules: [...draft.rules, `Cut into bodies of ${MAX_BODY_M2} m² or less along party walls`],
  }));
}

export const haussmann: Morphology = {
  id: 'haussmann',
  name: 'Paris Haussmann',
  country: 'fr',
  sizeM: 600,
  reference: {
    blockM: 'Irregular, often triangular ilots 50-150',
    streetsM: 'Boulevards 30-40; ordinary streets 12-20',
    plotM: 'Frontage 15-20, depth 20-40 round a courtyard',
    setbackM: '0, on the street line',
    coverage: '70-85 %; FAR 3-5',
    storeys:
      'Ground, entresol and 4-5, plus 1-2 mansard levels; 20 m cornice on streets over 20 m (1859, 1884)',
    roofs: 'Mansard in grey zinc or slate, many flat behind; cream limestone ashlar',
    parking: 'On-street; later underground public car parks',
    greenery: 'Boulevard tree rows; squares; few courtyards planted',
  },
  params: [
    { key: 'blockLength', label: 'Block length', min: 60, max: 300, step: 1, unit: ' m' },
    { key: 'blockDepth', label: 'Block depth', min: 40, max: 140, step: 1, unit: ' m' },
    { key: 'stagger', label: 'Staggered cross streets', min: 0, max: 1, step: 0.05 },
    { key: 'connectors', label: 'Angled connectors', min: 0, max: 1, step: 0.05 },
    { key: 'irregularity', label: 'Irregularity', min: 0, max: 1, step: 0.05 },
    { key: 'arms', label: 'Avenues from the star', min: 3, max: 8, step: 1 },
    { key: 'placeRadius', label: 'Place radius', min: 15, max: 90, step: 1, unit: ' m' },
    { key: 'crossBoulevard', label: 'Crossing boulevard', min: 0, max: 1, step: 1, toggle: true },
    { key: 'boulevardWidth', label: 'Boulevard width', min: 24, max: 40, step: 1, unit: ' m' },
    { key: 'cutCorners', label: 'Cut corners', min: 0, max: 8, step: 0.5, unit: ' m' },
    { key: 'frontageMin', label: 'Plot frontage from', min: 8, max: 25, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 10, max: 30, step: 0.5, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 14, max: 40, step: 1, unit: ' m' },
    { key: 'bodyDepth', label: 'Street body depth', min: 8, max: 18, step: 0.5, unit: ' m' },
    { key: 'wingWidth', label: 'Court wing width', min: 3.5, max: 8, step: 0.5, unit: ' m' },
    { key: 'rearDepth', label: 'Rear building depth', min: 5, max: 12, step: 0.5, unit: ' m' },
    { key: 'treeSpacing', label: 'Tree spacing', min: 5, max: 20, step: 1, unit: ' m' },
  ],
  // TASK-569: connectors 0.5 (was 0.7) and irregularity 0.6 (was 0.5). With fingerprint v3 Paris
  // reads 117-122 junctions a km² (a boulevard's carriageways crossed by a street are one
  // junction), its range 93-153; seed 1 read 161 with 0.7. Fewer connectors keep the junctions in
  // range; a little more irregularity keeps the street orientation as varied as before.
  defaults: {
    blockLength: 250,
    blockDepth: 68,
    stagger: 0.1,
    connectors: 0.5,
    irregularity: 0.6,
    arms: 6,
    placeRadius: 32,
    crossBoulevard: 1,
    boulevardWidth: 30,
    cutCorners: 4,
    frontageMin: 9,
    frontageMax: 20,
    plotDepth: 26,
    bodyDepth: 14,
    wingWidth: 4.5,
    rearDepth: 7,
    treeSpacing: 6,
  },
  styles: {
    apartments: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { mansard: 3, flat: 2 },
        'roof:material': { metal: 3, slate: 2 },
        'roof:colour': { '#6f7780': 3, '#5d656d': 2, '#7d858c': 1 },
        'building:material': { stone: 1 },
        'building:colour': { '#e8dfc8': 3, '#e2d6bb': 3, '#ece5d3': 2, '#d8cbae': 1 },
      },
      levels: [4, 7],
      built: [1855, 1900],
    },
    shop: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { mansard: 3, flat: 2 },
        'roof:material': { metal: 3, slate: 2 },
        'roof:colour': { '#6f7780': 3, '#5d656d': 2, '#7d858c': 1 },
        'building:material': { stone: 1 },
        'building:colour': { '#e8dfc8': 3, '#e2d6bb': 3, '#ece5d3': 2, '#d8cbae': 1 },
      },
      levels: [5, 7],
      built: [1855, 1900],
    },
  },
  build: {
    streets,
    zone(ctx, blocks, network) {
      const p = ctx.params;
      const { centre } = star(ctx);
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      // The lot lines again: beside a boulevard at its own width rather than the arterial's
      // clearance, each corner between two streets cut (`lotLine`'s chamfer). Where a cut corner
      // leaves no simple lot (a short side next to a sharp corner) the lot keeps square corners;
      // a lot is only ever replaced by one inside it, so it stays clear of every street.
      const wide = Math.max(ROLES.arterial.clearance, p.boulevardWidth! / 2);
      const all = faces(network);
      const clearance = (role: StreetRole) => (role === 'arterial' ? wide : ROLES[role].clearance);
      recoverLots(blocks, network, clearance, MIN_LOT_M2);
      for (const block of blocks) {
        if (!block.lot) continue;
        const face = all[block.id]!;
        const clearances = face.edges.map((e) =>
          e.role === 'arterial' ? wide : ROLES[e.role].clearance,
        );
        for (const [cut, clear] of [
          [p.cutCorners!, clearances],
          [0, clearances],
          [p.cutCorners!, undefined],
        ] as const) {
          const line = lotLine(face.ring, face.edges, cut, clear ? [...clear] : undefined);
          if (!line || !contains(block.lot, line.lot)) continue;
          block.lot = line.lot;
          block.edgeRoles = line.roles;
          block.edgeStreets = line.streets;
          block.chamfer = line.chamfer;
          break;
        }
      }
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (inside(centre, b.face) || signedArea(b.lot) < MIN_LOT_M2)
          return { use: 'square', subdivision: { kind: 'none' } };
        // The plot depth that covers most of the lot with plots of a fair shape: a deep strip
        // overlaps itself in a narrow wedge, or fans into a point inside a bend, where a
        // shallower one fits.
        let best = { depth: p.plotDepth!, area: -1, fans: 0 };
        for (const share of [1, 0.85, 0.7]) {
          const depth = p.plotDepth! * share;
          const rule = {
            kind: 'perimeter',
            depth,
            frontage: [lo, hi],
            fronting: FRONTING,
          } as const;
          const trial = subdivide(b, rule, ctx.random(`depth:${b.id}`));
          const fans = trial.plots.filter(fanned).length;
          const area = trial.plots.reduce(
            (sum, plot) => sum + (fanned(plot) ? 0 : signedArea(plot.ring)),
            0,
          );
          if (area > best.area * 1.03) best = { depth, area, fans };
        }
        // A small ilot that strips cannot divide cleanly is one building, as the flatiron
        // buildings at the sharp ends of the boulevards' wedges are.
        const lotArea = signedArea(b.lot);
        if (lotArea <= MAX_WHOLE_M2 && (best.fans > 0 || best.area < 0.6 * lotArea))
          return { use: 'perimeter', subdivision: { kind: 'whole' } };
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            depth: best.depth,
            frontage: [lo, hi],
            fronting: FRONTING,
          },
        };
      });
    },
    footprints(ctx, plot, block) {
      const p = ctx.params;
      const role = plot.frontRole === 'arterial' ? 'shop' : 'apartments';
      const shopRule = 'Shops on the ground floor, on the boulevard';
      if (plot.kind === 'whole') {
        // A small ilot is built round its edge in bodies of a house's size, wall to wall, the
        // corners cut with the lot; bodies left standing inside the ilot give way to its courts.
        const ring = cleanRing(plot.ring);
        const ok = minWidth(ring) >= MIN_BUILDING_WIDTH_M && signedArea(ring) >= 15;
        if (!ok) return [];
        const onBoulevard = block.edgeRoles.includes('arterial');
        const parts = bodies(ring, {
          maxArea: ILOT_BODY_M2,
          maxWidth: ILOT_BODY_WIDTH_M,
          minWidth: MIN_BUILDING_WIDTH_M,
          minArea: 30,
        });
        const edge = parts.length > 1 ? parts.filter((b) => onEdge(b, ring)) : parts;
        return edge.map((body) => ({
          plot: plot.id,
          ring: body,
          role: onBoulevard ? 'shop' : 'apartments',
          attached: edge.length > 1,
          rules: [
            'A small ilot built round its edge, house by house, its courts inside',
            ...(onBoulevard ? [shopRule] : []),
          ],
        }));
      }
      if (plot.kind === 'corner') {
        for (const depth of [p.bodyDepth! + 2, p.bodyDepth!, p.bodyDepth! * 0.7]) {
          const b = attached(plot, 0, Math.min(depth, plot.depth), role);
          if (!b) continue;
          b.rules.unshift(
            plot.front && plot.front.length > 3
              ? 'Corner building, its corner cut (pan coupé)'
              : 'Corner building',
          );
          if (role === 'shop') b.rules.push(shopRule);
          return split(b);
        }
        return [];
      }
      const b =
        courtBuilding(plot, role, p) ?? attached(plot, 0, Math.min(p.bodyDepth!, plot.depth), role);
      if (!b) return [];
      if (role === 'shop') b.rules.push(shopRule);
      return split(b);
    },
    ...PARKING_PRESETS.haussmann,
    greenery: GREEN_FORMS.haussmann,
  },
};

// TASK-570: every building in the Model city's Haussmann theme (src/render3d/themes).
themed(haussmann.styles, () => 'haussmann');
