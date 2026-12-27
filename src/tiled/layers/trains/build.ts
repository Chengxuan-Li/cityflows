import type { GtfsTrip } from '../../../importers/gtfs/gtfs';
import { trainCategories } from '../../../importers/gtfs/gtfs';
import {
  boardKey,
  BRIDGE,
  trainLengthM,
  TUNNEL,
  type GeoTileInput,
  type TrainsIndexInput,
  type TrainsIndexMeta,
} from './files';
import type { TrainsModel } from './model';
import { pointOn, type Network, type UnitRail } from './network';
import { bodyOf, partTimes, type PatternStop, type PlacedPattern } from './place';

/**
 * TASK-578: the trains' files' content (files.ts) from the placed patterns: the network's pieces
 * numbered tile by tile (each geometry tile's pieces together), thinned; the patterns' runs and
 * calls; each trip's times as the train runs them (place.ts `runTimes`); and each unit's departure
 * boards with the calls at its platform (the call's platform, or its tracks within 250 m).
 */

/** A polyline with its heights thinned (Douglas-Peucker in 3D, `tolerance` metres). */
export function thin(xs: number[], ys: number[], zs: number[], tolerance: number) {
  const keep = new Uint8Array(xs.length);
  keep[0] = keep[xs.length - 1] = 1;
  const stack: [number, number][] = [[0, xs.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = xs[b]! - xs[a]!,
      dy = ys[b]! - ys[a]!,
      dz = zs[b]! - zs[a]!;
    const l2 = dx * dx + dy * dy + dz * dz;
    let worst = -1,
      at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = xs[i]! - xs[a]!,
        py = ys[i]! - ys[a]!,
        pz = zs[i]! - zs[a]!;
      const t = l2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / l2)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy, pz - t * dz);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const idx = [...keep.keys()].filter((i) => keep[i]);
  return { xs: idx.map((i) => xs[i]!), ys: idx.map((i) => ys[i]!), zs: idx.map((i) => zs[i]!) };
}

