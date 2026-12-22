import { areaD, booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import Flatbush from 'flatbush';
import {
  cumulativeLengths,
  headingAtDistance,
  pointAtDistance,
  prepareRing,
  nearestOnPolyline,
  pointInPolygon,
  polylineCrossings,
  segmentDistance,
  type PreparedRing,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { City, ParkingFacility } from '../schema';
import { gradeProfiles, laneHeightAt, levelClearanceM } from './heights';
import { circulationBlockers } from './lot-paths';
import type { CLot, CStall, CompiledCity } from './types';

const closed = (ring: Vec2[]) => [...ring, ring[0]!];

/** TASK-432: the step a lot-interior junction's first bay slides towards its corner. */
const SLIDE_M = 0.25;

/** A body's outline: its middle `pose`, its heading, its length and width. */
export function bodyQuad(
  pose: Vec2 & { heading: number },
  body: { lengthM: number; widthM: number },
): Vec2[] {
  const c = Math.cos(pose.heading),
    s = Math.sin(pose.heading);
  return [
    [1, 1],
    [1, -1],
    [-1, -1],
    [-1, 1],
  ].map(([l, w]) => ({
    x: pose.x + (c * l! * body.lengthM - s * w! * body.widthM) / 2,
    y: pose.y + (s * l! * body.lengthM + c * w! * body.widthM) / 2,
  }));
}

/** How deep two convex outlines overlap (separating axes): the least shift that parts them, at
 * most 0 when they are apart. */
export function overlapDepth(a: readonly Vec2[], b: readonly Vec2[]): number {
  let least = Infinity;
  for (const ring of [a, b])
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i]!,
        q = ring[(i + 1) % ring.length]!;
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      if (length < 1e-9) continue;
      const nx = (q.y - p.y) / length,
        ny = (p.x - q.x) / length;
      let minA = Infinity,
        maxA = -Infinity,
        minB = Infinity,
        maxB = -Infinity;
      for (const v of a) {
        const d = v.x * nx + v.y * ny;
        minA = Math.min(minA, d);
        maxA = Math.max(maxA, d);
      }
      for (const v of b) {
        const d = v.x * nx + v.y * ny;
        minB = Math.min(minB, d);
        maxB = Math.max(maxB, d);
      }
      least = Math.min(least, maxA - minB, maxB - minA);
      if (least <= 0) return least;
    }
  return least;
}

/** TASK-503: the largest body that parks in a bay (the simulation's van) and the one that drives
 * through a car park past it. */
const VAN_BODY = { lengthM: 5.5, widthM: 2 };
/** A body may touch another's outline; this is rounding, not reach. */
const TOUCH_M = 0.02;

/**
 * TASK-503: where a van's body stands while it drives a bend of a lane or movement near `box`:
 * front on the path, rear a body length back along it, so on a tight corner the body cuts the
 * chord. Only the stretches whose body leaves the path's own band are kept (a straight one lies
 * in the lane, which the road surface already keeps bays off). `grade` filters by level.
 */
/** TASK-523: the movements' and lanes' boxes, so `bendBodies` looks only at those near a lot
 * (Lübeck's region scanned every movement for every lot). Items 0 to m - 1 are the movements. */
function pathIndex(compiled: CompiledCity) {
  // Traffic cells, phase 4: a part of a city (`cell-parking.ts`) has gaps, which keep their slots.
  const { movements, lanes } = compiled;
  const lines: (readonly Vec2[])[] = [];
  for (let i = 0; i < movements.length; i++)
    lines.push(i in movements ? movements[i]!.polyline : []);
  for (let i = 0; i < lanes.length; i++) lines.push(i in lanes ? lanes[i]!.polyline : []);
  const index = new Flatbush(Math.max(1, lines.length));
  for (const line of lines) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of line) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    // An empty line never passes `inBox`; it keeps its slot.
    if (minX > maxX) index.add(Infinity, Infinity, Infinity, Infinity);
    else index.add(minX, minY, maxX, maxY);
  }
  if (!lines.length) index.add(Infinity, Infinity, Infinity, Infinity);
  index.finish();
  return index;
}

