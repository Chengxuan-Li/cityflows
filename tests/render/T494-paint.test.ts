import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import {
  cumulativeLengths,
  deepInside,
  nearestOnPolyline,
  pointAtDistance,
} from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile, type CompiledCity, type CRoad } from '../../src/network';
import { paintedLaneEdges, separateCarriageways } from '../../src/render/road-paint';
import {
  keepClearBoxes,
  keepClearMarkings,
  paintedGores,
  roadMarkingGeometry,
  transitionMarkings,
} from '../../src/render/marking-geometry';
import { markingThemes } from '../../src/render/style';
import { allocateId, type City } from '../../src/schema';

// TASK-494: paint where carriageways lie on each other, lane splits, glyphs and gores.

const compiled = (city: City) => {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.compiled;
};
const roadOf = (net: CompiledCity, id: string) => net.roads[net.index.road.get(id as never)!]!;
const block = (net: CompiledCity, road: CRoad) => {
  const lanes = road.lanes.map((i) => net.lanes[i]!);
  const ring = [
    ...paintedLaneEdges(lanes[0]!, lanes).left,
    ...paintedLaneEdges(lanes.at(-1)!, lanes).right.reverse(),
  ];
  return [...ring, ring[0]!];
};
const samples = (line: Vec2[], stepM = 0.5) => {
  const lengths = cumulativeLengths(line),
    total = lengths.at(-1)!;
  return Array.from({ length: Math.floor(total / stepM) }, (_, i) =>
    pointAtDistance(line, lengths, (i + 0.5) * stepM),
  );
};
const lengthOf = (line: Vec2[]) => cumulativeLengths(line).at(-1)!;
const us = markingThemes.us;
const edgeLines = (net: CompiledCity, city: City, road: CRoad) =>
  roadMarkingGeometry(net, road, city, us).below.filter((s) => s.role === 'edge');

test('T494: an edge line stops where another carriageway of its level crosses its lanes', () => {
  // Two one-way roads crossing without a node (two ways drawn across each other), and the same on
  // two levels.
  for (const layer of [0, 1]) {
    const { city, node, road } = buildCity('Crossing', 494);
    const options = { roadClass: 'primary', lanes: 2 } as const;
    const a = road(node(-80, 0), node(80, 0), options);
    const b = road(node(0, -80, layer), node(0, 80, layer), options);
    const net = compiled(city);
    const [ra, rb] = [roadOf(net, a.id), roadOf(net, b.id)];
    for (const [own, other] of [
      [ra, rb],
      [rb, ra],
    ] as const) {
      const inside = edgeLines(net, city, own)
        .flatMap((s) => samples(s.points))
        .filter((p) => deepInside(p, block(net, other), 0.4));
      if (layer) expect(inside.length).toBeGreaterThan(10);
      else expect(inside).toEqual([]);
      // Outside the other road each side keeps its line.
      const kept = edgeLines(net, city, own).reduce((sum, s) => sum + lengthOf(s.points), 0);
      expect(kept).toBeGreaterThan(2 * (160 - 20));
    }
  }
});

test('T494: the road a carriageway carries on into is not another carriageway', () => {
  // At a node the next road's lane block can reach back over the end of this one (Philadelphia
  // r:1685 into the wider r:1686): its edge lines there are kept.
  const { city, node, road } = buildCity('Bend', 494);
  const options = { roadClass: 'primary', lanes: 2 } as const;
  const bend = node(0, 0);
  const a = road(node(-80, 0), bend, options);
  const b = road(bend, node(60, 45), options);
  const back = road(bend, node(-80, 8), options);
  const net = compiled(city);
  const [ra, rb, rback] = [a, b, back].map((r) => roadOf(net, r.id));
  expect(separateCarriageways(ra!, rb!)).toBe(false);
  // A road leaving the node back beside it is one.
  expect(separateCarriageways(ra!, rback!)).toBe(true);
});

