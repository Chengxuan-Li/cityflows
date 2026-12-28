// Prototype (not for main): the facts of several tiles as one tile's. A tile holds a line, or an area,
// to a little past its own edge; here the pieces that lie in several tiles become the line or the area
// that was mapped, each once and in an order of their own. No DOM, no three.js.
import type { TileFacts } from './osm';
import {
  EXTENT,
  joinPieces,
  polygonsOf,
  type RawFeature,
  type TileId,
  type Unit,
} from './overture';

/** One tile's piece of a line, in the order it runs. An open end is where the tile cut the line, at a
 * point that is not on it as mapped but for the rounding. */
interface Run {
  points: Unit[];
  openStart: boolean;
  openEnd: boolean;
}

const same = (a: Unit | undefined, b: Unit | undefined) =>
  a !== undefined && b !== undefined && a[0] === b[0] && a[1] === b[1];

/** Whether a point lies on the edge from a to b, to within the rounding of a cut end. */
function onEdge(p: Unit, a: Unit, b: Unit) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
  const at = Math.min(1, Math.max(0, t));
  return Math.hypot(a[0] + at * dx - p[0], a[1] + at * dy - p[1]) <= 1.5;
}

const mapped = ({ points, openStart, openEnd }: Run) =>
  points.slice(openStart ? 1 : 0, openEnd ? -1 : undefined);

/** Whether all of a run is in another. */
function covers(whole: Run, run: Run) {
  const own = mapped(run),
    { points } = whole;
  const [first, last] = [run.points[0]!, run.points.at(-1)!];
  if (!own.length)
    return points.some((p, i) => i > 0 && [first, last].every((q) => onEdge(q, points[i - 1]!, p)));
  for (let i = 0; i + own.length <= points.length; i++) {
    if (!own.every((p, n) => same(p, points[i + n]))) continue;
    const end = i + own.length - 1;
    if (run.openStart && !(i > 0 && onEdge(first, points[i - 1]!, points[i]!))) continue;
    if (run.openEnd && !(end + 1 < points.length && onEdge(last, points[end]!, points[end + 1]!)))
      continue;
    return true;
  }
  return false;
}

/** The two as one, where the first goes on as the second: they share the points between the two tiles'
 * cuts, or one edge without a point there. */
function follow(a: Run, b: Run): Run | undefined {
  if (!a.openEnd || !b.openStart) return undefined;
  const ends = mapped(a),
    starts = mapped(b);
  let shared = Math.min(ends.length, starts.length);
  while (shared > 0 && !starts.slice(0, shared).every((p, i) => same(p, ends.at(i - shared))))
    shared--;
  if (!shared) {
    const [a1, a2] = [a.points.at(-2)!, a.points.at(-1)!],
      [b1, b2] = [b.points[0]!, b.points[1]!];
    const ahead = (a2[0] - a1[0]) * (b2[0] - b1[0]) + (a2[1] - a1[1]) * (b2[1] - b1[1]) > 0;
    if (!ahead || !onEdge(a2, b1, b2) || !onEdge(b1, a1, a2)) return undefined;
  }
  return {
    points: [...a.points.slice(0, -1), ...b.points.slice(1 + shared)],
    openStart: a.openStart,
    openEnd: b.openEnd,
  };
}

/** A line from its pieces in several tiles, as it was before the tiles cut it: the same points
 * whichever tiles are at hand, as far as they reach. Each tile holds a line to a little past its own
 * edge, so two pieces overlap. `ends` says whether a point is mapped, however near the edge. */
export function joinLines(
  pieces: readonly { tile: TileId; geometry: Unit[][] }[],
  ends: (p: Unit) => boolean = () => false,
): Unit[][] {
  let runs: Run[] = pieces.flatMap(({ tile: { z, x, y }, geometry }) => {
    const span = EXTENT * 2 ** (14 - z);
    const cut = (p: Unit) =>
      (p[0] <= x * span || p[0] >= (x + 1) * span || p[1] <= y * span || p[1] >= (y + 1) * span) &&
      !ends(p);
    return geometry
      .map((line) => line.filter((p, i) => !same(p, line[i - 1])))
      .filter((points) => points.length > 1)
      .map((points) => ({ points, openStart: cut(points[0]!), openEnd: cut(points.at(-1)!) }));
  });
  for (let found = true; found;) {
    found = false;
    const kept: Run[] = [];
    for (const run of runs)
      if (!kept.some((other) => covers(other, run)))
        kept.splice(0, kept.length, ...kept.filter((other) => !covers(run, other)), run);
    runs = kept;
    for (let i = 0; i < runs.length && !found; i++)
      for (let j = 0; j < runs.length && !found; j++) {
        const joined = i === j ? undefined : follow(runs[i]!, runs[j]!);
        if (!joined) continue;
        runs = runs.filter((_, n) => n !== i && n !== j).concat(joined);
        found = true;
      }
  }
  return runs
    .map(({ points }) => points)
    .sort((a, b) => a[0]![0] - b[0]![0] || a[0]![1] - b[0]![1] || a.length - b.length);
}

/** What a transportation tile holds. */
export interface Streets {
  segments: RawFeature[];
  connectors: RawFeature[];
}
/** What a base tile holds, by layer. */
export type Land = Omit<TileFacts, keyof Streets | 'waterRound'>;

const byId = (a: RawFeature, b: RawFeature) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The features of several tiles, each once. */
function joined<T extends RawFeature>(
  tiles: readonly { tile: TileId; list: readonly T[] }[],
  join: (pieces: { tile: TileId; feature: T }[]) => T,
): T[] {
  const pieces = new Map<string, { tile: TileId; feature: T }[]>();
  for (const { tile, list } of tiles)
    for (const feature of list) {
      const key = `${feature.type}:${feature.id}`;
      const known = pieces.get(key);
      if (known) known.push({ tile, feature });
      else pieces.set(key, [{ tile, feature }]);
    }
  return [...pieces.values()].map((list) => (list.length > 1 ? join(list) : list[0]!.feature));
}

/** The streets of several tiles as if one tile held them all, in an order of their own, not that of
 * the tiles: what comes first of two decides here and there (a signal between two streets). */
export function joinStreets(tiles: readonly ({ tile: TileId } & Streets)[]): Streets {
  const connectors = joined(
    tiles.map(({ tile, connectors }) => ({ tile, list: connectors })),
    ([first]) => first!.feature,
  ).sort(byId);
  const joints = new Set(connectors.map(({ geometry }) => String(geometry[0]?.[0])));
  const segments = joined(
    tiles.map(({ tile, segments }) => ({ tile, list: segments })),
    (pieces) => ({
      ...pieces[0]!.feature,
      geometry: joinLines(
        pieces.map(({ tile, feature }) => ({ tile, geometry: feature.geometry })),
        (p) => joints.has(String(p)),
      ),
    }),
  ).sort(byId);
  return { segments, connectors };
}

/** A layer of the base of several tiles as if one tile held them all. */
export const joinLand = (tiles: readonly { tile: TileId; list: readonly RawFeature[] }[]) =>
  joined(tiles, (pieces) => {
    const { feature } = pieces[0]!;
    if (feature.type === 1) return feature;
    return {
      ...feature,
      geometry:
        feature.type === 2
          ? joinLines(pieces.map(({ tile, feature: { geometry } }) => ({ tile, geometry })))
          : joinPieces(pieces.flatMap((piece) => polygonsOf(piece.feature.geometry))).flat(),
    };
  });
