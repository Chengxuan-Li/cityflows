import {
  boxesMeet,
  boxOf,
  cumulativeLengths,
  polylineLength,
  preparePolygon,
  vertexNormals,
  type Box,
} from '../geo/polyline';
import { laneId, type Road } from '../schema';
import type { Vec2 } from '../geo/vec2';
import { jointReference, offsetLine, type Reference } from './corridor';
import type { CLane, CRoad, Diagnostic } from './types';

export interface ContinuationEnd {
  /** Travel heading of the reference line at the node. */
  heading: number;
  /** Lateral shift of the lane block from the road's own offsets to its place in the
   * side-by-side block, measured from the reference line. */
  offsetM: number;
  tapers: number[];
  /** Distance from the road's (trimmed) end over which the block follows the reference line
   * before it eases onto its own offsets over `taperM` (TASK-080). Negative when the branches
   * separate before the cut. Both 0 at an end that only marks that the transition of the
   * road's other end reaches it (that end is then not reset to the road's own offsets). */
  holdM: number;
  taperM: number;
  /** A shift to the right that the side-by-side block takes over the first `taperM`: a branch
   * that starts on a trunk lane it shares with its left neighbour moves off it. */
  splitM?: number;
  /** The line the side-by-side block follows, in travel direction, starting (start end) or
   * ending (end end) at the road's trimmed end: a ray along `heading` from a continuation node,
   * the branches' mean line elsewhere. */
  reference: Vec2[];
  /** Distance along `reference` from its node end to the road's end (TASK-214): the roads of a
   * side-by-side chain share one line, so their lanes meet on the same normals. */
  referenceFromM?: number;
  /** A transition carried through plain nodes (TASK-221): it eases by `smootherstep`, so where
   * its hold or taper ends near one of those nodes the lanes do not bend across the joint. */
  carried?: boolean;
  /** TASK-264: the widths, left and right of this road's block, that the road at the other side
   * of the node adds (a lane gain) or drops (a lane drop) there, where this road is the mapped
   * transition (`PLACEMENT_TRANSITION`): its surface takes them on over its window, so the gain's
   * taper runs on it and the wider road's lanes start at their full width. */
  widenM?: [number, number];
  /** TASK-348: the length from the node over which the surface takes `widenM` on (the whole
   * road when absent): a one-way road's lane taper onto a two-way street's other direction.
   * TASK-440: `widenM` is negative where the road narrows to the next one (`narrowingEnd`). */
  widenOverM?: number;
  /** TASK-440 phase 2: the road before this start has taken the gain's taper on its surface
   * (`widenM`, `gainWidenings`), so the surface starts at the full block here; the added lanes
   * still part from the lane that feeds them. */
  opened?: true;
  /** TASK-440 phase 2: `widenM` is measured from the road's own edges, which its surface follows
   * over `widenOverM` instead of its lanes' side-by-side place (`gainWidenings`). */
  widenFromOwn?: true;
}

/** TASK-264: `Provenance.inferred` of a one-way road from a way tagged `placement=transition`, which
 * OSM uses for a stretch along which the lanes change between the ways at its two ends. */
export const PLACEMENT_TRANSITION = 'placementTransition';

export interface RoadContinuity {
  start?: ContinuationEnd;
  end?: ContinuationEnd;
}

