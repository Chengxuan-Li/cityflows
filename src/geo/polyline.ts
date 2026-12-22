import type { Vec2 } from './vec2';

// TASK-523: the distances here are `hypot2`, `Math.hypot` to the bit without the builtin's heap
// number per call (a walk-detail move of the full square took some hundreds of megabytes).
export function distance(a: Vec2, b: Vec2): number {
  return hypot2(b.x - a.x, b.y - a.y);
}

export function cumulativeLengths(points: readonly Vec2[]): Float64Array {
  const lengths = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    lengths[i] = lengths[i - 1]! + distance(points[i - 1]!, points[i]!);
  }
  return lengths;
}

export function polylineLength(points: readonly Vec2[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += distance(points[i - 1]!, points[i]!);
  return length;
}

export function segmentAtDistance(lengths: Float64Array, position: number): number {
  let start = 0;
  let end = lengths.length - 1;
  while (end - start > 1) {
    const mid = Math.floor((start + end) / 2);
    if (lengths[mid]! <= position) start = mid;
    else end = mid;
  }
  while (start > 0 && lengths[start] === lengths[start + 1]) start--;
  return start;
}

export function pointAtDistance(
  points: readonly Vec2[],
  lengths: Float64Array,
  position: number,
): Vec2 {
  if (position <= 0) return points[0]!;
  if (position >= lengths.at(-1)!) return points.at(-1)!;
  const i = segmentAtDistance(lengths, position);
  const fraction = (position - lengths[i]!) / (lengths[i + 1]! - lengths[i]!);
  const a = points[i]!;
  const b = points[i + 1]!;
  return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
}

export function headingAtDistance(
  points: readonly Vec2[],
  lengths: Float64Array,
  position: number,
): number {
  const i = segmentAtDistance(lengths, Math.max(0, position));
  const a = points[i]!;
  const b = points[i + 1]!;
  return Math.atan2(b.y - a.y, b.x - a.x);
}

/** TASK-523 (Phase E): `pointAtDistance` and `headingAtDistance` at once, the same values with one
 * search and no object made, into `out`. */
export function poseAtDistance(
  points: readonly Vec2[],
  lengths: Float64Array,
  position: number,
  out: { x: number; y: number; heading: number },
): typeof out {
  const i = segmentAtDistance(lengths, Math.max(0, position));
  const a = points[i]!;
  const b = points[i + 1]!;
  out.heading = Math.atan2(b.y - a.y, b.x - a.x);
  if (position <= 0 || position >= lengths.at(-1)!) {
    const end = position <= 0 ? points[0]! : points.at(-1)!;
    out.x = end.x;
    out.y = end.y;
  } else {
    const fraction = (position - lengths[i]!) / (lengths[i + 1]! - lengths[i]!);
    out.x = a.x + (b.x - a.x) * fraction;
    out.y = a.y + (b.y - a.y) * fraction;
  }
  return out;
}

export function offsetPolyline(points: readonly Vec2[], offset: number): Vec2[] {
  const line = points.filter((point, i) => i === 0 || distance(point, points[i - 1]!) > 0);
  if (offset === 0 || line.length < 2) return line;
  const normals = line.slice(1).map((point, i) => {
    const prev = line[i]!;
    const len = distance(point, prev);
    return { x: (prev.y - point.y) / len, y: (point.x - prev.x) / len };
  });
  const shifted = (p: Vec2, n: Vec2) => ({ x: p.x + offset * n.x, y: p.y + offset * n.y });
  return line.flatMap((point, i) => {
    if (i === 0) return [shifted(point, normals[0]!)];
    const before = normals[i - 1]!;
    const after = normals[i];
    if (!after) return [shifted(point, before)];
    const denominator = 1 + before.x * after.x + before.y * after.y;
    // The squared miter-to-offset ratio is 2 / denominator.
    if (denominator < 0.5) return [shifted(point, before), shifted(point, after)];
    return [
      shifted(point, {
        x: (before.x + after.x) / denominator,
        y: (before.y + after.y) / denominator,
      }),
    ];
  });
}

/** The line at a constant distance `offset` from `points` (positive to the right in the y-south
 * frame), joined like `offsetPolyline` (a mitre on the angle bisector, two points past 120
 * degrees) so it stays parallel to lanes and surfaces built by it. `offsetPolyline` throws a
 * vertex up to twice the offset off at a reversed millimetre step or a short segment between
 * two bends; here vertices closer than 0.1 m merge and a step under 1 m that turns back more
 * than 90 degrees (a cusp) is dropped before offsetting, and points that land nearer the line
 * than the offset (offset segments reversed inside a tight bend) are dropped after. */
export function parallelOffset(points: readonly Vec2[], offset: number): Vec2[] {
  const line: Vec2[] = [];
  for (const point of points) {
    if (!line.length || distance(point, line.at(-1)!) >= 0.1) line.push(point);
    else if (point === points.at(-1) && line.length > 1) line[line.length - 1] = point;
    while (line.length >= 3) {
      const [a, b, c] = line.slice(-3) as [Vec2, Vec2, Vec2];
      if (Math.min(distance(a, b), distance(b, c)) >= 1) break;
      if ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) >= 0) break;
      line.splice(-2, 1);
    }
  }
  if (offset === 0 || line.length < 2) return line;
  const lengths = cumulativeLengths(line);
  const normals = line.slice(1).map((point, i) => {
    const prev = line[i]!;
    const len = distance(point, prev);
    return { x: (prev.y - point.y) / len, y: (point.x - prev.x) / len };
  });
  const out: { p: Vec2; at: number }[] = [];
  const push = (at: number, n: Vec2, scale = 1) =>
    out.push({
      p: { x: line[at]!.x + offset * scale * n.x, y: line[at]!.y + offset * scale * n.y },
      at,
    });
  push(0, normals[0]!);
  for (let i = 1; i < line.length - 1; i++) {
    const before = normals[i - 1]!,
      after = normals[i]!;
    const denominator = 1 + before.x * after.x + before.y * after.y;
    if (denominator < 0.5) {
      push(i, before);
      push(i, after);
    } else push(i, { x: before.x + after.x, y: before.y + after.y }, 1 / denominator);
  }
  push(line.length - 1, normals.at(-1)!);
  const reach = Math.abs(offset) * 4 + 1;
  const tooNear = (p: Vec2, j: number) =>
    segmentDistance(p, line[j - 1]!, line[j]!) < Math.abs(offset) - 1e-3;
  return out
    .filter(({ p, at }, k) => {
      if (k === 0 || k === out.length - 1) return true;
      for (let j = at; j > 0 && lengths[at]! - lengths[j]! < reach; j--)
        if (tooNear(p, j)) return false;
      for (let j = at + 1; j < line.length && lengths[j - 1]! - lengths[at]! < reach; j++)
        if (tooNear(p, j)) return false;
      return true;
    })
    .map(({ p }) => p);
}

