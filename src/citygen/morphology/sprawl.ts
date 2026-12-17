import { GREEN_FORMS } from './greenery-species';
import { alongBack, detached, longestEdge } from './footprints';
import {
  add,
  dist,
  left,
  lerp,
  pointPolyline,
  polylineLength,
  sub,
  unit,
  type Point,
} from './geometry';
import { namer, ROLES } from './network';
import type { Morphology, NetworkStreet, StreetRole, Zoning } from './types';
import { PARKING_PRESETS } from './parking-presets';

/**
 * TASK-556: US suburban sprawl. A square of arterials (south and west) and collectors (north and
 * east); a curving collector crosses it from the south arterial to the north one and a second runs
 * in from the west arterial to meet it, making three or four superblocks. Local streets branch off
 * the collectors square to them and bend gently; each runs in as far as it keeps two lot depths
 * from every other street, ending in a cul-de-sac, and a share of neighbouring pairs is joined at
 * their far ends into a loop. Lots are perimeter strips fronting the local streets and collectors,
 * never the arterials (their back yards meet the arterial); detached houses stand behind a front
 * yard with a two-car garage beside them. At the corner of the curving collector and the south
 * arterial a frontage road closes off a strip mall: a long low building at the back, a surface lot
 * in front of it towards the arterial.
 */

const FRONTING: StreetRole[] = ['collector', 'local', 'cul-de-sac'];
const MALL_ROAD = ' Plaza';
const MALL_AREA_M2 = 130 * 100;

/** A cubic Bézier sampled about every `step` metres, ends included. */
function bezier(p0: Point, p1: Point, p2: Point, p3: Point, step: number): Point[] {
  const rough = dist(p0, p1) + dist(p1, p2) + dist(p2, p3);
  const n = Math.max(2, Math.ceil(rough / step));
  return Array.from({ length: n + 1 }, (_, k) => {
    const t = k / n,
      s = 1 - t;
    return {
      x: s * s * s * p0.x + 3 * s * s * t * p1.x + 3 * s * t * t * p2.x + t * t * t * p3.x,
      y: s * s * s * p0.y + 3 * s * s * t * p1.y + 3 * s * t * t * p2.y + t * t * t * p3.y,
    };
  });
}

/** The point at arc length `a` along a polyline, its segment and its unit direction. */
function along(line: Point[], a: number): { p: Point; seg: number; u: Point } {
  let rest = a;
  for (let k = 1; k < line.length; k++) {
    const l = dist(line[k - 1]!, line[k]!);
    if (rest <= l || k === line.length - 1) {
      const u = unit(sub(line[k]!, line[k - 1]!));
      return { p: add(line[k - 1]!, u, Math.min(rest, l)), seg: k - 1, u };
    }
    rest -= l;
  }
  throw new Error('A polyline of one point');
}