export function smoothstep(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

/** TASK-221: the quintic ease, whose curvature is zero at both ends too. */
export function smootherstep(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * u * (u * (6 * u - 15) + 10);
}

/** TASK-080 (B37): every taper is short and scaled by speed, at most half the road. */
export function taperLength(road: Road): number {
  return Math.min(polylineLength(road.centerline) / 2, taperTargetM(road));
}

export function taperTargetM(road: Road): number {
  return Math.max(15, Math.min(40, 0.4 * (road.speedLimitMps * 3.6)));
}

/** TASK-440: a smaller step on each side is left as it is (Freiburg's 0.25 m at n:1807). */
const NARROWING_M = 0.5;
/** The narrowing's length by its step on each side (at most half the road): the TASK-080 taper's
 * 15 m made one belly of Lübeck's 28 m r:2101. */
const NARROWING_RUN = 10;

/**
 * TASK-440: the end of `road` at a plain node (no cut, nothing shifting) where `next` runs on, both
 * one-way with one lane, narrower by `NARROWING_M` or more on each side. The lane runs through, so
 * only the edges step: `road`'s surface narrows to `next`'s width over `NARROWING_RUN` (Lübeck
 * n:2098, whose 3 m lane met a `width=4.5` way at square shoulders). The wider road takes the
 * taper, inside its own width; the lanes and their lengths stay. Roads of more lanes or of a two-way
 * street whose widths differ are a junction, not a plain node (`continuationLayout`).
 */
export function narrowingEnd(road: Road, next: Road, heading: number): ContinuationEnd | undefined {
  const step = (roadWidth(road) - roadWidth(next)) / 2;
  if (
    step < NARROWING_M ||
    [road, next].some((r) => r.streetGroupId !== null || r.lanes.length !== 1) ||
    Math.abs(road.lateralOffsetM - next.lateralOffsetM) > 0.01
  )
    return undefined;
  return {
    heading,
    offsetM: 0,
    tapers: [],
    holdM: 0,
    taperM: 0,
    reference: [],
    widenM: [-step, -step],
    widenOverM: Math.min(polylineLength(road.centerline) / 2, NARROWING_RUN * step),
  };
}

/**
 * TASK-440 phase 2: the length over which a carriageway edge moves `byM` sideways on `road`: the
 * shifting taper L/2 of MUTCD 2009 section 6C.08 (L = W S^2 / 60 below 45 mph, W S from 45 mph;
 * in metres and km/h W V^2 / 155 and W V / 1.6), never shorter than the TASK-080 taper. MUTCD
 * section 3B.09 gives the same L for a lane-reduction transition.
 */
export function shiftTaperM(road: Road, byM: number): number {
  const v = road.speedLimitMps * 3.6;
  return Math.max(taperTargetM(road), (byM * (v < 70 ? (v * v) / 155 : v / 1.6)) / 2);
}

/** TASK-440 phase 2: how far a widening keeps from a mapped footway beside the road. */
const FOOTWAY_CLEAR_M = 1.5;
/** How far a widening may reach into another road's surface (where two roads touch). */
const TOUCH_M = 0.25;

/**
 * TASK-440 phase 2 (class 7, lane fans): at a continuation node of two roads where the second
 * gains lanes on its outside (`tapers` at its start), the first road's surface widens to the
 * full block over `shiftTaperM`, and the second's surface starts at full width (`opened`); the
 * paint then draws the added lanes from the node (`road-paint.ts` `transitionAt`), as at a mapped
 * `placement=transition` (TASK-264), which only gets `opened`. A gain's taper on the wider road
 * alone is at most half that road (`taperLength`): one lane fanned into four within 10 m at
 * Sindelfingen's n:594. The widening is shortened to stay on the first road between its cuts
 * (`roomM`), off every other road's surface (Boston's deck r:700 widened along a curve over
 * r:675 below at 85 m) and off mapped footways beside it, and is not made unless it is then
 * longer than the second road's own taper. A road whose own start is such a gain is painted
 * from its lanes (`paintedCity`) and keeps no widening at its end. Nor where the lanes' move
 * and the widening would take the road up to a plain node behind it, or the gaining road is
 * shorter than the width it adds and ends at a junction. The compiled lanes do not move. Not for a direction of a two-way street or a carriageway of a divided one, which would
 * widen across its other direction or median, and not for lane drops.
 */
export function gainWidenings(
  ends: RoadContinuity[],
  roads: CRoad[],
  sources: Road[],
  incident: readonly CRoad[][],
  continuations: ReadonlyMap<number, unknown>,
  roomM: (road: number) => number,
  footwayLines: readonly Vec2[][],
): void {
  const footways = footwayLines.map((points) => ({ points, box: boxOf(points) }));
  const reach = (end: ContinuationEnd) => end.holdM + end.taperM;
  let others: { road: CRoad; box: Box; inside?: (p: Vec2) => boolean }[] | undefined;
  // Whether the road's surface (its first layout), widened by `widenM` at its end over `overM`,
  // stays off the other roads' surfaces, on any level (a deck widening over a road hides it).
  const clear = (road: CRoad, next: CRoad, widenM: [number, number], overM: number) => {
    others ??= roads.map((r) => ({ road: r, box: boxOf(r.surface) }));
    const half = road.surface.length / 2;
    const s1 = road.stations.at(-1)!;
    // Points of the widened edge, with the unit vector across the road there.
    const points: { p: Vec2; across: Vec2; byM: number }[] = [];
    for (let i = 0; i < half; i++) {
      const w = 1 - smoothstep((s1 - road.stations[i]!) / overM);
      for (const [k, by] of [
        [i, widenM[0]],
        [2 * half - 1 - i, widenM[1]],
      ] as const) {
        const p = road.surface[k]!,
          q = road.surface[2 * half - 1 - k]!;
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (by * w < 0.1 || d === 0) continue;
        const across = { x: (p.x - q.x) / d, y: (p.y - q.y) / d };
        for (const f of [0.5, 1])
          points.push({
            p: { x: p.x + across.x * by * w * f, y: p.y + across.y * by * w * f },
            across,
            byM: by * w * f,
          });
      }
    }
    if (!points.length) return true;
    const box = boxOf(points.map(({ p }) => p));
    // A mapped footway running beside the road (within 30 degrees of it) keeps its place (the
    // deck of Lübeck's Puppenbrücke covered the footway on it); one crossing it does not count.
    for (const line of footways) {
      if (!boxesMeet(box, line.box)) continue;
      for (let j = 1; j < line.points.length; j++) {
        const a = line.points[j - 1]!,
          b = line.points[j]!;
        const dx = b.x - a.x,
          dy = b.y - a.y,
          l2 = dx * dx + dy * dy;
        if (l2 === 0) continue;
        for (const { p, across } of points) {
          if (Math.abs(dx * across.x + dy * across.y) > 0.5 * Math.sqrt(l2)) continue;
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
          if (Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) < FOOTWAY_CLEAR_M) return false;
        }
      }
    }
    // A road whose edge the second road's block already meets at the node (Sindelfingen r:969
    // beside r:1058) counts where the widened edge reaches `TOUCH_M` into it.
    const deep = points.flatMap(({ p, across, byM }) =>
      byM > TOUCH_M + 0.1 ? [{ x: p.x - across.x * TOUCH_M, y: p.y - across.y * TOUCH_M }] : [],
    );
    return !others.some((other) => {
      const r = other.road;
      if (r === road || r === next || !boxesMeet(box, other.box)) return false;
      other.inside ??= preparePolygon([...r.surface, r.surface[0]!]);
      return deep.some((p) => other.inside!(p));
    });
  };
  const gains: {
    narrow: CRoad;
    wide: CRoad;
    widenM: [number, number];
    alignedM: [number, number];
  }[] = [];
  for (const node of continuations.keys()) {
    const [a, b] = incident[node]!;
    if (incident[node]!.length !== 2 || !a || !b) continue;
    const [narrow, wide] = a.to === node && b.from === node ? [a, b] : [b, a];
    if (narrow.to !== node || wide.from !== node) continue;
    const gain = ends[wide.idx]!.start;
    const fed = ends[narrow.idx]!.end;
    if (!gain?.tapers.length || !fed) continue;
    const lanes = sources[wide.idx]!.lanes;
    const kept = lanes.map((_, i) => i).filter((i) => !gain.tapers.includes(i));
    if (
      kept.length !== sources[narrow.idx]!.lanes.length ||
      gain.tapers.some((i) => i > kept[0]! && i < kept.at(-1)!)
    )
      continue;
    // Where a road's other end has a transition reaching this one's and either shifts the lanes,
    // they never come to their own places (`layoutRoad`'s crowded road).
    const crowded = (road: CRoad, here: ContinuationEnd, there: ContinuationEnd | undefined) =>
      !!there &&
      reach(here) + reach(there) >= roomM(road.idx) - 0.01 &&
      [here.offsetM, there.offsetM, there.splitM ?? 0].some((m) => Math.abs(m) > 0.01);
    if (
      gain.splitM ||
      fed.splitM ||
      crowded(wide, gain, ends[wide.idx]!.end) ||
      crowded(narrow, fed, ends[narrow.idx]!.start)
    )
      continue;
    const added = (side: (i: number) => boolean) =>
      gain.tapers.filter(side).reduce((sum, i) => sum + lanes[i]!.widthM, 0);
    // Each road's lanes meet in line at the node (`offsetM` right of their own places) and ease
    // onto their own places. The first road's edges run from its own places to the second road's
    // own block (TASK-264's widening ran from where the lanes meet: a belly where they eased
    // apart), and where the second road's kept lanes would ease across, the first road's take that
    // move instead (`decide`): the second road's block is drawn from its lanes (`paintedCity`),
    // the added ones beside the kept ones, and would jog with them (Munich n:202: 3.5 m out on
    // the right, then 1.75 m back).
    const shift = gain.offsetM;
    const alignedM: [number, number] = [added((i) => i < kept[0]!), added((i) => i > kept.at(-1)!)];
    const widenM: [number, number] = [
      alignedM[0] + shift - fed.offsetM,
      alignedM[1] - shift + fed.offsetM,
    ];
    if (widenM.some((w) => w < -0.01)) continue;
    gains.push({
      narrow,
      wide,
      widenM: [Math.max(0, widenM[0]), Math.max(0, widenM[1])],
      alignedM,
    });
  }
  // A road whose own start is a gain drawn from the node (`opened`, or two added lanes side by
  // side) is painted from its lanes' edges (`road-paint.ts` `paintedCity`), which would drop a
  // widening at its end: the gain before it is decided first.
  const byWide = new Map(gains.map((g) => [g.wide.idx, g]));
  const decided = new Map<(typeof gains)[number], boolean>();
  const decide = (g: (typeof gains)[number]): boolean => {
    const known = decided.get(g);
    if (known !== undefined) return known;
    decided.set(g, false);
    const { narrow, wide, widenM, alignedM } = g;
    const end = ends[narrow.idx]!.end!;
    const before = byWide.get(narrow.idx);
    const own = ends[narrow.idx]!.start?.tapers ?? [];
    const source = sources[narrow.idx]!;
    let opened = false;
    const gain = ends[wide.idx]!.start!;
    const start = ends[narrow.idx]!.start;
    if (end.widenM)
      opened =
        Math.abs(gain.offsetM) <= 0.01 &&
        end.widenM.every((w, i) => Math.abs(w - alignedM[i]!) <= 0.05);
    else if (
      source.streetGroupId === null &&
      !source.corridorId &&
      !own.some((i) => own.includes(i + 1)) &&
      !(before && decide(before))
    ) {
      // Room past the road's own gain or shift at its start, if it has one, on the line the road
      // is laid out along (its reference, from the start's cut) where that is shorter.
      const moves = !!start && Math.abs(start.offsetM) + Math.abs(start.splitM ?? 0) > 0.01;
      const room =
        Math.min(roomM(narrow.idx), polylineLength(narrow.reference) - narrow.stations[0]!) -
        Math.max(own.length ? taperLength(source) : 0, moves ? reach(start!) : 0);
      // Longer than the second road's own taper. The lanes meet in the second road's own places and ease into them over the widening,
      // on the line the end follows (so within its length), and the second road's lanes run
      // straight on.
      const moveM = end.offsetM - gain.offsetM;
      const lineM = polylineLength(end.reference) - (end.referenceFromM ?? 0);
      const long = (m: number) => m > taperLength(sources[wide.idx]!) && m > end.holdM + 1;
      let overM = Math.min(room, shiftTaperM(source, Math.max(...widenM)));
      if (Math.abs(moveM) > 0.01) overM = Math.min(overM, lineM);
      while (long(overM) && !clear(narrow, wide, widenM, overM)) overM *= 0.8;
      // Where the lanes' move and the widening together take the whole road up to a plain node
      // behind it, the move would have to run on onto the road before (TASK-221's carried
      // transitions, decided before this): its lanes kinked there (Freiburg n:1367, 0.10 m).
      const throughStart =
        Math.abs(moveM) > 0.01 &&
        !moves &&
        incident[narrow.from]!.length === 2 &&
        overM >= room - 0.01;
      // A gaining road shorter than the width it adds ends in the junction beyond it, whose corner
      // with the next arm is then drawn from the widening (Philadelphia n:1119 after a 2.6 m road).
      const stub = incident[wide.to]!.length > 2 && roomM(wide.idx) < alignedM[0] + alignedM[1];
      if (long(overM) && !throughStart && !stub) {
        end.widenM = widenM;
        end.widenOverM = overM;
        end.widenFromOwn = true;
        end.offsetM = moveM;
        gain.offsetM = 0;
        if (Math.abs(moveM) > 0.01) end.taperM = overM - end.holdM;
        opened = true;
      }
    }
    if (opened) ends[wide.idx]!.start!.opened = true;
    decided.set(g, opened);
    return opened;
  };
  gains.forEach(decide);
}