/** Unit right-hand normals at each vertex (TASK-082). The tangent at a vertex turns from the
 * incoming chord by half that chord's arc and from the outgoing chord back by half the outgoing
 * chord's arc; the turn neither accounts for is split evenly. A chord's arc is its length times
 * the curvature of the circle through it and the neighbouring chord at whichever of its ends has
 * the neighbour closer in length (curvature 0 when both neighbours, or the only one, differ in
 * length by more than a factor of 4). So a circular arc gets
 * its exact tangents, a corner between two straights its bisector, and the vertex where a finely
 * sampled arc meets a long straight the straight's direction. The two ends take their segment's
 * normal. A zero-length segment takes its neighbour's direction. */
export function vertexNormals(points: readonly Vec2[]): Vec2[] {
  const n = points.length;
  if (n < 2) return points.map(() => ({ x: 0, y: 1 }));
  const heading: number[] = [],
    length: number[] = [];
  for (let i = 1; i < n; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    length.push(distance(a, b));
    heading.push(Math.atan2(b.y - a.y, b.x - a.x));
  }
  for (let i = 0; i < length.length; i++)
    if (length[i]! <= 1e-9) heading[i] = i > 0 ? heading[i - 1]! : NaN;
  for (let i = length.length - 1; i >= 0; i--)
    if (Number.isNaN(heading[i]!)) heading[i] = heading[i + 1] ?? 0;
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  // Turn and circle-fit curvature at each interior vertex.
  const turn = points.map((_, i) =>
    i === 0 || i === n - 1 ? 0 : wrap(heading[i]! - heading[i - 1]!),
  );
  const fit = turn.map((t, i) =>
    t === 0 ? 0 : t / Math.max(1e-9, (length[i - 1]! + length[i]!) / 2),
  );
  const ratio = (a: number, b: number) => Math.max(a, b) / Math.max(1e-9, Math.min(a, b));
  // Half the arc of chord j (from vertex j to j + 1).
  const halfArc = length.map((h, j) => {
    const atStart = j === 0 ? Infinity : ratio(h, length[j - 1]!);
    const atEnd = j + 1 === n - 1 ? Infinity : ratio(h, length[j + 1]!);
    // A chord much longer or shorter than both neighbours is no part of their arc: straight.
    if (Math.min(atStart, atEnd) > 4) return 0;
    return (h * (atStart <= atEnd ? fit[j]! : fit[j + 1]!)) / 2;
  });
  return points.map((_, i) => {
    let angle: number;
    if (i === 0) angle = heading[0]!;
    else if (i === n - 1) angle = heading[n - 2]!;
    else {
      const before = halfArc[i - 1]!,
        after = halfArc[i]!;
      const t = turn[i]!;
      angle =
        heading[i - 1]! +
        Math.max(Math.min(0, t), Math.min(Math.max(0, t), before + (t - before - after) / 2));
    }
    return { x: -Math.sin(angle), y: Math.cos(angle) };
  });
}

