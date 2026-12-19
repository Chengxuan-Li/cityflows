import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { pointInPolygon } from '../../src/geo/polyline';
import { compile, type CWalkLink } from '../../src/network';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { cityHeights, roadSurfaceAt } from '../../src/render3d/heights';
import { walkHeight } from '../../src/render3d/walk';
import type { City, ContextFeature } from '../../src/schema';

// TASK-520: a walk link at grade that meets a surface TASK-518 raised (a sidewalk on a bridge's
// approach, the approach road it crosses) carries the height in, at 6%, and where a pin is too near,
// up to 1:12; what even that cannot reach is reported.

type Walk = NonNullable<City['walk']>;

/** A class IV river 30 m wide along x = 0, 2 m below its banks (TASK-488): a road bridge over it
 * asks 5.25 m over the water, 4.05 m over the bank with its 0.8 m deck. */
const river: ContextFeature[] = [
  {
    kind: 'area',
    class: 'water',
    sub: 'river',
    rings: [
      [
        { x: -15, y: -300 },
        { x: 15, y: -300 },
        { x: 15, y: 300 },
        { x: -15, y: 300 },
        { x: -15, y: -300 },
      ],
    ],
  },
  {
    kind: 'line',
    class: 'waterway',
    sub: 'river',
    line: [
      { x: 0, y: -300 },
      { x: 0, y: 300 },
    ],
    cemt: 'IV',
  },
];

/** A street along y = 0 over the river, a layer-1 bridge from x = -40 to 40 between approaches at
 * grade out to x = +-150 (TASK-518 ramps it onto them at 8%, 1.33 m up at x = -50); footways at grade
 * through `paths` (each a list of [x, y] nodes), and `steps` between two such nodes. */
function city(
  paths: [number, number][][],
  steps: [number, number][][] = [],
  footbridges: [number, number][][] = [],
) {
  const { city, node, road: addRoad } = buildCity('Ramp joins', 520);
  const ends = [node(-150, 0), node(-40, 0), node(40, 0), node(150, 0)];
  for (let i = 1; i < ends.length; i++) {
    const [a, b] = [ends[i - 1]!, ends[i]!];
    const group = `street:${a.id}:${b.id}`;
    const pair = [
      addRoad(a, b, { lanes: 1, streetGroupId: group }),
      addRoad(b, a, { lanes: 1, streetGroupId: group }),
    ];
    if (i === 2) for (const r of pair) r.layer = 1;
  }
  const walk: Walk = { nodes: {}, links: {} };
  const nodeAt = (x: number, y: number, layer = 0) => {
    const id = `wn:${x},${y},${layer}`;
    walk.nodes[id] ??= { id, pos: { x, y }, layer, provenance: { source: 'osm' } };
    return walk.nodes[id];
  };
  const link = (
    id: string,
    a: [number, number],
    b: [number, number],
    kind: 'footway' | 'steps',
    layer = 0,
  ) => {
    const from = nodeAt(...a, layer),
      to = nodeAt(...b, layer);
    walk.links[id] = {
      id,
      from: from.id,
      to: to.id,
      line: [from.pos, to.pos],
      kind,
      layer,
      widthM: 2,
      provenance: { source: 'osm' },
    };
  };
  paths.forEach((nodes, k) =>
    nodes.slice(1).forEach((b, i) => link(`wl:p${k}-${i}`, nodes[i]!, b, 'footway')),
  );
  steps.forEach(([a, b], k) => link(`wl:s${k}`, a!, b!, 'steps'));
  footbridges.forEach(([a, b], k) => link(`wl:f${k}`, a!, b!, 'footway', 1));
  city.walk = walk;
  city.context = { features: river };
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const heights = cityHeights(net, city);
  const pieces = (id: string) =>
    net.walk.links.filter((l) => l.id.split('/')[0]!.split('-')[0] === id);
  /** The drawn walk surface (less its paving) at (x, y) on the mapped way `id`. */
  const floor = (id: string, x: number, y: number) => {
    const p = { x, y };
    const l = pieces(id).find((l) => {
      const [a, b] = [l.line[0]!, l.line.at(-1)!];
      return (
        Math.min(a.x, b.x) - 1e-6 <= x &&
        x <= Math.max(a.x, b.x) + 1e-6 &&
        Math.min(a.y, b.y) - 1e-6 <= y &&
        y <= Math.max(a.y, b.y) + 1e-6
      );
    })!;
    return walkHeight(net, heights, l)(p) - 0.14;
  };
  /** The road surface at (x, y) where a road at grade lies there. */
  const road = (x: number, y: number) => {
    const p = { x, y };
    const r = net.roads.find(
      (r) => r.grade === 0 && pointInPolygon(p, [...r.surface, r.surface[0]!]),
    );
    return r && roadSurfaceAt(r, heights.roads[r.idx]!, p);
  };
  /** Each walk node of a mapped way, with the heights of the drawn links meeting there. */
  const meetings = (id: string) =>
    [...new Set(pieces(id).flatMap((l) => [l.from, l.to]))].map((v) => {
      const node = net.walk.nodes[v]!;
      const at = node.links
        .map((j) => net.walk.links[j]!)
        .filter((l: CWalkLink) => l.kind !== 'access' && l.kind !== 'crossing');
      return { node, heights: at.map((l) => walkHeight(net, heights, l)(node.pos)) };
    });
  const step = ({ heights }: { heights: number[] }) => Math.max(...heights) - Math.min(...heights);
  return { city, net, heights, pieces, floor, road, meetings, step };
}