export function trainsFiles(
  net: Network,
  units: readonly UnitRail[],
  groups: readonly {
    trips: GtfsTrip[];
    stops: readonly PatternStop[];
    parts: { first: number; placed: PlacedPattern }[];
  }[],
  stopName: (id: string) => string,
  meta: Pick<TrainsIndexMeta, 'date' | 'source' | 'origin' | 'tileM'>,
  /** The longer stands at termini (place.ts `terminusStands`). */
  stands: ReadonlyMap<GtfsTrip, { before: number; after: number }> = new Map(),
): { index: TrainsIndexInput; tiles: GeoTileInput[]; boards: number } {
  // Pieces by tile, so that each tile's pieces are numbered together.
  const order = net.pieces
    .map((_, i) => i)
    .sort((a, b) =>
      net.pieces[a]!.tile < net.pieces[b]!.tile
        ? -1
        : net.pieces[a]!.tile > net.pieces[b]!.tile
          ? 1
          : a - b,
    );
  const renumber = new Int32Array(net.pieces.length);
  order.forEach((old, i) => (renumber[old] = i));
  const thinned = order.map((i) => {
    const p = net.pieces[i]!;
    return thin(p.xs, p.ys, p.zs, 0.05);
  });
  const tiles: Record<string, [number, number]> = {};
  order.forEach((old, i) => {
    const t = net.pieces[old]!.tile;
    const entry = (tiles[t] ??= [i, 0]);
    entry[1]++;
  });
  const places: string[] = [],
    placeIndex = new Map<string, number>();
  const placeOf = (name: string) => {
    let i = placeIndex.get(name);
    if (i === undefined) {
      placeIndex.set(name, (i = places.length));
      places.push(name);
    }
    return i;
  };
  const lines: string[] = [],
    lineIndex = new Map<string, number>();
  const lineOf = (name: string) => {
    let i = lineIndex.get(name);
    if (i === undefined) {
      lineIndex.set(name, (i = lines.length));
      lines.push(name);
    }
    return i;
  };
  const input: TrainsIndexInput = {
    meta: {
      ...meta,
      tiles,
      categories: [...trainCategories],
      lines,
      places,
      boards: {},
    },
    pieces: order.map((i) => {
      const p = net.pieces[i]!;
      return {
        lengthM: p.lengthM,
        flags: (p.grade === 'tunnel' ? TUNNEL : 0) | (p.grade === 'bridge' ? BRIDGE : 0),
      };
    }),
    patterns: [],
    trips: [],
  };
  // Boards: each unit's displays, with the calls at their platform's tracks near it.
  const boardsByPlatform = new Map<
    string,
    {
      key: string;
      header: string;
      calls: [number, number][];
      x: number;
      y: number;
      tracks: Set<number>;
      outline: readonly (readonly [number, number])[];
    }
  >();
  const piecesOfTrack = new Map<string, number[]>();
  net.pieces.forEach((p, i) => {
    const k = `${p.unit}|${p.track}`;
    const l = piecesOfTrack.get(k) ?? [];
    l.push(i);
    piecesOfTrack.set(k, l);
  });
  units.forEach((u, unit) => {
    const platforms = new Map(u.platforms.map((p) => [p.id, p]));
    for (const b of u.boards) {
      const p = platforms.get(b.platform);
      const tracks = new Set(
        (p?.tracks ?? []).flatMap((t) => piecesOfTrack.get(`${unit}|${t}`) ?? []),
      );
      const entry = {
        key: boardKey(b.x, b.y),
        header: b.ref ? `Platform ${b.ref.replaceAll(';', '/')}` : 'Departures',
        calls: [] as [number, number][],
        x: p?.x ?? b.x,
        y: p?.y ?? b.y,
        tracks,
        outline: p?.points ?? [],
      };
      boardsByPlatform.set(`${unit}|${b.platform}`, entry);
    }
  });
  const boardsByPiece = new Map<
    number,
    (typeof boardsByPlatform extends Map<string, infer V> ? V : never)[]
  >();
  for (const b of boardsByPlatform.values())
    for (const t of b.tracks) {
      const l = boardsByPiece.get(t) ?? [];
      l.push(b);
      boardsByPiece.set(t, l);
    }
  const boardsNear = [...boardsByPlatform.values()].filter((b) => b.outline.length);
  const remap = (spans: PlacedPattern['runs'][number]) =>
    spans.map((x) => 2 * renumber[x.state >> 1]! + (x.state & 1));
  for (const p of groups) {
    for (const part of p.parts) {
      const pattern = input.patterns.length;
      const placed = part.placed;
      input.patterns.push({
        runs: placed.runs.map((r) => ({
          states: remap(r),
          from: r[0]!.from,
          to: r.at(-1)!.to,
        })),
        calls: placed.calls.map((c) => ({
          run: c.run,
          at: c.at,
          leaveRun: c.leaveRun,
          leaveAt: c.leaveAt,
          // Where it enters or leaves the network: the stop off it that it runs from or to.
          place: placeOf(stopName(p.trips[0]!.calls[p.stops[c.stop]!.call]!.stop)),
        })),
      });
      placed.calls.forEach((c, k) => {
        if (k === placed.calls.length - 1 || p.stops[c.stop]!.edge) return;
        const seen = new Set<string>();
        const add = (b: { key: string; calls: [number, number][] }) => {
          if (seen.has(b.key)) return;
          seen.add(b.key);
          b.calls.push([pattern, k]);
        };
        if (c.candidate.source && boardsByPlatform.has(c.candidate.source))
          add(boardsByPlatform.get(c.candidate.source)!);
        // A call placed on a track near the stop (no platform of its name): the boards of the
        // platforms that track serves, near it.
        if (!c.candidate.source)
          for (const b of boardsByPiece.get(c.candidate.piece) ?? []) {
            const at = net.pieces[c.candidate.piece]!;
            const m = Math.floor(at.xs.length / 2);
            if (Math.hypot(at.xs[m]! - b.x, at.ys[m]! - b.y) < 250) add(b);
          }
        // TASK-592: a train standing by a platform whose tracks the unit did not name (Frankfurt
        // Süd): the board of the platform nearest its body, within `BOARD_PLATFORM_M`.
        if (!seen.size) {
          const near = boardBesideBody(
            boardsNear,
            bodyOf(placed, k, trainLengthM(p.trips[0]!.category)).flatMap((b) => {
              const piece = net.pieces[b.piece]!;
              return [b.from, (b.from + b.to) / 2, b.to].map((a) => pointOn(piece, a));
            }),
          );
          if (near) add(near);
        }
      });
      const first = p.stops[placed.calls[0]!.stop]!,
        last = p.stops[placed.calls.at(-1)!.stop]!;
      for (const trip of p.trips) {
        const times = partTimes(trip, p.stops, placed);
        const more = stands.get(trip);
        if (more && !first.edge && first.call === 0) times[0] = times[0]! - more.before;
        if (more && !last.edge && last.call === trip.calls.length - 1)
          times[times.length - 1] = times.at(-1)! + more.after;
        input.trips.push({
          pattern,
          category: trainCategories.indexOf(trip.category),
          line: lineOf(trip.line),
          dest: placeOf(stopName(trip.dest ?? trip.calls.at(-1)!.stop)),
          times,
        });
      }
    }
  }
  for (const b of boardsByPlatform.values())
    if (b.calls.length) input.meta.boards[b.key] = { header: b.header, calls: b.calls };
  const tilesOut = Object.entries(tiles).map(([key, [first, count]]) => {
    const [c, r] = key.split('_').map(Number) as [number, number];
    return {
      key,
      corner: { x: meta.origin.x + c * meta.tileM, y: meta.origin.y + r * meta.tileM },
      size: meta.tileM,
      first,
      pieces: thinned.slice(first, first + count),
    };
  });
  return { index: input, tiles: tilesOut, boards: boardsByPlatform.size };
}