/** Distance from `p` to the segment `a`-`b`. */
export function segmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t =
    length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2));
  return hypot2(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

export function trimPolyline(points: readonly Vec2[], startM: number, endM: number): Vec2[] {
  const lengths = cumulativeLengths(points);
  const stop = lengths.at(-1)! - endM;
  return [
    pointAtDistance(points, lengths, startM),
    ...points.filter((_, i) => lengths[i]! > startM && lengths[i]! < stop),
    pointAtDistance(points, lengths, stop),
  ];
}

export function sampleBezier(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2[] {
  const segments = Math.max(3, Math.ceil(distance(a, b) + distance(b, c) + distance(c, d)));
  return Array.from({ length: segments + 1 }, (_, i) => {
    const t = i / segments;
    const u = 1 - t;
    return {
      x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
      y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
    };
  });
}

function side(a: Vec2, b: Vec2, p: Vec2): number {
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  return Math.abs(cross) < 1e-9 ? 0 : Math.sign(cross);
}

export function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  if (
    Math.max(a.x, b.x) < Math.min(c.x, d.x) ||
    Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
    Math.max(a.y, b.y) < Math.min(c.y, d.y) ||
    Math.max(c.y, d.y) < Math.min(a.y, b.y)
  )
    return false;
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}

/** Unique intersection of two closed segments; parallel/collinear segments have none. */
export function segmentIntersection(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 | null {
  const ax = b.x - a.x,
    ay = b.y - a.y;
  const bx = d.x - c.x,
    by = d.y - c.y;
  const cross = ax * by - ay * bx;
  if (Math.abs(cross) < 1e-9) return null;
  const t = ((c.x - a.x) * by - (c.y - a.y) * bx) / cross;
  const u = ((c.x - a.x) * ay - (c.y - a.y) * ax) / cross;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return { x: a.x + t * ax, y: a.y + t * ay };
}

/** Circular arc including both ends, with at most one meter between samples. */
export function sampleArc(center: Vec2, radius: number, start: number, sweep: number): Vec2[] {
  const steps = Math.max(1, Math.ceil(Math.abs(sweep) * radius));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = start + (sweep * i) / steps;
    return { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) };
  });
}

/** A tangent circular fillet for a noncollinear corner, with a sample at its midpoint. */
export function circularFillet(a: Vec2, b: Vec2, c: Vec2, targetRadius: number, minimumRadius = 0) {
  const before = distance(a, b);
  const after = distance(b, c);
  if (before === 0 || after === 0) return;
  const ux = (b.x - a.x) / before;
  const uy = (b.y - a.y) / before;
  const vx = (c.x - b.x) / after;
  const vy = (c.y - b.y) / after;
  const cross = ux * vy - uy * vx;
  // Straight segments need no fillet, and a reversal has no unique tangent circle.
  if (Math.abs(cross) < 1e-9) return;
  const sweep = Math.atan2(cross, ux * vx + uy * vy);
  const half = Math.abs(sweep) / 2;
  const tangentPerRadius = Math.tan(half);
  // The corner's nearest point on the arc is on the bisector: R * (sec(half) - 1).
  const deviationPerRadius = (2 * Math.sin(half / 2) ** 2) / Math.cos(half);
  const radius = Math.min(
    targetRadius,
    Math.min(before, after) / (2 * tangentPerRadius),
    2 / deviationPerRadius,
  );
  // A fillet tighter than the road is wide would fold its inner lanes; keep the corner.
  if (radius < minimumRadius) return;
  const tangent = radius * tangentPerRadius;
  const entry = { x: b.x - tangent * ux, y: b.y - tangent * uy };
  const exit = { x: b.x + tangent * vx, y: b.y + tangent * vy };
  const sign = Math.sign(sweep);
  // One-degree steps also keep the sampled headings continuous at the joins.
  const steps = 2 * Math.ceil(Math.max((radius * half) / 2, (half * 180) / Math.PI));
  const points = Array.from({ length: steps + 1 }, (_, i) => {
    const angle = (sweep * i) / steps;
    const along = radius * sign * Math.sin(angle);
    const across = radius * sign * 2 * Math.sin(angle / 2) ** 2;
    return {
      x: entry.x + along * ux - across * uy,
      y: entry.y + along * uy + across * ux,
    };
  });
  points[steps] = exit;
  return { points, radius };
}

/** `pointInPolygon` for many points against one ring: edges are bucketed by y, so a query
 * tests only the edges that can span or touch its y. Same expressions, same answers. */
export function preparePolygon(ring: readonly Vec2[], tolerance = 1e-6) {
  let minY = Infinity,
    maxY = -Infinity;
  for (const p of ring) {
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const count = Math.max(1, Math.min(256, ring.length));
  const size = Math.max((maxY - minY + 2 * tolerance) / count, 1e-9);
  const base = minY - tolerance;
  const buckets: number[][] = Array.from({ length: count }, () => []);
  const bucket = (y: number) => Math.min(count - 1, Math.max(0, Math.floor((y - base) / size)));
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!,
      b = ring[i]!;
    const low = bucket(Math.min(a.y, b.y) - tolerance),
      high = bucket(Math.max(a.y, b.y) + tolerance);
    for (let k = low; k <= high; k++) buckets[k]!.push(i);
  }
  return (point: Vec2): boolean => {
    if (point.y < minY - tolerance || point.y > maxY + tolerance) return false;
    let contains = false;
    for (const i of buckets[bucket(point.y)]!) {
      const a = ring[i - 1]!,
        b = ring[i]!;
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const length2 = dx * dx + dy * dy;
      const t =
        length2 === 0
          ? 0
          : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2));
      // `Math.hypot` written out (`hypot2`): the builtin allocated its arguments on every call,
      // gigabytes in the full square's 3D build (TASK-523).
      const ex = point.x - a.x - t * dx,
        ey = point.y - a.y - t * dy;
      const ax = Math.abs(ex),
        ay = Math.abs(ey),
        max = ax > ay ? ax : ay;
      const f = ax / max,
        g = ay / max;
      const away = max > 0 && max < Infinity ? Math.sqrt(f * f + g * g) * max : Math.hypot(ex, ey);
      if (away <= tolerance) return true;
      if (a.y > point.y !== b.y > point.y && point.x < a.x + (dx * (point.y - a.y)) / dy)
        contains = !contains;
    }
    return contains;
  };
}

