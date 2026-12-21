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