const endLines = new WeakMap<Vec2[], Reference>();

/** A point `lateral` to the right of the end's reference line, `away` from the road's end, on the
 * normal interpolated between the line's vertex normals (TASK-214, S4: on each segment's own
 * normal a lane well off a bending side-by-side line stepped back at every vertex, Munich r:728). */
function referencePoint(end: ContinuationEnd, atEnd: boolean, away: number, lateral: number) {
  let line = endLines.get(end.reference);
  if (!line) {
    line = {
      points: end.reference,
      lengths: cumulativeLengths(end.reference),
      normals: vertexNormals(end.reference),
      eased: [],
      needM: 0,
      reversed: false,
      source: -1,
    };
    endLines.set(end.reference, line);
  }
  const total = line.lengths.at(-1)!;
  const from = (end.referenceFromM ?? 0) + away;
  const s = Math.max(0, Math.min(total, atEnd ? total - from : from));
  return offsetLine(line, [s], lateral)[0]!;
}

/** Spacing of `CRoad.startShift` and `CRoad.endShift`. */
export const SHIFT_STEP_M = 0.5;

function profileAt(profile: ArrayLike<number>, d: number): number {
  const x = Math.max(0, d) / SHIFT_STEP_M;
  const i = Math.floor(x);
  if (i + 1 >= profile.length) return i < profile.length ? profile[i]! : 0;
  return profile[i]! + (profile[i + 1]! - profile[i]!) * (x - i);
}

