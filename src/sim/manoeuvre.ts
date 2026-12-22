import {
  cumulativeLengths,
  distance,
  headingAtDistance,
  nearestOnPolyline,
  pointAtDistance,
} from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CLane, CompiledCity, CParkingSpace } from '../network';
import { laneHeightAt, levelClearanceM } from '../network/heights';
import { bodyQuad, overlapDepth } from '../network/stalls';
import { stripPitch } from '../network/strips';

export interface ParkingPose extends Vec2 {
  heading: number;
}
export interface MotionPath {
  points: Vec2[];
  headings?: number[];
  cumulative: Float64Array;
  lengthM: number;
}
export const angleDelta = (from: number, to: number) =>
  Math.atan2(Math.sin(to - from), Math.cos(to - from));
export function motionPath(points: Vec2[], headings?: number[]): MotionPath {
  const cumulative = cumulativeLengths(points);
  return { points, headings, cumulative, lengthM: cumulative.at(-1) ?? 0 };
}
export function pathPose(path: MotionPath, positionM: number): ParkingPose {
  const p = pointAtDistance(path.points, path.cumulative, positionM);
  let heading =
    path.points.length > 1 ? headingAtDistance(path.points, path.cumulative, positionM) : 0;
  if (path.headings) {
    // The first segment whose end reaches `positionM` (the last if none): a binary search, the
    // same segment as a scan from the start (Track 2: a sweep asked this every 0.25 m).
    let i = 0;
    let high = path.points.length - 2;
    while (i < high) {
      const mid = (i + high) >> 1;
      if (path.cumulative[mid + 1]! < positionM) i = mid + 1;
      else high = mid;
    }
    const t = Math.max(
      0,
      Math.min(
        1,
        (positionM - path.cumulative[i]!) /
          Math.max(1e-9, path.cumulative[i + 1]! - path.cumulative[i]!),
      ),
    );
    heading = path.headings[i]! + angleDelta(path.headings[i]!, path.headings[i + 1]!) * t;
  }
  return { ...p, heading };
}
export function parkedPose(space: CParkingSpace, lengthM: number): ParkingPose {
  return {
    x: space.position.x + (Math.cos(space.heading) * lengthM) / 2,
    y: space.position.y + (Math.sin(space.heading) * lengthM) / 2,
    heading: space.heading,
  };
}

/** TASK-503: a turn into a bay that starts on the approach line before its mouth: from where a
 * turn of equal arms (`arm` times the mouth's offset from the line) meets the bay's axis at the
 * mouth, it turns there and drives its last body length straight in. `shiftM` is how far along
 * the line that start lies ahead of `from` (behind it, negative). Undefined when the line runs
 * along the axis. */
function turnIn(
  from: ParkingPose,
  to: ParkingPose,
  bodyM: number,
  arm: number,
): { start: ParkingPose; shiftM: number; turn: MotionPath } | undefined {
  const t = { x: Math.cos(from.heading), y: Math.sin(from.heading) },
    b = { x: Math.cos(to.heading), y: Math.sin(to.heading) };
  const mouth = { x: to.x - b.x * bodyM, y: to.y - b.y * bodyM, heading: to.heading };
  const cross = t.x * b.y - t.y * b.x;
  if (Math.abs(cross) < 0.2) return undefined;
  // Where the approach line meets the bay's axis, and the arms of the turn along each.
  const along = ((mouth.x - from.x) * b.y - (mouth.y - from.y) * b.x) / cross;
  const meet = { x: from.x + t.x * along, y: from.y + t.y * along };
  const armM = Math.hypot(mouth.x - meet.x, mouth.y - meet.y) * arm;
  const start = { x: meet.x - t.x * armM, y: meet.y - t.y * armM, heading: from.heading };
  const shiftM = (start.x - from.x) * t.x + (start.y - from.y) * t.y;
  // A cubic close to a circular arc between the arms (control lengths 0.55 of an arm at a right
  // angle).
  const control = 0.55 * armM;
  const c = { x: start.x + t.x * control, y: start.y + t.y * control },
    d = { x: mouth.x - b.x * control, y: mouth.y - b.y * control };
  const turn: Vec2[] = [],
    turnHeadings: number[] = [];
  for (let i = 0; i <= 48; i++) {
    const k = i / 48,
      u = 1 - k;
    turn.push({
      x: u * u * u * start.x + 3 * u * u * k * c.x + 3 * u * k * k * d.x + k * k * k * mouth.x,
      y: u * u * u * start.y + 3 * u * u * k * c.y + 3 * u * k * k * d.y + k * k * k * mouth.y,
    });
    const dx = 3 * u * u * (c.x - start.x) + 6 * u * k * (d.x - c.x) + 3 * k * k * (mouth.x - d.x),
      dy = 3 * u * u * (c.y - start.y) + 6 * u * k * (d.y - c.y) + 3 * k * k * (mouth.y - d.y);
    turnHeadings.push(Math.hypot(dx, dy) > 1e-9 ? Math.atan2(dy, dx) : from.heading);
  }
  return {
    start,
    shiftM,
    turn: join([motionPath(turn, turnHeadings), manoeuvrePath(mouth, to, false)]),
  };
}
const join = (legs: MotionPath[]) =>
  motionPath(
    legs.flatMap((leg, i) => (i ? leg.points.slice(1) : leg.points)),
    legs.flatMap((leg, i) => (i ? leg.headings!.slice(1) : leg.headings!)),
  );