export function pointInPolygon(point: Vec2, ring: readonly Vec2[], tolerance = 1e-6): boolean {
  let contains = false;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!,
      b = ring[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    const t =
      length2 === 0
        ? 0
        : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2));
    // `Math.hypot` written out (`hypot2`): the builtin allocated its arguments on every call,
    // gigabytes in the full square's 3D build (TASK-523).
    const ex = point.x - a.x - t * dx,
      ey = point.y - a.y - t * dy;
    const ax = Math.abs(ex),
      ay = Math.abs(ey),
      max = ax > ay ? ax : ay;
    const f = ax / max,
      g = ay / max;
    const away = max > 0 && max < Infinity ? Math.sqrt(f * f + g * g) * max : Math.hypot(ex, ey);
    if (away <= tolerance) return true;
    if (a.y > point.y !== b.y > point.y && point.x < a.x + (dx * (point.y - a.y)) / dy)
      contains = !contains;
  }
  return contains;
}

/** Every crossing of two polylines: the point, the distance along each from its start, and
 * the index of the crossing segment's end vertex in each. */
export function polylineCrossings(a: readonly Vec2[], b: readonly Vec2[]) {
  // TASK-277: the lengths only once a crossing is found; most pairs a caller tests never cross.
  let lengthsA: Float64Array | undefined, lengthsB: Float64Array | undefined;
  const crossings: { point: Vec2; alongA: number; alongB: number; i: number; j: number }[] = [];
  for (let i = 1; i < a.length; i++) {
    const p = a[i - 1]!,
      q = a[i]!;
    for (let j = 1; j < b.length; j++) {
      const r = b[j - 1]!,
        s = b[j]!;
      if (
        Math.max(p.x, q.x) < Math.min(r.x, s.x) ||
        Math.max(r.x, s.x) < Math.min(p.x, q.x) ||
        Math.max(p.y, q.y) < Math.min(r.y, s.y) ||
        Math.max(r.y, s.y) < Math.min(p.y, q.y)
      )
        continue;
      const point = segmentIntersection(p, q, r, s);
      if (!point) continue;
      lengthsA ??= cumulativeLengths(a);
      lengthsB ??= cumulativeLengths(b);
      crossings.push({
        point,
        alongA: lengthsA[i - 1]! + distance(p, point),
        alongB: lengthsB[j - 1]! + distance(r, point),
        i,
        j,
      });
    }
  }
  return crossings;
}

/** Cubic Bezier from `a` to `d` with controls `b`, `c`, about one sample per meter plus dense
 * samples at both ends, so its first and last chords follow the end tangents to a degree. */
export function sampleCubic(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2[] {
  const steps = Math.max(4, Math.ceil(distance(a, b) + distance(b, c) + distance(c, d)));
  const ends = [0.001, 0.004, 0.01, 0.02].filter((t) => t < 0.5 / steps);
  const ts = [
    0,
    ...ends,
    ...Array.from({ length: steps - 1 }, (_, i) => (i + 1) / steps),
    ...ends.map((t) => 1 - t).reverse(),
    1,
  ];
  return ts.map((t) => {
    const u = 1 - t;
    const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return {
      x: w[0]! * a.x + w[1]! * b.x + w[2]! * c.x + w[3]! * d.x,
      y: w[0]! * a.y + w[1]! * b.y + w[2]! * c.y + w[3]! * d.y,
    };
  });
}

/** The parts of `line` that are not deeper than `margin` inside any closed ring; a part lying
 * on or near a ring's boundary is kept. */
export function clipOutside(line: readonly Vec2[], rings: readonly Vec2[][], margin: number) {
  const boxes = rings.map((ring) => {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return { minX, minY, maxX, maxY };
  });
  const deep = (p: Vec2) =>
    rings.some((ring, k) => {
      const box = boxes[k]!;
      if (p.x < box.minX || p.x > box.maxX || p.y < box.minY || p.y > box.maxY) return false;
      return deepInside(p, ring, margin);
    });
  const pieces: Vec2[][] = [];
  let current: Vec2[] = [];
  const keep = (p: Vec2) => {
    const last = current.at(-1);
    if (!last || distance(last, p) > 1e-9) current.push(p);
  };
  const flush = () => {
    if (current.length > 1) pieces.push(current);
    current = [];
  };
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
    const ts = [0, 1];
    rings.forEach((ring, k) => {
      const box = boxes[k]!;
      if (
        Math.max(a.x, b.x) < box.minX ||
        Math.min(a.x, b.x) > box.maxX ||
        Math.max(a.y, b.y) < box.minY ||
        Math.min(a.y, b.y) > box.maxY
      )
        return;
      for (let j = 1; j < ring.length; j++) {
        const hit = segmentIntersection(a, b, ring[j - 1]!, ring[j]!);
        if (hit) ts.push(distance(a, hit) / Math.max(distance(a, b), 1e-12));
      }
    });
    ts.sort((x, y) => x - y);
    for (let k = 1; k < ts.length; k++) {
      const t0 = ts[k - 1]!,
        t1 = ts[k]!;
      if (t1 - t0 < 1e-9) continue;
      const at = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      if (deep(at((t0 + t1) / 2))) {
        flush();
        continue;
      }
      keep(at(t0));
      keep(at(t1));
    }
  }
  flush();
  return pieces;
}

