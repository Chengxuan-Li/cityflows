import { areaD, booleanOpD, ClipType, FillRule, unionD } from 'clipper2-ts';
import { pointInPolygon, segmentDistance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { OsmData } from './parse';

/**
 * TASK-488: the sea inside an import's bounds, assembled from its `natural=coastline` ways (land on
 * their left, sea on their right). In the local frame (x east, y south) the sea lies on a chain's
 * left in the mathematical sense, so a sea polygon runs counter-clockwise by `areaD`.
 *
 * Ways are joined end to start into chains. Each piece of a chain inside the bounds runs from an
 * entry to an exit on the boundary; the sea closes from each exit along the boundary,
 * counter-clockwise, to the next entry. A closed chain wholly inside is an island (clockwise) or
 * an enclosed sea (counter-clockwise); one that crosses the boundary is cut open outside it. With no
 * chain crossing the boundary the bounds are all sea when a point inside lies on the sea side of
 * the nearest coastline segment, else land. A chain that ends inside the bounds (broken or
 * incomplete data) leaves the whole sea out: a guessed closure could flood the city.
 */
export function seaPolygons(
  data: OsmData,
  positions: Map<number, Vec2>,
  boundary: Vec2[],
): { polygons: Vec2[][][]; open: number } {
  const ways = data.way.filter((way) => way.tag.natural === 'coastline' && way.nd.length > 1);
  if (!ways.length) return { polygons: [], open: 0 };
  // The boundary, open and counter-clockwise, with its cumulative length.
  let ring =
    boundary.at(-1)!.x === boundary[0]!.x && boundary.at(-1)!.y === boundary[0]!.y
      ? boundary.slice(0, -1)
      : boundary;
  if (areaD(ring) < 0) ring = [...ring].reverse();
  const along = [0];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    along.push(along[i]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const perimeter = along[ring.length]!;
  const closed = [...ring, ring[0]!];
  const inside = (p: Vec2) => pointInPolygon(p, closed);

  // Chains: ways joined end to start, broken where a node has no position.
  const byStart = new Map<number, (typeof ways)[number][]>();
  for (const way of ways) byStart.set(way.nd[0]!, [...(byStart.get(way.nd[0]!) ?? []), way]);
  const ends = new Set(ways.map((way) => way.nd.at(-1)!));
  const used = new Set<number>();
  const chains: { ids: number[]; closed: boolean }[] = [];
  const follow = (first: (typeof ways)[number]) => {
    const ids = [...first.nd];
    used.add(first.id);
    for (;;) {
      const next = byStart.get(ids.at(-1)!)?.find((way) => !used.has(way.id));
      if (!next) break;
      used.add(next.id);
      ids.push(...next.nd.slice(1));
    }
    chains.push({ ids, closed: ids[0] === ids.at(-1) });
  };
  for (const way of ways) if (!used.has(way.id) && !ends.has(way.nd[0]!)) follow(way);
  for (const way of ways) if (!used.has(way.id)) follow(way);

  const lines: Vec2[][] = [];
  const rings: Vec2[][] = [];
  for (const { ids, closed } of chains) {
    const points = ids.map((id) => positions.get(id));
    if (closed && points.every((p) => p)) rings.push((points as Vec2[]).slice(0, -1));
    else {
      let run: Vec2[] = [];
      for (const p of points) {
        if (p) run.push(p);
        else {
          if (run.length > 1) lines.push(run);
          run = [];
        }
      }
      if (run.length > 1) lines.push(run);
    }
  }
  // A closed ring crossing the boundary is cut open at a vertex outside it.
  const enclosed: Vec2[][] = [];
  for (const points of rings) {
    const out = points.findIndex((p) => !inside(p));
    if (out < 0) enclosed.push(points);
    else lines.push([...points.slice(out), ...points.slice(0, out + 1)]);
  }

  // Pieces inside the boundary, each from an entry to an exit.
  const pieces: { points: Vec2[]; from: number; to: number }[] = [];
  let open = 0;
  for (const line of lines) {
    if (inside(line[0]!) || inside(line.at(-1)!)) {
      open++;
      continue;
    }
    let current: { points: Vec2[]; from: number } | undefined;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!,
        b = line[i]!;
      const crossings: { t: number; p: Vec2; s: number }[] = [];
      for (let j = 0; j < ring.length; j++) {
        const c = ring[j]!,
          d = ring[(j + 1) % ring.length]!;
        const hit = crossing(a, b, c, d);
        if (hit)
          crossings.push({
            t: hit.t,
            p: hit.p,
            s: along[j]! + hit.u * (along[j + 1]! - along[j]!),
          });
      }
      crossings.sort((x, y) => x.t - y.t);
      for (const hit of crossings) {
        if (current) {
          current.points.push(hit.p);
          pieces.push({ ...current, to: hit.s });
          current = undefined;
        } else current = { points: [hit.p], from: hit.s };
      }
      if (current) current.points.push(b);
    }
    if (current) open++;
  }
  if (open) return { polygons: [], open };

  let sea: Vec2[][] = [];
  if (pieces.length) {
    const unused = new Set(pieces);
    while (unused.size) {
      let piece = unused.values().next().value!;
      const polygon: Vec2[] = [];
      while (unused.has(piece)) {
        unused.delete(piece);
        polygon.push(...piece.points);
        // The next entry counter-clockwise along the boundary from this exit.
        const gap = (s: number) => (((s - piece.to) % perimeter) + perimeter) % perimeter;
        const next = pieces.reduce((best, p) => (gap(p.from) < gap(best.from) ? p : best));
        for (let k = 1; k <= ring.length; k++) {
          // Boundary vertices passed between the exit and that entry.
          const j = (Math.floor(locate(along, piece.to)) + k) % ring.length;
          const g = gap(along[j]!);
          if (g >= gap(next.from)) break;
          if (g > 0) polygon.push(ring[j]!);
        }
        piece = next;
      }
      sea.push(polygon);
    }
  } else {
    // No chain crosses the bounds: all sea or all land by the nearest coastline segment.
    const probe = ring.reduce(
      (s, p) => ({ x: s.x + p.x / ring.length, y: s.y + p.y / ring.length }),
      { x: 0, y: 0 },
    );
    let best = Infinity,
      side = 0;
    for (const line of [...lines, ...rings.map((r) => [...r, r[0]!])])
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1]!,
          b = line[i]!;
        const d = segmentDistance(probe, a, b);
        if (d < best) {
          best = d;
          side = (b.x - a.x) * (probe.y - a.y) - (b.y - a.y) * (probe.x - a.x);
        }
      }
    if (side > 0) sea = [ring];
  }
  sea.push(...enclosed.filter((r) => areaD(r) > 0));
  const islands = enclosed.filter((r) => areaD(r) < 0);
  const united = booleanOpD(
    ClipType.Difference,
    unionD(sea, FillRule.NonZero),
    islands,
    FillRule.NonZero,
  ) as Vec2[][];
  const outers = united.filter((r) => areaD(r) > 0);
  const holes = united.filter((r) => areaD(r) < 0);
  return {
    polygons: outers.map((outer) => [
      outer,
      ...holes.filter((h) => pointInPolygon(h[0]!, [...outer, outer[0]!])),
    ]),
    open: 0,
  };
}

/** The index of the boundary edge holding perimeter position `s`, with its fraction. */
function locate(along: number[], s: number) {
  let j = 0;
  while (j < along.length - 2 && along[j + 1]! <= s) j++;
  return j;
}

/** Where `a`-`b` crosses `c`-`d`: `t` along the first, `u` along the second, counting a crossing at
 * `d` to the next edge so a crossing through a boundary vertex counts once. */
function crossing(a: Vec2, b: Vec2, c: Vec2, d: Vec2) {
  const rx = b.x - a.x,
    ry = b.y - a.y,
    sx = d.x - c.x,
    sy = d.y - c.y;
  const denominator = rx * sy - ry * sx;
  if (!denominator) return;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / denominator;
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / denominator;
  if (t < 0 || t > 1 || u < 0 || u >= 1) return;
  return { t, u, p: { x: a.x + rx * t, y: a.y + ry * t } };
}