function bendBodies(
  compiled: CompiledCity,
  box: { minX: number; minY: number; maxX: number; maxY: number },
  level: (lane: number, node: number) => boolean,
  index: Flatbush,
): { quad: Vec2[]; at: Vec2 }[] {
  const reach = VAN_BODY.lengthM + 2;
  // In index order: the movements, then the lanes, as a scan of both would find them.
  const near = index
    .search(box.minX - reach, box.minY - reach, box.maxX + reach, box.maxY + reach)
    .sort((a, b) => a - b);
  const moves = compiled.movements.length;
  const inBox = (line: readonly Vec2[]) =>
    line.some(
      (p) =>
        p.x >= box.minX - reach &&
        p.x <= box.maxX + reach &&
        p.y >= box.minY - reach &&
        p.y <= box.maxY + reach,
    );
  const paths: Vec2[][] = [];
  for (const i of near) {
    if (i >= moves) break;
    const m = compiled.movements[i]!;
    if (m.lengthM <= 0.01 || !inBox(m.polyline) || !level(-1, m.node)) continue;
    const from = compiled.lanes[m.fromLane]!,
      to = compiled.lanes[m.toLane]!;
    // The body length before the movement on its lane, and after it on the next.
    const tail = from.polyline.filter(
      (_, i) => from.cumulative[i]! >= from.lengthM - VAN_BODY.lengthM,
    );
    const head = to.polyline.filter((_, i) => to.cumulative[i]! <= VAN_BODY.lengthM);
    paths.push([
      pointAtDistance(from.polyline, from.cumulative, Math.max(0, from.lengthM - VAN_BODY.lengthM)),
      ...tail.slice(0, -1),
      ...m.polyline,
      ...head.slice(1),
      pointAtDistance(to.polyline, to.cumulative, Math.min(to.lengthM, VAN_BODY.lengthM)),
    ]);
  }
  for (const i of near) {
    if (i < moves) continue;
    const lane = compiled.lanes[i - moves]!;
    if (lane.polyline.length > 2 && inBox(lane.polyline) && level(lane.idx, -1))
      paths.push(lane.polyline);
  }
  const bodies: { quad: Vec2[]; at: Vec2 }[] = [];
  for (const path of paths) {
    const cumulative = cumulativeLengths(path),
      length = cumulative.at(-1)!;
    for (let s = VAN_BODY.lengthM; s <= length + 1e-9; s += 0.25) {
      const front = pointAtDistance(path, cumulative, s),
        rear = pointAtDistance(path, cumulative, s - VAN_BODY.lengthM);
      // Straight between rear and front: the body lies in the path's band.
      let bent = false;
      for (let t = s - VAN_BODY.lengthM + 0.5; t < s && !bent; t += 0.5)
        bent = segmentDistance(pointAtDistance(path, cumulative, t), rear, front) > 0.05;
      if (!bent) continue;
      const at = { x: (front.x + rear.x) / 2, y: (front.y + rear.y) / 2 };
      bodies.push({
        at,
        quad: bodyQuad(
          { ...at, heading: Math.atan2(front.y - rear.y, front.x - rear.x) },
          VAN_BODY,
        ),
      });
    }
  }
  return bodies;
}

function overlaps(a: PreparedRing, b: PreparedRing): boolean {
  if (
    a.box.maxX <= b.box.minX ||
    b.box.maxX <= a.box.minX ||
    a.box.maxY <= b.box.minY ||
    b.box.maxY <= a.box.minY
  )
    return false;
  // Coincident footprints have no boundary strictly inside the other polygon.
  return (
    booleanOpD(ClipType.Intersection, [a.ring], [b.ring], FillRule.EvenOdd, 4).reduce(
      (sum, ring) => sum + Math.abs(areaD(ring)),
      0,
    ) > 0.001
  );
}

/** The lots of `city`, in the order their bays are placed. */
export const lotSources = (city: City) =>
  Object.values(city.parking ?? {})
    .filter((lot) => lot.kind === 'lot')
    .sort((a, b) => a.id.localeCompare(b.id));

/** The grid `generateStalls` keeps the accepted bays in (metres a side): a lot tests the bays of
 * another only where their boxes share a cell of it (`lotGroups`). */
/** Traffic cells, phase 4: the lots as `generateStalls` lists them with their aisles alone, which
 * is all the stops read of them (`./crossings`' `aisleRoads`), before their bays are placed. */
