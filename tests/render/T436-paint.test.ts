import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import {
  cumulativeLengths,
  deepInside,
  nearestOnPolyline,
  pointAtDistance,
  pointInPolygon,
} from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile, type CompiledCity, type CRoad } from '../../src/network';
import { paintedLaneEdges } from '../../src/render/road-paint';
import { keepClearMarkings, roadMarkingGeometry } from '../../src/render/marking-geometry';
import { sideBySideEdges } from '../../src/render/side-by-side';
import { markingThemes } from '../../src/render/style';
import { allocateId, type City } from '../../src/schema';

// TASK-436: paint where the arms of a fork or merge lie on each other, and keep-clear boxes on bends.

const compiled = (city: City) => {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.compiled;
};
const roadOf = (net: CompiledCity, id: string) => net.roads[net.index.road.get(id as never)!]!;
const closed = (ring: Vec2[]) => [...ring, ring[0]!];
const block = (net: CompiledCity, road: CRoad) => {
  const lanes = road.lanes.map((i) => net.lanes[i]!);
  return closed([
    ...paintedLaneEdges(lanes[0]!, lanes).left,
    ...paintedLaneEdges(lanes.at(-1)!, lanes).right.reverse(),
  ]);
};
const samples = (line: Vec2[], stepM = 0.5) => {
  const lengths = cumulativeLengths(line),
    total = lengths.at(-1)!;
  return Array.from({ length: Math.ceil(total / stepM) }, (_, i) =>
    pointAtDistance(line, lengths, (i + 0.5) * stepM),
  );
};
const edgeLines = (net: CompiledCity, city: City, road: CRoad, theme: 'us' | 'uk') =>
  roadMarkingGeometry(net, road, city, markingThemes[theme]).below.filter((s) => s.role === 'edge');

/** Three lanes into 2 + 2, the arms sharing a lane at the node and parting at about 9 degrees. */
function split(merge: boolean, apart = 24) {
  const { city, node, road } = buildCity('Fork', 436);
  const centre = node(0, 0);
  const options = { roadClass: 'primary', lanes: 2 } as const;
  const far = [node(160, -apart / 2), node(160, apart / 2)];
  const trunkEnd = node(-160, 0);
  if (merge) road(centre, trunkEnd, { ...options, lanes: 3 });
  else road(trunkEnd, centre, { ...options, lanes: 3 });
  const [a, b] = far.map((n) => (merge ? road(n, centre, options) : road(centre, n, options)));
  a!.name = 'North Street';
  b!.name = 'South Street';
  return { city, a: a!, b: b! };
}

test.each([
  ['fork', false, 'us'],
  ['merge', true, 'us'],
  ['fork', false, 'uk'],
] as const)(
  'T436: at a %s no edge line of one arm runs in the lanes of the other',
  (_, merge, theme) => {
    const { city, a, b } = split(merge);
    if (theme === 'uk')
      for (const r of [a, b])
        r.provenance = {
          ...r.provenance,
          inferred: ['kerbLine:left:double', 'kerbLine:right:double'],
        };
    const net = compiled(city);
    const [ra, rb] = [roadOf(net, a.id), roadOf(net, b.id)];
    // The compiler lays a merge of this size side by side: move one arm onto the other.
    if (merge) {
      const onto = (p: Vec2) => ({ x: p.x, y: p.y - 2 });
      rb.surface = rb.surface.map(onto);
      for (const i of rb.lanes) net.lanes[i]!.polyline = net.lanes[i]!.polyline.map(onto);
    }
    const blocks = [block(net, ra), block(net, rb)];
    // The arms do lie on each other.
    expect(
      samples(block(net, ra)).filter((p) => deepInside(p, blocks[1]!, 0.5)).length,
    ).toBeGreaterThan(10);
    let covered = 0;
    for (const [road, own, other] of [
      [ra, blocks[0]!, blocks[1]!],
      [rb, blocks[1]!, blocks[0]!],
    ] as const) {
      const lines = edgeLines(net, city, road, theme);
      for (const line of lines)
        for (const p of samples(line.points))
          expect(deepInside(p, other, 0.4), `${p.x}`).toBe(false);
      // Each side of the block that bounds the arm keeps its line.
      const half = own.length >> 1;
      for (const side of [own.slice(0, half), own.slice(half, -1)])
        for (const p of samples(side)) {
          const end = Math.min(
            ...[side[0]!, side.at(-1)!].map((q) => Math.hypot(q.x - p.x, q.y - p.y)),
          );
          if (end < 3 || pointInPolygon(p, other, 0) || nearestOnPolyline(other, p).away < 0.5)
            continue;
          covered++;
          const away = Math.min(...lines.map((s) => nearestOnPolyline(s.points, p).away));
          expect(away, `${road.id} ${p.x},${p.y}`).toBeLessThan(0.3);
        }
    }
    expect(covered).toBeGreaterThan(800);
  },
);