/** TASK-503: whether the body of a car driving `path` meets an outline, deeper than rounding. */
export function sweepMeets(path: MotionPath, lengthM: number, widthM: number, outline: Vec2[]) {
  // Track 2: a body whose circle stays clear of the outline's cannot meet it (`overlapDepth` is
  // at most 0 for outlines apart), so only the poses within reach are tested.
  let cx = 0;
  let cy = 0;
  for (const v of outline) {
    cx += v.x / outline.length;
    cy += v.y / outline.length;
  }
  let reach = Math.hypot(lengthM, widthM) / 2 + 1e-6;
  for (const v of outline)
    reach = Math.max(
      reach,
      Math.hypot(lengthM, widthM) / 2 + 1e-6 + Math.hypot(v.x - cx, v.y - cy),
    );
  for (let at = 0; ; at = Math.min(path.lengthM, at + 0.25)) {
    const pose = pathPose(path, at);
    const x = pose.x - (Math.cos(pose.heading) * lengthM) / 2;
    const y = pose.y - (Math.sin(pose.heading) * lengthM) / 2;
    if (Math.hypot(x - cx, y - cy) <= reach) {
      const body = bodyQuad({ x, y, heading: pose.heading }, { lengthM, widthM });
      if (overlapDepth(body, outline) > BODY_TOUCH_M) return true;
    }
    if (at >= path.lengthM) return false;
  }
}
/** Two bodies may touch; this is rounding, not reach. */
const BODY_TOUCH_M = 0.05;

/** A parked body's outline: `lengthM` by `widthM`, in the middle of its bay. */
export const parkedOutline = (space: CParkingSpace, lengthM: number, widthM: number) =>
  bodyQuad({ ...space.position, heading: space.heading }, { lengthM, widthM });

/** TASK-503: the other bays whose parked bodies a manoeuvre into a bay could reach (their middles
 * within `NEAR_M`), at its level. */
const NEAR_M = 14;
const nearCache = new WeakMap<CompiledCity, { grid: Map<string, number[]>; near: number[][] }>();
export function nearBays(compiled: CompiledCity, space: number): number[] {
  const spaces = compiled.parkingSpaces ?? [];
  let cache = nearCache.get(compiled);
  if (!cache) {
    const grid = new Map<string, number[]>();
    for (const s of spaces) {
      const key = `${Math.floor(s.position.x / NEAR_M)},${Math.floor(s.position.y / NEAR_M)}`;
      const cell = grid.get(key);
      if (cell) cell.push(s.idx);
      else grid.set(key, [s.idx]);
    }
    nearCache.set(compiled, (cache = { grid, near: [] }));
  }
  let near = cache.near[space];
  if (!near) {
    const s = spaces[space]!,
      [gx, gy] = [Math.floor(s.position.x / NEAR_M), Math.floor(s.position.y / NEAR_M)];
    const height = laneHeightAt(compiled, compiled.lanes[s.lane]!, s.position);
    near = [];
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const o of cache.grid.get(`${gx + i},${gy + j}`) ?? []) {
          const other = spaces[o]!;
          if (
            o !== space &&
            Math.hypot(other.position.x - s.position.x, other.position.y - s.position.y) <=
              NEAR_M &&
            Math.abs(laneHeightAt(compiled, compiled.lanes[other.lane]!, other.position) - height) <
              levelClearanceM
          )
            near.push(o);
        }
    near.sort((a, b) => a - b);
    cache.near[space] = near;
  }
  return near;
}

