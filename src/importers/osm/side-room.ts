import Flatbush from 'flatbush';
import {
  cumulativeLengths,
  nearestOnPolyline,
  pointInPolygon,
  vertexNormals,
} from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { offsetLine, type Reference } from '../../network/corridor';
import { SIDE_ROOM_CAP_M, type City } from '../../schema';
import { polygonSources } from './buildings';
import type { OsmData } from './parse';

/** Spacing of the samples, and how far the recorded profile may stray from them. */
const STEP_M = 0.5;
const TOLERANCE_M = 0.1;

/**
 * TASK-497: each road's `sideRoomM`, the room free of buildings on each side of its centerline,
 * so that compile keeps a lane gain's widening and the pavement beside it off the buildings
 * without reading the display-only context (RASt 06 6.1.1 keeps the side space for pedestrians).
 * Measured across the centerline every half metre, and to each building corner beside it (a
 * corner between two samples would be missed), on the roads as the import leaves them; a side
 * with no building within `SIDE_ROOM_CAP_M` is left out, the rest simplified to 0.1 m.
 */
export function addSideRoom(city: City, data: OsmData, positions: Map<number, Vec2>): void {
  const rings = polygonSources(data, (t) => !!t.building && t.building !== 'no').flatMap((source) =>
    source.rings
      .filter((r) => r.role === 'outer')
      .flatMap(({ ids }) => {
        const ring = ids.map((id) => positions.get(id));
        return ring.length >= 4 && ring.every((p): p is Vec2 => !!p) ? [ring] : [];
      }),
  );
  if (!rings.length) return;
  const edges: [Vec2, Vec2][] = rings.flatMap((ring) =>
    ring.slice(1).map((b, i): [Vec2, Vec2] => [ring[i]!, b]),
  );
  const edgeIndex = new Flatbush(edges.length);
  for (const [a, b] of edges)
    edgeIndex.add(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
  edgeIndex.finish();
  const ringIndex = new Flatbush(rings.length);
  for (const ring of rings) {
    const xs = ring.map((p) => p.x),
      ys = ring.map((p) => p.y);
    ringIndex.add(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
  }
  ringIndex.finish();
  const corners = rings.flatMap((ring) => ring.slice(1));
  const cornerIndex = new Flatbush(corners.length);
  for (const p of corners) cornerIndex.add(p.x, p.y, p.x, p.y);
  cornerIndex.finish();

  // Where the ray from `c` along `d` (unit) first meets a building edge, within the cap.
  const ray = (c: Vec2, d: Vec2) => {
    const e = { x: c.x + d.x * SIDE_ROOM_CAP_M, y: c.y + d.y * SIDE_ROOM_CAP_M };
    let best = SIDE_ROOM_CAP_M;
    for (const i of edgeIndex.search(
      Math.min(c.x, e.x),
      Math.min(c.y, e.y),
      Math.max(c.x, e.x),
      Math.max(c.y, e.y),
    )) {
      const [a, b] = edges[i]!;
      const ex = b.x - a.x,
        ey = b.y - a.y;
      const denom = d.x * ey - d.y * ex;
      if (Math.abs(denom) < 1e-12) continue;
      const t = ((a.x - c.x) * ey - (a.y - c.y) * ex) / denom;
      const u = ((a.x - c.x) * d.y - (a.y - c.y) * d.x) / denom;
      if (t >= 0 && u >= 0 && u <= 1) best = Math.min(best, t);
    }
    return best;
  };

  for (const road of Object.values(city.roads)) {
    const points = road.centerline;
    const line: Reference = {
      points,
      lengths: cumulativeLengths(points),
      normals: vertexNormals(points),
      eased: [],
      needM: 0,
      reversed: false,
      source: -1,
    };
    const total = line.lengths.at(-1)!;
    if (total < STEP_M) continue;
    const count = Math.ceil(total / STEP_M);
    const stations = Array.from({ length: count + 1 }, (_, i) => (total * i) / count);
    const centres = offsetLine(line, stations, 0);
    const rights = offsetLine(line, stations, 1);
    // Index 0 left, 1 right (of the travel direction; positive offsets are to the right).
    const room = [new Float64Array(count + 1), new Float64Array(count + 1)];
    stations.forEach((_, i) => {
      const c = centres[i]!;
      const n = { x: rights[i]!.x - c.x, y: rights[i]!.y - c.y };
      const inside = ringIndex.search(c.x, c.y, c.x, c.y).some((k) => pointInPolygon(c, rings[k]!));
      room[0]![i] = inside ? 0 : ray(c, { x: -n.x, y: -n.y });
      room[1]![i] = inside ? 0 : ray(c, n);
    });
    // Building corners beside the road, at the sample nearest them.
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    for (const k of cornerIndex.search(
      Math.min(...xs) - SIDE_ROOM_CAP_M,
      Math.min(...ys) - SIDE_ROOM_CAP_M,
      Math.max(...xs) + SIDE_ROOM_CAP_M,
      Math.max(...ys) + SIDE_ROOM_CAP_M,
    )) {
      const v = corners[k]!;
      const near = nearestOnPolyline(points, v);
      if (near.away >= SIDE_ROOM_CAP_M || near.along <= 0 || near.along >= total) continue;
      const i = Math.round(near.along / (total / count));
      const c = centres[i]!;
      const side = (v.x - c.x) * (rights[i]!.x - c.x) + (v.y - c.y) * (rights[i]!.y - c.y) > 0;
      const profile = room[side ? 1 : 0]!;
      profile[i] = Math.min(profile[i]!, near.away);
    }
    const sides = room.map((profile) => {
      if (profile.every((r) => r >= SIDE_ROOM_CAP_M)) return undefined;
      return simplify(stations.map((s, i): [number, number] => [s, profile[i]!])).map(
        ([s, r]): [number, number] => [Math.round(s * 10) / 10, Math.floor(r * 10) / 10],
      );
    });
    if (sides[0] || sides[1])
      road.sideRoomM = {
        ...(sides[0] && { left: sides[0] }),
        ...(sides[1] && { right: sides[1] }),
      };
  }
}

/** Douglas-Peucker on a profile, within `TOLERANCE_M` of each sample; the ends stay. */
function simplify(profile: [number, number][]): [number, number][] {
  const keep = new Uint8Array(profile.length);
  keep[0] = keep[profile.length - 1] = 1;
  const stack: [number, number][] = [[0, profile.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [sa, ra] = profile[a]!,
      [sb, rb] = profile[b]!;
    let worst = -1,
      at = -1;
    for (let i = a + 1; i < b; i++) {
      const [s, r] = profile[i]!;
      const off = Math.abs(r - (ra + ((rb - ra) * (s - sa)) / (sb - sa)));
      if (off > worst) {
        worst = off;
        at = i;
      }
    }
    if (worst > TOLERANCE_M) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return profile.filter((_, i) => keep[i]);
}
