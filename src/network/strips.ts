import {
  cumulativeLengths,
  headingAtDistance,
  nearestOnPolyline,
  pointAtDistance,
  polylineLength,
  polylineCrossings,
  pointInPolygon,
  prepareRing,
} from '../geo/polyline';
import type { City, ParkingFacility, ParkingLayout, Road, WalkLink } from '../schema';
import type { Vec2 } from '../geo/vec2';
import { areaD, booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import Flatbush from 'flatbush';
import { crossingSpan } from './crossings';
import { gradeProfiles, laneHeightAt, levelClearanceM } from './heights';
import type { CLane, CompiledCity, CParking, CParkingSpace, CStrip } from './types';

const stripsByRoad = new WeakMap<
  CompiledCity,
  { strips: readonly CStrip[]; count: number; byRoad: Map<string, CStrip[]> }
>();
/** TASK-523: a road's parking strips on one side, in the city's order: indexed once per city
 * (again if strips were added since) rather than filtered from every strip per road. Callers
 * never change the list. */
export function stripsOn(city: CompiledCity, road: number, side: 'left' | 'right'): CStrip[] {
  const strips = city.strips ?? [];
  let found = stripsByRoad.get(city);
  if (!found || found.strips !== strips || found.count !== strips.length) {
    const byRoad = new Map<string, CStrip[]>();
    for (const strip of strips) {
      const key = `${strip.road}:${strip.side}`;
      if (!byRoad.has(key)) byRoad.set(key, []);
      byRoad.get(key)!.push(strip);
    }
    stripsByRoad.set(city, (found = { strips, count: strips.length, byRoad }));
  }
  return found.byRoad.get(`${road}:${side}`) ?? [];
}

export const stripPitch = (layout: ParkingLayout) =>
  layout === 'parallel' ? 5.5 : layout === 'angled' ? 2.8 : 2.5;
export const stripWidth = (layout: ParkingLayout) =>
  layout === 'parallel' ? 2 : layout === 'angled' ? 4.5 : 5;

function bandPolygon(
  road: Road,
  lane: CLane,
  side: 'left' | 'right',
  fromM: number,
  toM: number,
  width: number,
) {
  const cumulative = cumulativeLengths(road.centerline),
    sign = side === 'left' ? -1 : 1;
  const stations = [fromM];
  for (let s = fromM + 2; s < toM; s += 2) stations.push(s);
  stations.push(toM);
  const edge = (offset: number) =>
    stations.map((station) => {
      const s = nearestOnPolyline(
        lane.polyline,
        pointAtDistance(road.centerline, cumulative, station),
      ).along;
      const p = pointAtDistance(lane.polyline, lane.cumulative, s),
        h = headingAtDistance(lane.polyline, lane.cumulative, s);
      return { x: p.x - Math.sin(h) * offset, y: p.y + Math.cos(h) * offset };
    });
  return [...edge((sign * lane.widthM) / 2), ...edge(sign * (lane.widthM / 2 + width)).reverse()];
}

/** TASK-447: the bodies that park in a bay, the design car and the largest, a van (the
 * simulation's `vehicleClasses`). */
const CAR_BODY = { lengthM: 4.5, widthM: 1.8 },
  VAN_BODY = { lengthM: 5.5, widthM: 2 };
/** A bay body may touch a lane's edge; this is rounding, not reach. */
const TOUCH_M = 0.02;

/** Lane and movement segments, each with its band's half width and level (a road or a node). */
interface DrivenSegments {
  index: Flatbush;
  /** ax, ay, bx, by, half width per segment. */
  geometry: Float64Array;
  /** The road (>= 0) or node (-1 - idx) of each segment's band. */
  level: Int32Array;
  /** 1: the band's first segment, 2: its last. */
  ends: Uint8Array;
}
const drivenSegments = new WeakMap<CompiledCity, DrivenSegments>();

/** TASK-523: drops the segments `drivenReachM` kept for `compiled` (80 MB on the Lübeck region). */
export function forgetDrivenSegments(compiled: CompiledCity): void {
  drivenSegments.delete(compiled);
}

function segmentsOf(compiled: CompiledCity): DrivenSegments {
  const cached = drivenSegments.get(compiled);
  if (cached) return cached;
  const bands = [
    ...compiled.lanes.flatMap((l) =>
      l.allowed.length ? [{ polyline: l.polyline, halfM: l.widthM / 2, level: l.road }] : [],
    ),
    ...compiled.movements.flatMap((m) =>
      m.lengthM > 0.01
        ? [
            {
              polyline: m.polyline,
              halfM: compiled.lanes[m.fromLane]!.widthM / 2,
              level: -1 - m.node,
            },
          ]
        : [],
    ),
  ];
  const count = bands.reduce((n, b) => n + b.polyline.length - 1, 0);
  const index = new Flatbush(Math.max(1, count));
  const geometry = new Float64Array(count * 5),
    level = new Int32Array(count),
    ends = new Uint8Array(count);
  let k = 0;
  for (const { polyline, halfM, level: at } of bands)
    for (let i = 1; i < polyline.length; i++, k++) {
      const a = polyline[i - 1]!,
        b = polyline[i]!;
      geometry.set([a.x, a.y, b.x, b.y, halfM], k * 5);
      level[k] = at;
      ends[k] = (i === 1 ? 1 : 0) | (i === polyline.length - 1 ? 2 : 0);
      index.add(
        Math.min(a.x, b.x) - halfM,
        Math.min(a.y, b.y) - halfM,
        Math.max(a.x, b.x) + halfM,
        Math.max(a.y, b.y) + halfM,
      );
    }
  if (!count) index.add(0, 0, 0, 0);
  index.finish();
  const segments = { index, geometry, level, ends };
  drivenSegments.set(compiled, segments);
  return segments;
}

/** TASK-447: how deep a bay body whose middle is `pose` reaches into the driven strip of a lane or a
 * movement (a movement at its lane's width) at the level of `lane`, the bay's own lane included. A
 * band whose surface lies `levelClearanceM` or more above or below the bay's, or on another grade
 * more than 0.5 m away or without a node in common, is another level (a bridge whose ramp the height
 * profile brings nearer than its deck). Past a band's ends the next lane or movement is the band. */
export function drivenReachM(
  compiled: CompiledCity,
  pose: Vec2 & { heading: number },
  lane: CLane,
  body = VAN_BODY,
): number {
  const { index, geometry, level, ends } = segmentsOf(compiled);
  const { lengthM, widthM } = body;
  const cos = Math.cos(pose.heading),
    sin = Math.sin(pose.heading);
  // The deepest point of a box in a band lies on its outline.
  const points: Vec2[] = [];
  const along = Math.ceil(lengthM / 0.5),
    across = Math.ceil(widthM / 0.5);
  for (let i = 0; i <= along; i++)
    for (let j = 0; j <= across; j++) {
      if (i > 0 && i < along && j > 0 && j < across) continue;
      const a = (i / along - 0.5) * lengthM,
        b = (j / across - 0.5) * widthM;
      points.push({ x: pose.x + cos * a - sin * b, y: pose.y + sin * a + cos * b });
    }
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const own = laneHeightAt(compiled, lane, pose);
  const nodes = gradeProfiles(compiled).nodes;
  const road = compiled.roads[lane.road]!;
  const apart = new Map<number, boolean>();
  let reach = 0;
  for (const k of index.search(
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
  )) {
    const at = level[k]!;
    let away = apart.get(at);
    if (away === undefined) {
      const other = at >= 0 ? compiled.roads[at]! : undefined;
      const height = other ? laneHeightAt(compiled, { road: at }, pose) : nodes[-1 - at]!;
      const grade = other ? other.grade : compiled.nodes[-1 - at]!.grade;
      const joined = other
        ? [other.from, other.to].some((n) => n === road.from || n === road.to)
        : -1 - at === road.from || -1 - at === road.to;
      // Another deck, also where the profiles ramp nearer than the clearance (TASK-447's measure).
      away =
        Math.abs(height - own) >= levelClearanceM ||
        (grade !== road.grade && (Math.abs(height - own) > 0.5 || !joined));
      apart.set(at, away);
    }
    if (away) continue;
    const ax = geometry[k * 5]!,
      ay = geometry[k * 5 + 1]!,
      dx = geometry[k * 5 + 2]! - ax,
      dy = geometry[k * 5 + 3]! - ay,
      half = geometry[k * 5 + 4]!;
    const squared = dx * dx + dy * dy;
    if (squared === 0) continue;
    for (const p of points) {
      const t = ((p.x - ax) * dx + (p.y - ay) * dy) / squared;
      if ((t <= 0 && ends[k]! & 1) || (t >= 1 && ends[k]! & 2)) continue;
      const u = Math.max(0, Math.min(1, t));
      reach = Math.max(reach, half - Math.hypot(p.x - ax - u * dx, p.y - ay - u * dy));
    }
  }
  return reach;
}

/** TASK-523: the roads with a reverse partner in their street group, found once for a loop that
 * asks `curbLane` of many roads (each call scanned every road). */
export function pairedRoads(city: City): ReadonlySet<string> {
  const directed = new Map<string, string[]>();
  for (const road of Object.values(city.roads))
    if (road.streetGroupId) {
      const key = `${road.streetGroupId}|${road.from}|${road.to}`;
      const list = directed.get(key);
      if (list) list.push(road.id);
      else directed.set(key, [road.id]);
    }
  const paired = new Set<string>();
  for (const road of Object.values(city.roads))
    if (
      road.streetGroupId &&
      directed.get(`${road.streetGroupId}|${road.to}|${road.from}`)?.some((id) => id !== road.id)
    )
      paired.add(road.id);
  return paired;
}

/** One directed carriageway owns each outside curb of a paired street. `paired`, from
 * `pairedRoads` of the same city, saves the scan for a reverse partner. */
export function curbLane(
  city: City,
  compiled: CompiledCity,
  roadId: string,
  side: 'left' | 'right',
  paired?: ReadonlySet<string>,
) {
  const road = city.roads[roadId];
  const r = compiled.roads[compiled.index.road.get(roadId)!];
  if (!road || !r) return undefined;
  if (
    road.streetGroupId &&
    side !== (city.drivingSide === 'right' ? 'right' : 'left') &&
    (paired
      ? paired.has(roadId)
      : Object.values(city.roads).some(
          (other) =>
            other.id !== roadId &&
            other.streetGroupId === road.streetGroupId &&
            other.from === road.to &&
            other.to === road.from,
        ))
  )
    return undefined;
  const lane = compiled.lanes[r.lanes[side === 'left' ? 0 : r.lanes.length - 1]!]!;
  const access = road.access?.car ?? road.access?.all ?? 'yes';
  return lane.allowed.includes('car') && (access === 'yes' || access === 'destination')
    ? lane
    : undefined;
}

/** Canonical centreline stations; no parking is inferred by compile or opening a project. */
type Box = { minX: number; minY: number; maxX: number; maxY: number };
function boxOfLine(line: readonly Vec2[]): Box {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of line) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}
const padBox = (b: Box, m: number): Box => ({
  minX: b.minX - m,
  minY: b.minY - m,
  maxX: b.maxX + m,
  maxY: b.maxY + m,
});