/** A road's converging shift (TASK-089) at station `s` of a reference `total` long: the larger of
 * its two ends' shifts where they overlap (a pair converging at both its nodes). */
export function shiftAt(
  road: { startShift: ArrayLike<number>; endShift: ArrayLike<number> },
  s: number,
  total: number,
): number {
  const a = profileAt(road.startShift, s),
    b = profileAt(road.endShift, total - s);
  return Math.sign(a) === Math.sign(b) ? (Math.abs(a) > Math.abs(b) ? a : b) : a + b;
}

/** Length from the node over which a shift profile is non-zero. */
export const shiftLength = (profile: ArrayLike<number>) =>
  profile.length ? (profile.length - 1) * SHIFT_STEP_M : 0;

/** TASK-093 (B45): at a junction mouth (`continuity.ts`), a median between one street's
 * carriageways narrower than this that closes again farther out follows its shortfall. The
 * importer's attach rule uses `ATTACH_GAP_M` (TASK-095). */
export const MEDIAN_VOID_M = 3;

/** TASK-095 (B54; replaces `MEDIAN_VOID_M` in the importer): one street's carriageways running
 * between the same two nodes are attached at the 0.5 m median wherever the gap between them is
 * narrower than this, and part where it is wider or opens at more than 20 degrees. */
export const ATTACH_GAP_M = 15;

/** Carriageways converging at more than this angle are not set side by side. */
export const CONVERGING = Math.cos(Math.PI / 4);

/** Two one-way roads that can be carriageways of one street: one corridor, or one name and one
 * grade, or (unnamed) one class between the same two nodes, as the importer pairs them. */
export function sameStreet(a: Road, b: Road): boolean {
  if (a.streetGroupId !== null || b.streetGroupId !== null || a.layer !== b.layer) return false;
  if (a.corridorId && a.corridorId === b.corridorId) return true;
  if (a.name !== null) return a.name === b.name;
  return b.name === null && a.roadClass === b.roadClass && a.from === b.to && a.to === b.from;
}

export function roadWidth(road: Road): number {
  return road.lanes.reduce((width, lane) => width + lane.widthM, 0);
}

/** Painted lane edges collapse onto the nearest surviving lane; driving polylines stay put. Both
 * edges are `normalOffset`s of the lane polyline, so vertex `i` of an edge, of the lane and of
 * every other lane of the road lie on one normal of the road's reference line (TASK-082). */