/** The design car (EAR 05, RASt 06: the bay's 2.5 m by 5.0 m is sized for it). */
const DESIGN_CAR = { lengthM: 4.5, widthM: 1.8 };

/**
 * TASK-503: a manoeuvre into (`leaving`: out of) a perpendicular or angled bay, planned so the
 * body sweeps only the aisle and its own bay: of TASK-447's turn from `pose` and the turns that
 * start on the approach line before the mouth (`turnIn`), the first whose body meets none of the
 * design car bodies parked in the bays around; with none, the one that meets fewest. No plan backs
 * along the approach: a pull-in whose turn starts behind `pose` is taken only within `leadM` (the
 * straight run of the approach before `pose`), and `cutM` is how much earlier the approach then
 * ends; a leave drives ahead to `pose` after it has backed out. Only lot stalls take the early
 * turns: a street bay keeps TASK-447's turn, a parallel bay its reverse S, which clears a car on
 * either side.
 */
export function bayApproach(
  compiled: CompiledCity,
  space: CParkingSpace,
  pose: ParkingPose,
  leaving: boolean,
  lengthM: number,
  widthM: number,
  leadM = 0,
): { path: MotionPath; cutM: number } {
  const parked = parkedPose(space, lengthM);
  if (space.layout === 'parallel')
    return {
      path: leaving
        ? manoeuvrePath(parked, pose, true, true, lengthM)
        : manoeuvrePath(pose, parked, true, false, lengthM),
      cutM: 0,
    };
  const others = nearBays(compiled, space.idx).map((o) =>
    parkedOutline(compiled.parkingSpaces![o]!, DESIGN_CAR.lengthM, DESIGN_CAR.widthM),
  );
  const turned = (arm: number) => {
    // A street bay is entered from the street's lane, where a turn begun earlier would sweep
    // the lane behind: it keeps TASK-447's turn.
    if (space.lotStall === undefined) return undefined;
    const plan = turnIn(pose, parked, lengthM, arm);
    if (!plan) return undefined;
    const { start, shiftM, turn } = plan;
    if (Math.abs(shiftM) <= 0.05) return { path: turn, cutM: 0 };
    // Ahead of the pose: a pull-in drives on to it, a leave would back along the aisle.
    if (shiftM > 0)
      return leaving
        ? undefined
        : { path: join([manoeuvrePath(pose, start, false), turn]), cutM: 0 };
    // Behind: a pull-in turns where its approach is cut; a leave drives ahead after backing out.
    if (leaving)
      return {
        path: join([manoeuvrePath(pose, start, false, false, undefined, true), turn]),
        cutM: 0,
      };
    return -shiftM <= leadM ? { path: turn, cutM: -shiftM } : undefined;
  };
  let best: { path: MotionPath; cutM: number } | undefined,
    fewest = Infinity;
  for (const plan of [
    () => ({ path: manoeuvrePath(pose, parked, false, false, lengthM), cutM: 0 }),
    () => turned(1),
    () => turned(1.5),
  ]) {
    const option = plan();
    if (!option) continue;
    const hits = others.filter((o) => sweepMeets(option.path, lengthM, widthM, o)).length;
    if (hits < fewest) [best, fewest] = [option, hits];
    if (!hits) break;
  }
  return leaving
    ? {
        path: motionPath([...best!.path.points].reverse(), [...best!.path.headings!].reverse()),
        cutM: 0,
      }
    : best!;
}

/** TASK-503: `bayApproach`'s manoeuvre, from `pose` itself. */
export const bayManoeuvre = (
  compiled: CompiledCity,
  space: CParkingSpace,
  pose: ParkingPose,
  leaving: boolean,
  lengthM: number,
  widthM: number,
) => bayApproach(compiled, space, pose, leaving, lengthM, widthM).path;

/** Front-bumper curves, with body heading retained during reverse travel. TASK-447: given the
 * parked body's length `bodyM`, a path into (or, `leaving`, out of) a bay clears the neighbouring
 * bays' bodies. A parallel one stops farther ahead, reverses in an S to half the bay's spare length
 * short of its place and pulls forward into it; a car between two cars clears them, a van in a
 * 5.5 m bay cannot. Another turns in the lane and drives its last body length straight in, so it
 * leaves straight out before it turns. Without `bodyM` (a merge) it is one curve. */