export const lotAisles = (city: City): CLot[] =>
  lotSources(city).map((lot) => ({ aisles: lot.aisles ?? [] }) as CLot);

const OCCUPIED_CELL_M = 8;

/** Derived bays; lots without mapped aisles use a regular layout without inventing roads.
 * Traffic cells, phase 4: `given` holds lots placed elsewhere (`placeStalls` on whole groups of
 * `lotGroups`), which the rest do not touch. */
export function generateStalls(
  city: City,
  compiled: CompiledCity,
  given?: ReadonlyMap<string, CLot>,
): CLot[] {
  const lots = lotSources(city);
  const placed = new Map(
    placeStalls(
      city,
      compiled,
      lots.filter((lot) => !given?.has(lot.id)),
    ).map((lot) => [lot.id, lot]),
  );
  return lots.map((lot) => given?.get(lot.id) ?? placed.get(lot.id)!);
}

/** Traffic cells, phase 4: the lots in groups whose bays never meet another group's: a bay stands
 * inside its lot's shape, so two lots whose boxes (with a metre's margin) share no cell of the
 * grid of accepted bays never test each other's. Each group in placing order, the groups by their
 * first lot. */
export function lotGroups(city: City): string[][] {
  const lots = lotSources(city);
  const parent = lots.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  const first = new Map<string, number>();
  lots.forEach((lot, i) => {
    if (lot.shape?.kind !== 'polygon') return;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of lot.shape.ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    const cell = (v: number) => Math.floor(v / OCCUPIED_CELL_M);
    for (let x = cell(minX - 1); x <= cell(maxX + 1); x++)
      for (let y = cell(minY - 1); y <= cell(maxY + 1); y++) {
        const key = `${x},${y}`;
        const other = first.get(key);
        if (other === undefined) first.set(key, i);
        else parent[root(i)] = root(other);
      }
  });
  const groups = new Map<number, string[]>();
  lots.forEach((lot, i) => {
    const group = groups.get(root(i));
    if (group) group.push(lot.id);
    else groups.set(root(i), [lot.id]);
  });
  return [...groups.values()];
}

/** Traffic cells, phase 4: what `placeStalls` reads of the network for any lot, worked out once
 * for any number of calls: the road surfaces and junction outlines bays keep off, the grade
 * profiles, and the bends' paths (`pathIndex`, when first asked for). */
export interface StallGround {
  obstacles: { ring: PreparedRing; layer: number; road: number; node: number }[];
  obstacleIndex: Flatbush;
  profiles: ReturnType<typeof gradeProfiles>;
  paths?: Flatbush;
}

export function stallGround(city: City, compiled: CompiledCity): StallGround {
  // Traffic cells, phase 4: by `forEach`, which passes over the gaps of a part of a city.
  const sources: { ring: Vec2[]; layer: number; road: number; node: number }[] = [];
  compiled.roads.forEach((road) =>
    sources.push({
      ring: road.surface,
      layer:
        city.roads[road.id]!.layer ??
        Math.min(
          city.nodes[city.roads[road.id]!.from]!.layer,
          city.nodes[city.roads[road.id]!.to]!.layer,
        ),
      road: road.idx,
      node: -1,
    }),
  );
  compiled.nodes.forEach((node) =>
    sources.push({
      ring: node.outline,
      layer: city.nodes[node.id]!.layer,
      road: -1,
      node: node.idx,
    }),
  );
  const obstacles = sources
    .filter(({ ring }) => ring.length >= 3)
    .map(({ ring, ...rest }) => ({ ring: prepareRing(closed(ring)), ...rest }));
  const obstacleIndex = new Flatbush(Math.max(1, obstacles.length));
  for (const {
    ring: { box },
  } of obstacles)
    obstacleIndex.add(box.minX, box.minY, box.maxX, box.maxY);
  if (!obstacles.length) obstacleIndex.add(0, 0, 0, 0);
  obstacleIndex.finish();
  return { obstacles, obstacleIndex, profiles: gradeProfiles(compiled) };
}

/** The bays of `lots` (each its `CLot`, in order), placed in turn on one grid of accepted bays;
 * `ground` from `stallGround` of the same city. */