export function laneEdges(
  lane: CLane,
  roadLanes: CLane[],
  paintAdjacentAdditions = false,
): { left: Vec2[]; right: Vec2[] } {
  if (!paintAdjacentAdditions) return paintedEdges(lane, roadLanes, false);
  const adjacentAddition = (l: CLane) =>
    Boolean(
      l.taperStartM && (roadLanes[l.lane - 1]?.taperStartM || roadLanes[l.lane + 1]?.taperStartM),
    );
  const edges = paintedEdges(lane, roadLanes, adjacentAddition(lane));
  if (!adjacentAddition(lane)) return edges;
  const tapering = (l: CLane, i: number) => l.cumulative[i]! < l.taperStartM;
  for (const side of [-1, 1]) {
    const neighbor = roadLanes[lane.lane + side];
    if (!neighbor) continue;
    const key = side < 0 ? 'left' : 'right';
    const other = paintedEdges(neighbor, roadLanes, adjacentAddition(neighbor))[
      side < 0 ? 'right' : 'left'
    ];
    // Adjacent additions share a boundary, rather than painting overlapping lane strips.
    edges[key] = edges[key].map((p, i) => {
      if (!tapering(lane, i)) return p;
      const q = other[i]!;
      return tapering(neighbor, i) ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } : q;
    });
  }
  return edges;
}

function paintedEdges(
  lane: CLane,
  roadLanes: CLane[],
  growAddedWidth: boolean,
): { left: Vec2[]; right: Vec2[] } {
  const normals = laneNormals(lane, roadLanes);
  const tapers = [true, false].flatMap((start) => {
    const taper = start ? lane.taperStartM : lane.taperEndM;
    if (!taper) return [];
    const neighbor = roadLanes
      .filter((l) => !(start ? l.taperStartM : l.taperEndM))
      .reduce((a, b) => (Math.abs(a.lane - lane.lane) <= Math.abs(b.lane - lane.lane) ? a : b));
    const offset = (Math.sign(lane.lane - neighbor.lane) * neighbor.widthM) / 2;
    const across = laneNormals(neighbor, roadLanes);
    const line = neighbor.polyline.map((p, i) => ({
      x: p.x + across[i]!.x * offset,
      y: p.y + across[i]!.y * offset,
    }));
    return [{ start, taper, line }];
  });
  // TASK-440: a lane of a road narrowing to the next one is painted inside the tapered surface.
  const narrowed = (i: number) => {
    const { start, end } = lane.narrow ?? {};
    return (
      (start ? start.byM * (1 - smoothstep(lane.cumulative[i]! / start.overM)) : 0) +
      (end ? end.byM * (1 - smoothstep((lane.lengthM - lane.cumulative[i]!) / end.overM)) : 0)
    );
  };
  const edges = (side: number) =>
    lane.polyline.map((point, i) => {
      const half = (lane.widthM / 2 - narrowed(i)) * side;
      let p = { x: point.x + normals[i]!.x * half, y: point.y + normals[i]!.y * half };
      for (const { start, taper, line } of tapers) {
        const away = start ? lane.cumulative[i]! : lane.lengthM - lane.cumulative[i]!;
        if (away > taper) continue;
        const f = smoothstep(away / taper);
        // Added lane centres already ease from the surviving edge in layoutRoad.
        // Only their width still needs to grow; easing the centre twice folds the paint.
        p =
          start && growAddedWidth
            ? { x: point.x + normals[i]!.x * half * f, y: point.y + normals[i]!.y * half * f }
            : { x: p.x * f + line[i]!.x * (1 - f), y: p.y * f + line[i]!.y * (1 - f) };
      }
      return p;
    });
  return { left: edges(-1), right: edges(1) };
}

/** A lane's normals: across its road's lane block where the outer lanes sit at their nominal
 * spacing (the reference line's normal there, the same for every lane, so neighbouring lanes'
 * edges coincide), else its own `vertexNormals`; a single lane's are the reference normals. */
function laneNormals(lane: CLane, roadLanes: CLane[]): Vec2[] {
  const own = vertexNormals(lane.polyline);
  const first = roadLanes[0]!,
    last = roadLanes.at(-1)!;
  // One lane: the reference normal, as its road's surface and a road beside it on one reference
  // line (a same-direction pair) are offset (TASK-089: its own normals shear off them where a
  // converging shift curves the lane).
  if (first === last) return lane.normals.length === own.length ? lane.normals : own;
  const spacing =
    roadLanes.reduce((sum, l) => sum + l.widthM, 0) - (first.widthM + last.widthM) / 2;
  return own.map((n, k) => {
    const a = first.polyline[k],
      b = last.polyline[k];
    if (!a || !b) return n;
    const dx = b.x - a.x,
      dy = b.y - a.y,
      d = Math.hypot(dx, dy);
    return Math.abs(d - spacing) < 0.01 ? { x: dx / d, y: dy / d } : n;
  });
}

/** The lane a road keeps when its two cuts take more than its length (architecture 5.1): both
 * cuts are scaled to leave this much. */
export const MIN_LANE_M = 5;
/** TASK-348 rule 1, off: an inner road of a junction group would keep `INNER_LANE_M_PENDING`
 * (0.5 m), so that where it is shorter than its members' cuts it carries no lane block of its own
 * (Freiburg r:1179, 13 m under 9.8 + 9.8 m cuts, keeps 5 m of lanes inside the group surface, J1's
 * lane overlap) and the member movements on either side meet at its middle. Measured on, it
 * gridlocked Freiburg's gate (16 trips, mean delay 62.8 to 74.5 s), so it waits for its follow-up;
 * until then inner roads keep `MIN_LANE_M` and every inner-road path compiles as before. */