/** Inside a closed ring and farther than `margin` from its boundary. */
export function deepInside(p: Vec2, ring: readonly Vec2[], margin: number): boolean {
  return pointInPolygon(p, ring, 0) && !nearBoundary(p, ring, margin);
}

function nearBoundary(p: Vec2, ring: readonly Vec2[], margin: number): boolean {
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!,
      b = ring[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    const t =
      length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2));
    if (hypot2(p.x - a.x - t * dx, p.y - a.y - t * dy) <= margin) return true;
  }
  return false;
}

/** The point of a polyline nearest to `p`, its distance along the polyline, and the direction
 * of the segment it lies on (at a vertex, the segment ending there). */
function nearestCore(points: readonly Vec2[], p: Vec2): boolean {
  // TASK-523: the best so far in plain numbers, its objects made once at the end (a walk-detail
  // move asks this some millions of times); the same arithmetic as a point object per segment.
  let found = false,
    bestX = 0,
    bestY = 0,
    bestAlong = 0,
    bestAway = Infinity,
    bestDx = 1,
    bestDy = 0;
  let run = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = hypot2(dx, dy);
    const t =
      length === 0
        ? 0
        : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length ** 2));
    const x = a.x + t * dx,
      y = a.y + t * dy;
    // `Math.hypot` written out (`hypot2`, as in `pointInPolygon`): the builtin's result is a new
    // heap number each call.
    const ex = x - p.x,
      ey = y - p.y;
    const mx = Math.abs(ex),
      my = Math.abs(ey),
      max = mx > my ? mx : my;
    const f = mx / max,
      g = my / max;
    const away = max > 0 && max < Infinity ? Math.sqrt(f * f + g * g) * max : Math.hypot(ex, ey);
    if (away < bestAway && length > 0) {
      found = true;
      bestX = x;
      bestY = y;
      bestAlong = run + t * length;
      bestAway = away;
      bestDx = dx / length;
      bestDy = dy / length;
    }
    run += length;
  }
  nearestBest[0] = bestX;
  nearestBest[1] = bestY;
  nearestBest[2] = bestAlong;
  nearestBest[3] = bestAway;
  nearestBest[4] = bestDx;
  nearestBest[5] = bestDy;
  return found;
}

/** `nearestCore`'s best: point x, y, station, distance, direction x, y. */
const nearestBest = new Float64Array(6);

/** A point of a polyline nearest another (`nearestOnPolyline`). */
export interface Nearest {
  point: Vec2;
  along: number;
  away: number;
  direction: Vec2;
}

export function nearestOnPolyline(points: readonly Vec2[], p: Vec2): Nearest {
  if (!nearestCore(points, p))
    return { point: points[0]!, along: 0, away: Infinity, direction: { x: 1, y: 0 } };
  return {
    point: { x: nearestBest[0]!, y: nearestBest[1]! },
    along: nearestBest[2]!,
    away: nearestBest[3]!,
    direction: { x: nearestBest[4]!, y: nearestBest[5]! },
  };
}

/** TASK-523: `nearestOnPolyline` written into `out` (its point and direction objects too), for a
 * caller that keeps none of it past its next call. */
export function nearestOnPolylineInto(points: readonly Vec2[], p: Vec2, out: Nearest): Nearest {
  if (!nearestCore(points, p)) {
    out.point.x = points[0]?.x ?? NaN;
    out.point.y = points[0]?.y ?? NaN;
    out.along = 0;
    out.away = Infinity;
    out.direction.x = 1;
    out.direction.y = 0;
    return out;
  }
  out.point.x = nearestBest[0]!;
  out.point.y = nearestBest[1]!;
  out.along = nearestBest[2]!;
  out.away = nearestBest[3]!;
  out.direction.x = nearestBest[4]!;
  out.direction.y = nearestBest[5]!;
  return out;
}

/** TASK-523: `nearestOnPolyline(points, p).along`, the same arithmetic with `Math.hypot` written
 * out (`hypot2`) and no result objects: the 3D build asks it for every vertex of a raised walk. */
export function alongOnPolyline(points: readonly Vec2[], p: Vec2): number {
  nearestScan(points, p);
  return scanned[0]!;
}