export function manoeuvrePath(
  from: ParkingPose,
  to: ParkingPose,
  parallel: boolean,
  leaving = false,
  bodyM?: number,
  reverse = false,
): MotionPath {
  if (leaving) {
    const path = manoeuvrePath(to, from, parallel, false, bodyM);
    return motionPath([...path.points].reverse(), [...path.headings!].reverse());
  }
  const points: Vec2[] = [],
    headings: number[] = [];
  const curve = (a: ParkingPose, b: ParkingPose, reverse: boolean, spans = [0.55, 0.55]) => {
    const span = Math.max(1, distance(a, b)),
      sign = reverse ? -1 : 1;
    const c = {
      x: a.x + Math.cos(a.heading) * span * spans[0]! * sign,
      y: a.y + Math.sin(a.heading) * span * spans[0]! * sign,
    };
    const d = {
      x: b.x - Math.cos(b.heading) * span * spans[1]! * sign,
      y: b.y - Math.sin(b.heading) * span * spans[1]! * sign,
    };
    for (let i = 0; i <= 48; i++) {
      if (points.length && i === 0) continue;
      const t = i / 48,
        u = 1 - t;
      points.push({
        x: u * u * u * a.x + 3 * u * u * t * c.x + 3 * u * t * t * d.x + t * t * t * b.x,
        y: u * u * u * a.y + 3 * u * u * t * c.y + 3 * u * t * t * d.y + t * t * t * b.y,
      });
      const dx = 3 * u * u * (c.x - a.x) + 6 * u * t * (d.x - c.x) + 3 * t * t * (b.x - d.x),
        dy = 3 * u * u * (c.y - a.y) + 6 * u * t * (d.y - c.y) + 3 * t * t * (b.y - d.y);
      headings.push(Math.atan2(dy, dx) + (reverse ? Math.PI : 0));
    }
  };
  const back = (pose: ParkingPose, m: number) => ({
    x: pose.x - Math.cos(pose.heading) * m,
    y: pose.y - Math.sin(pose.heading) * m,
    heading: pose.heading,
  });
  if (parallel) {
    const approach = back(from, bodyM === undefined ? -5.5 : -6.5);
    curve(from, approach, false);
    if (bodyM === undefined) curve(approach, to, true);
    else {
      const spare = Math.max(0, (stripPitch('parallel') - bodyM) / 2);
      const short = back(to, spare);
      curve(approach, short, true, [1.2, 0.2]);
      if (spare > 0) curve(short, to, false, [1 / 3, 1 / 3]);
    }
  } else if (bodyM !== undefined) {
    const mouth = back(to, bodyM);
    curve(from, mouth, false);
    curve(mouth, to, false, [1 / 3, 1 / 3]);
  } else if (reverse) curve(from, to, true, [1 / 3, 1 / 3]);
  else curve(from, to, false);
  headings[0] = from.heading;
  headings[headings.length - 1] = to.heading;
  return motionPath(points, headings);
}

/** A band a body stands clear of: a lane, or a movement given its lane width (TASK-164). */
export type LaneBand = Pick<CLane, 'polyline' | 'cumulative' | 'lengthM' | 'widthM'> &
  Partial<Pick<CLane, 'road'>>;

/** TASK-175: the height a body stands at; a lane whose surface abreast of the body's middle lies
 * `levelClearanceM` or more above or below it is at another level and never meets the body. A
 * movement band (no road) is taken at the body's level. */
export interface BodyLevel {
  city: CompiledCity;
  heightM: number;
}

export function bodyClearLane(
  pose: ParkingPose,
  lane: LaneBand,
  lengthM: number,
  widthM: number,
  level?: BodyLevel,
) {
  if (level && lane.road !== undefined) {
    const middle = {
      x: pose.x - (Math.cos(pose.heading) * lengthM) / 2,
      y: pose.y - (Math.sin(pose.heading) * lengthM) / 2,
    };
    if (
      Math.abs(laneHeightAt(level.city, { road: lane.road }, middle) - level.heightM) >=
      levelClearanceM
    )
      return true;
  }
  const offsets = [];
  for (const along of [0, -lengthM]) {
    const p = {
      x: pose.x + Math.cos(pose.heading) * along,
      y: pose.y + Math.sin(pose.heading) * along,
    };
    const hit = nearestOnPolyline(lane.polyline, p),
      on = pointAtDistance(lane.polyline, lane.cumulative, hit.along);
    const heading = headingAtDistance(lane.polyline, lane.cumulative, hit.along);
    const lateral = -(p.x - on.x) * Math.sin(heading) + (p.y - on.y) * Math.cos(heading);
    const half = (widthM / 2) * Math.abs(Math.cos(pose.heading - heading));
    offsets.push(lateral - half, lateral + half);
  }
  return (
    Math.min(...offsets) > lane.widthM / 2 + 0.01 || Math.max(...offsets) < -lane.widthM / 2 - 0.01
  );
}

