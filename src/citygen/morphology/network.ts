import { NAME_WORDS } from '../names';
import { pseudoAngle, type Tags } from '../streets';
import type { Random } from '../../geo/random';
import type { OriginCountry } from '../xml';
import {
  add,
  boxOf,
  cleanRing,
  cross,
  dist,
  dot,
  isSimple,
  left,
  len,
  meet,
  pointSegment,
  segmentDistance,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import type { Block, Network, NetworkStreet, StreetRole } from './types';

/**
 * TASK-556: the street graph's roles, its blocks and their lot lines.
 *
 * A role's clearance is the distance from a street's centreline to the lot line, as `CLEARANCE_M`
 * in `buildings.ts` measures it (half the carriageway, the kerb's parking bay, the sidewalk and a
 * margin): the same 12, 10.5 and 8 m for the arterial, collector and local street; 6.5 m for a
 * medieval main street (two 3 m lanes, 2.5 m sidewalks, no parking); 4 m for a lane, a living
 * street without sidewalks; 3.5 m for a service alley; 1.5 m for a footway (TASK-565: a 2 m path,
 * the Manual for Streets' least footway, and a 0.5 m margin).
 */
export const ROLES: Record<
  StreetRole,
  { clearance: number; highway: string; lanes: number; sidewalk: boolean; speed: number }
> = {
  arterial: { clearance: 12, highway: 'secondary', lanes: 4, sidewalk: true, speed: 50 },
  collector: { clearance: 10.5, highway: 'tertiary', lanes: 2, sidewalk: true, speed: 50 },
  local: { clearance: 8, highway: 'residential', lanes: 2, sidewalk: true, speed: 30 },
  'cul-de-sac': { clearance: 8, highway: 'residential', lanes: 2, sidewalk: true, speed: 30 },
  street: { clearance: 6.5, highway: 'residential', lanes: 2, sidewalk: true, speed: 30 },
  lane: { clearance: 4, highway: 'living_street', lanes: 1, sidewalk: false, speed: 10 },
  alley: { clearance: 3.5, highway: 'service', lanes: 1, sidewalk: false, speed: 10 },
  footway: { clearance: 1.5, highway: 'footway', lanes: 0, sidewalk: false, speed: 0 },
};

/**
 * Whether a street bounds blocks. A footway does not (TASK-565): it runs through a block's ground,
 * as the references' do (Thamesmead's and Aylesbury's 13-16 km of paths a km², Punggol's and
 * Sengkang's 15-16 km, cross estate grounds), and the fingerprint's blocks are the faces of the
 * public streets alone (`BLOCK_STREETS`, no paths), so a generated block measures as a reference's
 * does. Its morphology keeps buildings off it (its clearance).
 */
export const splitsBlocks = (role: StreetRole) => role !== 'footway';

/** The distance a street's buildings keep from its centreline: its own, else its role's. */
export const clearanceOf = (s: NetworkStreet) => s.clearance ?? ROLES[s.role].clearance;

/** Speed limits in miles an hour: the United Kingdom and the United States. */
export const mph = (country: OriginCountry) => country === 'gb' || country === 'us';
/** Miles an hour where the plan lies in the United Kingdom or the United States. */
const MPH: Record<StreetRole, number> = {
  arterial: 40,
  collector: 30,
  local: 25,
  'cul-de-sac': 25,
  street: 20,
  lane: 10,
  alley: 10,
  footway: 0,
};

export function streetTags(role: StreetRole, name: string, country: OriginCountry): Tags {
  const r = ROLES[role];
  const tags: Tags = [['highway', r.highway]];
  if (role === 'alley') tags.push(['service', 'alley']);
  if (name) tags.push(['name', name]);
  if (role === 'footway') return tags;
  if (r.lanes === 1) tags.push(['lanes', '1'], ['oneway', 'no']);
  else
    tags.push(
      ['lanes', String(r.lanes)],
      ['lanes:forward', String(r.lanes / 2)],
      ['lanes:backward', String(r.lanes / 2)],
      ['oneway', 'no'],
    );
  tags.push(['maxspeed', mph(country) ? `${MPH[role]} mph` : String(r.speed)]);
  tags.push(['sidewalk', r.sidewalk ? 'both' : 'no']);
  return tags;
}

/** Street names: one invented word each (`names.ts`), shuffled by the seed, and a suffix. */
export function namer(random: Random): (suffix: string) => string {
  const words = [...NAME_WORDS];
  for (let k = words.length - 1; k > 0; k--) {
    const r = Math.floor(random.next() * (k + 1));
    [words[k], words[r]] = [words[r]!, words[k]!];
  }
  let next = 0;
  return (suffix) => {
    const word = words[next++ % words.length]!;
    const cap = word[0]!.toUpperCase() + word.slice(1);
    return cap + suffix;
  };
}

/** A turn sharper than about 37 degrees is a corner. */
export const CORNER_COS = 0.8;
/** Steps in a quarter turn of a cap round a dead end or a sharp outward bend. */
const ARC_STEPS = 4;

interface FaceEdge {
  street: number;
  role: StreetRole;
}

/** The bounded faces of the street graph: each a ring of centreline points, with the street of
 * each edge. A dead end inside a face runs in and back out of it. Footways are left out. */
export function faces(
  network: Network,
  splits: (role: StreetRole) => boolean = splitsBlocks,
): { ring: Point[]; edges: FaceEdge[] }[] {
  const { points, streets } = network;
  const halves: { from: number; to: number; street: number }[] = [];
  const out = new Map<number, number[]>();
  for (const [s, street] of streets.entries()) {
    if (!splits(street.role)) continue;
    for (let k = 1; k < street.nodes.length; k++)
      for (const [from, to] of [
        [street.nodes[k - 1]!, street.nodes[k]!],
        [street.nodes[k]!, street.nodes[k - 1]!],
      ] as const) {
        out.set(from, [...(out.get(from) ?? []), halves.length]);
        halves.push({ from, to, street: s });
      }
  }
  const direction = (h: number) => sub(points[halves[h]!.to]!, points[halves[h]!.from]!);
  for (const list of out.values())
    list.sort((p, q) => pseudoAngle(direction(p)) - pseudoAngle(direction(q)));
  const seen = new Uint8Array(halves.length);
  const result: { ring: Point[]; edges: FaceEdge[] }[] = [];
  for (let start = 0; start < halves.length; start++) {
    if (seen[start]) continue;
    const loop: number[] = [];
    let current = start;
    do {
      seen[current] = 1;
      loop.push(current);
      const list = out.get(halves[current]!.to)!;
      // The face lies on the left: the next half-edge is the one just clockwise of the way back.
      const back = list.indexOf(current ^ 1);
      current = list[(back + list.length - 1) % list.length]!;
    } while (current !== start);
    const ring = loop.map((h) => points[halves[h]!.from]!);
    if (signedArea(ring) <= 0) continue;
    result.push({
      ring,
      edges: loop.map((h) => ({
        street: halves[h]!.street,
        role: streets[halves[h]!.street]!.role,
      })),
    });
  }
  return result;
}

/** Unit directions from `a` to `b` in `steps` blends (no angle: normalised sums). */
function arc(a: Point, b: Point, steps: number): Point[] {
  const out: Point[] = [];
  for (let k = 1; k < steps; k++) {
    const t = k / steps;
    out.push(unit({ x: a.x * (1 - t) + b.x * t, y: a.y * (1 - t) + b.y * t }));
  }
  return out;
}

/**
 * The lot line of a face: each street side moved in by its role's clearance. A dead end gets a
 * round cap at its clearance; a sharp outward bend a round corner. `chamferM` cuts each convex
 * corner between two streets by that much along both sides (Barcelona's xamfrans). Null where no
 * simple ring is left, or (`check`) where it comes nearer a street of the face than its clearance.
 */
export function lotLine(
  ring: Point[],
  edges: FaceEdge[],
  chamferM = 0,
  clearances?: number[],
  check = true,
): { lot: Point[]; roles: StreetRole[]; streets: number[]; chamfer: boolean[] } | null {
  const n = ring.length;
  const clear = (k: number) =>
    clearances?.[(k + n) % n] ?? ROLES[edges[(k + n) % n]!.role].clearance;
  /** Each point starts an edge: along the offset line of face edge `edge`, or (line null) a
   * piece of a cap, a round corner or a step. */
  interface Pt {
    p: Point;
    edge: number;
    line: { at: Point; u: Point } | null;
    chamfer?: boolean;
  }
  const pts: Pt[] = [];
  const offsetLine = (k: number) => {
    const a = ring[(k + n) % n]!,
      b = ring[(k + 1 + n) % n]!;
    const u = unit(sub(b, a));
    return { at: add(a, left(u), clear(k)), u };
  };
  for (let k = 0; k < n; k++) {
    const p = ring[k]!;
    const a = ring[(k + n - 1) % n]!,
      b = ring[(k + 1) % n]!;
    const u0 = unit(sub(p, a)),
      u1 = unit(sub(b, p));
    const n0 = left(u0),
      n1 = left(u1);
    const c0 = clear(k - 1),
      c1 = clear(k);
    const turn = cross(u0, u1),
      along = dot(u0, u1);
    const radius = Math.max(c0, c1);
    const own = offsetLine(k);
    if (along < -0.98) {
      // A dead end: a cap from the left of the way in, round its end, to the left of the way out.
      pts.push({ p: add(p, n0, c0), edge: k - 1, line: null });
      for (const d of arc(n0, u0, ARC_STEPS))
        pts.push({ p: add(p, d, radius), edge: k - 1, line: null });
      pts.push({ p: add(p, u0, radius), edge: k - 1, line: null });
      for (const d of arc(u0, n1, ARC_STEPS))
        pts.push({ p: add(p, d, radius), edge: k - 1, line: null });
      pts.push({ p: add(p, n1, c1), edge: k, line: own });
      continue;
    }
    if (turn < 0 && along < 0) {
      // A sharp outward bend: a round corner instead of a long mitre.
      const mid = unit(add(n0, n1));
      pts.push({ p: add(p, n0, c0), edge: k - 1, line: null });
      for (const d of arc(n0, mid, ARC_STEPS))
        pts.push({ p: add(p, d, radius), edge: k - 1, line: null });
      pts.push({ p: add(p, mid, radius), edge: k - 1, line: null });
      for (const d of arc(mid, n1, ARC_STEPS))
        pts.push({ p: add(p, d, radius), edge: k - 1, line: null });
      pts.push({ p: add(p, n1, c1), edge: k, line: own });
      continue;
    }
    const corner = meet(add(p, n0, c0), u0, add(p, n1, c1), u1);
    if (!corner || Math.abs(turn) < 1e-4) {
      if (Math.abs(c0 - c1) < 1e-9) continue;
      pts.push(
        { p: add(p, n0, c0), edge: k - 1, line: null },
        { p: add(p, n1, c1), edge: k, line: own },
      );
      continue;
    }
    const lengths = Math.min(dist(a, p), dist(p, b));
    if (
      chamferM > 0 &&
      turn > 0 &&
      along < CORNER_COS &&
      edges[(k + n - 1) % n]!.role !== 'alley' &&
      edges[k]!.role !== 'alley' &&
      lengths > 4 * chamferM
    ) {
      pts.push({ p: add(corner, u0, -chamferM), edge: k, line: null, chamfer: true });
      pts.push({ p: add(corner, u1, chamferM), edge: k, line: own });
      continue;
    }
    pts.push({ p: corner, edge: k, line: own });
  }
  // An offset edge shorter than its mitres turns over (the inside of a bend, a short segment at a
  // junction): it is dropped, its neighbours' lines meeting instead.
  for (let changed = true, guard = 0; changed && guard < 4 * pts.length; guard++) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length > 3; i++) {
      const here = pts[i]!,
        next = pts[(i + 1) % pts.length]!;
      if (!here.line || dot(sub(next.p, here.p), here.line.u) >= 0) continue;
      const prev = pts[(i + pts.length - 1) % pts.length]!;
      if (!prev.line || !next.line) continue;
      const x = meet(prev.line.at, prev.line.u, next.line.at, next.line.u);
      if (!x) continue;
      pts[i] = { p: x, edge: next.edge, line: next.line };
      pts.splice((i + 1) % pts.length, 1);
      changed = true;
      break;
    }
  }
  // A ring vertex the face passes straight through leaves no point: edges keep their street.
  const deduped: typeof pts = [];
  for (const q of pts) if (!deduped.length || dist(deduped.at(-1)!.p, q.p) > 1e-3) deduped.push(q);
  while (deduped.length > 1 && dist(deduped[0]!.p, deduped.at(-1)!.p) <= 1e-3) deduped.pop();
  const kept = untwist(deduped);
  if (!kept) return null;
  const lot = kept.map((q) => q.p);
  if (lot.length < 3 || signedArea(lot) <= 0 || !isSimple(lot)) return null;
  if (cleanRing(lot).length < 3) return null;
  // Every edge of the lot line at least its street's clearance (less half a metre) from every
  // street of the face.
  for (let i = 0; check && i < lot.length; i++) {
    const p = lot[i]!,
      q = lot[(i + 1) % lot.length]!;
    for (let k = 0; k < n; k++)
      if (segmentDistance(p, q, ring[k]!, ring[(k + 1) % n]!) < clear(k) - 0.5) return null;
  }
  const edgeOf = (q: (typeof kept)[number]) => edges[(q.edge + n) % n]!;
  return {
    lot,
    roles: kept.map((q) => edgeOf(q).role),
    streets: kept.map((q) => edgeOf(q).street),
    chamfer: kept.map((q) => q.chamfer === true),
  };
}

