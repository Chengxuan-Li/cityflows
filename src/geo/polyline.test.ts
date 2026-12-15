import { expect, it } from 'vitest';
import {
  offsetPolyline,
  pointAtDistance,
  poseAtDistance,
  headingAtDistance,
  cumulativeLengths,
  segmentsIntersect,
  nearestOnPolyline,
  polylineNearest,
  polylineAlong,
  polylineAway,
  polylineCrosser,
  polylineCrossings,
  alongOnPolyline,
  awayOnPolyline,
  pointInPolygon,
  hypot2,
} from './polyline';
import { createRandom } from './random';

const line = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
];

it('offsets straight and right-angle lines toward the right', () => {
  expect(offsetPolyline(line.slice(0, 2), 2)).toEqual([
    { x: 0, y: 2 },
    { x: 10, y: 2 },
  ]);
  expect(offsetPolyline(line, 2)).toEqual([
    { x: 0, y: 2 },
    { x: 8, y: 2 },
    { x: 8, y: 10 },
  ]);
});

it('samples position and heading at arc distance', () => {
  const cumulative = cumulativeLengths(line);
  expect(pointAtDistance(line, cumulative, 14)).toEqual({ x: 10, y: 4 });
  expect(headingAtDistance(line, cumulative, 14)).toBe(Math.PI / 2);
});

it('detects crossings and collinear overlaps but excludes disjoint segments', () => {
  const [a, b] = line as [(typeof line)[number], (typeof line)[number]];
  expect(segmentsIntersect(a, b, { x: 4, y: -1 }, { x: 4, y: 1 })).toBe(true);
  expect(segmentsIntersect(a, b, { x: 5, y: 0 }, { x: 15, y: 0 })).toBe(true);
  expect(segmentsIntersect(a, b, { x: 11, y: 0 }, { x: 15, y: 0 })).toBe(false);
});

// TASK-278: the indexed lookup answers as the plain scan, to the bit.
it('finds the nearest point of a polyline as nearestOnPolyline does, on random lines', () => {
  const random = createRandom(278);
  for (let n = 0; n < 200; n++) {
    const count = 1 + Math.floor(random.next() * 60);
    const points = [{ x: random.uniform(-100, 100), y: random.uniform(-100, 100) }];
    for (let i = 1; i < count; i++) {
      const last = points.at(-1)!;
      // One vertex in six repeats the last: a zero-length segment.
      points.push(
        random.next() < 1 / 6
          ? { ...last }
          : { x: last.x + random.uniform(-20, 20), y: last.y + random.uniform(-20, 20) },
      );
    }
    const find = polylineNearest(points);
    for (let q = 0; q < 50; q++) {
      const p = { x: random.uniform(-300, 300), y: random.uniform(-300, 300) };
      expect(find(p)).toStrictEqual(nearestOnPolyline(points, p));
    }
    for (const p of points) expect(find(p)).toStrictEqual(nearestOnPolyline(points, p));
    const along = polylineAlong(points);
    for (let q = 0; q < 50; q++) {
      const p = { x: random.uniform(-300, 300), y: random.uniform(-300, 300) };
      expect(along(p)).toBe(nearestOnPolyline(points, p).along);
    }
  }
});

it('TASK-523: hypot2 is Math.hypot to the bit', () => {
  const random = createRandom(523);
  const special = [0, -0, 5e-324, 1e-160, 3, 4, 1e160, 1e308, -1e308, Infinity, -Infinity, NaN];
  for (const a of special) for (const b of special) expect(hypot2(a, b)).toBe(Math.hypot(a, b));
  for (let i = 0; i < 100_000; i++) {
    const a = random.uniform(-1, 1) * 10 ** Math.floor(random.uniform(-6, 7)),
      b =
        i % 3
          ? random.uniform(-1, 1) * 10 ** Math.floor(random.uniform(-6, 7))
          : a * (1 + random.uniform(0, 1e-9));
    expect(hypot2(a, b)).toBe(Math.hypot(a, b));
  }
});

