import { GREEN_FORMS } from './greenery-species';
import { alongBack, detached, longestEdge } from './footprints';
import {
  add,
  dist,
  dot,
  inside,
  left,
  lerp,
  orientedBox,
  pointPolyline,
  polylineLength,
  scale,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { faces, lotLine, namer, ROLES } from './network';
import type { Morphology, Network, NetworkStreet, StreetRole, Zoning } from './types';
import { PARKING_PRESETS } from './parking-presets';
import { themed } from './style';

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
/** TASK-566: the loop's corners rounded (the references' loops curve round their corners). */
const LOOP_RADIUS_M = 45;
/** The shortest court, from the loop to its bulb. */
const COURT_MIN_M = 40;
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

interface Draft {
  role: StreetRole;
  line: Point[];
  name: string;
  /** Junctions of other streets on it: inserted by arc length at the end. */
  joins: { seg: number; p: Point }[];
}

/** Drawn streets as a network: points shared where streets meet (the same coordinates), each
 * street's junctions inserted in order along it. */
function toNetwork(drafts: Draft[]): Network {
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
}

/** Where the line through `at` along `u` crosses a ring (or, not `closed`, a polyline):
 * distances along `u`, in order. */
function crossings(ring: Point[], at: Point, u: Point, closed = true): number[] {
  const out: number[] = [];
  const n = left(u);
  for (let i = 0; i < (closed ? ring.length : ring.length - 1); i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    const sp = dot(sub(p, at), n),
      sq = dot(sub(q, at), n);
    if (sp < 0 === sq < 0) continue;
    const x = lerp(p, q, sp / (sp - sq));
    out.push(dot(sub(x, at), u));
  }
  return out.sort((a, b) => a - b);
}

/** The longest stretch of a polyline, drawn from outside a ring, inside it (null if it does
 * not cross it twice). */
function clipTo(line: Point[], ring: Point[]): Point[] | null {
  const hits: { k: number; t: number; p: Point }[] = [];
  for (let k = 0; k + 1 < line.length; k++) {
    const p = line[k]!,
      q = line[k + 1]!;
    const d = sub(q, p);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!;
      const e = sub(b, a);
      const den = d.x * e.y - d.y * e.x;
      if (Math.abs(den) < 1e-12) continue;
      const w = sub(a, p);
      const t = (w.x * e.y - w.y * e.x) / den,
        s = (w.x * d.y - w.y * d.x) / den;
      if (t >= 0 && t < 1 && s >= 0 && s < 1) hits.push({ k, t, p: add(p, d, t) });
    }
  }
  if (hits.length < 2) return null;
  hits.sort((x, y) => x.k - y.k || x.t - y.t);
  // The stretches between crossings whose middle is inside (a wave can leave the ring at a
  // rounded corner and come back): the longest of them.
  let best: Point[] | null = null;
  for (let j = 0; j + 1 < hits.length; j++) {
    const first = hits[j]!,
      last = hits[j + 1]!;
    const piece = [first.p, ...line.slice(first.k + 1, last.k + 1), last.p];
    const length = polylineLength(piece);
    if (best && length <= polylineLength(best)) continue;
    const mid = between(piece, length / 2 - 0.01, length / 2 + 0.01)[0];
    if (mid && inside(mid, ring)) best = piece;
  }
  return best;
}

/** The longest inside stretch of a line's crossings with a ring. */
function longest(cuts: number[]): [number, number] | null {
  let best: [number, number] | null = null;
  for (let j = 0; j + 1 < cuts.length; j += 2)
    if (!best || cuts[j + 1]! - cuts[j]! > best[1] - best[0]) best = [cuts[j]!, cuts[j + 1]!];
  return best;
}