const corners = (pose: ParkingPose, lengthM: number, widthM: number) =>
  [0, -lengthM].flatMap((along) =>
    [-widthM / 2, widthM / 2].map((across) => ({
      x: pose.x + Math.cos(pose.heading) * along - Math.sin(pose.heading) * across,
      y: pose.y + Math.sin(pose.heading) * along + Math.cos(pose.heading) * across,
    })),
  );

/** TASK-157: `bodyClearLane`, also clear where the whole body lies beyond either end of the
 * lane, which `bodyClearLane` extends without limit. */
export function bodyClearOf(
  pose: ParkingPose,
  lane: LaneBand,
  lengthM: number,
  widthM: number,
  level?: BodyLevel,
) {
  const beyond = (at: number, sign: number) => {
    const end = pointAtDistance(lane.polyline, lane.cumulative, at),
      heading = headingAtDistance(lane.polyline, lane.cumulative, at);
    return corners(pose, lengthM, widthM).every(
      (p) => sign * ((p.x - end.x) * Math.cos(heading) + (p.y - end.y) * Math.sin(heading)) > 0,
    );
  };
  return (
    bodyClearLane(pose, lane, lengthM, widthM, level) || beyond(lane.lengthM, 1) || beyond(0, -1)
  );
}

/** The farthest progress along a path whose pose passes `clear`; -1 if none does. */
function farthestClear(path: MotionPath, clear: (pose: ParkingPose) => boolean) {
  const clearAt = (at: number) => clear(pathPose(path, at));
  let unclear = path.lengthM;
  if (clearAt(unclear)) return unclear;
  let at = unclear;
  do {
    unclear = at;
    at = Math.max(0, at - 0.5);
    if (clearAt(at)) {
      while (unclear - at > 0.01) {
        const mid = (at + unclear) / 2;
        if (clearAt(mid)) at = mid;
        else unclear = mid;
      }
      return at;
    }
  } while (at > 0);
  return -1;
}

/** TASK-150: the farthest progress along a lot's drive-out path whose whole body stands clear
 * of the exit lane, where the car holds until it is granted the lane; -1 if no pose is clear. */
export function holdProgress(path: MotionPath, lane: CLane, lengthM: number, widthM: number) {
  return farthestClear(path, (pose) => bodyClearLane(pose, lane, lengthM, widthM));
}

/** TASK-157: a lot exit's hold, clear of its exit lane (as TASK-150) and of every other lane of
 * `street` its body would stand in there, such as the near lane of a two-way street whose far
 * lane it joins, or a lane ending at the mouth's junction. A lane the held body still touches
 * joins the set until a pose is clear of all of them; with none clear, it keeps TASK-150's hold
 * (Sindelfingen pk:1482, whose exit and near lanes are 7.9 m stubs). TASK-175: lanes at another
 * `level` than the body's are left out pose by pose (the bridges over Munich pk:2049). */
export function lotHold(
  path: MotionPath,
  exit: CLane,
  street: CLane[],
  lengthM: number,
  widthM: number,
  level?: BodyLevel,
) {
  const lanes: CLane[] = [];
  for (;;) {
    const holdM = farthestClear(
      path,
      (pose) =>
        bodyClearLane(pose, exit, lengthM, widthM) &&
        lanes.every((lane) => bodyClearOf(pose, lane, lengthM, widthM, level)),
    );
    if (holdM < 0) return Math.max(0, holdProgress(path, exit, lengthM, widthM));
    const pose = pathPose(path, holdM);
    const touched = street.filter(
      (l) => l !== exit && !lanes.includes(l) && !bodyClearOf(pose, l, lengthM, widthM, level),
    );
    if (!touched.length) return holdM;
    lanes.push(...touched);
  }
}

export interface LaneCrossing {
  lane: number;
  /** Station span the body covers on the crossed lane during the merge. */
  fromM: number;
  toM: number;
  /** Merge progress after which the body has left the crossed lane. */
  untilM: number;
}

/** TASK-157: the lanes of `street` other than the exit lane that a merge's body crosses (TASK-175:
 * at its `level`), each with the station span it covers there and the merge progress at which it
 * has left. */
