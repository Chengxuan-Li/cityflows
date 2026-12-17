import { pseudoAngle } from '../streets';
import { attached, MIN_BUILDING_WIDTH_M, type Draft } from './footprints';
import {
  add,
  cleanRing,
  contains,
  dist,
  inside,
  minWidth,
  polylineLength,
  segmentDistance,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { blocksOf, faces, lotLine, namer, ROLES } from './network';
import {
  collapseShort,
  crossings,
  planarize,
  pruneDangling,
  straighten,
  toNetwork,
  type Graph,
  type Line,
} from './planar';
import { subdivide } from './parcels';
import { across, behind, frameOf, outline, widthBetween } from './plot-frame';
import type { Context, Morphology, Network, Plot, StreetRole, Zoning } from './types';

/**
 * TASK-558: Paris under Haussmann. An older fabric of streets (a jittered grid of narrow streets)
 * is cut by straight boulevards: arms radiating from a star (a round place, the ring round it a
 * boulevard too) and one more boulevard crossing the area elsewhere. Crossings become junctions;
 * fabric junctions a few metres off a boulevard move onto it; a fabric street that leaves a sliver
 * or a scrap of a block beside a boulevard is taken out, so the blocks are the wedges, triangles
 * and irregular ilots the boulevards leave. Boulevards are `boulevardWidth` from front to front
 * (the lot lines beside them pulled back from the arterial's own clearance).
 *
 * Plots are perimeter strips round each block, corners cut (pans coupés). Buildings stand on the
 * street line, their cornices at one height per street: six storeys on the boulevards (the 20 m
 * cornice of 1859 and 1884 on streets over 20 m), five on the narrower streets (18 m), each under
 * a zinc or slate mansard. A middle plot's building is a front body with wings back along its party
 * walls round a light court (a U, or an L on a narrow plot); a corner plot's turns the corner.
 * Ground floors on the boulevards are shops. The place in the middle of the star is a square with
 * trees; scraps too small for a building are small squares; boulevards carry tree rows.
 */

const FRONTING: StreetRole[] = ['arterial', 'street'];
/** A lot smaller than this is a small square, not a block of buildings. */
const MIN_LOT_M2 = 1500;
/** A lot up to this size that strips do not divide cleanly is built over whole. */
const MAX_WHOLE_M2 = 3000;
/** Fabric edges shorter than this, with an end off the boulevards, collapse. */
const MIN_EDGE_M = 12;
/** A light court no narrower than this (the 1884 rules' courts: 30 m², 4 m or more across). */
const COURT_MIN_M = 4;

/** A direction for a pseudo-angle (`streets.ts`, 0 to 4 a full turn), without trigonometry. */
function direction(q: number): Point {
  const r = ((q % 4) + 4) % 4;
  const k = Math.floor(r),
    f = r - k;
  const d = [
    { x: 1 - f, y: f },
    { x: -f, y: 1 - f },
    { x: -(1 - f), y: -f },
    { x: f, y: -(1 - f) },
  ][k]!;
  return unit(d);
}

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
  const half = ctx.sizeM / 2;
  const lines: Line[] = [];

  // The older fabric: a grid jittered at its nodes; the frame's nodes move only along it.
  const n = Math.max(3, Math.round(ctx.sizeM / p.fabricSpacing!));
  const step = ctx.sizeM / n;
  const jitter = p.irregularity! * step * 0.3;
  const grid: Point[][] = [];
  for (let i = 0; i <= n; i++) {
    const column: Point[] = [];
    for (let j = 0; j <= n; j++) {
      const edgeX = i === 0 || i === n,
        edgeY = j === 0 || j === n;
      column.push({
        x: -half + i * step + (edgeX ? 0 : random.uniform(-jitter, jitter)),
        y: -half + j * step + (edgeY ? 0 : random.uniform(-jitter, jitter)),
      });
    }
    grid.push(column);
  }
  for (let i = 0; i <= n; i++) {
    const frame = i === 0 || i === n;
    lines.push({ points: grid[i]!, role: 'street', name: `Rue ${name('')}`, fixed: frame });
    lines.push({
      points: grid.map((column) => column[i]!),
      role: 'street',
      name: `Rue ${name('')}`,
      fixed: frame,
    });
  }

  // The star: a ring round the place, its vertices at the arms and between them.
  const { centre, arms } = star(ctx);
  const r = p.placeRadius!;
  const order = [...arms].sort((a, b) => pseudoAngle(a) - pseudoAngle(b));
  const placeName = `Place ${name('')}`;
  for (let k = 0; k < order.length; k++) {
    const a = order[k]!,
      b = order[(k + 1) % order.length]!;
    const ds = [a, ...blend(a, b, 4), b];
    lines.push({
      points: ds.map((d) => add(centre, d, r)),
      role: 'arterial',
      name: placeName,
      fixed: true,
    });
  }
  const far = ctx.sizeM * 2;
  const boulevards: Line[] = [];
  for (const d of arms)
    boulevards.push({
      points: [add(centre, d, r), add(centre, d, far)],
      role: 'arterial',
      name: `${random.next() < 0.5 ? 'Avenue' : 'Boulevard'} ${name('')}`,
      fixed: true,
    });
  // A boulevard crossing elsewhere: a straight line clear of the place.
  if (p.crossBoulevard === 1) {
    const u = direction(random.uniform(0, 4));
    const normal = { x: -u.y, y: u.x };
    const offset = (r + 70 + random.uniform(0, ctx.sizeM * 0.15)) * (random.next() < 0.5 ? 1 : -1);
    const through = add(centre, normal, offset);
    if (Math.abs(through.x) < half * 0.8 && Math.abs(through.y) < half * 0.8)
      boulevards.push({
        points: [add(through, u, -far), add(through, u, far)],
        role: 'arterial',
        name: `Boulevard ${name('')}`,
        fixed: true,
      });
  }
  lines.push(...boulevards);

  const graph = planarize(lines, 0.5);
  const outside = (q: Point) => Math.abs(q.x) > half + 0.01 || Math.abs(q.y) > half + 0.01;
  const mid = (e: Graph['edges'][number]) =>
    add(graph.points[e.a]!, sub(graph.points[e.b]!, graph.points[e.a]!), 0.5);
  graph.edges = graph.edges.filter((e) => {
    const m = mid(e);
    if (outside(m)) return false;
    // The place is open: no fabric inside its ring.
    return graph.lines[e.line]!.role !== 'street' || dist(m, centre) > r - 1;
  });
  collapseShort(graph, MIN_EDGE_M);
  for (const [e] of crossings(graph)) graph.edges = graph.edges.filter((x) => x !== e);
  pruneDangling(graph);
  cleanFaces(graph);
  straighten(graph);

  const network = toNetwork(graph);
  // Each boulevard runs on past the area's edge, from where it meets the frame.
  const onFrame = (q: Point) =>
    Math.abs(Math.abs(q.x) - half) < 0.01 || Math.abs(Math.abs(q.y) - half) < 0.01;
  for (const e of graph.edges) {
    const line = graph.lines[e.line]!;
    if (!boulevards.includes(line)) continue;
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

/**
 * Faces left without a lot, or with one too small for buildings beside a boulevard: the longest
 * fabric street on them goes, merging them with a neighbour, until none can.
 */
function cleanFaces(graph: Graph) {
  for (let round = 0; round < 30; round++) {
    const network = toNetwork(graph);
    const index = new Map(graph.points.map((q, i) => [q, i]));
    const byKey = new Map(graph.edges.map((e) => [key(e.a, e.b), e]));
    const gone = new Set<Graph['edges'][number]>();
    for (const block of blocksOf(network, 400)) {
      const small =
        !block.lot ||
        (signedArea(block.lot) < MIN_LOT_M2 && block.edgeRoles.includes('arterial')) ||
        minWidth(block.lot) < 12;
      if (!small) continue;
      let worst: Graph['edges'][number] | null = null;
      for (let k = 0; k < block.face.length; k++) {
        const a = index.get(block.face[k]!)!,
          b = index.get(block.face[(k + 1) % block.face.length]!)!;
        const e = byKey.get(key(a, b));
        if (!e || graph.lines[e.line]!.fixed || gone.has(e)) continue;
        const l = dist(graph.points[a]!, graph.points[b]!);
        if (!worst || l > dist(graph.points[worst.a]!, graph.points[worst.b]!)) worst = e;
      }
      if (worst) gone.add(worst);
    }
    if (!gone.size) return;
    graph.edges = graph.edges.filter((e) => !gone.has(e));
    pruneDangling(graph);
  }
}

/** A plot whose back has shrunk to under a quarter of its front: one of a fan inside a bend. */
const fanned = (plot: Pick<Plot, 'kind' | 'front' | 'back'>) =>
  plot.kind === 'middle' &&
  !!plot.front &&
  !!plot.back &&
  polylineLength(plot.back) < 0.25 * polylineLength(plot.front);

const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

/** A building of the plot: a U round a light court, an L, or a band; null where none fits. */
function courtBuilding(plot: Plot, role: 'apartments' | 'shop', p: Record<string, number>) {
  const frame = frameOf(plot);
  const body = p.bodyDepth!;
  if (!frame) return null;
  const tb = behind(frame, body);
  const wing = across(frame, p.wingWidth!);
  const deep = frame.depth - body >= 6;
  const width = Math.min(frame.front, frame.back);
  // The court: between the wings (a U), or beside one wing (an L, on the side away from the
  // neighbour whose own wing is there, so that courts pair up across party walls).
  const shapes: { st: [number, number][]; rule: string }[] = [];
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
      st:
        plot.id % 2 === 0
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
        rules: ['On the street line, cornice at the street’s height', rule],
      } satisfies Draft;
  }
  return null;
}

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