test('T436: an arm of another level keeps its edge lines at a fork', () => {
  const { city, a, b } = split(false);
  b.layer = 1;
  const net = compiled(city);
  const other = block(net, roadOf(net, b.id));
  const inside = edgeLines(net, city, roadOf(net, a.id), 'us')
    .flatMap((s) => samples(s.points))
    .filter((p) => deepInside(p, other, 0.4));
  expect(inside.length).toBeGreaterThan(10);
});

test('T436: no side-by-side strip in the lanes of a one-way fork; two-way streets keep theirs', () => {
  const { city, a, b } = split(false);
  const net = compiled(city);
  for (const { line } of sideBySideEdges(net, city))
    for (const p of line)
      for (const id of [a.id, b.id])
        expect(deepInside(p, block(net, roadOf(net, id)), 0.3)).toBe(false);
  // B55: the two directions of two streets leaving a junction at 6 degrees.
  const c = buildCity('Two streets', 436);
  const centre = c.node(0, 0);
  const streets = [
    c.street(c.node(-100, 0), centre),
    c.street(centre, c.node(160, -6)),
    c.street(centre, c.node(160, 6)),
  ];
  streets.forEach((pair, i) => pair.forEach((r) => (r.name = `Street ${i}`)));
  const two = compiled(c.city);
  expect(sideBySideEdges(two, c.city).length).toBeGreaterThan(0);
});

/** A street with a lot whose exit is at `positionM`, so its mouth's box lies there. */
function boxWorld(via: Vec2[], end: Vec2) {
  const { city, node, road, place } = buildCity('Box', 436);
  const east = road(node(0, 0), node(end.x, end.y), { via });
  place('Shop', 'retail', { x: 60, y: 30 }, []);
  const shop = Object.values(city.places)[0]!;
  const id = allocateId(city, 'pk');
  city.parking = {
    [id]: {
      id,
      kind: 'lot',
      name: null,
      capacity: 10,
      access: 'public',
      placeId: shop.id,
      connectors: [
        {
          id: allocateId(city, 'c'),
          roadId: east.id,
          lane: 0,
          positionM: 60,
          direction: 'both',
          throughputPerMin: 60,
        },
      ],
      shape: {
        kind: 'polygon',
        ring: [
          { x: 20, y: 20 },
          { x: 100, y: 20 },
          { x: 100, y: 60 },
          { x: 20, y: 60 },
        ],
      },
      occupancyAtStart: 0.1,
      provenance: { source: 'authored', inferred: ['driveway'] },
    },
  };
  const net = compiled(city);
  const r = roadOf(net, east.id);
  return { net, road: r, shapes: keepClearMarkings(net, r, markingThemes.de, city) };
}

test('T436: a keep-clear box follows a bend and stays inside its lane', () => {
  const { net, road, shapes } = boxWorld([{ x: 58, y: 0 }], { x: 58, y: -60 });
  const ring = block(net, road);
  expect(shapes.length).toBeGreaterThan(5);
  for (const shape of shapes)
    for (let i = 0; i < shape.points.length; i++) {
      const p = shape.points[i]!,
        q = shape.points[(i + 1) % shape.points.length]!;
      for (const s of samples([p, q], 0.25))
        expect(
          pointInPolygon(s, ring, 0) || nearestOnPolyline(ring, s).away < 0.05,
          `${s.x},${s.y}`,
        ).toBe(true);
    }
  // The straight box is four border strips and its stripes, each a plain quad as before.
  const straight = boxWorld([], { x: 160, y: 0 });
  expect(straight.shapes.slice(0, 4).every((s) => s.points.length === 4)).toBe(true);
  for (const p of straight.shapes.flatMap((s) => s.points))
    expect(Math.abs(p.y)).toBeLessThanOrEqual(1.35 + 1e-9);
});
