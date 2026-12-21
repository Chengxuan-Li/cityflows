import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';

/** A weir, dam or lock gate across the water: its mapped pieces in order, joined where one
 * barrier was mapped in several (Griesheim's weir is three ways, the gaps between them piers). */
export interface Barrier {
  kind: 'weir' | 'dam' | 'lock_gate';
  /** The pieces' lines, each running the same way, in order along the barrier. */
  pieces: Vec2[][];
  /** The pieces' features, in the same order. */
  features: Extract<ContextFeature, { kind: 'line' }>[];
}

/** Pieces of one weir whose ends lie this near and whose lines turn less than `JOIN_TURN`. */
const JOIN_M = 15;
const JOIN_TURN = (20 * Math.PI) / 180;

const direction = (line: readonly Vec2[]) => {
  const a = line[0]!,
    b = line.at(-1)!;
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
};

/** The barriers among `features`: every weir, dam and lock gate line, the pieces of one weir
 * (ends within `JOIN_M`, near collinear) joined into one. */
export function barriersOf(features: readonly ContextFeature[]): Barrier[] {
  const lines = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'line' }> =>
      f.kind === 'line' && (f.class === 'weir' || f.class === 'dam' || f.class === 'lock_gate'),
  );
  const barriers: Barrier[] = lines.map((f) => ({
    kind: f.class as Barrier['kind'],
    pieces: [[...f.line]],
    features: [f],
  }));
  // Join greedily: a weir's last end to the nearest first end of another weir in line with it.
  for (let changed = true; changed;) {
    changed = false;
    for (const a of barriers) {
      if (a.kind !== 'weir' || !a.pieces.length) continue;
      const da = direction([a.pieces[0]![0]!, a.pieces.at(-1)!.at(-1)!]);
      for (const b of barriers) {
        if (b === a || b.kind !== 'weir' || !b.pieces.length) continue;
        for (const flip of [false, true]) {
          const pieces = flip ? b.pieces.map((p) => [...p].reverse()).reverse() : b.pieces;
          const end = a.pieces.at(-1)!.at(-1)!,
            start = pieces[0]![0]!;
          const gap = Math.hypot(start.x - end.x, start.y - end.y);
          const db = direction([pieces[0]![0]!, pieces.at(-1)!.at(-1)!]);
          const turn = Math.acos(Math.max(-1, Math.min(1, da.x * db.x + da.y * db.y)));
          if (gap > JOIN_M || turn > JOIN_TURN) continue;
          // The gap must lie along the barrier, not beside it.
          if (gap > 0.5 && (start.x - end.x) * da.x + (start.y - end.y) * da.y < 0.5 * gap)
            continue;
          a.pieces.push(...pieces);
          a.features.push(...(flip ? [...b.features].reverse() : b.features));
          b.pieces = [];
          changed = true;
          break;
        }
        if (changed) break;
      }
      if (changed) break;
    }
  }
  return barriers.filter((b) => b.pieces.length);
}

/** How far past its ends a barrier's line still tells the sides apart. */
const SIDE_PAST_M = 2;

/** The signed distance from `p` to a polyline, positive on its left (the normal (dy, -dx) of a
 * segment from a to b, x east and y south), measured to its nearest segment; undefined where `p`
 * lies beyond the line's ends by more than `pastM` along it. */
export function signedDistance(line: readonly Vec2[], p: Vec2, pastM = SIDE_PAST_M) {
  let best: number | undefined,
    nearest = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!,
      b = line[i + 1]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (!l) continue;
    const ux = (b.x - a.x) / l,
      uy = (b.y - a.y) / l;
    const along = (p.x - a.x) * ux + (p.y - a.y) * uy;
    const lo = i === 0 ? -pastM : 0,
      hi = i + 2 === line.length ? l + pastM : l;
    const c = Math.max(lo, Math.min(hi, along));
    const d = Math.hypot(p.x - a.x - ux * c, p.y - a.y - uy * c);
    if (d >= nearest) continue;
    nearest = d;
    const beyond = (i === 0 && along < lo) || (i + 2 === line.length && along > hi);
    best = beyond ? undefined : (p.x - a.x) * uy - (p.y - a.y) * ux;
  }
  return best;
}

/** A barrier where it crosses a course: its station, its windows up and downstream of it (at most
 * `WINDOW_M`, half the way to the next barrier on the course, and no further than the course's
 * ends), the least drop it makes, and which side of its line a point lies on. */
export interface BarrierStation {
  barrier: Barrier;
  s: number;
  up: number;
  down: number;
  leastDrop: number;
  /** The signed distance of a point from the barrier's line, positive downstream; undefined
   * beyond its ends. */
  side: (p: Vec2) => number | undefined;
}
export const WINDOW_M = 60;
/** A barrier touching a course this near (a gate through its end node) crosses it. */
const TOUCH_M = 1;
/** A weir's least drop where none is tagged, and the most a tagged height counts for. */
const WEIR_DROP_M = 0.4;
const WEIR_DROP_MAX_M = 6;

