import type { Vec2 } from '../../../geo/vec2';
import type { TrackGrade } from '../../../network/rail';
import type { RailKind } from '../../../schema/rail';

/**
 * TASK-578 (docs/decisions/2026-12-26-trains.md): the region's rail network for the tiled view's
 * trains, joined from the units' rail (bench/a2-trains-rail.ts), and the searches the timetable's
 * trips are placed by. Node only (bench/a2-trains.ts); the page reads the files `files.ts` writes.
 */

/** One unit's rail as bench/a2-trains-rail.ts writes it: the unit's compiled tracks clipped to its
 * square, in the region's frame. */
export interface UnitRail {
  unit: string;
  square: Square;
  pieces: UnitPiece[];
  /** [node, track, track]: the legal moves at the unit's nodes inside its square. */
  moves: [string, string, string][];
  platforms: {
    id: string;
    name: string;
    ref?: string;
    mode: 'rail' | 'tram' | 'bus';
    tracks: string[];
    x: number;
    y: number;
    points: [number, number][];
  }[];
  tramStops: {
    id: string;
    name: string;
    lines: string[];
    halts: { track: string; x: number; y: number }[];
  }[];
  /** The departure boards (render/station-furniture.ts `display`) inside the square. */
  boards: { platform: string; name: string; ref?: string; x: number; y: number }[];
}
export interface Square {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface UnitPiece {
  track: string;
  kind: RailKind;
  layer: number;
  grade: TrackGrade;
  service?: string;
  /** network/trains.ts `directions`: the way trains keep to on this track. */
  dir: 'forward' | 'backward' | 'both';
  maxSpeedMps?: number;
  /** Its ends' node keys (`o<osm id>` or `p<x>,<y>`), null where the square cut it. */
  from: string | null;
  to: string | null;
  /** Its stretch along the track, and the track's length. */
  fromM: number;
  toM: number;
  lengthM: number;
  /** Points about every 5 m and at every vertex: x, y (the frame) and the rail top's height. */
  xs: number[];
  ys: number[];
  zs: number[];
}

/** A piece of the joined network: a stretch of one unit's track inside one geometry tile. */
export interface NetPiece {
  unit: number;
  track: string;
  kind: RailKind;
  grade: TrackGrade;
  service?: string;
  dir: UnitPiece['dir'];
  /** The geometry tile it lies in (`tileKeyOf`). */
  tile: string;
  xs: number[];
  ys: number[];
  zs: number[];
  /** Distance along it at each point; the last is its length. */
  cum: number[];
  lengthM: number;
}

/** The joined network. A piece's ends are `2 * piece` (its first point) and `2 * piece + 1` (its
 * last); a directed state is `2 * piece + 1` running from first to last point (forwards) and
 * `2 * piece` backwards. */
export interface Network {
  pieces: NetPiece[];
  /** By piece end: the piece ends a train leaving there may enter. */
  next: number[][];
  /** Piece ends at the network's edge: a cut with nothing beyond it (where no unit continues). */
  open: Set<number>;
}

const lengthOf = (xs: readonly number[], ys: readonly number[]) => {
  const cum = [0];
  for (let i = 1; i < xs.length; i++)
    cum.push(cum[i - 1]! + Math.hypot(xs[i]! - xs[i - 1]!, ys[i]! - ys[i - 1]!));
  return cum;
};

/** The geometry tile holding a point: its column and row on a grid of `size` from `origin`. */
export const tileKeyOf = (origin: Vec2, size: number, x: number, y: number) =>
  `${Math.floor((x - origin.x) / size)}_${Math.floor((y - origin.y) / size)}`;

/** A unit piece split where it crosses the geometry grid's lines, so each part lies in one tile. */
function splitAtGrid(p: UnitPiece, origin: Vec2, size: number) {
  const parts: { xs: number[]; ys: number[]; zs: number[]; tile: string }[] = [];
  let xs = [p.xs[0]!],
    ys = [p.ys[0]!],
    zs = [p.zs[0]!];
  const cell = (x: number, y: number) => [
    Math.floor((x - origin.x) / size),
    Math.floor((y - origin.y) / size),
  ];
  for (let i = 1; i < p.xs.length; i++) {
    const ax = p.xs[i - 1]!,
      ay = p.ys[i - 1]!,
      az = p.zs[i - 1]!,
      bx = p.xs[i]!,
      by = p.ys[i]!,
      bz = p.zs[i]!;
    // The grid lines between a and b, in order along the segment.
    const ts: number[] = [];
    const [ca, ra] = cell(ax, ay),
      [cb, rb] = cell(bx, by);
    for (let c = Math.min(ca!, cb!) + 1; c <= Math.max(ca!, cb!); c++)
      ts.push((origin.x + c * size - ax) / (bx - ax));
    for (let r = Math.min(ra!, rb!) + 1; r <= Math.max(ra!, rb!); r++)
      ts.push((origin.y + r * size - ay) / (by - ay));
    ts.sort((u, v) => u - v);
    // A grid line through b itself: cut at b.
    const atB = ts.some((t) => t >= 1 - 1e-12) && i < p.xs.length - 1;
    for (const t of ts) {
      if (!(t > 1e-12 && t < 1 - 1e-12)) continue;
      const x = ax + (bx - ax) * t,
        y = ay + (by - ay) * t,
        z = az + (bz - az) * t;
      xs.push(x);
      ys.push(y);
      zs.push(z);
      parts.push({ xs, ys, zs, tile: '' });
      xs = [x];
      ys = [y];
      zs = [z];
    }
    xs.push(bx);
    ys.push(by);
    zs.push(bz);
    if (atB) {
      parts.push({ xs, ys, zs, tile: '' });
      xs = [bx];
      ys = [by];
      zs = [bz];
    }
  }
  parts.push({ xs, ys, zs, tile: '' });
  const kept = parts.filter((q) => lengthOf(q.xs, q.ys).at(-1)! > 1e-3);
  for (const q of kept) {
    const m = Math.floor(q.xs.length / 2);
    const mx = q.xs.length === 2 ? (q.xs[0]! + q.xs[1]!) / 2 : q.xs[m]!,
      my = q.ys.length === 2 ? (q.ys[0]! + q.ys[1]!) / 2 : q.ys[m]!;
    q.tile = tileKeyOf(origin, size, mx, my);
  }
  return kept;
}

/**
 * The units' rail joined into one network: each unit piece cut at the geometry grid's lines
 * (`size`), the parts of one piece joined end to end, the pieces of a unit joined by its own moves
 * at its nodes, and the ends where a unit's square cut a track joined to the neighbour's end at the
 * same point (within `seamM`) of the same kind.
 */
export function joinNetwork(units: readonly UnitRail[], origin: Vec2, size: number, seamM = 0.3) {
  const pieces: NetPiece[] = [];
  const next: number[][] = [];
  const link = (a: number, b: number) => {
    (next[a] ??= []).push(b);
    (next[b] ??= []).push(a);
  };
  /** (unit, track, node) -> the piece ends there. */
  const atNode = new Map<string, number[]>();
  const cuts: { end: number; unit: number; x: number; y: number; kind: RailKind; layer: number }[] =
    [];
  units.forEach((u, unit) => {
    for (const p of u.pieces) {
      const parts = splitAtGrid(p, origin, size);
      const first = pieces.length;
      for (const q of parts) {
        const cum = lengthOf(q.xs, q.ys);
        pieces.push({
          unit,
          track: p.track,
          kind: p.kind,
          grade: p.grade,
          service: p.service,
          dir: p.dir,
          tile: q.tile,
          xs: q.xs,
          ys: q.ys,
          zs: q.zs,
          cum,
          lengthM: cum.at(-1)!,
        });
        next.push([], []);
      }
      const last = pieces.length - 1;
      for (let i = first; i < last; i++) link(2 * i + 1, 2 * (i + 1));
      const ends: [string | null, number, number, number][] = [
        [p.from, 2 * first, p.xs[0]!, p.ys[0]!],
        [p.to, 2 * last + 1, p.xs.at(-1)!, p.ys.at(-1)!],
      ];
      for (const [node, end, x, y] of ends) {
        if (node) {
          const key = `${unit}|${p.track}|${node}`;
          const list = atNode.get(key) ?? [];
          list.push(end);
          atNode.set(key, list);
        } else cuts.push({ end, unit, x, y, kind: p.kind, layer: p.layer });
      }
    }
  });
  units.forEach((u, unit) => {
    for (const [node, a, b] of u.moves)
      for (const ea of atNode.get(`${unit}|${a}|${node}`) ?? [])
        for (const eb of atNode.get(`${unit}|${b}|${node}`) ?? []) if (ea !== eb) link(ea, eb);
  });
  // The seams: a cut end meets the nearest cut end of another unit at the same point.
  const cell = (v: number) => Math.floor(v / 2);
  const grid = new Map<string, number[]>();
  cuts.forEach((c, i) => {
    const key = `${cell(c.x)},${cell(c.y)}`;
    const list = grid.get(key) ?? [];
    list.push(i);
    grid.set(key, list);
  });
  const paired = new Set<number>();
  const open = new Set<number>();
  cuts.forEach((c, i) => {
    if (paired.has(i)) return;
    let best = -1,
      bestD = seamM;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const j of grid.get(`${cell(c.x) + dx},${cell(c.y) + dy}`) ?? []) {
          const o = cuts[j]!;
          if (j === i || paired.has(j) || o.unit === c.unit || o.kind !== c.kind) continue;
          const d = Math.hypot(o.x - c.x, o.y - c.y) + (o.layer === c.layer ? 0 : 0.5 * seamM);
          if (d < bestD) {
            bestD = d;
            best = j;
          }
        }
    if (best < 0) {
      open.add(c.end);
      return;
    }
    paired.add(i);
    paired.add(best);
    link(c.end, cuts[best]!.end);
  });
  return { pieces, next, open } satisfies Network;
}