/**
 * A lot line that crosses itself, cut at its crossings into loops; the largest counter-clockwise
 * one, or null (TASK-565). A dead end's round cap that reaches past another street's lot line (a
 * 4 m lane ending a few metres short of an alley, a stub near the face's far side) crosses that
 * line, and the cap's tip beyond it turns clockwise: cut off, it leaves the lot short of both
 * streets instead of no lot at all. A crossing point starts an edge along the edge it cuts.
 */
function untwist<T extends { p: Point }>(ring: T[]): T[] | null {
  const loops = [ring];
  let best: T[] | null = null,
    bestArea = 0;
  for (let guard = 0; loops.length && guard < 4 * ring.length; guard++) {
    const r = loops.pop()!;
    const x = firstCrossing(r.map((q) => q.p));
    if (!x) {
      const area = signedArea(r.map((q) => q.p));
      if (area > bestArea) [best, bestArea] = [r, area];
      continue;
    }
    const { i, j, at } = x;
    loops.push(
      [{ ...r[i]!, p: at }, ...r.slice(i + 1, j + 1)],
      [{ ...r[j]!, p: at }, ...r.slice(j + 1), ...r.slice(0, i + 1)],
    );
  }
  return loops.length ? null : best;
}

/** The first proper crossing of two edges of a ring that are not neighbours: edge i (from
 * ring[i]) and edge j > i, and where they cross. */
