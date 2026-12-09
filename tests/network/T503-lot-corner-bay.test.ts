import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile, type CompiledCity } from '../../src/network';
import { allocateId } from '../../src/schema';
import { cumulativeLengths, pointAtDistance } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';

/** A surface lot whose two-way aisles (`laneM` lanes) meet at a lot-interior T junction. */
function cornerLot(laneM: number) {
  const builder = buildCity('Corner lot', 503);
  const { city, node, street } = builder;
  const junction = node(0, 0);
  const aisles = [node(-40, 0), node(40, 0), node(0, 40)].flatMap((end) => street(end, junction));
  for (const aisle of aisles) {
    aisle.roadClass = 'service';
    aisle.speedLimitMps = 10 / 3.6;
    aisle.access = { all: 'destination' };
    for (const lane of aisle.lanes) lane.widthM = laneM;
  }
  const id = allocateId(city, 'pk');
  city.parking = {
    [id]: {
      id,
      kind: 'lot',
      name: 'Corner lot',
      capacity: 70,
      access: 'public',
      placeId: null,
      connectors: [],
      shape: {
        kind: 'polygon',
        ring: [
          { x: -40, y: -40 },
          { x: 40, y: -40 },
          { x: 40, y: 40 },
          { x: -40, y: 40 },
        ],
      },
      aisles: aisles.map((r) => r.id),
      provenance: { source: 'generated' },
    },
  };
  const result = compile(city);
  if (!result.ok) throw new Error('compile');
  return result.compiled;
}

const quad = (middle: Vec2, heading: number, lengthM: number, widthM: number) => {
  const c = Math.cos(heading),
    s = Math.sin(heading);
  return [
    [1, 1],
    [1, -1],
    [-1, -1],
    [-1, 1],
  ].map(([l, w]) => ({
    x: middle.x + (c * l! * lengthM - s * w! * widthM) / 2,
    y: middle.y + (s * l! * lengthM + c * w! * widthM) / 2,
  }));
};
/** Separating axes: the least shift that parts two convex outlines (at most 0 when apart). */
function depth(a: Vec2[], b: Vec2[]) {
  let least = Infinity;
  for (const ring of [a, b])
    for (let i = 0; i < 4; i++) {
      const p = ring[i]!,
        q = ring[(i + 1) % 4]!,
        l = Math.hypot(q.x - p.x, q.y - p.y);
      const [nx, ny] = [(q.y - p.y) / l, (p.x - q.x) / l];
      const pa = a.map((v) => v.x * nx + v.y * ny),
        pb = b.map((v) => v.x * nx + v.y * ny);
      least = Math.min(least, Math.max(...pa) - Math.min(...pb), Math.max(...pb) - Math.min(...pa));
    }
  return least;
}
/** A van (5.5 m by 2.0 m) driving each turn at the corner: front on the lane and movement,
 * rear a body length back along them, every 0.25 m. */
function turningVans(compiled: CompiledCity) {
  const bodies: Vec2[][] = [];
  for (const m of compiled.movements) {
    const from = compiled.lanes[m.fromLane]!,
      to = compiled.lanes[m.toLane]!;
    if (from.road === to.road) continue;
    const path = [...from.polyline.slice(0, -1), ...m.polyline, ...to.polyline.slice(1)];
    const cumulative = cumulativeLengths(path);
    for (let s = 5.5; s <= cumulative.at(-1)!; s += 0.25) {
      const front = pointAtDistance(path, cumulative, s),
        rear = pointAtDistance(path, cumulative, s - 5.5);
      const middle = { x: (front.x + rear.x) / 2, y: (front.y + rear.y) / 2 };
      bodies.push(quad(middle, Math.atan2(front.y - rear.y, front.x - rear.x), 5.5, 2));
    }
  }
  return bodies;
}

// Main put the first bay of each aisle beside the junction where a turning van's body cuts the
// corner's chord (Philadelphia n:3026, TASK-496): 0.3 to 0.9 m deep.
test.each([2.5, 3, 3.5])(
  'TASK-503 no bay at a lot-interior corner stands where a turning van drives (%d m lanes)',
  (laneM) => {
    const compiled = cornerLot(laneM);
    const stalls = compiled.lots![0]!.stalls;
    expect(stalls.length).toBeGreaterThan(20);
    const vans = turningVans(compiled);
    expect(vans.length).toBeGreaterThan(50);
    const struck = stalls.filter((stall) => {
      // A van parked in the bay, in its middle.
      const parked = quad(stall.position, stall.heading, 5.5, 2);
      return vans.some((van) => depth(parked, van) > 0.05);
    });
    expect(struck.map((s) => s.position)).toEqual([]);
  },
);