export function laneCrossings(
  merge: MotionPath,
  exit: CLane,
  street: CLane[],
  lengthM: number,
  widthM: number,
  level?: BodyLevel,
) {
  const crossings: LaneCrossing[] = [];
  for (const lane of street) {
    if (lane === exit) continue;
    let fromM = Infinity,
      toM = -Infinity,
      untilM = -1;
    for (let i = 0; i < merge.points.length; i++) {
      const pose = { ...merge.points[i]!, heading: merge.headings![i]! };
      if (bodyClearOf(pose, lane, lengthM, widthM, level)) continue;
      for (const corner of corners(pose, lengthM, widthM)) {
        const at = nearestOnPolyline(lane.polyline, corner).along;
        fromM = Math.min(fromM, at);
        toM = Math.max(toM, at);
      }
      untilM = merge.cumulative[i + 1] ?? merge.lengthM;
    }
    if (untilM >= 0) crossings.push({ lane: lane.idx, fromM, toM, untilM });
  }
  return crossings;
}

/** TASK-447 (F): the stretch of the exit lane behind where the joining car stands (`joinM`, its
 * front bumper, a body length on from its rear) that its body sweeps while it merges: the merge
 * turns in from the side, so its rear swings over the lane behind that. As a crossing span it holds
 * that stretch for the lane's traffic, as the crossed lanes', and the grant needs the gap behind
 * it. None when the body never reaches behind its own place on the lane. */
export function exitSweep(
  merge: MotionPath,
  exit: CLane,
  joinM: number,
  lengthM: number,
  widthM: number,
  level?: BodyLevel,
): LaneCrossing | undefined {
  const rearM = joinM - lengthM;
  let fromM = Infinity,
    untilM = -1;
  for (let i = 0; i < merge.points.length; i++) {
    const pose = { ...merge.points[i]!, heading: merge.headings![i]! };
    if (bodyClearOf(pose, exit, lengthM, widthM, level)) continue;
    let back = Infinity;
    for (const corner of corners(pose, lengthM, widthM))
      back = Math.min(back, nearestOnPolyline(exit.polyline, corner).along);
    if (back >= rearM - 0.05) continue;
    fromM = Math.min(fromM, back);
    untilM = merge.cumulative[i + 1] ?? merge.lengthM;
  }
  return untilM < 0 ? undefined : { lane: exit.idx, fromM, toM: joinM, untilM };
}

/** TASK-150: the lane station where a held car's front bumper joins: past the hold's nearest
 * lane station by its distance from the lane centre, so the merge turns into the lane instead
 * of hooking back to a station straight ahead. A drive-out path that runs along the lane (an
 * aisle mapped on a road) joins where it meets the lane, not at its connector further on. */
export function joinStation(hold: ParkingPose, lane: CLane, connectorM: number) {
  const hit = nearestOnPolyline(lane.polyline, hold);
  return Math.min(hit.along + hit.away, Math.max(connectorM, lane.stopM));
}

/** Longitudinal envelope of every body corner while a manoeuvre intersects the lane. */
export function manoeuvreLaneBounds(
  path: MotionPath,
  lane: CLane,
  lengthM: number,
  widthM: number,
) {
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < path.points.length; i++) {
    const pose = { ...path.points[i]!, heading: path.headings![i]! };
    if (bodyClearLane(pose, lane, lengthM, widthM)) continue;
    for (const along of [0, -lengthM])
      for (const across of [-widthM / 2, widthM / 2]) {
        const p = {
          x: pose.x + Math.cos(pose.heading) * along - Math.sin(pose.heading) * across,
          y: pose.y + Math.sin(pose.heading) * along + Math.cos(pose.heading) * across,
        };
        const at = nearestOnPolyline(lane.polyline, p).along;
        low = Math.min(low, at);
        high = Math.max(high, at);
      }
  }
  return low === Infinity ? null : { low, high };
}

/** Farthest occupied lane station during a pull-in, including its forward setup. */
export function manoeuvreLaneReach(path: MotionPath, lane: CLane, lengthM: number, widthM: number) {
  let reach = 0;
  for (let i = 0; i < path.points.length; i++) {
    const pose = { ...path.points[i]!, heading: path.headings![i]! };
    if (bodyClearLane(pose, lane, lengthM, widthM)) continue;
    for (const along of [0, -lengthM])
      for (const across of [-widthM / 2, widthM / 2]) {
        const p = {
          x: pose.x + Math.cos(pose.heading) * along - Math.sin(pose.heading) * across,
          y: pose.y + Math.sin(pose.heading) * along + Math.cos(pose.heading) * across,
        };
        reach = Math.max(reach, nearestOnPolyline(lane.polyline, p).along);
      }
  }
  return reach;
}