export const sprawl: Morphology = {
  id: 'sprawl',
  name: 'US sprawl',
  country: 'us',
  sizeM: 800,
  reference: {
    blockM: 'Curvilinear loops and cul-de-sacs; blocks 150-400',
    streetsM: 'Local 15 (50 ft) right of way, 8-11 paved; collectors 18-24; arterials 30-37',
    plotM: 'Median new lot 780 m2 (8,400 sq ft, 2023); R-1 at least 560 m2, 18 wide',
    setbackM: 'Front 6-7.5, side 1.5-2, rear 6-7.5',
    coverage: '20-35 %; FAR 0.2-0.5',
    storeys: '1-2',
    roofs: 'Gable or hip, grey or brown asphalt shingle; vinyl siding, brick veneer',
    parking:
      'Driveway and a two-car garage; strip malls 4-5 spaces per 1,000 sq ft in surface lots',
    greenery: 'Lawns; 60-75 % of the ground pervious',
  },
  params: [
    { key: 'curvature', label: 'Collector curvature', min: 0, max: 1, step: 0.05 },
    { key: 'maxStreet', label: 'Street length up to', min: 80, max: 400, step: 10, unit: ' m' },
    { key: 'loopShare', label: 'Loops', min: 0, max: 1, step: 0.05 },
    { key: 'mall', label: 'Strip mall', min: 0, max: 1, step: 1, toggle: true },
    { key: 'frontageMin', label: 'Lot frontage from', min: 8, max: 40, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Lot frontage to', min: 8, max: 60, step: 0.5, unit: ' m' },
    { key: 'plotDepth', label: 'Lot depth', min: 20, max: 60, step: 1, unit: ' m' },
    { key: 'setback', label: 'Front setback', min: 3, max: 15, step: 0.5, unit: ' m' },
    { key: 'sideSetback', label: 'Side setback', min: 0.5, max: 5, step: 0.1, unit: ' m' },
    { key: 'coverage', label: 'Coverage', min: 0.1, max: 0.6, step: 0.05 },
    { key: 'garageShare', label: 'Garages', min: 0, max: 1, step: 0.05 },
    { key: 'minLevels', label: 'Storeys from', min: 1, max: 3, step: 1 },
    { key: 'maxLevels', label: 'Storeys to', min: 1, max: 3, step: 1 },
    { key: 'parkShare', label: 'Park share', min: 0, max: 0.3, step: 0.01 },
    { key: 'treeSpacing', label: 'Street tree spacing', min: 6, max: 40, step: 1, unit: ' m' },
  ],
  defaults: {
    curvature: 0.6,
    maxStreet: 260,
    loopShare: 0.35,
    mall: 1,
    frontageMin: 17,
    frontageMax: 24,
    plotDepth: 34,
    setback: 7.5,
    sideSetback: 1.8,
    coverage: 0.35,
    garageShare: 0.8,
    minLevels: 1,
    maxLevels: 2,
    parkShare: 0.05,
    treeSpacing: 14,
  },
  styles: {
    house: {
      tags: {
        building: { house: 8, detached: 2 },
        'roof:shape': { gabled: 5, hipped: 4, '-': 1 },
        'roof:material': { asphalt: 6, '-': 3, roof_tiles: 1 },
        'roof:colour': { '#4a4a4a': 3, '#6b5a4a': 2, '#3d4a52': 1, '#7a7a72': 2 },
        'building:material': { wood: 4, brick: 2, plaster: 2 },
        'building:colour': {
          '#ece6d6': 3,
          '#c8b89a': 2,
          '#9fb2bf': 2,
          '#b5583f': 1,
          '#e2d4b0': 2,
        },
      },
      levels: [1, 2],
      built: [1965, 2015],
    },
    garage: {
      tags: {
        building: { garage: 1 },
        'roof:shape': { gabled: 3, hipped: 2, flat: 1 },
        'roof:material': { asphalt: 3, '-': 1 },
        'roof:colour': { '#4a4a4a': 2, '#6b5a4a': 1 },
        'building:material': { wood: 2, brick: 1 },
        'building:colour': { '#ece6d6': 2, '#c8b89a': 1 },
      },
      levels: [1, 1],
      built: [1965, 2015],
    },
    mall: {
      tags: {
        building: { retail: 6, commercial: 2 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 2, gravel: 1 },
        'roof:colour': { '-': 1 },
        'building:material': { concrete: 3, brick: 2 },
        'building:colour': { '#d8cbb0': 3, '#c4b49a': 2, '#e8e0d0': 1 },
      },
      levels: [1, 1],
      built: [1975, 2010],
    },
  },
  build: {
    streets(ctx) {
      const p = ctx.params;
      const random = ctx.random('streets');
      const name = namer(ctx.random('names'));
      const h = ctx.sizeM / 2;
      const D = p.plotDepth!;
      const local = ROLES.local.clearance;
      /** Two lots back to back between two streets' lot lines. */
      const gap = 2 * D + 2 * local;
      const curve = p.curvature!;

      // Streets as point lists while they are drawn; indices are given at the end.
      interface Draft {
        role: StreetRole;
        line: Point[];
        name: string;
        /** Junctions of other streets on it: inserted by arc length at the end. */
        joins: { seg: number; p: Point }[];
      }
      const drafts: Draft[] = [];
      const street = (role: StreetRole, line: Point[], suffix: string): Draft => {
        const d = { role, line, name: name(suffix), joins: [] };
        drafts.push(d);
        return d;
      };
      const join = (d: Draft, q: Point) => {
        let best = 0,
          bestD = Infinity;
        for (let k = 1; k < d.line.length; k++) {
          const e = pointPolyline(q, [d.line[k - 1]!, d.line[k]!]);
          if (e < bestD) [bestD, best] = [e, k - 1];
        }
        d.joins.push({ seg: best, p: q });
      };
      const south = street(
        'arterial',
        [
          { x: -h, y: -h },
          { x: h, y: -h },
        ],
        ' Road',
      );
      const west = street(
        'arterial',
        [
          { x: -h, y: h },
          { x: -h, y: -h },
        ],
        ' Highway',
      );
      const north = street(
        'collector',
        [
          { x: h, y: h },
          { x: -h, y: h },
        ],
        ' Avenue',
      );
      street(
        'collector',
        [
          { x: h, y: -h },
          { x: h, y: h },
        ],
        ' Avenue',
      );

      // The curving collector: 160 m straight north from the arterial (the mall's side), a
      // Bézier, and 60 m straight into the north collector.
      const xa = random.uniform(-0.15, 0.2) * h,
        xb = random.uniform(-0.2, 0.2) * h;
      const y0 = -h + 160,
        y1 = h - 60;
      const third = (y1 - y0) / 3;
      const bend = () => random.uniform(-1, 1) * 0.45 * h * curve;
      const body = bezier(
        { x: xa, y: y0 },
        { x: xa, y: y0 + third },
        { x: xb + bend(), y: y1 - third },
        { x: xb, y: y1 },
        25,
      );
      const main = street(
        'collector',
        [{ x: xa, y: -h }, { x: xa, y: -h + 80 }, ...body, { x: xb, y: h }],
        ' Parkway',
      );
      join(south, main.line[0]!);
      join(north, main.line.at(-1)!);
      // The second collector, from the west arterial to the curving one, where it is well north
      // of the mall.
      if (ctx.sizeM >= 600) {
        const yw = random.uniform(-0.1, 0.35) * h;
        let target = main.line[2]!;
        for (const q of main.line.slice(2, -2))
          if (Math.abs(q.y - yw) < Math.abs(target.y - yw)) target = q;
        const from = { x: -h, y: yw };
        const run = target.x - from.x;
        if (run > 2 * gap) {
          const line = bezier(
            from,
            { x: from.x + run / 3, y: yw },
            { x: target.x - run / 3, y: target.y + random.uniform(-0.5, 0.5) * run * 0.3 * curve },
            target,
            25,
          );
          // It ends on one of the curving collector's own points: no join needed there.
          street('collector', line, ' Boulevard');
          join(west, from);
        }
      }
      // The strip mall's frontage road: west from the curving collector, then south to the
      // arterial.
      const mallDepth = 100,
        mallLength = 130;
      if (p.mall === 1) {
        const a = { x: xa, y: -h + mallDepth },
          b = { x: xa - mallLength, y: -h + mallDepth },
          c = { x: xa - mallLength, y: -h };
        street('local', [a, lerp(a, b, 0.5), b, lerp(b, c, 0.5), c], MALL_ROAD);
        join(main, a);
        join(south, c);
      }

      // Local streets: branches square to a parent, then bending, as long as they keep `gap`
      // from every street; a cul-de-sac at the end.
      const lines = () => drafts.map((d) => d.line);
      const branches: { draft: Draft; parent: Draft; side: number; s: number }[] = [];
      const parents = drafts.filter((d) => d.role === 'collector');
      const maxLength = p.maxStreet!;
      for (const parent of parents) {
        const total = polylineLength(parent.line);
        for (const side of [1, -1]) {
          for (let s = 50; s < total - 50;) {
            const { p: start, u } = along(parent.line, s);
            const n = left(u);
            const out = { x: n.x * side, y: n.y * side };
            let accepted: Point[] | null = null;
            for (let length = maxLength; length >= 70 && !accepted; length -= 20) {
              const sway = random.uniform(-0.35, 0.35) * length;
              const q0 = add(start, out, 25);
              const q2 = add(add(start, out, length), u, sway);
              const q1 = add(start, out, length * 0.6);
              const curveLine = bezier(q0, q1, q1, q2, 20);
              const line = [start, ...curveLine];
              let ok = true;
              let travelled = 0;
              for (let k = 1; k < line.length && ok; k++) {
                travelled += dist(line[k - 1]!, line[k]!);
                const q = line[k]!;
                if (Math.abs(q.x) >= h || Math.abs(q.y) >= h) ok = false;
                for (const other of lines()) {
                  const d = pointPolyline(q, other);
                  const need = other === parent.line ? Math.min(gap, travelled) * 0.9 : gap;
                  if (d < need) ok = false;
                }
              }
              if (ok) accepted = line;
            }
            if (!accepted) {
              s += 20;
              continue;
            }
            const draft = street('cul-de-sac', accepted, ' Court');
            join(parent, accepted[0]!);
            branches.push({ draft, parent, side, s });
            s += gap;
          }
        }
      }
      // Loops: neighbouring branches on one side of a parent joined at their ends.
      for (let k = 0; k + 1 < branches.length; k++) {
        const a = branches[k]!,
          b = branches[k + 1]!;
        if (a.parent !== b.parent || a.side !== b.side) continue;
        if (a.draft.role !== 'cul-de-sac' || b.draft.role !== 'cul-de-sac') continue;
        if (random.next() >= p.loopShare!) continue;
        const ea = a.draft.line.at(-1)!,
          eb = b.draft.line.at(-1)!;
        const l = dist(ea, eb);
        if (l > 1.8 * gap || l < 0.6 * gap) continue;
        const link = [ea, lerp(ea, eb, 0.5), eb];
        const clear = lines().every(
          (other) =>
            other === a.draft.line ||
            other === b.draft.line ||
            link.every((q) => pointPolyline(q, other) >= gap * 0.9),
        );
        if (!clear) continue;
        a.draft.role = 'local';
        b.draft.role = 'local';
        street('local', link, ' Circle');
        k++;
      }
      for (const d of drafts)
        if (d.role === 'local' && d.name.endsWith(' Court'))
          d.name = d.name.replace(' Court', ' Drive');

      // Points: shared where streets meet (exact same coordinates), joins inserted in order.
      const points: Point[] = [];
      const index = new Map<string, number>();
      const at = (q: Point) => {
        const key = `${Math.round(q.x * 1000)},${Math.round(q.y * 1000)}`;
        let i = index.get(key);
        if (i === undefined) {
          i = points.push(q) - 1;
          index.set(key, i);
        }
        return i;
      };
      const streets: NetworkStreet[] = drafts.map((d) => {
        const nodes: Point[] = [];
        for (let k = 0; k < d.line.length; k++) {
          nodes.push(d.line[k]!);
          const here = d.joins
            .filter((j) => j.seg === k && k + 1 < d.line.length)
            .sort((x, y) => dist(x.p, d.line[k]!) - dist(y.p, d.line[k]!));
          for (const j of here)
            if (dist(j.p, d.line[k]!) > 0.01 && dist(j.p, d.line[k + 1]!) > 0.01) nodes.push(j.p);
        }
        return { role: d.role, nodes: nodes.map(at), name: d.name };
      });
      return { points, streets };
    },
    zone(ctx, blocks, network) {
      const p = ctx.params;
      const random = ctx.random('zone');
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      // The mall's block: the small one between the frontage road, the arterial and the
      // collector.
      const isMall = (b: (typeof blocks)[number]) =>
        b.area < 2 * MALL_AREA_M2 &&
        b.edgeRoles.includes('arterial') &&
        b.edgeStreets.some((i) => network.streets[i]!.name.endsWith(MALL_ROAD));
      const homes = blocks.filter((b) => b.lot && !isMall(b)).map((b) => b.id);
      const parks = new Set<number>();
      for (let k = Math.round(p.parkShare! * homes.length); k > 0 && homes.length > 1; k--)
        parks.add(homes.splice(Math.floor(random.next() * homes.length), 1)[0]!);
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (isMall(b)) return { use: 'commercial', subdivision: { kind: 'whole' } };
        if (parks.has(b.id)) return { use: 'park', subdivision: { kind: 'none' } };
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
    footprints(ctx, plot, block) {
      const p = ctx.params;
      const random = ctx.random(`footprint:${plot.id}`);
      if (plot.use === 'commercial') {
        const front = longestEdge(block, ['arterial']);
        if (!front) return [];
        const mall = alongBack(plot, sub(front.b, front.a), 20, 4, 'mall');
        if (mall) mall.rules.unshift('Strip mall: one storey behind its lot');
        return mall ? [mall] : [];
      }
      return detached(
        plot,
        {
          front: p.setback!,
          side: p.sideSetback!,
          rear: 7,
          width: [10, 16],
          depth: [9, 14],
          coverage: p.coverage!,
          garage: p.garageShare!,
        },
        random,
      );
    },
    ...PARKING_PRESETS.sprawl,
    greenery: GREEN_FORMS.sprawl,
  },
};
