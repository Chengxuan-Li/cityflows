import { GREEN_FORMS } from './greenery-species';
import { attached, centred } from './footprints';
import {
  add,
  dist,
  dot,
  inside,
  left,
  len,
  pointPolyline,
  sub,
  unit,
  type Point,
} from './geometry';
import { namer } from './network';
import { pseudoAngle } from '../streets';
import type { Morphology, NetworkStreet, StreetRole, Zoning } from './types';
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

export const medieval: Morphology = {
  id: 'medieval',
  name: 'Medieval town',
  country: 'de',
  sizeM: 500,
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
    { key: 'blockSize', label: 'Street spacing', min: 40, max: 140, step: 1, unit: ' m' },
    { key: 'irregularity', label: 'Irregularity', min: 0, max: 1, step: 0.05 },
    { key: 'gates', label: 'Gates', min: 2, max: 6, step: 1 },
    { key: 'wall', label: 'Town wall', min: 0, max: 1, step: 1, toggle: true },
    { key: 'church', label: 'Church on the square', min: 0, max: 1, step: 1, toggle: true },
    { key: 'frontageMin', label: 'Plot frontage from', min: 3.5, max: 20, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 4, max: 30, step: 0.5, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 10, max: 60, step: 1, unit: ' m' },
    { key: 'depthMin', label: 'House depth from', min: 6, max: 25, step: 0.5, unit: ' m' },
    { key: 'depthMax', label: 'House depth to', min: 6, max: 30, step: 0.5, unit: ' m' },
    { key: 'rearShare', label: 'Rear houses', min: 0, max: 1, step: 0.05 },
    { key: 'minLevels', label: 'Storeys from', min: 1, max: 8, step: 1 },
    { key: 'maxLevels', label: 'Storeys to', min: 1, max: 8, step: 1 },
  ],
  defaults: {
    blockSize: 72,
    irregularity: 0.7,
    gates: 4,
    wall: 1,
    church: 1,
    frontageMin: 5,
    frontageMax: 9,
    plotDepth: 30,
    depthMin: 10,
    depthMax: 15,
    rearShare: 0.3,
    minLevels: 2,
    maxLevels: 4,
  },
  styles: {
    townhouse: {
      tags: {
        building: { house: 3, residential: 3, yes: 2 },
        'roof:shape': { gabled: 8, 'half-hipped': 1, hipped: 1 },
        'roof:material': { roof_tiles: 7, slate: 1, '-': 2 },
        'roof:colour': { '#9c4a2f': 4, '#7d3b28': 3, '#a8603e': 2, '#5a5a5a': 1 },
        'building:material': { plaster: 7, stone: 1, wood: 2 },
        'building:colour': {
          '#f0ead8': 3,
          '#e9dcc0': 3,
          '#d9b98c': 2,
          '#c97f5a': 1,
          '#b8c4b0': 1,
          '#d6a8a0': 1,
        },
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
      levels: [4, 5],
      built: [1200, 1400],
    },
  },
  build: {
    streets(ctx) {
      const p = ctx.params;
      const random = ctx.random('streets');
      const name = namer(ctx.random('names'));
      const spacing = p.blockSize!;
      const irregularity = p.irregularity!;
      const r = ctx.sizeM * 0.44;
      const aspect = random.uniform(0.75, 1);
      const [rx, ry] = random.next() < 0.5 ? [r, r * aspect] : [r * aspect, r];
      const boundary = oval(rx, ry, 16);
      const ghosts = oval(rx * 2.2, ry * 2.2, 8);
      // Sites on a jittered hexagonal lattice inside the oval.
      let sites: Point[] = [];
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
      sites = relax(sites, boundary, ghosts, irregularity < 0.5 ? 2 : 1);
      const cells = voronoiCells(sites, boundary, ghosts);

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
      const squareCell = cells[market]!.map((q) => find(vertex(q))).filter(
        (v, k, list) => v !== list[(k + list.length - 1) % list.length],
      );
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
      const square = new Set(squareCell);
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
      for (let k = 0; k < squareCell.length; k++) {
        const a = squareCell[k]!,
          b = squareCell[(k + 1) % squareCell.length]!;
        if (a !== b) main.add(String([Math.min(a, b), Math.max(a, b)]));
      }
      const roleOf = ([a, b]: [number, number]): StreetRole =>
        ring.has(String([a, b])) ||
        ring.has(String([b, a])) ||
        main.has(String([Math.min(a, b), Math.max(a, b)]))
          ? 'street'
          : 'lane';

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
        streets.push({ role, nodes, name: name(role === 'street' ? 'strasse' : 'gasse') });
      }
      // Gate roads out through the wall, past the area's bounds.
      for (const gate of gates) {
        const out = points.push(add(points[gate]!, unit(points[gate]!), ctx.sizeM * 0.5)) - 1;
        streets.push({
          role: 'street',
          nodes: [gate, out],
          name: name('er Landstrasse'),
          stub: true,
        });
      }
      const walls: Point[][] = [];
      if (p.wall === 1) {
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
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      // The square: the block round the middle, nearest it.
      let square = -1;
      for (const b of blocks) if (b.lot && inside({ x: 0, y: 0 }, b.face)) square = b.id;
      if (square < 0)
        for (const b of blocks)
          if (b.lot && (square < 0 || len(b.lot[0]!) < len(blocks[square]!.lot![0]!)))
            square = b.id;
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (b.id === square)
          return { use: 'square', subdivision: { kind: p.church === 1 ? 'whole' : 'none' } };
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            depth: p.plotDepth!,
            frontage: [lo, hi],
            fronting: FRONTING,
          },
        };
      });
    },
    footprints(ctx, plot) {
      const p = ctx.params;
      const random = ctx.random(`footprint:${plot.id}`);
      if (plot.use === 'square') {
        // A parish church of 56 x 22 m, smaller where the square is small; 8 m of square round
        // it, else 5.
        let church = null;
        for (const margin of [8, 5])
          for (const scale of [1, 0.85, 0.7, 0.55])
            church ??= centred(plot, 56 * scale, 22 * scale, margin, 'church');
        if (church) church.rules.unshift('The church, standing in the market square');
        return church ? [church] : [];
      }
      const lo = Math.min(p.depthMin!, p.depthMax!),
        hi = Math.max(p.depthMin!, p.depthMax!);
      const depth = Math.min(random.uniform(lo, hi), plot.depth - 2);
      const front = attached(plot, 0, depth, 'townhouse');
      if (!front) return [];
      const out = [front];
      const behind = plot.depth - depth;
      if (plot.kind === 'middle' && behind > 16 && random.next() < p.rearShare!) {
        const gap = 5;
        const rear = attached(plot, depth + gap, Math.min(9, behind - gap - 3), 'townhouse');
        if (rear) {
          rear.rules.unshift(`Rear house, ${gap} m of yard behind the front house`);
          out.push(rear);
        }
      }
      return out;
    },
    ...PARKING_PRESETS.medieval,
    greenery: GREEN_FORMS.medieval,
  },
};