export const INNER_LANE_M_PENDING = 0.5;
export const INNER_LANE_M = MIN_LANE_M;

/** The factor both cuts of a road are scaled by to leave `floorM` of lane. */
export function trimScale(lengthM: number, trimM: number, floorM = MIN_LANE_M): number {
  return trimM === 0 ? 1 : Math.min(1, Math.max(0, lengthM - floorM) / trimM);
}

/** Stations closer than this to a cut are left out of the road's stations. */
const CUT_GAP_M = 0.05;
const MIN_STEP_M = 0.1;
const GRID_M = 0.5;

export function layoutRoad(
  road: Road,
  compiled: CRoad,
  reference: Reference,
  startSetback: number,
  endSetback: number,
  lanes: CLane[],
  diagnostics: Diagnostic[],
  continuation: { before?: Vec2; after?: Vec2 } = {},
  transition: RoadContinuity = {},
  floorM = MIN_LANE_M,
): { jointDeviationM: number } {
  const width = roadWidth(road);
  const leftEdge = road.lateralOffsetM - width / 2;
  const trim = startSetback + endSetback;
  const length = polylineLength(road.centerline);
  const scale = trimScale(length, trim, floorM);
  const shortened = scale < 1;
  // The road's stations on its reference line: its two cuts, the reference's vertices between
  // them and, over each transition, one every half metre.
  const { line: joined, deviationM } = jointReference(
    reference,
    startSetback === 0 ? continuation.before : undefined,
    endSetback === 0 ? continuation.after : undefined,
  );
  const s0 = startSetback * scale;
  const s1 = Math.max(s0, joined.lengths.at(-1)! - endSetback * scale);
  const total = s1 - s0;
  // A transition gets a station every half metre of the reference, counted from its source
  // start, so the two directions of a street, whose cuts differ, still share them.
  const grid = [s0, s1];
  const windowEnds: number[] = [];
  const refLength = joined.lengths.at(-1)!;
  const phase = (s: number) => (joined.reversed ? refLength - s : s) / GRID_M;
  for (const atEnd of [false, true]) {
    const end = atEnd ? transition.end : transition.start;
    const shifted = shiftLength(atEnd ? compiled.endShift : compiled.startShift);
    if (!end && !shifted) continue;
    const span = Math.min(
      total,
      Math.max(
        0,
        end ? end.holdM + end.taperM : 0,
        end?.widenM ? Math.min(total, end.widenOverM ?? total) : 0,
        shifted - (atEnd ? refLength - s1 : s0),
      ),
    );
    grid.push(atEnd ? s1 - span : s0 + span);
    windowEnds.push(atEnd ? s1 - span : s0 + span);
    const [a, b] = [phase(atEnd ? s1 - span : s0), phase(atEnd ? s1 : s0 + span)].sort(
      (x, y) => x - y,
    ) as [number, number];
    for (let k = Math.ceil(a); k <= b; k++) {
      const s = joined.reversed ? refLength - k * GRID_M : k * GRID_M;
      if (s > s0 && s < s1) grid.push(s);
    }
  }
  grid.sort((a, b) => a - b);
  // Stations closer than `MIN_STEP_M` merge (the short chords between them turn the normals of
  // the lane polylines noisily): grid stations into their mean (a cut stays), and a reference
  // vertex near a grid station is left out. Both rules read the same from either end, so the
  // two directions of a street get the same stations.
  const merged: number[][] = [];
  for (const s of grid) {
    const last = merged.at(-1);
    if (last && s - last.at(-1)! < MIN_STEP_M) last.push(s);
    else merged.push([s]);
  }
  // A cut stays, then a window's end (where its ease is back on the road's offsets).
  const fixed = merged.map((group) =>
    group.includes(s0)
      ? s0
      : group.includes(s1)
        ? s1
        : (group.find((s) => windowEnds.includes(s)) ??
          group.reduce((a, b) => a + b) / group.length),
  );
  const unique = [
    ...fixed,
    ...[...joined.lengths].filter(
      (s) =>
        s > s0 + CUT_GAP_M &&
        s < s1 - CUT_GAP_M &&
        !fixed.some((g) => Math.abs(g - s) < MIN_STEP_M),
    ),
  ].sort((a, b) => a - b);
  compiled.reference = joined.points;
  compiled.stations = Float64Array.from(unique);

  // The road's own reference and unit normals at its stations.
  const base = offsetLine(joined, unique, 0);
  const normal = offsetLine(joined, unique, 1).map((p, k) => ({
    x: p.x - base[k]!.x,
    y: p.y - base[k]!.y,
  }));
  let edge = leftEdge;
  const shifts = unique.map((s) => shiftAt(compiled, s, refLength));
  const nodeShift = [shiftAt(compiled, 0, refLength), shiftAt(compiled, refLength, refLength)];
  // TASK-214 (S1, S3): where the two ends' windows meet, the road has no room to return to its
  // own offsets between them: the offsets its lanes ease onto go from the start's shift to the
  // end's instead (Freiburg r:580, a 4.6 m one-lane pinch between two-lane roads, swung 1.5 m
  // back to its own line and out again).
  const reach = (end: ContinuationEnd | undefined) => (end ? end.holdM + end.taperM : 0);
  const crowded =
    reach(transition.start) > 0 &&
    reach(transition.end) > 0 &&
    reach(transition.start) + reach(transition.end) >= total - 0.01;
  // TASK-440 phase 2: an `opened` start's surface is the road's own block from the node, and a
  // `widenFromOwn` end's runs from its own edges to the next road's block (`gainWidenings`): the
  // lanes ease into line at the node inside them. Across the end's heading at the node, as the
  // road at the other side does there, and the road's own normals past the window.
  const windows = [false, true].flatMap((atEnd) => {
    const end = atEnd ? transition.end : transition.start;
    if (!end) return [];
    const reachM = atEnd
      ? end.widenFromOwn && Math.min(total, end.widenOverM!)
      : end.opened && Math.max(end.holdM + end.taperM, taperLength(road));
    return reachM ? [{ atEnd, heading: end.heading, reachM }] : [];
  });
  const blend = unique.map((s, k) => {
    for (const { atEnd, heading, reachM } of windows) {
      const away = atEnd ? s1 - s : s - s0;
      if (away > reachM) continue;
      const t = 1 - smoothstep(away / reachM);
      const x = normal[k]!.x * (1 - t) - Math.sin(heading) * t,
        y = normal[k]!.y * (1 - t) + Math.cos(heading) * t;
      const d = Math.hypot(x, y);
      return { x: x / d, y: y / d };
    }
    return undefined;
  });
  const sidePoint = (end: ContinuationEnd, atEnd: boolean, s: number, value: number) => {
    const away = atEnd ? s1 - s : s - s0;
    // TASK-221: on a road that carries the transition on, the split runs from the node.
    const ease = end.carried ? smootherstep : smoothstep;
    const split = (end.splitM ?? 0) * ease((away + (end.referenceFromM ?? 0)) / end.taperM);
    // A converging shift reaching the node (TASK-089) moves the side-by-side block with it.
    return referencePoint(
      end,
      atEnd,
      away,
      value + end.offsetM + split + nodeShift[atEnd ? 1 : 0]!,
    );
  };
  const offset = (value: number) => {
    // On a crowded road, the side-by-side place of each end across the road's own line there.
    const across = (end: ContinuationEnd, atEnd: boolean) => {
      const k = atEnd ? unique.length - 1 : 0;
      const side = sidePoint(end, atEnd, unique[k]!, value);
      return (
        (side.x - base[k]!.x) * normal[k]!.x +
        (side.y - base[k]!.y) * normal[k]!.y -
        value -
        shifts[k]!
      );
    };
    const [from, to] = crowded
      ? [across(transition.start!, false), across(transition.end!, true)]
      : [0, 0];
    const line = base.map((p, k) => {
      const lateral =
        value +
        shifts[k]! +
        from +
        (to - from) * smoothstep((unique[k]! - s0) / Math.max(total, 1e-6));
      return { x: p.x + normal[k]!.x * lateral, y: p.y + normal[k]!.y * lateral };
    });
    if (!transition.start && !transition.end) return line;
    return unique.map((s, k) => {
      let result = line[k]!;
      for (const atEnd of [false, true]) {
        const end = atEnd ? transition.end : transition.start;
        const away = atEnd ? s1 - s : s - s0;
        if (!end || away >= end.holdM + end.taperM) continue;
        // Up to `holdM` the lane keeps its place in the side-by-side block along the reference
        // line; over the next `taperM` it eases onto its own offset. Both paths are smooth and
        // the smoothstep has zero slope at both ends, so the heading stays continuous.
        const f = (end.carried ? smootherstep : smoothstep)((away - end.holdM) / end.taperM);
        const side = sidePoint(end, atEnd, s, value);
        result = { x: side.x * (1 - f) + result.x * f, y: side.y * (1 - f) + result.y * f };
      }
      return result;
    });
  };
  // TASK-440: `narrowingEnd`, for the lane's painted edges.
  const narrowBy = (end: ContinuationEnd | undefined) =>
    end?.widenM && end.widenM[0] < 0
      ? { byM: -end.widenM[0], overM: Math.min(total, end.widenOverM!) }
      : undefined;
  const [narrowStart, narrowEnd] = [narrowBy(transition.start), narrowBy(transition.end)];
  for (const [lane, spec] of road.lanes.entries()) {
    const polyline = offset(edge + spec.widthM / 2);
    const cumulative = cumulativeLengths(polyline);
    const idx = lanes.length;
    compiled.lanes.push(idx);
    lanes.push({
      idx,
      id: laneId(road.id, lane),
      road: compiled.idx,
      lane,
      grade: compiled.grade,
      polyline,
      normals: normal,
      cumulative,
      lengthM: cumulative.at(-1)!,
      stopM: cumulative.at(-1)!,
      widthM: spec.widthM,
      taperStartM: transition.start?.tapers.includes(lane) ? taperLength(road) : 0,
      taperEndM: transition.end?.tapers.includes(lane) ? taperLength(road) : 0,
      ...((narrowStart || narrowEnd) && {
        narrow: {
          ...(narrowStart && { start: narrowStart }),
          ...(narrowEnd && { end: narrowEnd }),
        },
      }),
      allowed: [...spec.allowed],
      speedLimitMps: road.speedLimitMps,
      left: lane === 0 ? -1 : idx - 1,
      right: lane === road.lanes.length - 1 ? -1 : idx + 1,
      in: [],
      out: [],
      connectors: [],
    });
    edge += spec.widthM;
  }

  compiled.surface = [...offset(leftEdge), ...offset(leftEdge + width).reverse()];
  // The stations of the surface's points and the road's normals there.
  let surfaceStations = unique;
  let surfaceNormals = normal;
  let ownEdges: { left: Vec2[]; right: Vec2[]; inside: boolean[] } | undefined;
  if (windows.length) {
    const plain = (value: number) =>
      unique.map((_, k) => {
        const n = blend[k] ?? normal[k]!;
        return {
          x: base[k]!.x + n.x * (value + shifts[k]!),
          y: base[k]!.y + n.y * (value + shifts[k]!),
        };
      });
    ownEdges = {
      left: plain(leftEdge),
      right: plain(leftEdge + width),
      inside: blend.map((n) => !!n),
    };
  }
  const roadLanes = compiled.lanes.map((i) => lanes[i]!);
  for (const lane of roadLanes) {
    if (!lane.taperStartM) continue;
    const neighbor = roadLanes
      .filter((l) => !l.taperStartM)
      .reduce((a, b) => (Math.abs(a.lane - lane.lane) <= Math.abs(b.lane - lane.lane) ? a : b));
    const heading = transition.start!.heading;
    const lateral = (Math.sign(lane.lane - neighbor.lane) * neighbor.widthM) / 2;
    const dx = neighbor.polyline[0]!.x - Math.sin(heading) * lateral - lane.polyline[0]!.x;
    const dy = neighbor.polyline[0]!.y + Math.cos(heading) * lateral - lane.polyline[0]!.y;
    lane.polyline = lane.polyline.map((p, i) => {
      const weight = 1 - smoothstep(lane.cumulative[i]! / lane.taperStartM);
      return { x: p.x + dx * weight, y: p.y + dy * weight };
    });
    lane.cumulative = cumulativeLengths(lane.polyline);
    lane.lengthM = lane.cumulative.at(-1)!;
  }
  if (roadLanes.some((l) => l.taperStartM || l.taperEndM)) {
    // TASK-214: a station whose points close to under `MIN_STEP_M` on some lane (an added lane
    // easing in beside a jogging block, Freiburg r:1548: 0.09 m) leaves every lane of the road, so
    // the painted edges, which skip such points, keep one point per station.
    const close = new Set<number>();
    for (const lane of roadLanes)
      for (let i = 1; i < lane.polyline.length - 1; i++)
        if (lane.cumulative[i]! - lane.cumulative[i - 1]! < MIN_STEP_M) close.add(i);
    if (close.size) {
      const keep = (_: unknown, i: number) => !close.has(i);
      if (ownEdges)
        ownEdges = {
          left: ownEdges.left.filter(keep),
          right: ownEdges.right.filter(keep),
          inside: ownEdges.inside.filter(keep),
        };
      compiled.stations = compiled.stations.filter(keep);
      surfaceStations = surfaceStations.filter(keep);
      surfaceNormals = surfaceNormals.filter(keep);
      const normals = roadLanes[0]!.normals.filter(keep);
      for (const lane of roadLanes) {
        lane.polyline = lane.polyline.filter(keep);
        lane.normals = normals;
        lane.cumulative = cumulativeLengths(lane.polyline);
        lane.lengthM = lane.cumulative.at(-1)!;
      }
    }
    const first = laneEdges(roadLanes[0]!, roadLanes);
    const last = laneEdges(roadLanes.at(-1)!, roadLanes);
    compiled.surface = [...first.left, ...last.right.reverse()];
  }
  if (ownEdges) {
    const n = surfaceStations.length;
    ownEdges.inside.forEach((inside, i) => {
      if (!inside) return;
      compiled.surface[i] = ownEdges.left[i]!;
      compiled.surface[2 * n - 1 - i] = ownEdges.right[i]!;
    });
  }
  // TASK-264: a transition road's edges move out to the wider block at its node, from nothing at
  // its other end, across the end's heading at the node and the road's own normal upstream.
  for (const atEnd of [false, true]) {
    const end = atEnd ? transition.end : transition.start;
    const widen = end?.widenM;
    if (!widen) continue;
    const heading = end.heading;
    const over = Math.max(Math.min(total, end.widenOverM ?? total), 1e-6);
    const n = surfaceStations.length;
    surfaceStations.forEach((s, k) => {
      const w = 1 - smoothstep((atEnd ? s1 - s : s - s0) / over);
      // TASK-440: a narrowing road keeps the joint's own normals, as its lanes do.
      const t = widen[0] < 0 ? 0 : w;
      const x = -Math.sin(heading) * t + surfaceNormals[k]!.x * (1 - t),
        y = Math.cos(heading) * t + surfaceNormals[k]!.y * (1 - t);
      const d = Math.hypot(x, y);
      for (const [i, out] of [
        [k, -widen[0]],
        [2 * n - 1 - k, widen[1]],
      ] as const) {
        const p = compiled.surface[i]!;
        compiled.surface[i] = { x: p.x + (x / d) * out * w, y: p.y + (y / d) * out * w };
      }
    });
  }
  if (shortened || compiled.lengthM < trim + 5) {
    diagnostics.push({
      severity: 'warning',
      code: 'road_too_short',
      refs: [road.id],
      message: `Road ${road.id} is too short for setbacks ${startSetback.toFixed(2)} m + ${endSetback.toFixed(2)} m and 5 m of lane`,
    });
  }
  return { jointDeviationM: deviationM };
}
