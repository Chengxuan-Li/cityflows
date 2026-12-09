import { segmentsIntersect } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CLane, CMovement, CNode } from './types';

function pointSegmentDistanceSquared(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared));
  return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
}

function contacts(a: Vec2, b: Vec2, path: Vec2[], widthSquared: number): boolean {
  // Segments whose bounding boxes are at least the contact width apart cannot touch.
  const width = Math.sqrt(widthSquared);
  const minX = Math.min(a.x, b.x) - width,
    maxX = Math.max(a.x, b.x) + width,
    minY = Math.min(a.y, b.y) - width,
    maxY = Math.max(a.y, b.y) + width;
  for (let j = 1; j < path.length; j++) {
    const c = path[j - 1]!;
    const d = path[j]!;
    if (
      (c.x < minX && d.x < minX) ||
      (c.x > maxX && d.x > maxX) ||
      (c.y < minY && d.y < minY) ||
      (c.y > maxY && d.y > maxY)
    )
      continue;
    if (
      segmentsIntersect(a, b, c, d) ||
      Math.min(
        pointSegmentDistanceSquared(a, c, d),
        pointSegmentDistanceSquared(b, c, d),
        pointSegmentDistanceSquared(c, a, b),
        pointSegmentDistanceSquared(d, a, b),
      ) < widthSquared
    )
      return true;
  }
  return false;
}

function conflictZone(a: CMovement, b: CMovement, width: number): [number, number] {
  let start = a.lengthM;
  let end = 0;
  for (let i = 1; i < a.polyline.length; i++) {
    const from = a.polyline[i - 1]!;
    const to = a.polyline[i]!;
    const offset = a.cumulative[i - 1]!;
    const length = a.cumulative[i]! - offset;
    const steps = Math.max(1, Math.ceil(length));
    let previous = from;
    for (let k = 1; k <= steps; k++) {
      const point = {
        x: from.x + ((to.x - from.x) * k) / steps,
        y: from.y + ((to.y - from.y) * k) / steps,
      };
      // Test entire sample segments, not only their endpoints: a narrow crossing can lie
      // between samples. Retaining the contacting segment rounds both boundaries outward.
      if (contacts(previous, point, b.polyline, width * width)) {
        start = Math.min(start, offset + (length * (k - 1)) / steps);
        end = offset + (length * k) / steps;
      }
      previous = point;
    }
  }
  return [start, a.toLane === b.toLane ? a.lengthM : end];
}

export function pathsIntersect(a: Vec2[], b: Vec2[]): boolean {
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      if (segmentsIntersect(a[i - 1]!, a[i]!, b[j - 1]!, b[j]!)) return true;
    }
  }
  return false;
}

/** TASK-447 C: the width of the design car (`DESIGN_CAR`, TASK-471): two bodies following
 * movements meet where their centre lines come nearer than this. */
export const BODY_M = 1.8;
/** TASK-502: how far apart the centre lines of two movements from neighbouring lanes of one road
 * keep: a body (`BODY_M`, the design car) and a margin for a van (2.0 m) beside a car, or a straight
 * body on a curved path. */
export const PART_M = BODY_M + 0.3;
/** TASK-502: how much nearer than `PART_M` two such paths may come and still count as apart (a
 * shift too small to see or to matter for a body). Nearer, they fold. */
export const PART_TOLERANCE_M = 0.1;

/**
 * The conflicts of a node's movements: two movements from different lanes conflict where they
 * end in one lane, where their centre lines cross, and (TASK-447 C) where the bodies of two cars
 * following them would meet, their centre lines nearer than `BODY_M`. TASK-502: lanes of one road
 * side by side part their paths first (`partPaths`); two that still come within a body and its
 * margin (`PART_M` less `PART_TOLERANCE_M`) fold, and pair too, with a stated yield (`foldYield`). A conflict's zone is the stretch where the two come
 * within the mean of their lanes' widths, or for a pair whose centre lines only come near, where
 * the bodies meet.
 */
