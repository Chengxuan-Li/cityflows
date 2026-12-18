import { attached, attachedWing, centred, type Draft } from './footprints';
import {
  add,
  centroid,
  contains,
  dist,
  dot,
  inside,
  left,
  len,
  lerp,
  pointPolyline,
  scale,
  sub,
  unit,
  type Point,
} from './geometry';
import { namer } from './network';
import { pseudoAngle } from '../streets';
import type { Morphology, NetworkStreet, StreetRole, Zoning } from './types';
import { themed } from './style';
import { relax, voronoiCells } from './voronoi';
import { PARKING_PRESETS } from './parking-presets';

/**
 * TASK-556: the medieval town. An oval town inside a wall; its streets are the edges of the
 * Voronoi cells of jittered sites (relaxed once or twice by Lloyd, less the more irregular), so
 * most junctions are Ts and Ys of three streets; edges shorter than a third of the spacing are
 * merged away and the lanes bend a little. The cell nearest the middle is the market square, the
 * church standing in it. The main streets run from the gates to the square (shortest paths through
 * the lanes), and on round the inside of the wall; the gate roads leave through gaps in the wall.
 * Plots are deep and narrow (burgage plots) along every street, the houses attached on the street
 * line; some deep plots carry a rear house; the yards inside are gardens.
 */

const FRONTING: StreetRole[] = ['street', 'lane'];
/** How far past the area's side a core town's edge streets run. */
const CORE_MARGIN_M = 30;

/** The oval: a rational parametrisation of the circle (no angle), counter-clockwise. */
function oval(rx: number, ry: number, steps: number): Point[] {
  const half: Point[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = -1 + (2 * k) / steps;
    half.push({ x: (1 - t * t) / (1 + t * t), y: (2 * t) / (1 + t * t) });
  }
  // The right half from south to north, then the left half from north to south.
  const right = half;
  const leftHalf = half.slice(1, -1).map((p) => ({ x: -p.x, y: -p.y }));
  return [...right, ...leftHalf].map((p) => ({ x: p.x * rx, y: p.y * ry }));
}

/** A square tower against the middle of the church's first short end, outside it. */
function towerAt(church: Point[], plot: number): Draft | null {
  let k = 0;
  for (let i = 1; i < church.length; i++)
    if (
      dist(church[i]!, church[(i + 1) % church.length]!) <
      dist(church[k]!, church[(k + 1) % church.length]!)
    )
      k = i;
  const a = church[k]!,
    b = church[(k + 1) % church.length]!;
  const side = Math.min(11, dist(a, b) * 0.6);
  const u = unit(sub(b, a));
  const out = { x: u.y, y: -u.x };
  const m = lerp(a, b, 0.5);
  const a1 = add(m, u, -side / 2),
    b1 = add(m, u, side / 2);
  return {
    plot,
    ring: [b1, a1, add(a1, out, side), add(b1, out, side)],
    role: 'tower',
    attached: true,
    rules: ['The church tower at its west end, its spire well above the roofs'],
  };
}