test('T494: a lane that splits into two roads has no lane-drop marking; a lane drop keeps it', () => {
  for (const arms of [[1, 1], [2]]) {
    const { city, node, road } = buildCity('Split', 494);
    const centre = node(0, 0);
    const trunk = road(node(-120, 0), centre, { roadClass: 'primary', lanes: 3 });
    arms.forEach((lanes, i) =>
      road(centre, node(120, arms.length > 1 ? (i ? 15 : -15) : 0), {
        roadClass: 'primary',
        lanes,
      }),
    );
    const net = compiled(city);
    const r = roadOf(net, trunk.id);
    // The compiler tapers one lane in both: the middle one at the split.
    expect(r.lanes.filter((i) => net.lanes[i]!.taperEndM > 0)).toHaveLength(1);
    const roles = transitionMarkings(net, r, us).map((s) => s.role);
    const marked = roles.includes('hatch') && roles.includes('arrow');
    expect(marked).toBe(arms.length === 1);
  }
});

test('T494: a merge arrow is drawn whole before its taper, or not at all', () => {
  for (const taperM of [0, 7.5]) {
    const { city, node, road } = buildCity('Short drop', 494);
    const b = node(0, 0),
      c = node(10, 0);
    road(node(-100, 0), b, { roadClass: 'primary', lanes: 2 });
    const short = road(b, c, { roadClass: 'primary', lanes: 2 });
    road(c, node(100, 0), { roadClass: 'primary', lanes: 1 });
    const net = compiled(city);
    const r = roadOf(net, short.id);
    const ending = r.lanes.map((i) => net.lanes[i]!).filter((l) => l.taperEndM);
    expect(ending).toHaveLength(1);
    // Its taper over 5 m of 10: the arrow stands whole before it. Over the last 7.5 m (as Lübeck
    // r:2417's 10.6 m lane), the arrow's centre, 3.75 m in, would lie on the taper: none.
    if (taperM) ending[0]!.taperEndM = taperM;
    const roles = transitionMarkings(net, r, us).map((s) => s.role);
    expect(roles).toContain('channel');
    expect(roles.includes('arrow')).toBe(!taperM);
  }
});

test('T494: a turn arrow is drawn whole, not squashed at its lane start', () => {
  const { city, node, road } = buildCity('Short approach', 494);
  const b = node(-20, 0),
    c = node(0, 0);
  road(node(-120, 0), b, { roadClass: 'primary', lanes: 2 });
  const approach = road(b, c, { roadClass: 'primary', lanes: 2 });
  road(c, node(0, -80), { roadClass: 'primary', lanes: 1 });
  road(c, node(0, 80), { roadClass: 'primary', lanes: 1 });
  const net = compiled(city);
  const r = roadOf(net, approach.id);
  // A stop line 9.4 m along the 15.5 m lanes (as Lübeck r:550's 9.2 m): the arrow's centre 7.5 m
  // before it, 1.9 m from the lane's start, half a 5 m arrow back.
  for (const i of r.lanes) net.lanes[i]!.stopM = 9.4;
  const arrows = roadMarkingGeometry(net, r, undefined, markingThemes.de).above.filter(
    (s) => s.role === 'arrow',
  );
  expect(arrows.length).toBeGreaterThan(0);
  const line = net.lanes[r.lanes[0]!]!.polyline;
  for (const arrow of arrows) {
    const along = arrow.points.map((p) => nearestOnPolyline(line, p).along);
    expect(Math.max(...along) - Math.min(...along)).toBeCloseTo(5, 1);
  }
});