function firstCrossing(ring: Point[]): { i: number; j: number; at: Point } | null {
  const n = ring.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const a = ring[i]!,
        b = ring[i + 1]!,
        c = ring[j]!,
        d = ring[(j + 1) % n]!;
      const u = sub(b, a),
        v = sub(d, c),
        w = sub(c, a);
      const den = cross(u, v);
      if (Math.abs(den) < 1e-12) continue;
      const t = cross(w, v) / den,
        s = cross(w, u) / den;
      if (t > 1e-9 && t < 1 - 1e-9 && s > 1e-9 && s < 1 - 1e-9) return { i, j, at: add(a, u, t) };
    }
  return null;
}

/**
 * A face's lot line clear of every street, not only the face's own: a wider street leaving a
 * junction of the face at a narrow angle (a medieval fork, a lane off a main street) raises the
 * clearance of the two face edges at that junction to its own. Null where that leaves no lot, or
 * where a street not meeting the face comes nearer than its clearance.
 *
 * The face's own streets are held to the same rule (TASK-565): a face that passes a junction
 * twice, round a dead end or a spur inside it, has the wider street's end across the narrower
 * one from its lot (an 8 m local street ending at a 6.5 m street, a 4 m lane at a 3.5 m alley);
 * that raises the narrower street's run at the junction, on each pass, instead of leaving the
 * whole block without a lot.
 */