export const medieval: Morphology = {
  id: 'medieval',
  name: 'Medieval town',
  country: 'de',
  sizeM: 600,
  sharedNodes: true,
  reference: {
    blockM: 'Irregular, 50-150',
    streetsM: 'Market street 15-30 between the house fronts; lanes 3-8',
    plotM:
      'Burgage plots 7.5-15 wide (1.5-3 perches), about 60 deep; Freiburg about 16 × 32; later split to 4-8',
    setbackM: '0, party walls; rear yards and back houses',
    coverage: '60-80 %; FAR 1.5-3',
    storeys: '3-5',
    roofs: 'Steep gables of 45-60°, red-brown clay tile; render over timber frame, brick or stone',
    parking: 'None historically; residents on the street, garages at the edge',
    greenery: 'Few street trees; rear gardens; 5-15 % open',
  },
  params: [
    { key: 'core', label: 'Town fills the area', min: 0, max: 1, step: 1, toggle: true },
    { key: 'blockSize', label: 'Street spacing', min: 40, max: 140, step: 1, unit: ' m' },
    { key: 'elongation', label: 'Block elongation', min: 1, max: 3, step: 0.1 },
    { key: 'irregularity', label: 'Irregularity', min: 0, max: 1, step: 0.05 },
    { key: 'variety', label: 'Block size variety', min: 0, max: 0.6, step: 0.05 },
    { key: 'bend', label: 'Street curvature', min: 0, max: 1, step: 0.05 },
    { key: 'deadEnds', label: 'Blind lanes', min: 0, max: 0.4, step: 0.01 },
    {
      key: 'streetWidth',
      label: 'Main street between fronts',
      min: 6,
      max: 24,
      step: 0.5,
      unit: ' m',
    },
    { key: 'laneWidth', label: 'Lane between fronts', min: 3, max: 10, step: 0.5, unit: ' m' },
    { key: 'gates', label: 'Gates', min: 2, max: 6, step: 1 },
    { key: 'wall', label: 'Town wall', min: 0, max: 1, step: 1, toggle: true },
    { key: 'church', label: 'Church on the square', min: 0, max: 1, step: 1, toggle: true },
    { key: 'squares', label: 'Other squares', min: 0, max: 4, step: 1 },
    { key: 'frontageMin', label: 'Plot frontage from', min: 3.5, max: 20, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 4, max: 40, step: 0.5, unit: ' m' },
    { key: 'joinedShare', label: 'Joined plots', min: 0, max: 0.5, step: 0.01 },
    { key: 'plotDepth', label: 'Plot depth', min: 10, max: 60, step: 1, unit: ' m' },
    { key: 'depthMin', label: 'House depth from', min: 6, max: 25, step: 0.5, unit: ' m' },
    { key: 'depthMax', label: 'House depth to', min: 6, max: 30, step: 0.5, unit: ' m' },
    { key: 'wingShare', label: 'Rear wings', min: 0, max: 1, step: 0.05 },
    { key: 'rearShare', label: 'Rear houses', min: 0, max: 1, step: 0.05 },
    { key: 'minLevels', label: 'Storeys from', min: 1, max: 8, step: 1 },
    { key: 'maxLevels', label: 'Storeys to', min: 1, max: 8, step: 1 },
  ],
  // TASK-564: calibrated on Regensburg's Altstadt and Siena's centro (fixtures/reference): a
  // core filling the study square; long blocks (compactness 0.64), junctions 280-470 a km² with
  // 15-18 % dead ends; lanes of 5 m and main streets of 10 m between fronts (footprints 1.9-3.1 m
  // from a centreline); buildings of 17-19 m frontage and 12-15 m depth (footprints 200-280 m²,
  // OSM maps neighbouring houses as one), rear wings, ground coverage 0.53-0.55; 3-5 storeys.
  // Houses 15-22 m deep from the front, as the street wall now steps back (below): plots stay
  // over 0.57 covered (the references 0.67-0.75).
  // TASK-566: frontages of 14-36 m, houses 13-19 m deep and a quarter of neighbours joined, as the
  // judge measured Regensburg's footprints (mean about 300 m², upper quartile about 530 m², against
  // 200 and 320 here), the ground coverage kept near 0.55.
  defaults: {
    core: 1,
    blockSize: 70,
    elongation: 2,
    irregularity: 0.6,
    variety: 0.3,
    bend: 0.6,
    deadEnds: 0.15,
    streetWidth: 10,
    laneWidth: 5,
    gates: 4,
    wall: 1,
    church: 1,
    squares: 1,
    frontageMin: 14,
    frontageMax: 36,
    joinedShare: 0.25,
    plotDepth: 26,
    depthMin: 13,
    depthMax: 19,
    wingShare: 0.7,
    rearShare: 0.4,
    minLevels: 3,
    maxLevels: 5,
  },
  styles: {
    townhouse: {
      tags: {
        building: { house: 3, residential: 3, yes: 2 },
        'roof:shape': { gabled: 8, 'half-hipped': 1, hipped: 1 },
        'roof:material': { roof_tiles: 7, slate: 1, '-': 2 },
        'roof:colour': { '#9c4a2f': 4, '#7d3b28': 3, '#a8603e': 2, '#5a5a5a': 1 },
        // TASK-571: the walls' finish and colour come from the theme's palette (a seeded pick of
        // render in cream, ochre, pink and terracotta).
        'building:material': { '-': 1 },
        'building:colour': { '-': 1 },
      },
      levels: [2, 4],
      built: [1350, 1780],
    },
    church: {
      tags: {
        building: { church: 1 },
        'roof:shape': { gabled: 1 },
        'roof:material': { roof_tiles: 3, slate: 2 },
        'roof:colour': { '#7d3b28': 3, '#4e5357': 2 },
        'building:material': { stone: 1 },
        'building:colour': { '#b5a48a': 2, '#9e7a62': 1, '#c9bfae': 1 },
      },
      levels: [6, 8],
      built: [1200, 1400],
    },
    // The church's west tower and its spire, well above the roofline.
    tower: {
      tags: {
        building: { church: 1 },
        'roof:shape': { pyramidal: 1 },
        'roof:material': { slate: 2, copper: 1 },
        'roof:colour': { '#4e5357': 2, '#5f8a74': 1 },
        'building:material': { stone: 1 },
        'building:colour': { '#b5a48a': 2, '#9e7a62': 1, '#c9bfae': 1 },
      },
      levels: [14, 18],
      built: [1250, 1450],
      fixed: [['roof:height', '24']],
    },
    // Joined plots: a later hall, school or store over two or three old plots, flat-roofed.
    shop: {
      tags: {
        building: { commercial: 3, public: 2, school: 1, retail: 2 },
        'roof:shape': { flat: 6, hipped: 3, gabled: 1 },
        'roof:material': { '-': 4, roof_tiles: 3, gravel: 2 },
        'roof:colour': { '-': 4, '#7d3b28': 2, '#5a5a5a': 2 },
        'building:material': { plaster: 5, stone: 3, brick: 2 },
        'building:colour': { '#e9dcc0': 3, '#d9cfc0': 3, '#c9b8a0': 2, '#f0ead8': 2 },
      },
      levels: [3, 5],
      built: [1600, 1960],
    },
  },
  build: {
    streets(ctx) {
      const p = ctx.params;
      const random = ctx.random('streets');
      const name = namer(ctx.random('names'));
      const spacing = p.blockSize!;
      const irregularity = p.irregularity!;
      const core = p.core === 1;
      let boundary: Point[], ghosts: Point[];
      let rx = 0,
        ry = 0;
      let dir: Point = { x: 1, y: 0 },
        stretch = 1;
      let sites: Point[] = [];
      if (core) {
        // The town's core filling the area: a square a little past the area's side, its edge
        // streets inside the plan's bounds (`generate.ts`).
        const b = ctx.sizeM / 2 + CORE_MARGIN_M;
        boundary = [
          { x: -b, y: -b },
          { x: b, y: -b },
          { x: b, y: b },
          { x: -b, y: b },
        ];
        ghosts = oval(b * 2.2, b * 2.2, 8);
        // Sites on a hexagonal lattice stretched along a seeded direction: long blocks between
        // long streets, as the references' street-parallel blocks of 25-55 by 80-200 m.
        dir = unit({ x: random.uniform(-1, 1), y: random.uniform(0.2, 1) });
        const d = dir,
          nd = left(d);
        stretch = p.elongation!;
        const along = spacing * Math.sqrt(stretch),
          across = (spacing / Math.sqrt(stretch)) * 0.866;
        const reach = b * 1.5;
        for (let j = 0, t = -reach; t <= reach; j++, t += across)
          for (let a = -reach + (j % 2) * (along / 2); a <= reach; a += along) {
            const q = add(
              add({ x: 0, y: 0 }, d, a + random.uniform(-0.5, 0.5) * irregularity * along),
              nd,
              t + random.uniform(-0.5, 0.5) * irregularity * across,
            );
            const m = across * 0.3;
            if (Math.abs(q.x) < b - m && Math.abs(q.y) < b - m) sites.push(q);
          }
      } else {
        const r = ctx.sizeM * 0.44;
        const aspect = random.uniform(0.75, 1);
        [rx, ry] = random.next() < 0.5 ? [r, r * aspect] : [r * aspect, r];
        boundary = oval(rx, ry, 16);
        ghosts = oval(rx * 2.2, ry * 2.2, 8);
        // Sites on a jittered hexagonal lattice inside the oval.
        const rowStep = spacing * 0.866;
        for (let j = 0, y = -ry; y <= ry; j++, y += rowStep)
          for (let x = -rx + (j % 2) * (spacing / 2); x <= rx; x += spacing) {
            const q = {
              x: x + random.uniform(-0.5, 0.5) * irregularity * spacing,
              y: y + random.uniform(-0.5, 0.5) * irregularity * spacing,
            };
            const m = spacing * 0.3;
            const e = (q.x * q.x) / ((rx - m) * (rx - m)) + (q.y * q.y) / ((ry - m) * (ry - m));
            if (e < 1) sites.push(q);
          }
      }
      // A core town's cells are drawn where the stretch is undone (an isotropic lattice) and
      // stretched back: long hexagons meeting at T-junctions (a lattice's own Voronoi cells are
      // never longer than wide). A linear map keeps every street straight and the graph planar.
      const to = (q: Point) =>
        core ? add(scale(dir, dot(q, dir) / stretch), left(dir), dot(q, left(dir))) : q;
      const back = (q: Point) =>
        core ? add(scale(dir, dot(q, dir) * stretch), left(dir), dot(q, left(dir))) : q;
      sites = relax(sites.map(to), boundary.map(to), ghosts.map(to), irregularity < 0.5 ? 2 : 1);
      const cells = voronoiCells(sites, boundary.map(to), ghosts.map(to)).map((c) => c.map(back));
      sites = sites.map(back);

      // The graph of the cells' edges, their corners merged by position.
      const points: Point[] = [];
      const keyOf = new Map<string, number>();
      const vertex = (q: Point) => {
        const key = `${Math.round(q.x * 100)},${Math.round(q.y * 100)}`;
        let i = keyOf.get(key);
        if (i === undefined) {
          i = points.push(q) - 1;
          keyOf.set(key, i);
        }
        return i;
      };
      let edges: [number, number][] = [];
      const seen = new Set<string>();
      for (const cell of cells)
        for (let k = 0; k < cell.length; k++) {
          const a = vertex(cell[k]!),
            b = vertex(cell[(k + 1) % cell.length]!);
          const key = a < b ? `${a},${b}` : `${b},${a}`;
          if (a === b || seen.has(key)) continue;
          seen.add(key);
          edges.push([a, b]);
        }
      const onBoundary = (i: number) =>
        pointPolyline(points[i]!, [...boundary, boundary[0]!]) < 0.05;
      // Short edges merged: into the end on the wall, else into their middle.
      const minEdge = Math.max(12, spacing / 3);
      const alias = new Map<number, number>();
      const find = (i: number): number => {
        while (alias.has(i)) i = alias.get(i)!;
        return i;
      };
      for (let guard = 0; guard < 1000; guard++) {
        const short = edges.find(([a, b]) => dist(points[a]!, points[b]!) < minEdge);
        if (!short) break;
        const [a, b] = short;
        const ba = onBoundary(a),
          bb = onBoundary(b);
        if (!ba && bb) points[a] = points[b]!;
        else if (!ba && !bb) points[a] = add(points[a]!, sub(points[b]!, points[a]!), 0.5);
        alias.set(b, a);
        const next: [number, number][] = [];
        const dedupe = new Set<string>();
        for (const [u, v] of edges) {
          const x = u === b ? a : u,
            y = v === b ? a : v;
          const key = x < y ? `${x},${y}` : `${y},${x}`;
          if (x === y || dedupe.has(key)) continue;
          dedupe.add(key);
          next.push([x, y]);
        }
        edges = next;
      }

      // The market square: the cell of the site nearest the middle.
      let market = 0;
      for (let i = 1; i < sites.length; i++) if (len(sites[i]!) < len(sites[market]!)) market = i;
      const cellOf = (i: number) =>
        cells[i]!.map((q) => find(vertex(q))).filter(
          (v, k, list) => v !== list[(k + list.length - 1) % list.length],
        );
      const squareCell = cellOf(market);
      // A core town's market is two cells: the middle one and the neighbour across its longest
      // side, that side taken away (room for the church and its tower).
      const squareCells = [squareCell];
      if (core) {
        let best: { cell: number[]; key: string; l: number } | null = null;
        const own = new Set(
          squareCell.map((a, k) => String([a, squareCell[(k + 1) % squareCell.length]!].sort())),
        );
        for (let i = 0; i < cells.length; i++) {
          if (i === market) continue;
          const cell = cellOf(i);
          for (let k = 0; k < cell.length; k++) {
            const a = cell[k]!,
              b = cell[(k + 1) % cell.length]!;
            const key = String([a, b].sort());
            const l = dist(points[a]!, points[b]!);
            if (own.has(key) && !onBoundary(a) && !onBoundary(b) && (!best || l > best.l))
              best = { cell, key, l };
          }
        }
        if (best) {
          edges = edges.filter((e) => String([...e].sort()) !== best.key);
          squareCells.push(best.cell);
        }
      }
      const adjacency = new Map<number, number[]>();
      for (const [a, b] of edges) {
        adjacency.set(a, [...(adjacency.get(a) ?? []), b]);
        adjacency.set(b, [...(adjacency.get(b) ?? []), a]);
      }
      const ring = new Set(edges.filter(([a, b]) => onBoundary(a) && onBoundary(b)).map(String));
      // Gates: where an inner street meets the wall, nearest evenly turned directions.
      const meeting = [...adjacency.keys()].filter(
        (i) => onBoundary(i) && adjacency.get(i)!.some((j) => !onBoundary(j)),
      );
      // Spread round the wall: the meeting points nearest evenly spaced pseudo-angles.
      const gates: number[] = [];
      const turn = random.uniform(0, 1);
      for (let g = 0; g < p.gates!; g++) {
        const target = (4 * (g + turn)) / p.gates!;
        let best = -1,
          bestGap = Infinity;
        for (const i of meeting) {
          if (gates.includes(i)) continue;
          const d = Math.abs(pseudoAngle(points[i]!) - target);
          const gap = Math.min(d, 4 - d);
          if (gap < bestGap) [best, bestGap] = [i, gap];
        }
        if (best >= 0) gates.push(best);
      }
      // Main streets: shortest paths from each gate to the square.
      const main = new Set<string>();
      const square = new Set(squareCells.flat());
      for (const gate of gates) {
        const distance = new Map<number, number>([[gate, 0]]);
        const from = new Map<number, number>();
        const open = new Set([gate]);
        let reached = -1;
        while (open.size) {
          let u = -1;
          for (const v of open) if (u < 0 || distance.get(v)! < distance.get(u)!) u = v;
          open.delete(u);
          if (square.has(u)) {
            reached = u;
            break;
          }
          for (const v of adjacency.get(u) ?? []) {
            if (ring.has(String([u, v])) || ring.has(String([v, u]))) continue;
            const d = distance.get(u)! + dist(points[u]!, points[v]!);
            if (d < (distance.get(v) ?? Infinity)) {
              distance.set(v, d);
              from.set(v, u);
              open.add(v);
            }
          }
        }
        for (let v = reached; v >= 0 && from.has(v); v = from.get(v)!)
          main.add(String([Math.min(v, from.get(v)!), Math.max(v, from.get(v)!)]));
      }
      for (const cell of squareCells)
        for (let k = 0; k < cell.length; k++) {
          const a = cell[k]!,
            b = cell[(k + 1) % cell.length]!;
          if (a !== b) main.add(String([Math.min(a, b), Math.max(a, b)]));
        }
      const roleOf = ([a, b]: [number, number]): StreetRole =>
        ring.has(String([a, b])) ||
        ring.has(String([b, a])) ||
        main.has(String([Math.min(a, b), Math.max(a, b)]))
          ? 'street'
          : 'lane';

      // Blocks of varied size (TASK-566): a share of the inner lanes is taken away, the two
      // blocks beside it joined into one larger, less regular block (the references' blocks
      // range over about 1,000 to 9,000 m² round medians of 2,000 and 4,450 m²). Its ends keep
      // two streets each, no two taken lanes meet, and the lanes round the squares stay.
      if (core && p.variety! > 0) {
        const degree = (i: number) => adjacency.get(i)?.length ?? 0;
        const touched = new Set<number>();
        for (const edge of [...edges]) {
          const [a, b] = edge;
          if (
            roleOf(edge) !== 'lane' ||
            onBoundary(a) ||
            onBoundary(b) ||
            square.has(a) ||
            square.has(b) ||
            degree(a) !== 3 ||
            degree(b) !== 3 ||
            touched.has(a) ||
            touched.has(b) ||
            random.next() >= p.variety!
          )
            continue;
          // Not where a neighbour at either end was taken already.
          if ([a, b].some((v) => adjacency.get(v)!.some((w) => touched.has(w)))) continue;
          touched.add(a).add(b);
          edges.splice(edges.indexOf(edge), 1);
          for (const [u, v] of [
            [a, b],
            [b, a],
          ] as const)
            adjacency.set(
              u,
              adjacency.get(u)!.filter((w) => w !== v),
            );
        }
      }

      // Blind lanes (TASK-564): a share of the inner lanes stops short of one end, its two
      // blocks joined round it: the references' dead ends (5 to 28 % of street ends) and the
      // broad blocks beside small ones.
      if (core && p.deadEnds! > 0) {
        const degree = (i: number) => adjacency.get(i)?.length ?? 0;
        const touched = new Set<number>();
        const lanes = edges.filter(
          ([a, b]) =>
            roleOf([a, b]) === 'lane' &&
            !onBoundary(a) &&
            !onBoundary(b) &&
            !square.has(a) &&
            !square.has(b) &&
            degree(a) === 3 &&
            degree(b) === 3,
        );
        const want = Math.round(p.deadEnds! * lanes.length);
        let made = 0;
        for (const edge of lanes) {
          if (made >= want) break;
          if (random.next() >= p.deadEnds! * 1.6) continue;
          const [a, b] = random.next() < 0.5 ? edge : ([edge[1], edge[0]] as const);
          if (touched.has(a) || touched.has(b)) continue;
          touched.add(a).add(b);
          const end = points.push(add(points[a]!, sub(points[b]!, points[a]!), 0.55)) - 1;
          const k = edges.indexOf(edge);
          edges[k] = [a, end];
          made++;
        }
      }

      // Lanes bend a little: a middle point moved square to the edge.
      const polylines = edges.map(([a, b]) => {
        const role = roleOf([a, b]);
        const line = [a, b];
        const l = dist(points[a]!, points[b]!);
        if (role === 'lane' && !onBoundary(a) && !onBoundary(b)) {
          const bend = random.uniform(-1, 1) * irregularity * Math.min(4, 0.08 * l);
          const mid = add(
            add(points[a]!, sub(points[b]!, points[a]!), 0.5),
            left(unit(sub(points[b]!, points[a]!))),
            bend,
          );
          if (Math.abs(bend) > 0.5) line.splice(1, 0, points.push(mid) - 1);
        }
        return { line, role };
      });

      // A core town's streets curve (TASK-564): long edges get points every 25 m, and every
      // point moves by a smooth field that vanishes on the boundary square, gentle enough that no
      // street crosses another (its gradient stays well under one).
      if (core && p.bend! > 0) {
        for (const pl of polylines) {
          const line: number[] = [pl.line[0]!];
          for (let k = 1; k < pl.line.length; k++) {
            const a = points[pl.line[k - 1]!]!,
              b = points[pl.line[k]!]!;
            const pieces = Math.floor(dist(a, b) / 25);
            for (let j = 1; j < pieces; j++) line.push(points.push(lerp(a, b, j / pieces)) - 1);
            line.push(pl.line[k]!);
          }
          pl.line = line;
        }
        const b = ctx.sizeM / 2 + CORE_MARGIN_M;
        const amp = 0.08 * b * p.bend!;
        const vec = () => ({
          x: random.uniform(-1, 1) * amp,
          y: random.uniform(-1, 1) * amp,
        });
        const [c0, cx, cy] = [vec(), vec(), vec()];
        for (let i = 0; i < points.length; i++) {
          const q = points[i]!;
          const x = q.x / b,
            y = q.y / b;
          const f = Math.max(0, 1 - x * x) * Math.max(0, 1 - y * y);
          points[i] = {
            x: q.x + f * (c0.x + cx.x * x + cy.x * y),
            y: q.y + f * (c0.y + cx.y * x + cy.y * y),
          };
        }
      }

      // Streets: edges of one role chained through junctions where they run on nearly straight.
      const used = new Uint8Array(polylines.length);
      const at = new Map<number, number[]>();
      polylines.forEach(({ line }, k) => {
        for (const end of [line[0]!, line.at(-1)!]) at.set(end, [...(at.get(end) ?? []), k]);
      });
      const streets: NetworkStreet[] = [];
      for (let k = 0; k < polylines.length; k++) {
        if (used[k]) continue;
        used[k] = 1;
        const role = polylines[k]!.role;
        let nodes = [...polylines[k]!.line];
        for (const forward of [true, false]) {
          for (let guard = 0; guard < 100; guard++) {
            const end = forward ? nodes.at(-1)! : nodes[0]!;
            const before = forward ? nodes.at(-2)! : nodes[1]!;
            const u = unit(sub(points[end]!, points[before]!));
            let best = -1,
              bestDot = 0.8;
            for (const j of at.get(end) ?? []) {
              if (used[j] || polylines[j]!.role !== role) continue;
              const line = polylines[j]!.line;
              const next = line[0] === end ? line[1]! : line.at(-2)!;
              const d = dot(u, unit(sub(points[next]!, points[end]!)));
              if (d > bestDot) [best, bestDot] = [j, d];
            }
            if (best < 0) break;
            used[best] = 1;
            const line = polylines[best]!.line;
            const oriented = line[0] === end ? line : [...line].reverse();
            nodes = forward
              ? [...nodes, ...oriented.slice(1)]
              : [...[...oriented].reverse().slice(0, -1), ...nodes];
            if (nodes[0] === nodes.at(-1)) break;
          }
        }
        streets.push({
          role,
          nodes,
          name: name(role === 'street' ? 'strasse' : 'gasse'),
          ...(core && { clearance: (role === 'street' ? p.streetWidth! : p.laneWidth!) / 2 }),
        });
      }
      // Gate roads out through the wall, past the area's bounds.
      for (const gate of core ? [] : gates) {
        const out = points.push(add(points[gate]!, unit(points[gate]!), ctx.sizeM * 0.5)) - 1;
        streets.push({
          role: 'street',
          nodes: [gate, out],
          name: name('er Landstrasse'),
          stub: true,
        });
      }
      const walls: Point[][] = [];
      if (!core && p.wall === 1) {
        const gap = 14;
        const wall = oval(rx + 12, ry + 12, 48);
        const gateLines = gates.map((g) => [points[g]!, add(points[g]!, unit(points[g]!), 40)]);
        let run: Point[] = [];
        // Start at a point clear of every gate, so no run wraps round the start.
        const start = wall.findIndex((q) => gateLines.every((l) => pointPolyline(q, l) >= gap));
        for (let k = 0; k <= wall.length; k++) {
          const q = wall[(start + k) % wall.length]!;
          if (gateLines.some((l) => pointPolyline(q, l) < gap)) {
            if (run.length >= 2) walls.push(run);
            run = [];
          } else run.push(q);
        }
        if (run.length >= 2) walls.push(run);
      }
      return { points, streets, walls };
    },
    zone(ctx, blocks) {
      const p = ctx.params;
      const random = ctx.random('zone');
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      // The square: the block round the middle, nearest it; in a core town the largest block
      // near the middle (room for the church and its tower).
      let square = -1;
      if (p.core === 1)
        for (const b of blocks)
          if (b.lot && len(centroid(b.lot)) < ctx.sizeM * 0.2)
            if (square < 0 || b.area > blocks[square]!.area) square = b.id;
      if (square < 0)
        for (const b of blocks) if (b.lot && inside({ x: 0, y: 0 }, b.face)) square = b.id;
      if (square < 0)
        for (const b of blocks)
          if (b.lot && (square < 0 || len(b.lot[0]!) < len(blocks[square]!.lot![0]!)))
            square = b.id;
      // Other squares: smaller blocks well inside the area, apart from the market.
      const squares = new Set<number>();
      const inner = blocks.filter(
        (b) =>
          b.lot &&
          b.id !== square &&
          b.lot.every((q) => Math.abs(q.x) < ctx.sizeM * 0.4 && Math.abs(q.y) < ctx.sizeM * 0.4),
      );
      const median = [...inner.map((b) => b.area)].sort((a, b) => a - b)[inner.length >> 1] ?? 0;
      for (let k = 0; k < 200 && squares.size < p.squares! && inner.length; k++) {
        const b = inner[Math.floor(random.next() * inner.length)]!;
        if (b.area > median) continue;
        const c = b.lot![0]!;
        const far = [square, ...squares].every(
          (o) => o < 0 || blocks[o]!.lot!.every((q) => dist(q, c) > 120),
        );
        if (far) squares.add(b.id);
      }
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (b.id === square)
          return { use: 'square', subdivision: { kind: p.church === 1 ? 'whole' : 'none' } };
        if (squares.has(b.id)) return { use: 'square', subdivision: { kind: 'none' } };
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            depth: p.plotDepth!,
            frontage: [lo, hi],
            fronting: FRONTING,
            capCorners: p.core === 1,
            fullest: p.core === 1,
            ...(p.joinedShare! > 0 && { joined: { share: p.joinedShare!, wide: [2, 3] as const } }),
          },
        };
      });
    },
    footprints(ctx, plot) {
      const p = ctx.params;
      const random = ctx.random(`footprint:${plot.id}`);
      if (plot.use === 'square') {
        // A parish church of 56 x 22 m, smaller where the square is small; 8 m of square round
        // it, else 5; its west tower on the square at one end (TASK-564: the references' spires
        // stand far above the roofline).
        for (const margin of [8, 5])
          for (const scale of [1, 0.85, 0.7, 0.55, 0.45]) {
            const church = centred(plot, 56 * scale, 22 * scale, margin, 'church');
            if (!church) continue;
            church.rules.unshift('The church, standing in the market square');
            if (p.core !== 1) return [church];
            const tower = towerAt(church.ring, plot.id);
            if (tower && contains(plot.ring, tower.ring)) return [church, tower];
          }
        return [];
      }
      const lo = Math.min(p.depthMin!, p.depthMax!),
        hi = Math.max(p.depthMin!, p.depthMax!);
      // The street wall steps: in a core town three houses in ten stand 0.5-2 m back from the
      // plot's front (TASK-564: the references' street distances spread 2.1-5.2 m between
      // their quartiles, the judge saw one line in 8 of 12 runs). Its own random stream, so the
      // rest of the town is drawn as before.
      const steps = ctx.random(`step:${plot.id}`);
      const step =
        p.core === 1 && plot.kind === 'middle' && steps.next() < 0.3 ? steps.uniform(0.5, 2) : 0;
      const depth = Math.min(random.uniform(lo, hi), plot.depth - 2 - step);
      // Joined plots carry one deeper building (TASK-564: the references' flat-roofed complexes
      // across several frontages).
      const joined = p.core === 1 && plot.kind === 'middle' && plot.frontage > 1.6 * p.frontageMax!;
      if (joined) {
        const hall = attached(plot, 0, Math.min(plot.depth - 2, depth * 1.5), 'shop');
        if (hall) {
          hall.rules.unshift('Joined plots: one building across their frontages');
          return [hall];
        }
      }
      const wing =
        p.core === 1 && random.next() < p.wingShare!
          ? {
              depth: Math.min(random.uniform(5, 14), plot.depth - step - depth - 1),
              share: random.uniform(0.35, 0.6),
              side: (random.next() < 0.5 ? 0 : 1) as 0 | 1,
            }
          : null;
      const front = wing
        ? attachedWing(plot, step, depth, wing, 'townhouse')
        : attached(plot, step, depth, 'townhouse');
      if (!front) return [];
      if (step > 0) front.rules.unshift(`Set ${step.toFixed(1)} m back from the street`);
      const out = [front];
      const behind = plot.depth - step - depth - (wing && front.ring.length > 4 ? wing.depth : 0);
      const minBehind = p.core === 1 ? 12 : 16;
      if (plot.kind === 'middle' && behind > minBehind && random.next() < p.rearShare!) {
        const gap = p.core === 1 ? 4 : 5;
        const rear = attached(
          plot,
          plot.depth - behind + gap,
          Math.min(9, behind - gap - (p.core === 1 ? 1.5 : 3)),
          'townhouse',
        );
        if (rear) {
          rear.rules.unshift(`Rear house, ${gap} m of yard behind the front house`);
          // Free-standing in its yard (the yard's trees stand round it, `greenery.ts`).
          if (p.core === 1) rear.attached = false;
          out.push(rear);
        }
      }
      return out;
    },
    ...PARKING_PRESETS.medieval,
    // TASK-564 (lead): TASK-561's medieval forms and these both give 22 trees a km² against the
    // references' 56-264, so these stay; trees are medieval's one measure out of range.
    greenery: ['garden', 'square', 'yard-trees'],
  },
};

// TASK-571: the Model city's medieval theme on the town's houses and its joined-plot halls (not
// the church and tower, which keep the Model city's own look).
themed(medieval.styles, (role) =>
  role === 'townhouse' || role === 'shop' ? 'medieval' : undefined,
);