/** A position on the network: a piece and the distance from its first point. */
export interface NetPosition {
  piece: number;
  along: number;
}

/** The point and height at `along` on a piece. */
export function pointOn(p: NetPiece, along: number) {
  const a = Math.max(0, Math.min(p.lengthM, along));
  let lo = 0,
    hi = p.cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (p.cum[mid]! <= a) lo = mid;
    else hi = mid;
  }
  const span = p.cum[hi]! - p.cum[lo]!;
  const t = span > 0 ? (a - p.cum[lo]!) / span : 0;
  return {
    x: p.xs[lo]! + (p.xs[hi]! - p.xs[lo]!) * t,
    y: p.ys[lo]! + (p.ys[hi]! - p.ys[lo]!) * t,
    z: p.zs[lo]! + (p.zs[hi]! - p.zs[lo]!) * t,
    heading: Math.atan2(p.ys[hi]! - p.ys[lo]!, p.xs[hi]! - p.xs[lo]!),
  };
}

/** Pieces near points, by a grid of 100 m cells over their segments. */
export function pieceIndex(net: Network) {
  const CELL = 100;
  const cells = new Map<string, number[]>();
  net.pieces.forEach((p, i) => {
    const seen = new Set<string>();
    for (let k = 1; k < p.xs.length; k++) {
      const x0 = Math.min(p.xs[k - 1]!, p.xs[k]!),
        x1 = Math.max(p.xs[k - 1]!, p.xs[k]!),
        y0 = Math.min(p.ys[k - 1]!, p.ys[k]!),
        y1 = Math.max(p.ys[k - 1]!, p.ys[k]!);
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
        for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
          const key = `${cx},${cy}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const list = cells.get(key) ?? [];
          list.push(i);
          cells.set(key, list);
        }
    }
  });
  /** Each piece within `radius` of `q` with its nearest point, nearest first. */
  return (q: Vec2, radius: number) => {
    const found = new Set<number>();
    for (let cx = Math.floor((q.x - radius) / CELL); cx <= Math.floor((q.x + radius) / CELL); cx++)
      for (
        let cy = Math.floor((q.y - radius) / CELL);
        cy <= Math.floor((q.y + radius) / CELL);
        cy++
      )
        for (const i of cells.get(`${cx},${cy}`) ?? []) found.add(i);
    const out: (NetPosition & { away: number })[] = [];
    for (const i of found) {
      const p = net.pieces[i]!;
      let best = Infinity,
        along = 0;
      for (let k = 1; k < p.xs.length; k++) {
        const ax = p.xs[k - 1]!,
          ay = p.ys[k - 1]!,
          dx = p.xs[k]! - ax,
          dy = p.ys[k]! - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - ax) * dx + (q.y - ay) * dy) / l2)) : 0;
        const d = Math.hypot(ax + dx * t - q.x, ay + dy * t - q.y);
        if (d < best) {
          best = d;
          along = p.cum[k - 1]! + t * (p.cum[k]! - p.cum[k - 1]!);
        }
      }
      if (best <= radius) out.push({ piece: i, along, away: best });
    }
    return out.sort((a, b) => a.away - b.away || a.piece - b.piece);
  };
}

/** What a trip may run on, and how much a stretch costs against its length. */
export type RunMode = 'rail' | 'subway' | 'tram';
const kindFactor: Record<RunMode, Partial<Record<RailKind, number>>> = {
  rail: { rail: 1, light_rail: 2, narrow_gauge: 3 },
  subway: { subway: 1, light_rail: 1, tram: 1.3, rail: 4 },
  tram: { tram: 1, light_rail: 1, subway: 2 },
};
/** Against the track's way (the other track of a pair), and on sidings or yards. */
const WRONG_WAY = 3;
const serviceFactor = (s: string | undefined) =>
  !s ? 1 : s === 'siding' || s === 'crossover' ? 1.5 : 6;

export function stepCost(net: Network, mode: RunMode, state: number, length: number) {
  const p = net.pieces[state >> 1]!;
  const k = kindFactor[mode][p.kind];
  if (k === undefined) return Infinity;
  const forward = (state & 1) === 1;
  const way = p.dir === 'both' || (p.dir === 'forward') === forward ? 1 : WRONG_WAY;
  return length * k * way * serviceFactor(p.service);
}

/** The directed states a train leaving `state`'s end enters. */
export function successors(net: Network, state: number): number[] {
  const piece = state >> 1,
    end = 2 * piece + (state & 1);
  // Entering a piece at its first point (an even end) runs it forwards.
  return (net.next[end] ?? []).map((e) => ((e >> 1) << 1) | (e & 1 ? 0 : 1));
}

/** A stretch of a path: a directed state and the distances along its piece it runs between
 * (from > to when backwards). */
export interface Span {
  state: number;
  from: number;
  to: number;
}
export const spanLength = (s: Span) => Math.abs(s.to - s.from);

class Heap {
  private keys: number[] = [];
  private items: number[] = [];
  get size() {
    return this.keys.length;
  }
  peek() {
    return this.keys[0]!;
  }
  push(key: number, item: number) {
    let i = this.keys.length;
    this.keys.push(key);
    this.items.push(item);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p]! <= key) break;
      this.keys[i] = this.keys[p]!;
      this.items[i] = this.items[p]!;
      i = p;
    }
    this.keys[i] = key;
    this.items[i] = item;
  }
  pop(): [number, number] {
    const key = this.keys[0]!,
      item = this.items[0]!;
    const lastKey = this.keys.pop()!,
      lastItem = this.items.pop()!;
    if (this.keys.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= this.keys.length) break;
        if (c + 1 < this.keys.length && this.keys[c + 1]! < this.keys[c]!) c++;
        if (this.keys[c]! >= lastKey) break;
        this.keys[i] = this.keys[c]!;
        this.items[i] = this.items[c]!;
        i = c;
      }
      this.keys[i] = lastKey;
      this.items[i] = lastItem;
    }
    return [key, item];
  }
}

/** Where a search may start: a position, running forwards or not, at a cost already spent. */
export interface SearchSource extends NetPosition {
  forward: boolean;
  cost: number;
}

/**
 * The cheapest ways from any of `sources` to each target position, arriving either way: Dijkstra
 * over directed states from all the sources at once, each at its own starting cost (the Viterbi
 * step's min-plus product in one search), as far as `limit` beyond the cheapest source. Returns,
 * per target and arriving direction (`2 * target + forwards`), the cost (the source's included),
 * the source it came from and the spans.
 */
export function searchFrom(
  net: Network,
  mode: RunMode,
  sources: readonly SearchSource[],
  targets: readonly NetPosition[],
  limit: number,
): Map<number, { cost: number; source: number; spans: Span[] }> {
  const found = new Map<number, { cost: number; source: number; spans: Span[] }>();
  const byPiece = new Map<number, number[]>();
  targets.forEach((t, i) => {
    const list = byPiece.get(t.piece) ?? [];
    list.push(i);
    byPiece.set(t.piece, list);
  });
  const base = Math.min(...sources.map((s) => s.cost));
  const end = base + limit;
  const best = new Map<number, number>();
  /** A state's way in: the state before it, or `-1 - source` from a source's own piece. */
  const parent = new Map<number, number>();
  const heap = new Heap();
  const startState = (s: SearchSource) => 2 * s.piece + (s.forward ? 1 : 0);
  sources.forEach((src, si) => {
    const state = startState(src);
    const p0 = net.pieces[src.piece]!;
    // Targets ahead on the source's own piece.
    for (const i of byPiece.get(src.piece) ?? []) {
      const t = targets[i]!;
      if (src.forward ? t.along < src.along : t.along > src.along) continue;
      const cost = src.cost + stepCost(net, mode, state, Math.abs(t.along - src.along));
      const key = 2 * i + (src.forward ? 1 : 0);
      if (cost <= end && cost < (found.get(key)?.cost ?? Infinity))
        found.set(key, { cost, source: si, spans: [{ state, from: src.along, to: t.along }] });
    }
    const out =
      src.cost + stepCost(net, mode, state, src.forward ? p0.lengthM - src.along : src.along);
    if (!Number.isFinite(out)) return;
    for (const s of successors(net, state)) {
      if (s === state || out >= (best.get(s) ?? Infinity)) continue;
      best.set(s, out);
      parent.set(s, -1 - si);
      heap.push(out, s);
    }
  });
  const done = new Set<number>();
  const pathTo = (state: number) => {
    const states: number[] = [];
    let s = state;
    for (; s >= 0; s = parent.get(s)!) states.push(s);
    const si = -1 - s;
    const src = sources[si]!;
    states.reverse();
    const spans: Span[] = [
      {
        state: startState(src),
        from: src.along,
        to: src.forward ? net.pieces[src.piece]!.lengthM : 0,
      },
    ];
    for (const st of states) {
      const len = net.pieces[st >> 1]!.lengthM;
      spans.push({ state: st, from: st & 1 ? 0 : len, to: st & 1 ? len : 0 });
    }
    return { source: si, spans };
  };
  while (heap.size) {
    const [cost, state] = heap.pop();
    if (cost > end) break;
    if (done.has(state)) continue;
    done.add(state);
    const piece = state >> 1,
      fwd = (state & 1) === 1,
      p = net.pieces[piece]!;
    for (const i of byPiece.get(piece) ?? []) {
      const t = targets[i]!;
      const c = cost + stepCost(net, mode, state, fwd ? t.along : p.lengthM - t.along);
      const key = 2 * i + (fwd ? 1 : 0);
      if (c <= end && c < (found.get(key)?.cost ?? Infinity)) {
        const way = pathTo(state);
        way.spans[way.spans.length - 1]!.to = t.along;
        found.set(key, { cost: c, ...way });
      }
    }
    const through = cost + stepCost(net, mode, state, p.lengthM);
    if (!Number.isFinite(through)) continue;
    for (const s of successors(net, state)) {
      if (done.has(s) || through >= (best.get(s) ?? Infinity)) continue;
      best.set(s, through);
      parent.set(s, state);
      heap.push(through, s);
    }
  }
  return found;
}

/** Straight on from `state` at `along` for `length` metres, or as far as the rail goes: at each
 * end the continuation turning least. */
export function extend(
  net: Network,
  mode: RunMode,
  state: number,
  along: number,
  length: number,
): Span[] {
  const spans: Span[] = [];
  let left = length;
  let s = state,
    from = along;
  for (let guard = 0; guard < 200 && left > 1e-6; guard++) {
    const p = net.pieces[s >> 1]!;
    const fwd = (s & 1) === 1;
    const room = fwd ? p.lengthM - from : from;
    const take = Math.min(room, left);
    spans.push({ state: s, from, to: fwd ? from + take : from - take });
    left -= take;
    if (left <= 1e-6) break;
    const heading = pointOn(p, fwd ? p.lengthM - 0.5 : 0.5).heading + (fwd ? 0 : Math.PI);
    let bestTurn = Infinity,
      bestState = -1;
    for (const n of successors(net, s)) {
      if (n >> 1 === s >> 1) continue;
      if (!Number.isFinite(stepCost(net, mode, n, 1))) continue;
      const q = net.pieces[n >> 1]!;
      const h = pointOn(q, n & 1 ? 0.5 : q.lengthM - 0.5).heading + (n & 1 ? 0 : Math.PI);
      const turn = Math.abs(Math.atan2(Math.sin(h - heading), Math.cos(h - heading)));
      if (turn < bestTurn) {
        bestTurn = turn;
        bestState = n;
      }
    }
    if (bestState < 0) break;
    s = bestState;
    const q = net.pieces[s >> 1]!;
    from = s & 1 ? 0 : q.lengthM;
  }
  return spans;
}

/** The spans reversed: the same stretch run the other way. */
export const reverseSpans = (spans: readonly Span[]): Span[] =>
  [...spans].reverse().map((s) => ({ state: s.state ^ 1, from: s.to, to: s.from }));