function clearLot(network: Network, ring: Point[], edges: FaceEdge[], chamferM: number) {
  const n = ring.length;
  const clearances = edges.map((e) => clearanceOf(network.streets[e.street]!));
  const segments = network.streets.flatMap((s) =>
    (splitsBlocks(s.role) ? s.nodes.slice(1) : []).map((b, k) => ({
      a: network.points[s.nodes[k]!]!,
      b: network.points[b]!,
      clearance: clearanceOf(s),
      nodes: s.nodes,
    })),
  );
  for (let round = 0; round < 4; round++) {
    const line = lotLine(ring, edges, chamferM, clearances, false);
    if (!line) return null;
    const box = boxOf(line.lot);
    let raised = false,
      violated = false;
    for (const g of segments) {
      if (
        Math.max(g.a.x, g.b.x) < box.minX - g.clearance ||
        Math.min(g.a.x, g.b.x) > box.maxX + g.clearance ||
        Math.max(g.a.y, g.b.y) < box.minY - g.clearance ||
        Math.min(g.a.y, g.b.y) > box.maxY + g.clearance
      )
        continue;
      let near = Infinity,
        nearest = 0;
      for (let i = 0; i < line.lot.length; i++) {
        const d = segmentDistance(g.a, g.b, line.lot[i]!, line.lot[(i + 1) % line.lot.length]!);
        if (d < near) [near, nearest] = [d, i];
      }
      if (near >= g.clearance - 0.5) continue;
      // The junction of the face it leaves from: its end nearer the lot, at every pass of the face
      // there, else (a street drawn in several pieces, TASK-564) the street's point on the face.
      const p = line.lot[nearest]!,
        q = line.lot[(nearest + 1) % line.lot.length]!;
      const ends = pointSegment(g.a, p, q) <= pointSegment(g.b, p, q) ? [g.a, g.b] : [g.b, g.a];
      let at: number[] = [];
      for (const end of ends)
        if (!at.length) at = ring.flatMap((v, k) => (dist(v, end) < 1e-6 ? [k] : []));
      if (!at.length) {
        const k = ring.findIndex((v) => g.nodes.some((i) => network.points[i] === v));
        if (k < 0) return null;
        at = [k];
      }
      violated = true;
      for (const e of at.flatMap((k) => [(k + n - 1) % n, k])) {
        // The face's whole run of that street: a street in pieces moved in by one step only
        // where it is one piece (no step in the middle of a street).
        const run = [e];
        for (let j = 1; j < n && edges[(e + j) % n]!.street === edges[e]!.street; j++)
          run.push((e + j) % n);
        for (let j = 1; j < n && edges[(e - j + n) % n]!.street === edges[e]!.street; j++)
          run.push((e - j + n) % n);
        for (const r of run)
          if (clearances[r]! < g.clearance) {
            clearances[r] = g.clearance;
            raised = true;
          }
      }
    }
    if (!violated) return line;
    if (!raised) return null;
  }
  return null;
}

