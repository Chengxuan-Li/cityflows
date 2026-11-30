import { distance, nearestOnPolyline, pointAtDistance } from '../../geo/polyline';
import { trackGrade, type RailGraph } from '../../network/rail';
import type { TrainTimetable } from '../../network/trains';
import { routeMotion, type Motion } from './motion';

export const signalDefaults = {
  /** A train stands this far before a block or zone it does not hold. */
  standM: 5,
  /** Centre lines closer than this foul each other (a train body is 2.9 m wide, a tram's 2.4 m). */
  foulM: 3.2,
  tramFoulM: 2.7,
  /** Two tracks whose centre lines come this close meet; parallel tracks never do. */
  meetM: 2,
};

type Span = { fromM: number; toM: number };
/** A block (one rail track) or a conflict zone (two tracks that meet), held by one train. */
export type Resource =
  | { kind: 'block'; track: number }
  | { kind: 'zone'; tracks: [number, number]; spans: [Span[], Span[]] };
/** One resource over the path: the nose enters at `fromM`, the tail leaves at `toM`. */
export interface Usage {
  resource: number;
  fromM: number;
  toM: number;
}
export interface Line {
  motion: Motion;
  usages: Usage[];
  /** By usage: where the nose may stand while it is not held; Infinity past the last. */
  standsM: Float64Array;
  /** By usage: the resources under a train standing there. */
  heldAt: number[][];
  /** By usage: a train standing there blocks only trains that follow it (one-way blocks, no zone). */
  refuge: Uint8Array;
}
export interface TrainLayout {
  resources: Resource[];
  lines: Line[];
}

const level = (t: RailGraph['tracks'][number]) => {
  const grade = trackGrade(t);
  return grade === 'bridge' || grade === 'tunnel' ? `${grade}${t.layer}` : 'ground';
};

/** Where `a` comes within `foulM` of `b`, if they meet at all. */
function fouling(
  a: RailGraph['tracks'][number],
  b: RailGraph['tracks'][number],
  foulM: number,
): Span[] {
  const spans: Span[] = [];
  const steps = Math.max(1, Math.ceil(a.lengthM)),
    stepM = a.lengthM / steps;
  let open = false,
    nearest = Infinity;
  for (let i = 0; i <= steps; i++) {
    const at = stepM * i;
    const away = nearestOnPolyline(b.line, pointAtDistance(a.line, a.cumulative, at)).away;
    if (away < foulM) {
      if (!open) {
        spans.push({ fromM: Math.max(0, at - stepM), toM: at });
        nearest = Infinity;
      }
      open = true;
      spans.at(-1)!.toM = Math.min(a.lengthM, at + stepM);
      nearest = Math.min(nearest, away);
    }
    if (open && (away >= foulM || i === steps)) {
      open = false;
      if (nearest >= signalDefaults.meetM) spans.pop();
    }
  }
  return spans;
}