/** The first face edge the ray from `from` along `u` meets, and its street. */
function firstHit(
  ring: Point[],
  edges: { street: number }[],
  from: Point,
  u: Point,
): { p: Point; street: number } | null {
  let best: { p: Point; street: number } | null = null,
    bestT = Infinity;
  const n = left(u);
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    const sp = dot(sub(p, from), n),
      sq = dot(sub(q, from), n);
    if (sp < 0 === sq < 0) continue;
    const x = lerp(p, q, sp / (sp - sq));
    const t = dot(sub(x, from), u);
    if (t > 1 && t < bestT) [best, bestT] = [{ p: x, street: edges[i]!.street }, t];
  }
  return best;
}

/** A ring with its corners rounded: each corner sharper than 20° replaced by a quadratic curve
 * from `r` before it to `r` after it (at most a third of either side). */
function rounded(ring: Point[], r: number): Point[] {
  const out: Point[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[(i + n - 1) % n]!,
      b = ring[i]!,
      c = ring[(i + 1) % n]!;
    const u = unit(sub(b, a)),
      v = unit(sub(c, b));
    if (dot(u, v) > 0.94) {
      out.push(b);
      continue;
    }
    const t = Math.min(r, dist(a, b) / 3, dist(b, c) / 3);
    const p = add(b, u, -t),
      q = add(b, v, t);
    // At least 6 chords, about 4 m each at the loop radius, so that they stay within 0.1 m of the
    // curve the importer draws.
    const steps = Math.max(6, Math.round((2 * t) / 5));
    for (let k = 0; k <= steps; k++) {
      const s = k / steps;
      out.push(add(add(scale(p, (1 - s) * (1 - s)), b, 2 * s * (1 - s)), q, s * s));
    }
  }
  return out;
}

/** How far along a polyline its point nearest `q` lies, metres. */
function along(line: Point[], q: Point): number {
  let best = 0,
    bestD = Infinity,
    at = 0;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1]!,
      b = line[k]!;
    const l = dist(a, b);
    const t = l > 0 ? Math.min(l, Math.max(0, dot(sub(q, a), sub(b, a)) / l)) : 0;
    const d = dist(q, add(a, unit(sub(b, a)), t));
    if (d < bestD) [best, bestD] = [at + t, d];
    at += l;
  }
  return best;
}

/** The stretch of a polyline from `a` to `b` metres along it. */
function between(line: Point[], a: number, b: number): Point[] {
  const out: Point[] = [];
  let at = 0;
  for (let k = 1; k < line.length; k++) {
    const p = line[k - 1]!,
      q = line[k]!;
    const l = dist(p, q);
    if (at + l >= a && at <= b) {
      if (!out.length) out.push(lerp(p, q, l > 0 ? Math.max(0, a - at) / l : 0));
      if (at + l < b) out.push(q);
      else {
        out.push(lerp(p, q, l > 0 ? (b - at) / l : 0));
        break;
      }
    }
    at += l;
  }
  return out;
}