/** The blocks of a network: faces at least `minAreaM2`, their lot lines. */
export function blocksOf(network: Network, minAreaM2: number, chamferM = 0): Block[] {
  const blocks: Block[] = [];
  for (const { ring, edges } of faces(network)) {
    const area = signedArea(ring);
    const line = area >= minAreaM2 ? clearLot(network, ring, edges, chamferM) : null;
    blocks.push({
      id: blocks.length,
      face: ring,
      lot: line?.lot ?? null,
      edgeRoles: line?.roles ?? [],
      edgeStreets: line?.streets ?? [],
      chamfer: line?.chamfer ?? [],
      area,
      use: 'none',
    });
  }
  return blocks;
}

/** Splits a street's segment at `p` (on it) with a new point; returns the point's index. */
export function insertPoint(network: Network, street: number, p: Point): number {
  const s = network.streets[street]!;
  let best = -1,
    bestD = Infinity;
  for (let k = 1; k < s.nodes.length; k++) {
    const a = network.points[s.nodes[k - 1]!]!,
      b = network.points[s.nodes[k]!]!;
    const d = sub(b, a);
    const t = Math.max(0, Math.min(1, dot(sub(p, a), d) / dot(d, d)));
    const e = dist(p, add(a, d, t));
    if (e < bestD) [bestD, best] = [e, k];
  }
  if (bestD > 0.5) throw new Error(`A point ${bestD.toFixed(2)} m off its street`);
  network.points.push(p);
  const index = network.points.length - 1;
  s.nodes.splice(best, 0, index);
  return index;
}

/** The length of a polyline of network points. */
export const streetLength = (network: Network, nodes: number[]) => {
  let total = 0;
  for (let k = 1; k < nodes.length; k++)
    total += len(sub(network.points[nodes[k]!]!, network.points[nodes[k - 1]!]!));
  return total;
};