/** How near a platform's outline a standing train's body runs for the platform's board to list it. */
export const BOARD_PLATFORM_M = 8;

/** Of `boards`, the one whose platform's outline lies nearest the points of a standing train's
 * body, within `BOARD_PLATFORM_M`; null if none. */
export function boardBesideBody<
  B extends { x: number; y: number; outline: readonly (readonly [number, number])[] },
>(boards: readonly B[], body: readonly { x: number; y: number }[]): B | null {
  if (!body.length) return null;
  const mx = body.reduce((s, q) => s + q.x, 0) / body.length,
    my = body.reduce((s, q) => s + q.y, 0) / body.length;
  let best: B | null = null,
    bestD = BOARD_PLATFORM_M;
  for (const b of boards) {
    if (Math.hypot(b.x - mx, b.y - my) > 800) continue;
    const pts = b.outline;
    for (const q of body)
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i]!,
          [bx, by] = pts[(i + 1) % pts.length]!;
        const dx = bx - ax,
          dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((q.x - ax) * dx + (q.y - ay) * dy) / l2)) : 0;
        const d = Math.hypot(ax + t * dx - q.x, ay + t * dy - q.y);
        if (d < bestD) {
          bestD = d;
          best = b;
        }
      }
  }
  return best;
}

/** Trains standing on the same piece at once (two trips' calls whose bodies share a piece while
 * both stand): the placement's platform clashes, as pairs of [trip, call] at a piece. */
export function standingClashes(model: TrainsModel) {
  const ix = model.index;
  const standing = new Map<number, { trip: number; call: number; from: number; to: number }[]>();
  for (let trip = 0; trip < ix.tripPattern.length; trip++) {
    const pattern = ix.tripPattern[trip]!;
    const category = ix.meta.categories[ix.tripCategory[trip]!]!;
    const length = trainLengthM(category);
    const c0 = ix.patternCalls[pattern]!,
      c1 = ix.patternCalls[pattern + 1]!,
      r0 = ix.patternRuns[pattern]!;
    for (let k = 0; k < c1 - c0; k++) {
      const from = ix.times[ix.tripTimes[trip]! + 2 * k]!,
        to = ix.times[ix.tripTimes[trip]! + 2 * k + 1]!;
      const run = r0 + ix.callRun[c0 + k]!,
        at = ix.callAt[c0 + k]!;
      const pieces = new Set<number>();
      for (let m = at - length + 5; m <= at - 5; m += 10) pieces.add(model.locate(run, m).piece);
      for (const piece of pieces) {
        const list = standing.get(piece) ?? [];
        list.push({ trip, call: k, from, to });
        standing.set(piece, list);
      }
    }
  }
  const clashes: { piece: number; a: [number, number]; b: [number, number] }[] = [];
  for (const [piece, list] of standing) {
    list.sort((a, b) => a.from - b.from);
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length && list[j]!.from < list[i]!.to; j++)
        if (list[j]!.trip !== list[i]!.trip)
          clashes.push({
            piece,
            a: [list[i]!.trip, list[i]!.call],
            b: [list[j]!.trip, list[j]!.call],
          });
  }
  return clashes;
}