/** TASK-523: the city's walk crossing links by box, for `safeStripRuns` over many roads; a link
 * that can block a curb (crossing its centerline or within the curb's reach of it) meets the box
 * of the centerline padded by that reach. Hits come in the links' order. */
export function walkCrossingIndex(city: City) {
  const links = Object.values(city.walk?.links ?? {}).filter((l) => l.kind === 'crossing');
  const index = new Flatbush(Math.max(1, links.length));
  for (const link of links) {
    const b = boxOfLine(link.line);
    index.add(b.minX, b.minY, b.maxX, b.maxY);
  }
  if (!links.length) index.add(Infinity, Infinity, Infinity, Infinity);
  index.finish();
  return (b: Box): WalkLink[] =>
    links.length
      ? index
          .search(b.minX, b.minY, b.maxX, b.maxY)
          .sort((x, y) => x - y)
          .map((i) => links[i]!)
      : [];
}

export function safeStripRuns(
  city: City,
  compiled: CompiledCity,
  roadId: string,
  side: 'left' | 'right',
  layout: ParkingLayout,
  exclusions: readonly Vec2[][] = city.context?.features.flatMap((f) =>
    f.kind === 'area' && f.class === 'building' ? [f.rings[0]!] : [],
  ) ?? [],
  paired?: ReadonlySet<string>,
  /** TASK-523: the walk crossings near a box, in their order (`walkCrossingIndex`); without it
   * every crossing link is tested. */
  crossingsNear?: (box: { minX: number; minY: number; maxX: number; maxY: number }) => WalkLink[],
): { fromM: number; toM: number; capacity: number }[] {
  const lane = curbLane(city, compiled, roadId, side, paired);
  if (!lane) return [];
  const source = city.roads[roadId]!;
  const road = compiled.roads[lane.road]!;
  const length = polylineLength(source.centerline);
  const station = (positionM: number) =>
    nearestOnPolyline(source.centerline, pointAtDistance(lane.polyline, lane.cumulative, positionM))
      .along;
  let start = Math.max(5, station(0) + 5),
    end = Math.min(length - 5, station(lane.lengthM) - 5);
  const first = crossingSpan(compiled, lane, false, city);
  const last = crossingSpan(compiled, lane, true, city);
  if (first) start = Math.max(start, station(Math.max(first.nearM, first.farM)));
  if (last) end = Math.min(end, station(Math.min(last.nearM, last.farM)) - 5);
  const blocked: [number, number][] = [];
  for (const laneIdx of road.lanes)
    for (const idx of compiled.lanes[laneIdx]!.connectors) {
      const c = compiled.connectors[idx]!;
      if (c.parking !== undefined && compiled.parking[c.parking]!.kind === 'roadside') continue;
      const l = compiled.lanes[c.lane]!;
      const s = nearestOnPolyline(
        source.centerline,
        pointAtDistance(l.polyline, l.cumulative, c.positionM),
      ).along;
      blocked.push([s - 3, s + 3]);
    }
  // Mapped midblock crossings are display-only walk links, but still keep the curb clear.
  const curbReachM = source.lanes.reduce((sum, l) => sum + l.widthM, 0) + 4;
  const nearLinks = crossingsNear
    ? crossingsNear(padBox(boxOfLine(source.centerline), curbReachM))
    : Object.values(city.walk?.links ?? {});
  for (const link of nearLinks) {
    if (link.kind !== 'crossing') continue;
    for (const hit of polylineCrossings(source.centerline, link.line))
      blocked.push([
        hit.alongA - 5 - (link.widthM ?? 2.5) / 2,
        hit.alongA + (link.widthM ?? 2.5) / 2,
      ]);
    for (const p of link.line) {
      const hit = nearestOnPolyline(source.centerline, p);
      if (hit.away <= curbReachM)
        blocked.push([
          hit.along - 5 - (link.widthM ?? 2.5) / 2,
          hit.along + (link.widthM ?? 2.5) / 2,
        ]);
    }
  }
  blocked.sort((a, b) => a[0] - b[0]);
  const runs: { fromM: number; toM: number; capacity: number }[] = [];
  const add = (fromM: number, toM: number) => {
    const capacity = Math.floor((toM - fromM + 1e-8) / stripPitch(layout));
    if (capacity > 0) runs.push({ fromM, toM, capacity });
  };
  for (const [from, to] of blocked) {
    if (to <= start || from >= end) continue;
    add(start, Math.min(from, end));
    start = Math.max(start, to);
  }
  add(start, end);
  if (!exclusions.length) return runs;
  const buildings = exclusions.map((ring) => prepareRing(ring));
  const clear: typeof runs = [];
  for (const run of runs) {
    const polygon = bandPolygon(source, lane, side, run.fromM, run.toM, stripWidth(layout));
    const box = prepareRing(polygon).box,
      cuts: [number, number][] = [];
    for (const building of buildings) {
      if (
        building.box.minX >= box.maxX ||
        building.box.maxX <= box.minX ||
        building.box.minY >= box.maxY ||
        building.box.maxY <= box.minY
      )
        continue;
      for (const intersection of booleanOpD(
        ClipType.Intersection,
        [polygon],
        [building.ring],
        FillRule.EvenOdd,
        4,
      )) {
        if (Math.abs(areaD(intersection)) < 0.001) continue;
        const stations = intersection.map((p) => nearestOnPolyline(source.centerline, p).along);
        cuts.push([Math.min(...stations) - 1, Math.max(...stations) + 1]);
      }
    }
    let cursor = run.fromM;
    const append = (fromM: number, toM: number) => {
      const capacity = Math.floor((toM - fromM + 1e-8) / stripPitch(layout));
      if (capacity > 0) clear.push({ fromM, toM, capacity });
    };
    for (const [from, to] of cuts.sort((a, b) => a[0] - b[0])) {
      append(cursor, Math.min(from, run.toM));
      cursor = Math.max(cursor, to);
    }
    append(cursor, run.toM);
  }
  return clear;
}