test('T520 a footway at grade crossing a bridge approach meets its sidewalks and carriageway at one height', () => {
  // A footway across the western approach at x = -50, 35 m from the water's edge: TASK-518's ramp
  // stands 1.33 m up there. On main the footway stayed on the ground and met each sidewalk
  // with a step, under the carriageway's surface.
  const {
    floor,
    road,
    meetings,
    step,
    heights,
    pieces,
    net,
    city: c,
  } = city([
    [
      [-50, -50],
      [-50, 60],
    ],
  ]);
  const top = road(-50, 0)!;
  expect(top).toBeGreaterThan(1);
  // One height at every node: the sidewalks the compiler joined it to.
  const nodes = meetings('wl:p0');
  expect(nodes.filter((m) => m.heights.length > 2).length).toBeGreaterThanOrEqual(2);
  for (const m of nodes) expect(step(m)).toBeLessThanOrEqual(0.02);
  // On the carriageway it lies on the road's surface.
  for (let y = -3; y <= 3; y += 0.5)
    if (road(-50, y) !== undefined) expect(floor('wl:p0', -50, y)).toBeCloseTo(road(-50, y)!, 1);
  // Down at 6% at most (rounded), to the ground well before its ends.
  for (let y = -49; y <= 60; y++)
    expect(Math.abs(floor('wl:p0', -50, y) - floor('wl:p0', -50, y - 1))).toBeLessThanOrEqual(
      0.06 + 1e-6,
    );
  expect(floor('wl:p0', -50, -50)).toBe(0);
  expect(floor('wl:p0', -50, 60)).toBe(0);
  expect(heights.rampJoins.every((j) => j.cappedBy === undefined)).toBe(true);
  // Walkers stand on it, and on the sidewalk it climbs to.
  expect(heights.rampWalkAt({ x: -50, y: 10 })).toBeCloseTo(floor('wl:p0', -50, 10), 2);
  // (TASK-518 lifted the sidewalk with its road; walkers stood on the ground under it.)
  expect(heights.rampWalkAt({ x: -45, y: 4 })).toBeCloseTo(road(-45, 3)!, 1);
  // Raised over the ground, it stands on retaining walls, with a railing where 1 m up or more.
  const { counts } = buildFootbridges(net, c, heights);
  expect(counts.rampLinks).toBe(pieces('wl:p0').filter((l) => heights.rampLinks.has(l.idx)).length);
  expect(counts.rampLinks).toBeGreaterThan(0);
  expect(counts.rampWallM).toBeGreaterThan(2 * 20);
  // The railing runs along the wall both ways from 1 m up down to a 0.5 m drop: over 1 m for 5.5 m
  // and from 1 to 0.5 m for 8.3 m at 6%, on both sides of both ramps (about 55 m; 22 m from 1 m up
  // only), each run one rail with a post at either end.
  expect(counts.rampRailM).toBeGreaterThan(40);
  expect(counts.rampRails).toBeGreaterThan(0);
  expect(counts.rampRailPosts).toBeGreaterThanOrEqual(2 * counts.rampRails);
});