/** The least drop a barrier makes: a weir its tagged height (at most `WEIR_DROP_MAX_M`) else
 * `WEIR_DROP_M`, a dam its tagged height else none, a lock gate none. */
export function leastDrop(barrier: Barrier) {
  const heights = barrier.features.flatMap((f) => (f.heightM === undefined ? [] : [f.heightM]));
  const height = heights.length ? Math.max(...heights) : undefined;
  if (barrier.kind === 'weir') return Math.min(WEIR_DROP_MAX_M, height ?? WEIR_DROP_M);
  return barrier.kind === 'dam' ? (height ?? 0) : 0;
}

/** The barriers crossing a course (its line downstream, `cum` its stations), in order. */
export function barrierStations(
  line: readonly Vec2[],
  cum: readonly number[],
  barriers: readonly Barrier[],
): BarrierStation[] {
  const length = cum.at(-1)!;
  const found: { barrier: Barrier; s: number; sign: number; whole: Vec2[] }[] = [];
  for (const barrier of barriers) {
    const whole = barrier.pieces.flat();
    let hit: { s: number; sign: number } | undefined;
    for (let i = 0; i + 1 < line.length && !hit; i++) {
      const a = line[i]!,
        b = line[i + 1]!;
      const dx = b.x - a.x,
        dy = b.y - a.y;
      for (let j = 0; j + 1 < whole.length; j++) {
        const p = whole[j]!,
          q = whole[j + 1]!;
        const ex = q.x - p.x,
          ey = q.y - p.y;
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((p.x - a.x) * ey - (p.y - a.y) * ex) / den,
          u = ((p.x - a.x) * dy - (p.y - a.y) * dx) / den;
        const el = Math.hypot(ex, ey),
          cl = Math.hypot(dx, dy);
        const slackU = TOUCH_M / el,
          slackT = TOUCH_M / cl;
        const firstU = j === 0 ? -slackU : -1e-9,
          lastU = j + 2 === whole.length ? 1 + slackU : 1 + 1e-9;
        const firstT = i === 0 ? -slackT : -1e-9,
          lastT = i + 2 === line.length ? 1 + slackT : 1 + 1e-9;
        if (t < firstT || t > lastT || u < firstU || u > lastU) continue;
        const s = Math.max(0, Math.min(length, cum[i]! + t * cl));
        // The barrier's normal (ey, -ex) against the course's direction: downstream's side.
        hit = { s, sign: dx * ey - dy * ex >= 0 ? 1 : -1 };
        break;
      }
    }
    if (hit) found.push({ barrier, ...hit, whole });
  }
  found.sort((a, b) => a.s - b.s);
  return found.map(({ barrier, s, sign, whole }, k) => {
    const before = found[k - 1]?.s,
      after = found[k + 1]?.s;
    return {
      barrier,
      s,
      up: Math.max(0, Math.min(WINDOW_M, s, before === undefined ? Infinity : (s - before) / 2)),
      down: Math.max(
        0,
        Math.min(WINDOW_M, length - s, after === undefined ? Infinity : (after - s) / 2),
      ),
      leastDrop: leastDrop(barrier),
      side: (p: Vec2) => {
        const d = signedDistance(whole, p);
        return d === undefined ? undefined : sign * d;
      },
    };
  });
}

/** A works building stands within this of a weir, dam or lock gate line. */
export const WORKS_BUILDING_M = 10;
/** Building values a works building may carry: unspecific ones only. */
const worksKinds = new Set(['service', 'yes', 'building', 'industrial']);

/** The buildings that belong to a weir, dam or lock gate (Griesheim's pier and gate houses): an
 * unspecific or service building with a corner within `WORKS_BUILDING_M` of a barrier's line. These take the works look (facade-style.ts `industrialKinds`):
 * their `sub` becomes `industrial`. Every other feature, and every place without barriers, is
 * returned as it was. */
export function worksBuildings(features: readonly ContextFeature[]): ContextFeature[] {
  const lines = features.flatMap((f) =>
    f.kind === 'line' && (f.class === 'weir' || f.class === 'dam' || f.class === 'lock_gate')
      ? [f.line]
      : [],
  );
  // Unchanged, the same array: callers' caches keyed on it hold.
  if (!lines.length) return features as ContextFeature[];
  const near = (ring: readonly Vec2[]) =>
    lines.some((line) =>
      line.some((a, i) => {
        const b = line[i + 1];
        if (!b) return false;
        const dx = b.x - a.x,
          dy = b.y - a.y,
          l2 = dx * dx + dy * dy || 1;
        return ring.some((p) => {
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
          return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= WORKS_BUILDING_M;
        });
      }),
    );
  return features.map((f) =>
    f.kind === 'area' &&
    f.class === 'building' &&
    worksKinds.has(f.sub ?? 'yes') &&
    f.sub !== 'industrial' &&
    near(f.rings[0]!)
      ? { ...f, sub: 'industrial' }
      : f,
  );
}