export function populateConflicts(node: CNode, movements: CMovement[], lanes: CLane[]): void {
  for (const [i, idx] of node.movements.entries()) {
    const a = movements[idx]!;
    for (let j = i + 1; j < node.movements.length; j++) {
      const b = movements[node.movements[j]!]!;
      if (a.fromLane === b.fromLane) continue;
      const cross = a.toLane === b.toLane || pathsIntersect(a.polyline, b.polyline);
      // TASK-502: two of one road fold where they keep less than a body and its margin apart.
      const oneRoad = lanes[a.fromLane]!.road === lanes[b.fromLane]!.road;
      const body = oneRoad ? PART_M - PART_TOLERANCE_M : BODY_M;
      const near = !cross && pathsNear(a.polyline, b.polyline, body);
      if (!cross && !near) continue;
      a.conflicts.push(b.idx);
      b.conflicts.push(a.idx);
      const width = cross ? (lanes[a.fromLane]!.widthM + lanes[b.fromLane]!.widthM) / 2 : body;
      a.conflictZones.push(conflictZone(a, b, width));
      b.conflictZones.push(conflictZone(b, a, width));
      // TASK-269 (D4): on a mini-roundabout no movement ranks above another, a fold neither.
      if (near && oneRoad && !node.miniRoundabout) foldYield(a, b, lanes);
    }
  }
}

/**
 * TASK-502: of two movements from lanes of one road side by side whose bodies meet (a fold), the
 * one that keeps its line has priority and the one that folds across into it yields: the zip
 * merge at a lane reduction (StVO §7(4), Highway Code rule 134, MUTCD 3B.09). Where their ranks
 * already differ (through above a turn, 5.3), the rank states it. Of two of one rank, the one whose
 * path moves farther across towards the other (its end against its start, across its lane) folds,
 * or of two that move as far, the one that turns more; it takes half a rank less, so that it yields
 * to the movement it folds beside and to nothing it did not yield to before.
 */
function foldYield(a: CMovement, b: CMovement, lanes: CLane[]): void {
  if (a.priority !== b.priority) return;
  const across = (m: CMovement, other: CMovement) => {
    const lane = lanes[m.fromLane]!;
    const h = headingAt(lane.polyline, lane.polyline.length - 1);
    const n = { x: -Math.sin(h), y: Math.cos(h) };
    const start = m.polyline[0]!,
      end = m.polyline.at(-1)!,
      toward = other.polyline[0]!;
    const side = Math.sign((toward.x - start.x) * n.x + (toward.y - start.y) * n.y) || 1;
    return side * ((end.x - start.x) * n.x + (end.y - start.y) * n.y);
  };
  const turning = (m: CMovement) => {
    const line = m.polyline;
    const delta = headingAt(line, line.length - 1) - headingAt(line, 1);
    return Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta)));
  };
  const [x, y] = [across(a, b), across(b, a)];
  const folds = Math.abs(x - y) > 0.1 ? (x > y ? a : b) : turning(a) >= turning(b) ? a : b;
  folds.priority -= 0.5;
}

/** The heading of the segment of `line` that ends at point `i` (`i` >= 1). */
function headingAt(line: Vec2[], i: number): number {
  const p = line[Math.max(0, i - 1)]!,
    q = line[Math.max(1, i)]!;
  return Math.atan2(q.y - p.y, q.x - p.x);
}

export function pathsNear(a: Vec2[], b: Vec2[], width: number): boolean {
  for (let i = 1; i < a.length; i++) if (contacts(a[i - 1]!, a[i]!, b, width * width)) return true;
  return false;
}

/** TASK-447 C: whether a conflict between `a` and `b` is one of bodies only: their centre lines
 * neither cross nor end in one lane, so the two cars pass beside each other and meet only where
 * they come within a body's width. */
export function bodiesOnly(a: CMovement, b: CMovement): boolean {
  return a.toLane !== b.toLane && !pathsIntersect(a.polyline, b.polyline);
}