test("T494: a gore's chevrons end at its branches' stop lines", () => {
  const { city, node, road, signal } = buildCity('Gore', 494);
  const split = node(0, 0);
  road(node(-120, 0), split, { roadClass: 'primary', lanes: 3 });
  const ends = [node(100, -2), node(100, 6)];
  const main = road(split, ends[0]!, { roadClass: 'primary', lanes: 2, via: [{ x: 20, y: -2 }] });
  const ramp = road(split, ends[1]!, { roadClass: 'ramp', lanes: 1, via: [{ x: 20, y: 6 }] });
  // Each branch ends at a signal: a stop line is drawn.
  [main, ramp].forEach((branch, i) => {
    const end = ends[i]!;
    const arms = [
      road(end, node(100, end.pos.y - 60), { roadClass: 'primary', lanes: 2 - i }),
      road(end, node(160, end.pos.y), { roadClass: 'primary', lanes: 2 - i }),
    ];
    signal(end, [
      [branch, arms[0]!],
      [branch, arms[1]!],
    ]);
  });
  const net = compiled(city);
  const r = roadOf(net, main.id);
  // The branches run side by side to their junctions; their stop lines 15 m before the cuts.
  for (const branch of net.roads.filter((x) => x.from === r.from && x.lanes.length < 3))
    for (const i of branch.lanes) net.lanes[i]!.stopM = net.lanes[i]!.lengthM - 15;
  const gores = paintedGores(net, net.nodes[r.from]!);
  expect(gores.length).toBeGreaterThan(0);
  const line = net.lanes[r.lanes[0]!]!.polyline;
  const stop = net.lanes[r.lanes[0]!]!.stopM;
  const reach = Math.max(
    ...gores.flatMap((g) => g.ring.map((p) => nearestOnPolyline(line, p).along)),
  );
  expect(reach).toBeGreaterThan(stop - 10);
  expect(reach).toBeLessThan(stop + 0.5);
});

test("T494: a mouth's keep-clear legends stand abreast across its lanes", () => {
  const { city, node, road, place } = buildCity('Mouth', 494);
  const street = road(node(0, 0), node(160, 0), { roadClass: 'primary', lanes: 2 });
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
          roadId: street.id,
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
  const r = roadOf(net, street.id);
  const lanes = r.lanes.map((i) => net.lanes[i]!);
  const theme = markingThemes.uk;
  const [near, far] = lanes.map((l) => keepClearBoxes(net, l, theme, city));
  expect(near).toHaveLength(1);
  expect(far).toHaveLength(1);
  // The exit's lane and the lane its traffic crosses keep different stretches clear (as Boston
  // r:2668's at 35 and 42 m): both legends stand at the middle of the stretch the boxes share.
  expect(near![0]!.fromM).not.toBeCloseTo(far![0]!.fromM, 1);
  const centres = lanes.map((lane) => {
    const along = keepClearMarkings(net, r, theme, city)
      .flatMap((s) => s.points)
      .map((p) => nearestOnPolyline(lane.polyline, p))
      .filter((on) => on.away < lane.widthM / 2)
      .map((on) => on.along);
    expect(along.length).toBeGreaterThan(20);
    return (Math.min(...along) + Math.max(...along)) / 2;
  });
  expect(Math.abs(centres[0]! - centres[1]!)).toBeLessThan(0.05);
});

test("T494: no hatch or merge arrow on another carriageway's lanes", () => {
  // A lane drop whose taper lies on a one-way road drawn across it without a node.
  for (const across of [false, true]) {
    const { city, node, road } = buildCity('Drop across', 494);
    const b = node(0, 0),
      c = node(40, 0);
    road(node(-100, 0), b, { roadClass: 'primary', lanes: 2 });
    const drop = road(b, c, { roadClass: 'primary', lanes: 2 });
    road(c, node(100, 0), { roadClass: 'primary', lanes: 1 });
    if (across) road(node(30, -60), node(30, 60), { roadClass: 'primary', lanes: 2 });
    const net = compiled(city);
    const r = roadOf(net, drop.id);
    const other = net.roads.find(
      (x) => x.lanes.length === 2 && x.idx !== r.idx && x.from !== r.to && x.to !== r.from,
    );
    const shapes = transitionMarkings(net, r, us).filter((s) => s.role !== 'lane');
    expect(shapes.some((s) => s.role === 'hatch')).toBe(true);
    const crossing = across ? block(net, other!) : null;
    const inside = shapes
      .flatMap((s) => s.points)
      .filter((p) => crossing && deepInside(p, crossing, 0.2));
    if (across) expect(inside).toEqual([]);
  }
});