export const haussmann: Morphology = {
  id: 'haussmann',
  name: 'Paris Haussmann',
  country: 'de',
  sizeM: 600,
  reference: {
    blockM: 'Irregular, often triangular ilots 50-150',
    streetsM: 'Boulevards 30-40; ordinary streets 12-20',
    plotM: 'Frontage 15-20, depth 20-40 round a courtyard',
    setbackM: '0, cornices aligned',
    coverage: '70-85 %; FAR 3-5',
    storeys:
      'Ground, entresol and 4-5, plus 1-2 mansard levels; 20 m cornice on streets over 20 m (1859, 1884)',
    roofs: 'Mansard in grey zinc or slate; cream limestone ashlar',
    parking: 'On-street; later underground public car parks',
    greenery: 'Boulevard tree rows; squares; few courtyards planted',
  },
  params: [
    { key: 'fabricSpacing', label: 'Old street spacing', min: 50, max: 140, step: 1, unit: ' m' },
    { key: 'irregularity', label: 'Irregularity', min: 0, max: 1, step: 0.05 },
    { key: 'arms', label: 'Avenues from the star', min: 3, max: 8, step: 1 },
    { key: 'placeRadius', label: 'Place radius', min: 30, max: 90, step: 1, unit: ' m' },
    { key: 'crossBoulevard', label: 'Crossing boulevard', min: 0, max: 1, step: 1, toggle: true },
    { key: 'boulevardWidth', label: 'Boulevard width', min: 24, max: 40, step: 1, unit: ' m' },
    { key: 'cutCorners', label: 'Cut corners', min: 0, max: 8, step: 0.5, unit: ' m' },
    { key: 'frontageMin', label: 'Plot frontage from', min: 8, max: 25, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 10, max: 30, step: 0.5, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 14, max: 40, step: 1, unit: ' m' },
    { key: 'bodyDepth', label: 'Street body depth', min: 8, max: 18, step: 0.5, unit: ' m' },
    { key: 'wingWidth', label: 'Court wing width', min: 3.5, max: 8, step: 0.5, unit: ' m' },
    { key: 'treeSpacing', label: 'Tree spacing', min: 5, max: 20, step: 1, unit: ' m' },
  ],
  defaults: {
    fabricSpacing: 85,
    irregularity: 0.5,
    arms: 6,
    placeRadius: 45,
    crossBoulevard: 1,
    boulevardWidth: 30,
    cutCorners: 4,
    frontageMin: 12,
    frontageMax: 20,
    plotDepth: 26,
    bodyDepth: 12,
    wingWidth: 4.5,
    treeSpacing: 8,
  },
  styles: {
    apartments: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { mansard: 1 },
        'roof:material': { metal: 3, slate: 2 },
        'roof:colour': { '#6f7780': 3, '#5d656d': 2, '#7d858c': 1 },
        'building:material': { stone: 1 },
        'building:colour': { '#e8dfc8': 3, '#e2d6bb': 3, '#ece5d3': 2, '#d8cbae': 1 },
      },
      levels: [5, 5],
      built: [1855, 1900],
    },
    shop: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { mansard: 1 },
        'roof:material': { metal: 3, slate: 2 },
        'roof:colour': { '#6f7780': 3, '#5d656d': 2, '#7d858c': 1 },
        'building:material': { stone: 1 },
        'building:colour': { '#e8dfc8': 3, '#e2d6bb': 3, '#ece5d3': 2, '#d8cbae': 1 },
      },
      levels: [6, 6],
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
        for (const share of [1, 0.8, 0.6]) {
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
        const ring = cleanRing(plot.ring);
        const ok = minWidth(ring) >= MIN_BUILDING_WIDTH_M && signedArea(ring) >= 15;
        if (!ok) return [];
        const onBoulevard = block.edgeRoles.includes('arterial');
        return [
          {
            plot: plot.id,
            ring,
            role: onBoulevard ? 'shop' : 'apartments',
            attached: false,
            rules: [
              'A small ilot built over whole, on every street line',
              ...(onBoulevard ? [shopRule] : []),
            ],
          },
        ];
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
          return [b];
        }
        return [];
      }
      const b =
        courtBuilding(plot, role, p) ?? attached(plot, 0, Math.min(p.bodyDepth!, plot.depth), role);
      if (!b) return [];
      if (role === 'shop') b.rules.push(shopRule);
      return [b];
    },
    parking: ['on-street'],
    greenery: ['street-trees', 'square', 'courtyard'],
  },
};
