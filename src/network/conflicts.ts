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

function pathsIntersect(a: Vec2[], b: Vec2[]): boolean {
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

/**
 * The conflicts of a node's movements: two movements from different lanes conflict where they
 * end in one lane, where their centre lines cross, and (TASK-447 C) where the bodies of two cars
 * following them would meet, their centre lines nearer than `BODY_M`, unless both leave one road:
 * lanes side by side keep apart by their paths, and a pair from them would let only one lane go
 * at a time. A conflict's zone is the stretch where the two come within the mean of their lanes'
 * widths, or for a pair whose centre lines only come near, where the bodies meet.
 */
export function populateConflicts(node: CNode, movements: CMovement[], lanes: CLane[]): void {
  for (const [i, idx] of node.movements.entries()) {
    const a = movements[idx]!;
    for (let j = i + 1; j < node.movements.length; j++) {
      const b = movements[node.movements[j]!]!;
      if (a.fromLane === b.fromLane) continue;
      const cross = a.toLane === b.toLane || pathsIntersect(a.polyline, b.polyline);
      const near =
        !cross &&
        lanes[a.fromLane]!.road !== lanes[b.fromLane]!.road &&
        pathsNear(a.polyline, b.polyline, BODY_M);
      if (!cross && !near) continue;
      a.conflicts.push(b.idx);
      b.conflicts.push(a.idx);
      const width = cross ? (lanes[a.fromLane]!.widthM + lanes[b.fromLane]!.widthM) / 2 : BODY_M;
      a.conflictZones.push(conflictZone(a, b, width));
      b.conflictZones.push(conflictZone(b, a, width));
    }
  }
}

function pathsNear(a: Vec2[], b: Vec2[], width: number): boolean {
  for (let i = 1; i < a.length; i++) if (contacts(a[i - 1]!, a[i]!, b, width * width)) return true;
  return false;
}

/** TASK-447 C: whether a conflict between `a` and `b` is one of bodies only: their centre lines
 * neither cross nor end in one lane, so the two cars pass beside each other and meet only where
 * they come within a body's width. */
export function bodiesOnly(a: CMovement, b: CMovement): boolean {
  return a.toLane !== b.toLane && !pathsIntersect(a.polyline, b.polyline);
}