/** TASK-523: `nearestOnPolyline(points, p).away`, without its result objects: the engine asks it
 * for every point of an arrival's sweep past every departing car in a lot. */
export function awayOnPolyline(points: readonly Vec2[], p: Vec2): number {
  nearestScan(points, p);
  return scanned[1]!;
}

/** The nearest point's station and distance, written to `scanned`. */
const scanned = new Float64Array(2);
function nearestScan(points: readonly Vec2[], p: Vec2) {
  let bestAlong = 0,
    bestAway = Infinity,
    run = 0;
  const px = p.x,
    py = p.y;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    const ax = a.x,
      ay = a.y;
    const dx = b.x - ax,
      dy = b.y - ay;
    const mx = Math.abs(dx),
      my = Math.abs(dy),
      lmax = mx > my ? mx : my;
    const lf = mx / lmax,
      lg = my / lmax;
    const length =
      lmax > 0 && lmax < Infinity ? Math.sqrt(lf * lf + lg * lg) * lmax : Math.hypot(dx, dy);
    const t =
      length === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length ** 2));
    const ex = ax + t * dx - px,
      ey = ay + t * dy - py;
    const ux = Math.abs(ex),
      uy = Math.abs(ey),
      umax = ux > uy ? ux : uy;
    const uf = ux / umax,
      ug = uy / umax;
    const away =
      umax > 0 && umax < Infinity ? Math.sqrt(uf * uf + ug * ug) * umax : Math.hypot(ex, ey);
    if (away < bestAway && length > 0) {
      bestAway = away;
      bestAlong = run + t * length;
    }
    run += length;
  }
  scanned[0] = bestAlong;
  scanned[1] = bestAway;
}

/**
 * TASK-278: `nearestOnPolyline` for many queries on one polyline, with the same result to the bit.
 * Segments are grouped in runs of 8 under a bounding box; the run nearest by its box is searched
 * first, then every run whose box is within the best distance so far. A segment's distance is
 * taken (with `Math.hypot`, as `distance`) only when its squared distance is within the best;
 * both tests allow 1 nm against rounding. Equal distances go to the lower segment, as the plain
 * scan's strict `<` does, and the along-distances are the same running sums.
 */
export function polylineNearest(points: readonly Vec2[]): (p: Vec2) => NearestOnPolyline {
  const { search, found, runs, lengths } = polylineSearch(points);
  return (p) => {
    search(p);
    const best = found[0]!,
      bestAway = found[1]!,
      bestT = found[2]!;
    if (best < 0) return { point: points[0]!, along: 0, away: Infinity, direction: { x: 1, y: 0 } };
    const a = points[best]!,
      b = points[best + 1]!;
    const dx = b.x - a.x,
      dy = b.y - a.y,
      length = lengths[best]!;
    return {
      point: { x: a.x + bestT * dx, y: a.y + bestT * dy },
      along: runs[best]! + bestT * length,
      away: bestAway,
      direction: { x: dx / length, y: dy / length },
    };
  };
}

/** TASK-523: `polylineNearest(points)(p).along`, allocating nothing: the 3D view asks it for every
 * vehicle on a graded or sloped road each frame. */
export function polylineAlong(points: readonly Vec2[]): (p: Vec2) => number {
  const { search, found, runs, lengths } = polylineSearch(points);
  return (p) => {
    search(p);
    const best = found[0]!;
    return best < 0 ? 0 : runs[best]! + found[2]! * lengths[best]!;
  };
}

/** TASK-523: `polylineNearest(points)(p).away` (Infinity with no segment), allocating nothing. */
export function polylineAway(points: readonly Vec2[]): (p: Vec2) => number {
  const { search, found } = polylineSearch(points);
  return (p) => {
    search(p);
    return found[1]!;
  };
}

/** TASK-523: whether `polylineCrossings(a, b)` finds any crossing, with `b` prepared once: its
 * points as numbers (a field read through a polymorphic load boxes its number) and its box, so
 * a segment of `a` outside it skips the inner loop. The same pairs as `polylineCrossings` meet
 * `segmentIntersection`, in the same order, until the first crossing. */
export function polylineCrosser(b: readonly Vec2[]): (a: readonly Vec2[]) => boolean {
  const xs = Float64Array.from(b, (p) => p.x),
    ys = Float64Array.from(b, (p) => p.y);
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let j = 0; j < b.length; j++) {
    minX = Math.min(minX, xs[j]!);
    minY = Math.min(minY, ys[j]!);
    maxX = Math.max(maxX, xs[j]!);
    maxY = Math.max(maxY, ys[j]!);
  }
  return (a) => {
    for (let i = 1; i < a.length; i++) {
      const p = a[i - 1]!,
        q = a[i]!;
      const px = p.x,
        py = p.y,
        qx = q.x,
        qy = q.y;
      const loX = px < qx ? px : qx,
        hiX = px < qx ? qx : px,
        loY = py < qy ? py : qy,
        hiY = py < qy ? qy : py;
      // Every segment of `b` lies in its box: a segment of `a` that misses the box meets none.
      if (hiX < minX || maxX < loX || hiY < minY || maxY < loY) continue;
      for (let j = 1; j < b.length; j++) {
        const rx = xs[j - 1]!,
          ry = ys[j - 1]!,
          sx = xs[j]!,
          sy = ys[j]!;
        if (
          hiX < (rx < sx ? rx : sx) ||
          (rx < sx ? sx : rx) < loX ||
          hiY < (ry < sy ? ry : sy) ||
          (ry < sy ? sy : ry) < loY
        )
          continue;
        if (segmentIntersection(p, q, b[j - 1]!, b[j]!)) return true;
      }
    }
    return false;
  };
}