test('T520 a pin too near for 6% steepens the ramp to 1:12 at most, and a surface beyond reach is met short and reported', () => {
  // Stairs land on the footway 20 m north of the road's axis (about 16 m from the sidewalk): 6%
  // reaches 0.96 m there, short of the 1.33 m; 1:12 reaches it. South of it, the way ends 7 m off
  // the axis (about 3 m from the sidewalk): 1:12 rises 0.25 m there.
  const { floor, road, meetings, step, heights } = city(
    [
      [
        [-50, -7],
        [-50, 20],
        [-50, 40],
      ],
    ],
    [
      [
        [-50, 20],
        [-60, 20],
      ],
    ],
  );
  const top = road(-50, 0)!;
  // Held at grade at the stairs and at the dead end.
  expect(floor('wl:p0', -50, 20)).toBe(0);
  expect(floor('wl:p0', -50, -7)).toBe(0);
  expect(floor('wl:p0', -50, 30)).toBe(0);
  for (let y = -6; y <= 20; y++)
    if (y !== -3)
      // the step at the southern sidewalk, reported below
      expect(Math.abs(floor('wl:p0', -50, y) - floor('wl:p0', -50, y - 1))).toBeLessThanOrEqual(
        1 / 12 + 1e-6,
      );
  // North it meets its sidewalk; south the dead end holds it short, and that is reported.
  const joined = meetings('wl:p0').filter((m) => m.heights.length > 2);
  const north = joined.find((m) => m.node.pos.y > 0)!,
    south = joined.find((m) => m.node.pos.y < 0)!;
  expect(step(north)).toBeLessThanOrEqual(0.02);
  expect(step(south)).toBeGreaterThan(0.3);
  const short = heights.rampJoins.find((j) => j.node === south.node.idx)!;
  expect(short).toMatchObject({ cappedBy: 'end' });
  expect(short.heightM).toBeGreaterThan(top - 0.3);
  expect(short.reachedM).toBeLessThan(short.heightM - 0.5);
  expect(short.reachedM).toBeCloseTo((south.node.pos.y + 7) / 12, 1);
});

test('T520 a footway that ends on a lifted carriageway meets its surface there', () => {
  // OSM joins a crossing's approach to the road's centre line: the mapped way ends on the
  // carriageway, 1.4 m up, joined to the sidewalk it crosses on the way.
  const { floor, road, heights, net, pieces } = city([
    [
      [-50, 60],
      [-50, 0],
    ],
  ]);
  expect(floor('wl:p0', -50, 0)).toBeCloseTo(road(-50, 0)!, 2);
  const end = net.walk.nodes.find((n) => n.pos.y === 0 && n.pos.x === -50)!;
  const join = heights.rampJoins.find((j) => j.node === end.idx)!;
  expect(join.cappedBy).toBeUndefined();
  expect(pieces('wl:p0').every((l) => heights.rampLinks.has(l.idx))).toBe(true);
});

test('T520 a ramp passing under a deck stays at its height there, so no headroom shrinks', () => {
  // The footway of the first test, under a footbridge 15 m south of the road's axis: its ramp
  // would stand 0.67 m up there (6% down from the 1.33 m sidewalk 11 m away). It is pinned there,
  // and climbs from it at 1:12 at most (the join falls short, reported).
  const { floor, heights, pieces } = city(
    [
      [
        [-50, -50],
        [-50, 60],
      ],
    ],
    [],
    [
      [
        [-70, -15],
        [-30, -15],
      ],
    ],
  );
  expect(floor('wl:p0', -50, -15)).toBe(0);
  expect(floor('wl:p0', -50, -10)).toBeGreaterThan(0.2);
  expect(pieces('wl:p0').some((l) => heights.rampLinks.has(l.idx))).toBe(true);
  expect(heights.rampJoins.some((j) => j.cappedBy === 'deck')).toBe(true);
});