/** Without `zones`, only blocks: what the old table reserves. */
export function trainLayout(rail: RailGraph, table: TrainTimetable, zones = true): TrainLayout {
  const resources: Resource[] = rail.tracks.map((t) => ({ kind: 'block', track: t.idx }));
  const used = [...new Set(table.routes.flatMap((r) => r.sections.map((s) => s.track)))].sort(
    (a, b) => a - b,
  );
  const joined = new Set(rail.connections.map((c) => `${c.from}/${c.to}`));
  const zonesOf = new Map<number, { resource: number; spans: Span[] }[]>();
  const box = used.map((i) => {
    const line = rail.tracks[i]!.line;
    return {
      x0: Math.min(...line.map((p) => p.x)),
      x1: Math.max(...line.map((p) => p.x)),
      y0: Math.min(...line.map((p) => p.y)),
      y1: Math.max(...line.map((p) => p.y)),
    };
  });
  for (let i = 0; zones && i < used.length; i++)
    for (let j = i + 1; j < used.length; j++) {
      const a = rail.tracks[used[i]!]!,
        b = rail.tracks[used[j]!]!,
        p = box[i]!,
        q = box[j]!;
      if (joined.has(`${a.idx}/${b.idx}`)) continue;
      const foulM =
        a.kind === 'tram' && b.kind === 'tram' ? signalDefaults.tramFoulM : signalDefaults.foulM;
      if (p.x0 > q.x1 + foulM || q.x0 > p.x1 + foulM || p.y0 > q.y1 + foulM || q.y0 > p.y1 + foulM)
        continue;
      const sharesNode = [a.fromNode, a.toNode].some((n) => n === b.fromNode || n === b.toNode);
      if (!sharesNode && level(a) !== level(b)) continue;
      const spans: [Span[], Span[]] = [fouling(a, b, foulM), fouling(b, a, foulM)];
      if (!spans[0].length || !spans[1].length) continue;
      const resource = resources.push({ kind: 'zone', tracks: [a.idx, b.idx], spans }) - 1;
      for (const [track, side] of [
        [a.idx, 0],
        [b.idx, 1],
      ] as const)
        zonesOf.set(track, [...(zonesOf.get(track) ?? []), { resource, spans: spans[side] }]);
    }

  const direction = new Uint8Array(rail.tracks.length);
  for (const route of table.routes)
    for (const s of route.sections)
      direction[s.track]! |= route.terminal !== undefined ? 3 : s.forward ? 1 : 2;

  const lines = table.routes.map((route): Line => {
    const motion = routeMotion(route),
      { halfM, turnM } = motion;
    const usages: Usage[] = [];
    const use = (resource: number, fromM: number, toM: number) => {
      if (turnM === Infinity) usages.push({ resource, fromM, toM });
      // Under the train at the buffer: held from the way in to the way out.
      else if (toM > turnM - halfM) usages.push({ resource, fromM, toM: 2 * turnM - fromM });
      else
        usages.push(
          { resource, fromM, toM },
          { resource, fromM: 2 * turnM - toM, toM: 2 * turnM - fromM },
        );
    };
    for (const s of route.sections) {
      use(s.track, s.startM, s.endM);
      const lengthM = rail.tracks[s.track]!.lengthM;
      for (const zone of zonesOf.get(s.track) ?? [])
        for (const span of zone.spans)
          use(
            zone.resource,
            s.startM + (s.forward ? span.fromM : lengthM - span.toM),
            s.startM + (s.forward ? span.toM : lengthM - span.fromM),
          );
    }
    usages.sort((a, b) => a.fromM - b.fromM || a.resource - b.resource);
    const standsM = new Float64Array(usages.length + 1).fill(Infinity);
    usages.forEach((u, i) => {
      standsM[i] = u.fromM - signalDefaults.standM;
      for (const stop of motion.stops) {
        const nose = stop.atM + halfM;
        if (nose > standsM[i]! && nose <= u.fromM + 1e-6) standsM[i] = nose;
      }
    });
    const heldAt = usages.map((_, i) => [
      ...new Set(
        usages
          .slice(0, i)
          .filter((u) => u.toM > standsM[i]! - 2 * halfM)
          .map((u) => u.resource),
      ),
    ]);
    heldAt.push([]);
    const refuge = Uint8Array.from(heldAt, (held) =>
      Number(
        held.every((r) => {
          const resource = resources[r]!;
          return resource.kind === 'block' && direction[resource.track] !== 3;
        }),
      ),
    );
    return { motion, usages, standsM, heldAt, refuge };
  });
  return { resources, lines };
}

export type BodyPoint = { x: number; y: number; track: number };
/** A body on the map every 2 m, for checks that know nothing of blocks. */
export function bodyPoints(
  rail: RailGraph,
  table: TrainTimetable,
  route: number,
  positionM: number,
  halfM: number,
): BodyPoint[] {
  const points: BodyPoint[] = [];
  for (const s of table.routes[route]!.sections) {
    const from = Math.max(s.startM, positionM - halfM),
      to = Math.min(s.endM, positionM + halfM);
    if (from >= to) continue;
    const t = rail.tracks[s.track]!;
    const steps = Math.max(1, Math.ceil((to - from) / 2));
    for (let i = 0; i <= steps; i++) {
      const along = from + ((to - from) * i) / steps - s.startM;
      const p = pointAtDistance(t.line, t.cumulative, s.forward ? along : t.lengthM - along);
      points.push({ x: p.x, y: p.y, track: s.track });
    }
  }
  return points;
}

/** How near two bodies on one level come to each other, Infinity beyond `withinM`. */
export function bodyGap(rail: RailGraph, a: BodyPoint[], b: BodyPoint[], withinM: number) {
  let best = Infinity;
  for (const p of a)
    for (const q of b) {
      if (Math.abs(p.x - q.x) > withinM || Math.abs(p.y - q.y) > withinM) continue;
      if (level(rail.tracks[p.track]!) !== level(rail.tracks[q.track]!)) continue;
      const away = distance(p, q);
      if (away < Math.min(best, withinM)) best = away;
    }
  return best;
}