/** A polyline less its first `m` metres. */
function trimStart(line: Point[], m: number): Point[] {
  let rest = m;
  for (let k = 1; k < line.length; k++) {
    const l = dist(line[k - 1]!, line[k]!);
    if (rest < l)
      return [add(line[k - 1]!, unit(sub(line[k]!, line[k - 1]!)), rest), ...line.slice(k)];
    rest -= l;
  }
  return line.slice(-2);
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
    { key: 'culShare', label: 'Cul-de-sacs', min: 0, max: 1, step: 0.05 },
    { key: 'courtShare', label: 'Courts', min: 0, max: 1, step: 0.05 },
    { key: 'crossEvery', label: 'Cross streets every', min: 120, max: 600, step: 10, unit: ' m' },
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
    // Waves of up to 38 m (TASK-564: orientation order 0.83-0.86 over seeds 1-4, the references
    // 0.43-0.77; at 0.6 seed 2 reached 0.87).
    curvature: 0.7,
    culShare: 0.8,
    courtShare: 0.5,
    crossEvery: 220,
    mall: 1,
    frontageMin: 21,
    frontageMax: 29,
    plotDepth: 48,
    setback: 7.5,
    sideSetback: 1.5,
    coverage: 0.4,
    garageShare: 0.9,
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
        'building:material': { wood: 4, brick: 3, plaster: 2 },
        'building:colour': {
          '#ece6d6': 3,
          '#c8b89a': 2,
          '#9fb2bf': 2,
          '#b5583f': 1,
          '#e2d4b0': 2,
          '#a9b49d': 1,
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
      // of the mall: only in a large area (a section of the references' frame is about a mile
      // across, TASK-564).
      if (ctx.sizeM >= 1200) {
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

      // TASK-564: each superblock of the frame is filled as the Plano references' subdivisions
      // are (fixtures/reference plano-*): a loop street one lot depth in from the frame (its lots
      // back onto the frame), parallel streets across it two lot depths apart along the
      // superblock's long side, curved alike, meeting the loop in T-junctions; a share of them
      // end short of it in a cul-de-sac, and one or two run on through the loop to the frame as
      // the entrances (crossings). No ground is left that no lot fronts.
      const frame = toNetwork(drafts);
      for (const face of faces(frame)) {
        const area = signedArea(face.ring);
        if (area < 2 * gap * gap) continue;
        if (
          face.edges.some((e) => drafts[e.street]!.name.endsWith(MALL_ROAD)) &&
          area < 2 * MALL_AREA_M2
        )
          continue;
        const line = lotLine(
          face.ring,
          face.edges,
          0,
          // Two rows of lots from a collector (one fronting it, one the loop), one from an
          // arterial, which no lot fronts.
          face.edges.map((e) => {
            const role = drafts[e.street]!.role;
            return ROLES[role].clearance + (role === 'arterial' ? D : 2 * D) + local;
          }),
        );
        if (!line || signedArea(line.lot) < gap * gap) continue;
        const loopRing = process.env.NOROUND ? line.lot : rounded(line.lot, LOOP_RADIUS_M);
        const loop = street('local', [...loopRing, loopRing[0]!], ' Loop');
        const box = orientedBox(line.lot);
        // The streets run along the superblock's long side, every one waving alike (so the
        // strips between them keep their depth): half-waves of about 120 m, as the
        // references' curving subdivision streets (orientation order 0.33-0.87, not a grid's 1).
        const u = box.u,
          v = box.v;
        const amp = random.uniform(0.6, 1) * (random.next() < 0.5 ? -1 : 1) * 55 * curve;
        const phase = random.uniform(0, 1);
        const us = loopRing.map((q) => dot(sub(q, box.centre), u));
        const vs = loopRing.map((q) => dot(sub(q, box.centre), v));
        const [u0, u1] = [Math.min(...us), Math.max(...us)];
        const [v0, v1] = [Math.min(...vs), Math.max(...vs)];
        const count = Math.round((v1 - v0) / gap) - 1;
        const rungs: { draft: Draft; line: Point[]; dead: 'a' | 'b' | null; court?: boolean }[] =
          [];
        const ends: Point[][] = [];
        for (let k = 0; k < count; k++) {
          const at = add(box.centre, v, (v0 + v1) / 2 + (k - (count - 1) / 2) * gap);
          const cut = longest(crossings(loopRing, at, u));
          if (!cut || cut[1] - cut[0] < 80) continue;
          // Drawn 40 m past the loop at both ends, waved, and cut back to the loop.
          const a = add(at, u, cut[0] - 40),
            b = add(at, u, cut[1] + 40);
          const lengthM = cut[1] - cut[0] + 80;
          const n = Math.max(2, Math.round(lengthM / 30));
          // The same wave on every street, by position along `u` (not along the street).
          const waves = Math.max(1, Math.round((u1 - u0) / 120));
          const pts = Array.from({ length: n + 1 }, (_, j) => {
            const q = lerp(a, b, j / n);
            const t = ((dot(sub(q, box.centre), u) - u0) / (u1 - u0)) * waves + phase;
            const f = t - Math.floor(t);
            const sign = Math.floor(t) % 2 === 0 ? 1 : -1;
            return add(q, v, amp * sign * 4 * f * (1 - f));
          });
          const inside = clipTo(pts, loopRing);
          if (inside && polylineLength(inside) >= 80) ends.push(inside);
        }
        // The entrances, on through the loop to the frame: the cross streets' ends, or, with
        // none, both ends of the middle street (the ring of lots outside the loop cut in two at
        // least, never a ring round an island).
        const crosses = Math.max(0, Math.round((u1 - u0) / p.crossEvery!) - 1);
        const enter = (from: Point, dir: Point) => {
          const hit = firstHit(face.ring, face.edges, from, dir);
          if (!hit) return;
          street('local', [from, lerp(from, hit.p, 0.5), hit.p], ' Drive');
          join(drafts[hit.street]!, hit.p);
        };
        const middle = crosses ? -1 : ends.length >> 1;
        for (const [k, pts] of ends.entries()) {
          const lengthM = polylineLength(pts);
          // TASK-566: or courts (below), the street through to the loop at both ends first.
          const court = k !== middle && random.next() < p.courtShare!;
          // A cul-de-sac: one end stops 30 m short of the loop.
          const cul =
            !court && k !== middle && random.next() < p.culShare!
              ? random.next() < 0.5
                ? 'a'
                : 'b'
              : null;
          let body = pts;
          if (cul === 'a') body = trimStart(pts, Math.min(30, lengthM * 0.25));
          if (cul === 'b')
            body = trimStart([...pts].reverse(), Math.min(30, lengthM * 0.25)).reverse();
          const draft = street(cul ? 'cul-de-sac' : 'local', body, cul ? ' Court' : ' Drive');
          rungs.push({ draft, line: body, dead: cul, court });
          if (cul !== 'a') join(loop, pts[0]!);
          if (cul !== 'b') join(loop, pts.at(-1)!);
          if (k === middle) {
            enter(pts[0]!, unit(sub(pts[0]!, pts[1]!)));
            enter(pts.at(-1)!, unit(sub(pts.at(-1)!, pts.at(-2)!)));
          }
        }
        // Cross streets square to them, about `crossEvery` apart: blocks of 9,000-22,000 m² as
        // the references', four-way where they cross.
        for (let j = 0; j < crosses && rungs.length; j++) {
          const at = add(
            box.centre,
            u,
            u0 + ((u1 - u0) * (j + 1 + random.uniform(-0.15, 0.15))) / (crosses + 1),
          );
          const cut = longest(crossings(loopRing, at, v));
          if (!cut) continue;
          const a = add(at, v, cut[0]),
            b = add(at, v, cut[1]);
          const hits: { t: number; p: Point; draft: Draft }[] = [];
          for (const rung of rungs)
            for (const t of crossings(rung.line, at, v, false))
              hits.push({ t, p: add(at, v, t), draft: rung.draft });
          hits.sort((x, y) => x.t - y.t);
          if (hits.some((h, i) => i > 0 && h.t - hits[i - 1]!.t < 40)) continue;
          for (const h of hits) join(h.draft, h.p);
          street('local', [a, ...hits.map((h) => h.p), b], ' Lane');
          join(loop, a);
          join(loop, b);
          // One end on to the frame, alternately (both where there is one cross street).
          if (crosses === 1 || j % 2 === 0) enter(a, scale(v, -1));
          if (crosses === 1 || j % 2 === 1) enter(b, v);
        }
        // A cul-de-sac's dead end less than a block deep past its last junction (a cross street
        // met near its end) is cut back to that junction: no stub without lots of its own.
        for (const { draft, dead } of rungs) {
          if (!dead || !draft.joins.length) continue;
          const line = dead === 'a' ? draft.line : [...draft.line].reverse();
          const at = (j: { seg: number; p: Point }) => {
            const seg = dead === 'a' ? j.seg : line.length - 2 - j.seg;
            return polylineLength(line.slice(0, seg + 1)) + dist(line[seg]!, j.p);
          };
          const nearest = draft.joins.reduce((m, j) => (at(j) < at(m) ? j : m));
          const m = at(nearest);
          if (m >= gap || m < 1) continue;
          const kept = [
            nearest.p,
            ...line.filter((_q, i) => i > 0 && polylineLength(line.slice(0, i + 1)) > m),
          ];
          draft.line = dead === 'a' ? kept : kept.reverse();
          draft.joins = draft.joins
            .filter((j) => j !== nearest)
            .map((j) => {
              const d = draft.line;
              let best = 0,
                bestD = Infinity;
              for (let k = 1; k < d.length; k++) {
                const e = pointPolyline(j.p, [d[k - 1]!, d[k]!]);
                if (e < bestD) [bestD, best] = [e, k - 1];
              }
              return { seg: best, p: j.p };
            });
        }
        // TASK-566: courts. Each stretch of a court street between two junctions (the loop, a
        // cross street) long enough is taken away in its middle for two lot depths: its ends are
        // two cul-de-sacs whose bulbs' lots meet back to back, as the references' courts of 6 to
        // 12 houses off the loop (Plano: 60-150 m courts of 6-12 lots).
        for (const { draft, court } of rungs) {
          if (!court) continue;
          const total = polylineLength(draft.line);
          const stops = [0, ...draft.joins.map((j) => along(draft.line, j.p)), total].sort(
            (a, b) => a - b,
          );
          const cuts: number[] = [0];
          for (let k = 0; k + 1 < stops.length; k++)
            if (stops[k + 1]! - stops[k]! >= gap + 2 * COURT_MIN_M) {
              const m = (stops[k]! + stops[k + 1]!) / 2;
              // Not where a bulb would come nearer the loop than a lot depth (a waved street
              // beside a curving loop): its lots would not fit.
              const ends = [m - gap / 2, m + gap / 2].map(
                (c) => between(draft.line, c, c + 0.01)[0]!,
              );
              if (ends.some((q) => pointPolyline(q, [...loopRing, loopRing[0]!]) < D)) continue;
              cuts.push(m - gap / 2, m + gap / 2);
            }
          if (cuts.length === 1) continue;
          cuts.push(total);
          const joins = draft.joins.map((j) => j.p);
          const whole = draft.line;
          for (let k = 0; k + 1 < cuts.length; k += 2) {
            const line = between(whole, cuts[k]!, cuts[k + 1]!);
            const piece = k === 0 ? draft : street('cul-de-sac', line, ' Court');
            if (k === 0) draft.role = 'cul-de-sac';
            piece.line = line;
            piece.joins = [];
            for (const q of joins) if (pointPolyline(q, line) < 0.01) join(piece, q);
          }
        }
      }

      return toNetwork(drafts);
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
            // Corners on curving streets, whose pieces are shorter than a lot is deep, get a
            // corner lot all the same.
            capCorners: true,
            // A few plots dropped where the ring of lots steps from two rows to one, rather
            // than every plot of the block made shallow.
            fullest: true,
            // TASK-566: a lot a house and its yards do not fit (7.5 m in front, 12 deep, 3 behind)
            // goes to the lot it meets, as a yard.
            minDepth: 24,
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
          width: [18, 24],
          depth: [16, 22],
          coverage: p.coverage!,
          garage: p.garageShare!,
          joinGarage: true,
          longestFront: true,
          slide: true,
        },
        random,
      );
    },
    ...PARKING_PRESETS.sprawl,
    greenery: GREEN_FORMS.sprawl,
  },
};

// TASK-574: the subdivision's houses are `sprawl`; its garages and retail boxes keep the Model
// city's look.
themed(sprawl.styles, (role) => (role === 'house' ? 'sprawl' : undefined));