/** Traffic cells, phase 4: what `compileStrip` works out for a roadside facility, before it is
 * numbered among the others: its curb lane, its polygon (none where the source maps its area) and
 * its bays. Undefined where the road has no curb lane for it. */
export interface StripLayout {
  lane: number;
  polygon?: Vec2[];
  slots: Pick<CParkingSpace, 'positionM' | 'position' | 'heading' | 'widthM' | 'layout'>[];
}

export function compileStrip(
  city: City,
  compiled: CompiledCity,
  facility: CParking,
  paired?: ReadonlySet<string>,
  layout = stripLayout(city, compiled, facility.source, facility.capacity, paired),
): void {
  if (!layout) {
    facility.capacity = 0;
    return;
  }
  const source = facility.source.strip!;
  const strip: CStrip = {
    id: facility.id,
    road: compiled.lanes[layout.lane]!.road,
    side: source.side,
    fromM: source.fromM,
    toM: source.toM,
    widthM: stripWidth(source.layout),
    layout: source.layout,
    slots: [],
    polygon: source.ring ?? layout.polygon!,
  };
  for (const slot of layout.slots) {
    const idx = (compiled.parkingSpaces ??= []).length;
    const space: CParkingSpace = {
      idx,
      parking: facility.idx,
      lane: layout.lane,
      positionM: slot.positionM,
      position: slot.position,
      heading: slot.heading,
      widthM: slot.widthM,
      lengthM: 5,
      layout: slot.layout,
      connector: -1,
      manoeuvre: true,
    };
    compiled.parkingSpaces.push(space);
    (facility.spaces ??= []).push(idx);
    strip.slots.push(idx);
  }
  facility.capacity = strip.slots.length;
  (compiled.strips ??= []).push(strip);
}