/** TASK-523: `Math.hypot(x, y)` to the bit (V8's algorithm: the larger magnitude, the sum of the
 * squared ratios, its root times the larger), without the builtin's allocation of its
 * arguments: 69 bytes a call in the 3D view's per-vehicle station searches. Checked against
 * `Math.hypot` on 40 million pairs and the special values. */
export function hypot2(x: number, y: number): number {
  const ax = Math.abs(x),
    ay = Math.abs(y);
  if (ax === Infinity || ay === Infinity) return Infinity;
  if (Number.isNaN(ax) || Number.isNaN(ay)) return NaN;
  const max = ax > ay ? ax : ay;
  if (max === 0) return 0;
  // With two terms the compensated sum's correction is always 0.
  const first = ax / max,
    second = ay / max;
  return Math.sqrt(first * first + second * second) * max;
}

/** The search of `polylineNearest`; the best segment, its distance and its fraction land in
 * `found` (a typed array: a double kept in a closure's variable is a heap allocation per write). */
function polylineSearch(points: readonly Vec2[]) {
  const segments = Math.max(0, points.length - 1);
  const runs = new Float64Array(segments),
    lengths = new Float64Array(segments);
  let run = 0;
  for (let i = 0; i < segments; i++) {
    const a = points[i]!,
      b = points[i + 1]!;
    runs[i] = run;
    lengths[i] = hypot2(b.x - a.x, b.y - a.y);
    run += lengths[i]!;
  }
  const size = 8,
    blocks = Math.ceil(segments / size);
  const boxes = new Float64Array(blocks * 4),
    gaps = new Float64Array(blocks);
  for (let k = 0; k < blocks; k++) {
    const box = boxOf(points, k * size, Math.min(points.length, (k + 1) * size + 1));
    boxes.set([box.minX, box.minY, box.maxX, box.maxY], k * 4);
  }
  // The points as numbers: the app's polylines hold points of many shapes, and a field read
  // through a polymorphic load boxed its number (TASK-523: 400 bytes a search in the browser).
  const xs = Float64Array.from(points, (p) => p.x),
    ys = Float64Array.from(points, (p) => p.y);
  /** The best segment (-1 for none), its distance, and the fraction along it. */
  const found = new Float64Array(3);
  // One function with local numbers: inner closures returning or keeping doubles allocated a
  // heap number per call (TASK-523: 80 MB/s in the 3D view's vehicle heights).
  const search = (p: Vec2) => {
    const px = p.x,
      py = p.y;
    let first = 0;
    for (let k = 0; k < blocks; k++) {
      const dx = Math.max(boxes[k * 4]! - px, 0, px - boxes[k * 4 + 2]!),
        dy = Math.max(boxes[k * 4 + 1]! - py, 0, py - boxes[k * 4 + 3]!);
      gaps[k] = dx * dx + dy * dy;
      if (gaps[k]! < gaps[first]!) first = k;
    }
    let best = -1,
      bestAway = Infinity,
      bestT = 0;
    // The nearest run by its box first, then every other run within the best distance so far.
    for (let pass = blocks ? -1 : 0; pass < blocks; pass++) {
      const k = pass < 0 ? first : pass;
      if (pass >= 0 && (k === first || !(gaps[k]! <= (bestAway + 1e-9) ** 2))) continue;
      const end = Math.min(segments, (k + 1) * size);
      for (let i = k * size; i < end; i++) {
        const length = lengths[i]!;
        if (length === 0) continue;
        const ax0 = xs[i]!,
          ay0 = ys[i]!;
        const dx = xs[i + 1]! - ax0,
          dy = ys[i + 1]! - ay0;
        const t = Math.max(0, Math.min(1, ((px - ax0) * dx + (py - ay0) * dy) / length ** 2));
        const ex = ax0 + t * dx - px,
          ey = ay0 + t * dy - py;
        if (ex * ex + ey * ey > (bestAway + 1e-9) ** 2) continue;
        // `hypot2(ex, ey)` written out: called, it boxed its result (69 bytes a search).
        const ax = Math.abs(ex),
          ay = Math.abs(ey),
          max = ax > ay ? ax : ay;
        const f = ax / max,
          g = ay / max;
        const away =
          max > 0 && max < Infinity ? Math.sqrt(f * f + g * g) * max : Math.hypot(ex, ey);
        if (away < bestAway || (away === bestAway && i < best)) {
          best = i;
          bestAway = away;
          bestT = t;
        }
      }
    }
    found[0] = best;
    found[1] = bestAway;
    found[2] = bestT;
  };
  return { search, found, runs, lengths };
}

export type NearestOnPolyline = ReturnType<typeof nearestOnPolyline>;