export function placeStalls(
  city: City,
  compiled: CompiledCity,
  lots: readonly ParkingFacility[],
  ground?: StallGround,
): CLot[] {
  if (!lots.length) return [];
  const { obstacles, obstacleIndex, profiles } = (ground ??= stallGround(city, compiled));
  // Stalls go in as they are accepted, so later candidates only test the bays in their cells.
  const occupied = new Map<string, { ring: PreparedRing; layer: number | undefined }[]>();
  function* cells({ box }: PreparedRing) {
    const cellM = OCCUPIED_CELL_M;
    const x0 = Math.floor(box.minX / cellM),
      y0 = Math.floor(box.minY / cellM);
    const columns = Math.floor(box.maxX / cellM) - x0,
      rows = Math.floor(box.maxY / cellM) - y0;
    for (let col = 0; col <= columns; col++)
      for (let row = 0; row <= rows; row++) yield `${x0 + col},${y0 + row}`;
  }
  const occupy = (ring: PreparedRing, layer: number | undefined) => {
    const bay = { ring, layer };
    for (const key of cells(ring)) {
      const bucket = occupied.get(key);
      if (bucket) bucket.push(bay);
      else occupied.set(key, [bay]);
    }
  };
  /**
   * TASK-190: a road of another grade overhead of a bay (a ramp, whose height varies along the
   * bay) less than `levelClearanceM` above the bay's own surface, which is its aisle's at the
   * bay: no car fits under it, and a bay under its ground end sits on the road itself.
   */
  const overhead = (
    obstacle: (typeof obstacles)[number],
    corners: Vec2[],
    position: Vec2,
    aisle: number,
  ) => {
    const base = laneHeightAt(compiled, { road: aisle }, position);
    const heights =
      obstacle.node >= 0
        ? [profiles.nodes[obstacle.node]!]
        : [...corners, position].map((p) => laneHeightAt(compiled, { road: obstacle.road }, p));
    return Math.min(...heights) - base < levelClearanceM && Math.max(...heights) >= base;
  };
  return lots.map((lot) => {
    const stalls: CStall[] = [];
    const result: CLot = {
      id: lot.id,
      entries: lot.entries ?? [],
      aisles: lot.aisles ?? [],
      stalls,
      stallCount: 0,
    };
    if (lot.shape?.kind !== 'polygon') return result;
    const shape = lot.shape.ring;
    const boundary = prepareRing(closed(shape));
    const layers = new Set((lot.aisles ?? []).map((id) => city.roads[id]?.layer));
    // An aisle establishes the lot's grade. Without a single known grade, retain
    // every obstruction; no deck/ground separation is guessed for old files.
    const layer = layers.size === 1 ? [...layers][0] : undefined;
    const sameGrade = (other: number | undefined) =>
      layer === undefined || other === undefined || layer === other;
    const taken = (candidate: PreparedRing) => {
      for (const cell of cells(candidate))
        if (occupied.get(cell)?.some((o) => sameGrade(o.layer) && overlaps(candidate, o.ring)))
          return true;
      return false;
    };
    const { minX, minY, maxX, maxY } = boundary.box;
    const nearby = obstacles.length
      ? obstacleIndex.search(minX, minY, maxX, maxY).map((i) => obstacles[i]!)
      : [];
    const above = nearby.filter((o) => !sameGrade(o.layer));
    // TASK-503: a bay stands clear of the bodies that drive the bends near it at its level.
    const bends = bendBodies(
      compiled,
      boundary.box,
      (lane, node) =>
        sameGrade(
          lane >= 0
            ? (city.roads[compiled.roads[compiled.lanes[lane]!.road]!.id]!.layer ??
                city.nodes[compiled.nodes[compiled.roads[compiled.lanes[lane]!.road]!.from]!.id]!
                  .layer)
            : city.nodes[compiled.nodes[node]!.id]!.layer,
        ),
      (ground.paths ??= pathIndex(compiled)),
    );
    const local = [
      ...nearby.filter((o) => sameGrade(o.layer)).map((o) => o.ring),
      ...(lot.exclusions ?? [])
        .map((ring) => prepareRing(closed(ring)))
        .filter(
          ({ box }) => box.minX <= maxX && box.maxX >= minX && box.minY <= maxY && box.maxY >= minY,
        ),
    ];
    // TASK-523: only the lot's entries and its aisles' ends can qualify; those nodes, in index
    // order, not every node of the city per lot.
    const ends = new Set<number>();
    for (const id of [
      ...(lot.entries ?? []),
      ...(lot.aisles ?? []).flatMap((r) =>
        city.roads[r] ? [city.roads[r].from, city.roads[r].to] : [],
      ),
    ]) {
      const at = compiled.index.node.get(id);
      if (at !== undefined) ends.add(at);
    }
    const junctions = [...ends]
      .sort((a, b) => a - b)
      .map((i) => compiled.nodes[i]!)
      .filter(
        (node) =>
          (lot.entries ?? []).includes(node.id) ||
          new Set(
            (lot.aisles ?? [])
              .filter((r) => city.roads[r]?.from === node.id || city.roads[r]?.to === node.id)
              .map((r) => city.roads[r]!.streetGroupId ?? r),
          ).size > 1,
      );
    // TASK-432: a junction inside the lot is one of its own aisles (or its drive): its outline,
    // with the aisle's small curb (`LOT_CURB_RADIUS_M`), is the clearance, and bays stand up to
    // its corners. An aisle cut at a private drive's kerb inside the lot has no outline there;
    // the drive's surface is the clearance. Where the lot meets the street, and at an aisle's
    // dead end, six metres stay.
    const inner = new Set(junctions.filter((node) => node.lotInterior).map((n) => n.idx));
    const kept = junctions.filter((node) => !inner.has(node.idx));
    // The bays of an aisle with such a junction at an end, and those within six metres of it.
    const rows = new Set<CStall>(),
      corner = new Set<CStall>();
    const seen = new Set<string>();
    for (const id of [...(lot.aisles ?? [])].sort()) {
      const road = city.roads[id];
      if (!road) continue;
      const key = road.streetGroupId ?? id;
      if (seen.has(key)) continue;
      seen.add(key);
      const paired = (lot.aisles ?? [])
        .map((r) => city.roads[r]!)
        .filter(
          (r) => r && r.id !== id && road.streetGroupId && r.streetGroupId === road.streetGroupId,
        );
      const width = road.lanes.reduce((sum, lane) => sum + lane.widthM, 0);
      const reverse = paired[0];
      const reverseWidth = reverse?.lanes.reduce((sum, lane) => sum + lane.widthM, 0) ?? 0;
      const left = Math.min(
        road.lateralOffsetM - width / 2,
        reverse ? -reverse.lateralOffsetM - reverseWidth / 2 : Infinity,
      );
      const right = Math.max(
        road.lateralOffsetM + width / 2,
        reverse ? -reverse.lateralOffsetM + reverseWidth / 2 : -Infinity,
      );
      const angle = !paired.length && width <= 4 ? Math.PI / 3 : Math.PI / 2;
      const pitch = 2.5 / Math.sin(angle);
      const cumulative = cumulativeLengths(road.centerline);
      const length = cumulative.at(-1)!;
      const clear = (node: string) => (inner.has(compiled.index.node.get(node) ?? -1) ? 0 : 6);
      const [startM, endM] = [clear(road.from), clear(road.to)];
      // From a lot-interior junction the first bay slides up to its corner, `SLIDE_M` at a
      // time, and the row goes on from it; elsewhere the six-metre grid stays.
      const slide = startM === 0;
      const first = slide ? pitch / 2 : 6 + pitch / 2;
      const place = (side: number, s: number) => {
        const p = pointAtDistance(road.centerline, cumulative, s);
        const tangent = headingAtDistance(road.centerline, cumulative, s);
        const heading = tangent + side * angle;
        const along = { x: Math.cos(heading), y: Math.sin(heading) };
        const across = { x: -along.y, y: along.x };
        const normal = { x: -Math.sin(tangent), y: Math.cos(tangent) };
        const offset =
          (side < 0 ? left : right) +
          side * (2.5 * Math.sin(angle) + 1.25 * Math.abs(Math.cos(angle)) + 0.2);
        const position = { x: p.x + normal.x * offset, y: p.y + normal.y * offset };
        const corners = [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ].map(([l, w]) => ({
          x: position.x + l! * 2.5 * along.x + w! * 1.25 * across.x,
          y: position.y + l! * 2.5 * along.y + w! * 1.25 * across.y,
        }));
        const outside = booleanOpD(ClipType.Difference, [corners], [shape], FillRule.EvenOdd, 4);
        if (outside.reduce((sum, ring) => sum + Math.abs(areaD(ring)), 0) > 0.001) return false;
        const candidate = prepareRing(closed(corners));
        if (
          local.some((obstacle) => overlaps(candidate, obstacle)) ||
          taken(candidate) ||
          above.some(
            (o) =>
              overlaps(candidate, o.ring) &&
              overhead(o, corners, position, compiled.index.road.get(id)!),
          )
        )
          return false;
        // TASK-503: TASK-447 H in a car park: no parked body in what a body driving past
        // sweeps, also where it turns a tight lot corner and cuts it (TASK-432's 1.5 m curbs).
        const parked = bodyQuad({ ...position, heading }, VAN_BODY);
        if (
          bends.some(
            ({ quad, at }) =>
              Math.hypot(at.x - position.x, at.y - position.y) < VAN_BODY.lengthM + 0.5 &&
              overlapDepth(parked, quad) > TOUCH_M,
          )
        )
          return false;
        // Keep the entire bay, rather than just its centre, six metres from junctions.
        if (
          kept.some(
            (node) =>
              pointInPolygon(node.pos, closed(corners)) ||
              nearestOnPolyline(closed(corners), node.pos).away < 6,
          )
        )
          return false;
        occupy(candidate, layer);
        const stall: CStall = {
          layout: angle < Math.PI / 2 ? 'angled' : 'perpendicular',
          access: p,
          position,
          heading,
          widthM: 2.5,
          lengthM: 5,
          aisleRoad: id,
          positionM: s,
          corners,
        };
        stalls.push(stall);
        if (startM === 0 || endM === 0) rows.add(stall);
        if (
          junctions.some(
            (node) =>
              inner.has(node.idx) &&
              (pointInPolygon(node.pos, closed(corners)) ||
                nearestOnPolyline(closed(corners), node.pos).away < 6),
          )
        )
          corner.add(stall);
        return true;
      };
      for (const side of [-1, 1]) {
        let placed = false;
        for (let s = first; s <= length - endM - pitch / 2;) {
          const ok = place(side, s);
          s += ok || placed || !slide || s >= 6 + pitch / 2 ? pitch : SLIDE_M;
          placed ||= ok;
        }
      }
    }
    const throatsOnly =
      (lot.aisles ?? []).length > 0 &&
      lot.aisles!.every((id) => {
        const road = city.roads[id];
        if (!road) return false;
        const lengths = cumulativeLengths(road.centerline);
        const cuts = [
          ...lengths,
          ...polylineCrossings(road.centerline, closed(shape)).map((c) => c.alongA),
        ].sort((a, b) => a - b);
        return cuts
          .slice(1)
          .every(
            (end, i) =>
              end - cuts[i]! < 1e-6 ||
              !pointInPolygon(
                pointAtDistance(road.centerline, lengths, (end + cuts[i]!) / 2),
                closed(shape),
                0,
              ),
          );
      });
    if (!lot.aisles?.length || (!stalls.length && throatsOnly)) {
      const throats = (lot.mappedPortals ?? []).map((portal) => {
        const road = city.roads[portal.aisleRoadId]!;
        const line = portal.direction === 'in' ? road.centerline : road.centerline.toReversed();
        const end = line.at(-1)!,
          previous = line.at(-2)!;
        const length = Math.hypot(end.x - previous.x, end.y - previous.y);
        const dx = (end.x - previous.x) / length,
          dy = (end.y - previous.y) / length;
        const width = road.lanes.reduce((sum, lane) => sum + lane.widthM, 0) / 2 + 0.5;
        return prepareRing(
          closed([
            { x: end.x - dy * width, y: end.y + dx * width },
            { x: end.x + dx * 12 - dy * width, y: end.y + dy * 12 + dx * width },
            { x: end.x + dx * 12 + dy * width, y: end.y + dy * 12 - dx * width },
            { x: end.x + dy * width, y: end.y - dx * width },
          ]),
        );
      });
      const edges = shape.map((a, i) => ({ a, b: shape[(i + 1) % shape.length]! }));
      edges.sort(
        (a, b) =>
          Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y) - Math.hypot(a.b.x - a.a.x, a.b.y - a.a.y),
      );
      const edge = edges[0]!;
      const axis = Math.atan2(edge.b.y - edge.a.y, edge.b.x - edge.a.x);
      let best: CStall[] = [];
      let bestPaths: Vec2[][] = [];
      // Try both bay orientations: a shallow lot may only fit longitudinal parking.
      for (const heading of [axis, axis + Math.PI / 2]) {
        const attempt: CStall[] = [];
        const u = { x: Math.cos(heading), y: Math.sin(heading) },
          v = { x: -u.y, y: u.x };
        const us = shape.map((p) => p.x * u.x + p.y * u.y),
          vs = shape.map((p) => p.x * v.x + p.y * v.y);
        const minU = Math.min(...us),
          maxU = Math.max(...us),
          minV = Math.min(...vs),
          maxV = Math.max(...vs);
        const paths: Vec2[][] = [];
        const at = (x: number, y: number) => ({ x: x * u.x + y * v.x, y: x * u.y + y * v.y });
        const gaps = new Set<number>();
        const shallow = maxV - minV < 8 || maxU - minU < 12.5;
        for (
          let row = 0, y = minV + (shallow ? 2.5 : 8);
          y + 2.5 <= maxV + 1e-8;
          row++, y += row % 2 === 1 ? 5 : 11
        ) {
          const facing = row % 2 === 0 ? 1 : -1;
          const gap = y - facing * 5.5;
          for (
            let x = minU + (shallow ? 1.25 : 6.25);
            x + (shallow ? 1.25 : 6.25) <= maxU + 1e-8;
            x += 2.5
          ) {
            const position = { x: x * u.x + y * v.x, y: x * u.y + y * v.y };
            const corners = [
              [-1, -1],
              [1, -1],
              [1, 1],
              [-1, 1],
            ].map(([w, l]) => ({
              x: position.x + w! * 1.25 * u.x + l! * 2.5 * v.x,
              y: position.y + w! * 1.25 * u.y + l! * 2.5 * v.y,
            }));
            if (
              booleanOpD(ClipType.Difference, [corners], [shape], FillRule.EvenOdd, 4).reduce(
                (sum, ring) => sum + Math.abs(areaD(ring)),
                0,
              ) > 0.001
            )
              continue;
            const candidate = prepareRing(closed(corners));
            if (
              local.some((o) => overlaps(candidate, o)) ||
              throats.some((o) => overlaps(candidate, o)) ||
              taken(candidate) ||
              above.some(
                (o) =>
                  overlaps(candidate, o.ring) &&
                  overhead(o, corners, position, compiled.index.road.get(lot.aisles![0]!)!),
              )
            )
              continue;
            attempt.push({
              access: at(x, gap),
              position,
              heading: heading + (facing * Math.PI) / 2,
              widthM: 2.5,
              lengthM: 5,
              aisleRoad: lot.connectors[0]?.roadId ?? '',
              positionM: lot.connectors[0]?.positionM ?? 0,
              corners,
            });
            gaps.add(gap);
          }
        }
        const ys = [...gaps].sort((a, b) => a - b);
        for (const y of ys) paths.push([at(minU + 3, y), at(maxU - 3, y)]);
        if (ys.length > 1)
          for (const x of [minU + 3, maxU - 3]) paths.push([at(x, ys[0]!), at(x, ys.at(-1)!)]);
        if (attempt.length > best.length) {
          best = attempt;
          bestPaths = paths;
        }
      }
      for (const stall of best) {
        stalls.push(stall);
        occupy(prepareRing(closed(stall.corners)), layer);
      }
      result.aislePaths = bestPaths;
    }
    // Such bays must not cut a bay or an entry off (`circulationBlockers`): Sindelfingen's
    // courtyard lot is entered through a building passage beside one of its own junctions, and
    // a small Lübeck lot over a long link that a row from its inner corner would cross.
    const blockers = circulationBlockers(city, compiled, result, stalls, rows, corner);
    if (blockers.size) result.stalls = stalls.filter((stall) => !blockers.has(stall));
    result.stallCount = result.stalls.length;
    return result;
  });
}