it('gives a tie to the lower segment when a later run of segments is searched first', () => {
  // Segment 0 and segment 10 are both 1 m from the origin; the second run's box holds the origin,
  // so it is searched first.
  const points = [
    { x: -1, y: 1 },
    { x: 1, y: 1 },
    ...Array.from({ length: 8 }, (_, i) => ({ x: 1, y: 2 + i })),
    { x: -3, y: 9 },
    { x: -3, y: -1 },
    { x: -1, y: -1 },
    { x: 1, y: -1 },
    { x: 3, y: -1 },
  ];
  const origin = { x: 0, y: 0 };
  expect(nearestOnPolyline(points, origin)).toMatchObject({ along: 1, away: 1 });
  expect(polylineNearest(points)(origin)).toStrictEqual(nearestOnPolyline(points, origin));
});

it('TASK-523: the allocation-free searches give the plain ones to the bit', () => {
  const random = createRandom(5231);
  for (let k = 0; k < 40; k++) {
    const n = 2 + Math.floor(random.uniform(0, 30));
    const line = Array.from({ length: n }, () => ({
      x: random.uniform(-200, 200),
      y: random.uniform(-200, 200),
    }));
    if (k % 5 === 0) line.splice(1, 0, { ...line[0]! }); // a zero-length segment
    const ring = Array.from({ length: 3 + Math.floor(random.uniform(0, 20)) }, () => ({
      x: random.uniform(-150, 150),
      y: random.uniform(-150, 150),
    }));
    const closed = [...ring, ring[0]!];
    const away = polylineAway(line),
      crosses = polylineCrosser(closed);
    expect(crosses(line)).toBe(polylineCrossings(line, closed).length > 0);
    const far = line.map((p) => ({ x: p.x + 1000, y: p.y }));
    expect(crosses(far)).toBe(polylineCrossings(far, closed).length > 0);
    for (let q = 0; q < 40; q++) {
      const p = { x: random.uniform(-300, 300), y: random.uniform(-300, 300) };
      const plain = nearestOnPolyline(line, p);
      expect(Object.is(away(p), plain.away)).toBe(true);
      expect(Object.is(alongOnPolyline(line, p), plain.along)).toBe(true);
      expect(Object.is(awayOnPolyline(line, p), plain.away)).toBe(true);
    }
    for (const p of [...line, ...ring]) {
      expect(Object.is(alongOnPolyline(line, p), nearestOnPolyline(line, p).along)).toBe(true);
      expect(Object.is(awayOnPolyline(line, p), nearestOnPolyline(line, p).away)).toBe(true);
      expect(pointInPolygon(p, closed)).toBe(pointInPolygonPlain(p, closed));
    }
  }
});

// `pointInPolygon` as it was, with `Math.hypot`.
function pointInPolygonPlain(point: { x: number; y: number }, ring: { x: number; y: number }[]) {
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
    if (Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy) <= 1e-6) return true;
    if (a.y > point.y !== b.y > point.y && point.x < a.x + (dx * (point.y - a.y)) / dy)
      contains = !contains;
  }
  return contains;
}

it('poseAtDistance gives pointAtDistance and headingAtDistance to the bit', () => {
  // TASK-523 (Phase E): the snapshot's one search for both; zero-length segments and both ends.
  const points = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 3, y: 4 },
    { x: 3, y: 4 },
    { x: 10.25, y: -2.5 },
    { x: 11, y: 7 },
  ];
  const lengths = cumulativeLengths(points);
  const out = { x: 0, y: 0, heading: 0 };
  const end = lengths.at(-1)!;
  for (const position of [-1, 0, 1e-9, 2.5, 5, 5 + 1e-12, 9.3, end - 1e-9, end, end + 2]) {
    poseAtDistance(points, lengths, position, out);
    expect(Object.is(out.x, pointAtDistance(points, lengths, position).x)).toBe(true);
    expect(Object.is(out.y, pointAtDistance(points, lengths, position).y)).toBe(true);
    expect(Object.is(out.heading, headingAtDistance(points, lengths, position))).toBe(true);
  }
});