export type Box = { minX: number; minY: number; maxX: number; maxY: number };

export function boxOf(points: readonly Vec2[], from = 0, to = points.length): Box {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let i = from; i < to; i++) {
    const p = points[i]!;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

export const boxesMeet = (a: Box, b: Box) =>
  a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

/** A closed ring with its bounding box and the boxes of runs of 32 edges (edge `i` runs from
 * vertex `i - 1` to `i`), for `ringsOverlap`. */
export function prepareRing(ring: Vec2[]) {
  const runs: { from: number; to: number; box: Box }[] = [];
  for (let from = 1; from < ring.length; from += 32) {
    const to = Math.min(ring.length, from + 32);
    runs.push({ from, to, box: boxOf(ring, from - 1, to) });
  }
  return { ring, box: boxOf(ring), runs };
}
export type PreparedRing = ReturnType<typeof prepareRing>;

/** Even-odd test along a ray toward +x, over the runs the ray can cross. */
function insideRing({ ring, runs }: PreparedRing, p: Vec2): boolean {
  let inside = false;
  for (const run of runs) {
    if (run.box.maxX < p.x || run.box.minY > p.y || run.box.maxY < p.y) continue;
    for (let i = run.from; i < run.to; i++) {
      const a = ring[i - 1]!,
        b = ring[i]!;
      if (a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y))
        inside = !inside;
    }
  }
  return inside;
}

/** Whether two closed rings overlap: part of either boundary lies inside the other ring and
 * farther than `margin` from its boundary. Rings that touch or share an edge do not. */
export function ringsOverlap(a: PreparedRing, b: PreparedRing, margin: number): boolean {
  return deepBoundary(a, b, margin) || deepBoundary(b, a, margin);
}

/** The edges of a prepared ring whose boxes meet `box`. */
function edgesNear({ ring, runs }: PreparedRing, box: Box): number[] {
  const edges: number[] = [];
  for (const run of runs) {
    if (!boxesMeet(run.box, box)) continue;
    for (let i = run.from; i < run.to; i++)
      if (boxesMeet(boxOf(ring, i - 1, i + 1), box)) edges.push(i);
  }
  return edges;
}

function deepBoundary(of: PreparedRing, within: PreparedRing, margin: number): boolean {
  const line = of.ring,
    ring = within.ring;
  const inside = (p: Vec2) => insideRing(within, p);
  const grown = (b: Box) => ({
    minX: b.minX - margin,
    minY: b.minY - margin,
    maxX: b.maxX + margin,
    maxY: b.maxY + margin,
  });
  const outer = grown(within.box);
  // Only ring edges near the line can be within the margin of a point on it.
  const near = edgesNear(within, grown(of.box));
  // No ring edge near the line: the whole line lies on one side of the ring, beyond the margin.
  if (!near.length) return inside(line[0]!);
  const deep = (p: Vec2) => {
    if (p.x < outer.minX || p.x > outer.maxX || p.y < outer.minY || p.y > outer.maxY) return false;
    if (!inside(p)) return false;
    for (const i of near) {
      const a = ring[i - 1]!,
        b = ring[i]!;
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const length2 = dx * dx + dy * dy;
      const t =
        length2 === 0
          ? 0
          : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2));
      if (hypot2(p.x - a.x - t * dx, p.y - a.y - t * dy) <= margin) return false;
    }
    return true;
  };
  for (const k of edgesNear(of, outer)) {
    const p = line[k - 1]!,
      q = line[k]!;
    const ts = [0, 1];
    for (const i of near) {
      const hit = segmentIntersection(p, q, ring[i - 1]!, ring[i]!);
      if (hit) ts.push(distance(p, hit) / Math.max(distance(p, q), 1e-12));
    }
    ts.sort((x, y) => x - y);
    const at = (t: number) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    if (deep(p)) return true;
    for (let j = 1; j < ts.length; j++)
      if (ts[j]! - ts[j - 1]! > 1e-9 && deep(at((ts[j - 1]! + ts[j]!) / 2))) return true;
  }
  return false;
}

/** `ring` without repeated points and without points on a straight line between their
 * neighbours. A box cut of a ring (render3d/water.ts `cropToBox`, render3d/terrain.ts `cropRings`)
 * leaves runs along the box's sides that double back on themselves where the ring leaves and
 * re-enters it, and clipper2-ts never returned on such a run (a cell by the Griesheim weir on the
 * Main; a terrain-ground tile in central Frankfurt, 2026-12-22). The polygon is the same. */
export function cleanRing(ring: readonly Vec2[]) {
  const out = ring.filter((p, i) => {
    const q = ring[(i + ring.length - 1) % ring.length]!;
    return p.x !== q.x || p.y !== q.y;
  });
  for (let changed = true; changed && out.length >= 3;) {
    changed = false;
    for (let i = 0; i < out.length && out.length >= 3; i++) {
      const a = out[(i + out.length - 1) % out.length]!,
        b = out[i]!,
        c = out[(i + 1) % out.length]!;
      if (Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) < 1e-9) {
        out.splice(i--, 1);
        changed = true;
      }
    }
  }
  return out;
}