/** A roadside facility's `StripLayout` (`capacity` bays at most). */
export function stripLayout(
  city: City,
  compiled: CompiledCity,
  facility: Pick<ParkingFacility, 'strip'>,
  capacity: number,
  paired?: ReadonlySet<string>,
): StripLayout | undefined {
  const source = facility.strip!;
  const lane = curbLane(city, compiled, source.roadId, source.side, paired);
  if (!lane) return undefined;
  const road = city.roads[source.roadId]!;
  const cumulative = cumulativeLengths(road.centerline);
  const width = stripWidth(source.layout),
    sign = source.side === 'left' ? -1 : 1;
  const onLane = (station: number) =>
    nearestOnPolyline(lane.polyline, pointAtDistance(road.centerline, cumulative, station)).along;
  const pose = (station: number, offset: number) => {
    const s = onLane(station);
    const p = pointAtDistance(lane.polyline, lane.cumulative, s);
    const heading = headingAtDistance(lane.polyline, lane.cumulative, s);
    return { x: p.x - Math.sin(heading) * offset, y: p.y + Math.cos(heading) * offset };
  };
  const layout: StripLayout = {
    lane: lane.idx,
    ...(!source.ring && {
      polygon: bandPolygon(road, lane, source.side, source.fromM, source.toM, width),
    }),
    slots: [],
  };
  const pitch = stripPitch(source.layout);
  const count = Math.min(capacity, Math.floor((source.toM - source.fromM + 1e-8) / pitch));
  const inset = (source.toM - source.fromM - count * pitch) / 2;
  for (let i = 0; i < count; i++) {
    const station = source.fromM + inset + (i + 0.5) * pitch;
    const positionM = onLane(station);
    const tangent = headingAtDistance(lane.polyline, lane.cumulative, positionM);
    let position = pose(station, sign * (lane.widthM / 2 + width / 2));
    if (source.ring) {
      const p = pointAtDistance(lane.polyline, lane.cumulative, positionM);
      const normal = { x: -Math.sin(tangent), y: Math.cos(tangent) };
      const extent = Math.max(...source.ring.map((q) => Math.hypot(q.x - p.x, q.y - p.y))) + 1;
      const ring = [...source.ring, source.ring[0]!];
      const across = (offset: number) => ({
        x: p.x + normal.x * offset,
        y: p.y + normal.y * offset,
      });
      const offsets = polylineCrossings([across(-extent), across(extent)], ring)
        .map((hit) => hit.alongA - extent)
        .sort((a, b) => a - b);
      const intervals = offsets
        .slice(1)
        .flatMap((to, i) => {
          const from = offsets[i]!,
            middle = (from + to) / 2;
          return sign * middle > 0 && pointInPolygon(across(middle), ring)
            ? [{ middle, width: to - from }]
            : [];
        })
        .sort((a, b) => b.width - a.width);
      if (!intervals.length) continue;
      position = across(intervals[0]!.middle);
    }
    const heading =
      tangent +
      (source.layout === 'parallel'
        ? 0
        : sign * (source.layout === 'angled' ? Math.PI / 3 : Math.PI / 2));
    // TASK-447: no bay body reaches a driven strip at its level (RASt 06 / EAR 05, DMRB, AASHTO:
    // parking lies outside the travelled way). A bay that does, a straight body on the inside of a
    // bend or the middle of a mapped area too near the lane, moves away from its lane, at most its
    // own depth: as far as a van needs, else as far as the design car needs. One that a car still
    // reaches from every such place (another road's lane or movement beside it) is left out. A
    // mapped area is where its bays are: a bay moves only within it.
    const outward = { x: -Math.sin(tangent) * sign, y: Math.cos(tangent) * sign };
    const mapped = source.ring && [...source.ring, source.ring[0]!];
    const clearShift = (body: typeof VAN_BODY) => {
      // A step of the reach clears a band along the curb at once; 0.1 m steps otherwise.
      for (let shiftM = 0; shiftM <= width + 1e-9;) {
        const at = { x: position.x + outward.x * shiftM, y: position.y + outward.y * shiftM };
        if (mapped && !pointInPolygon(at, mapped)) return undefined;
        const reach = drivenReachM(compiled, { ...at, heading }, lane, body);
        if (reach <= TOUCH_M) return shiftM;
        shiftM += Math.max(0.1, Math.ceil((reach - TOUCH_M) * 10) / 10);
      }
      return undefined;
    };
    const shiftM = clearShift(VAN_BODY) ?? clearShift(CAR_BODY);
    if (shiftM === undefined) continue;
    position = { x: position.x + outward.x * shiftM, y: position.y + outward.y * shiftM };
    layout.slots.push({
      positionM,
      position,
      heading,
      widthM: source.layout === 'parallel' ? 2 : 2.5,
      layout: source.layout,
    });
  }
  return layout;
}
