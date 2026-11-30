import { expect, test } from 'vitest';
import {
  auditGeometry,
  bundledIds,
  compileBundled,
  compileCity,
  endOverlaps,
  joinAudit,
  junctionShapeAudit,
  laneExtent,
  laneExtentTotals,
  laneOverlaps,
  laneFoldAudit,
  markingAudit,
  markingLines,
  roadWidthAudit,
  surfaceEdges,
  throughAudit,
  totals,
  unrelatedOverlaps,
  directionPairs,
  pairGapAudit,
} from '../../bench/geometry-audit';
import { buildCity } from '../../src/fixtures/build-city';
import { cumulativeLengths } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile, type CompiledCity, type CRoad } from '../../src/network';
import { markingLengths } from '../../bench/junction-audit';
import { markingThemes } from '../../src/render/style';
import type { City } from '../../src/schema';

/** A straight two-way secondary street west to east with a degree-two node `k` on it (a through
 * join), a tertiary side street south from `m` (a T), and an unrelated one-way road 40 m north. */
function fixture() {
  const { city, node, road } = buildCity('T34', 1);
  const w = node(-100, 0),
    k = node(-50, 0),
    m = node(0, 0),
    e = node(100, 0),
    s = node(0, 100),
    p = node(-100, -40),
    q = node(100, -40);
  const two = (a: typeof w, b: typeof w, roadClass: 'secondary' | 'tertiary', group: string) => [
    road(a, b, { roadClass, streetGroupId: group }),
    road(b, a, { roadClass, streetGroupId: group }),
  ];
  const [wk] = two(w, k, 'secondary', 'g:wk');
  const [km] = two(k, m, 'secondary', 'g:km');
  const [me, em] = two(m, e, 'secondary', 'g:east');
  two(m, s, 'tertiary', 'g:side');
  const pq = road(p, q, { roadClass: 'secondary' });
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const net = result.compiled;
  const at = (id: string) => net.roads[net.index.road.get(id as never)!]!;
  return {
    city: city as City,
    net,
    wk: at(wk!.id),
    km: at(km!.id),
    me: at(me!.id),
    em: at(em!.id),
    pq: at(pq.id),
    k: net.nodes[net.index.node.get(k.id)!]!,
    m: net.nodes[net.index.node.get(m.id)!]!,
  };
}

const shift = (points: Vec2[], dx: number, dy: number) =>
  points.map((p) => ({ x: p.x + dx, y: p.y + dy }));

function relayLanes(net: CompiledCity, road: CRoad, dx: number, dy: number) {
  for (const i of road.lanes) {
    const lane = net.lanes[i]!;
    lane.polyline = shift(lane.polyline, dx, dy);
    lane.cumulative = cumulativeLengths(lane.polyline);
  }
}

test('measure 11 credits only the median opened by mapped offsets and lane widths', () => {
  const { city, node, road } = buildCity('mapped median', 1);
  const pair = { roadClass: 'motorway' as const, lanes: 2 };
  const a = road(node(0, 0), node(100, 0), pair);
  const b = road(node(100, -8.5), node(0, -8.5), pair);
  a.lateralOffsetM = 1.75;
  for (const lane of b.lanes) lane.widthM = 3.25;
  for (const r of [a, b]) {
    r.corridorId = 'divided';
    r.provenance = { source: 'osm', inferred: [] };
  }
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const net = result.compiled;
  const measure = () => totals(auditGeometry(city, net));

  // The drawn median is 3.5 m wide. The tags' 2 m delta is evidence for the mapped edge
  // positions, not a cap on how much of the gap those positions explain.
  expect(measure()).toMatchObject({ voidM2: 0, voidPairs: 0, mappedMedianM2: 273 });

  // A further 0.75 m of separation is not in the source geometry.
  relayLanes(net, net.roads[net.index.road.get(a.id)!]!, 0, 0.75);
  expect(measure()).toMatchObject({ voidM2: 68.25, voidPairs: 1, mappedMedianM2: 273 });

  // A gap of the mapped width in the wrong place still leaves an unexplained strip.
  relayLanes(net, net.roads[net.index.road.get(b.id)!]!, 0, 0.75);
  expect(measure()).toMatchObject({ voidM2: 68.25, voidPairs: 1, mappedMedianM2: 204.75 });

  // The same canonical offset can be a synthetic adjustment, not mapped placement.
  a.provenance.inferred = ['separated'];
  expect(measure()).toMatchObject({ voidM2: 273, voidPairs: 1, mappedMedianM2: 0 });
});

test('T34.0: every measure is zero on clean geometry', () => {
  const { city, net } = fixture();
  const audit = auditGeometry(city, net);
  const t = totals(audit);
  console.info('T34.0', t);
  for (const key of [
    'widthMaxM',
    'gapMaxM',
    'foldBackSteps',
    'foldCrossings',
    'foldCusps',
    'throughFarM',
    'throughNearM',
    'throughLaneM',
    'overlapM2',
    'junctionSelfX',
    'bulgeM2',
    'joinGapMaxM',
    'markingMaxM',
  ] as const)
    expect(t[key], key).toBe(0);
  // Every measure saw something: the street's pairs, the T, the through join, the markings.
  expect(t.gapPairs).toBeGreaterThanOrEqual(3);
  expect(t.throughNodes).toBe(1);
  expect(audit.joins.map((j) => j.joins)).toEqual([2]);
  // The T is the one junction with a curb radius; the four dead ends' caps are not junctions.
  expect(audit.junctions.filter((j) => j.radiusM > 0).map((j) => j.radiusM)).toEqual([9]);
  // Centre lines on the eight two-way roads; the one-way single lane has none.
  expect(audit.markings.filter((m) => m.lines > 0).length).toBe(8);
  expect(audit.widths.every((w) => w.samples > 0)).toBe(true);
});

test('T34.1: a road whose surface is built too narrow', () => {
  const { city, net, wk } = fixture();
  // Right of travel (east) is +y: the outer edge moves 0.5 m in.
  const [left, right] = surfaceEdges(wk);
  wk.surface = [...left, ...shift(right, 0, -0.5).reverse()];
  const { audit } = roadWidthAudit(city, net, wk);
  expect(audit.maxM).toBeCloseTo(0.5, 6);
  expect(audit.side).toBe('right');
  expect(audit.p95M).toBeCloseTo(0.5, 6);
});

test('T34.2: the two directions’ centre lines parting', () => {
  const { city, net, wk } = fixture();
  const pair = directionPairs(city, net).find((p) => p.a === wk || p.b === wk)!;
  expect(pairGapAudit(net, pair.a, pair.b, pair.kind, [0, 0]).maxM).toBe(0);
  // The westbound direction moves 0.3 m north, away from the eastbound one.
  const westbound = pair.a === wk ? pair.b : pair.a;
  relayLanes(net, westbound, 0, -0.3);
  const gap = pairGapAudit(net, pair.a, pair.b, pair.kind, [0, 0]);
  expect(gap.maxM).toBeCloseTo(0.3, 6);
  expect(gap.signedM).toBeCloseTo(0.3, 6);
  relayLanes(net, westbound, 0, 0.6);
  expect(pairGapAudit(net, pair.a, pair.b, pair.kind, [0, 0]).signedM).toBeCloseTo(-0.3, 6);
});

test('T34.3: a folded lane', () => {
  const { city, net, km } = fixture();
  const lane = net.lanes[km.lanes[0]!]!;
  expect(laneFoldAudit(city, net, lane)).toMatchObject({ backSteps: 0, crossings: 0, cusps: 0 });
  const [start, end] = [lane.polyline[0]!, lane.polyline.at(-1)!];
  const y = start.y;
  // Forward to x -20, a zigzag back to -29 that crosses its own first leg, then on.
  lane.polyline = [
    start,
    { x: -30, y },
    { x: -26, y: y + 1 },
    { x: -28, y: y - 1 },
    { x: -29, y: y + 1 },
    { x: -20, y },
    end,
  ];
  const fold = laneFoldAudit(city, net, lane);
  expect(fold.backSteps).toBe(1);
  expect(fold.backStepM).toBeCloseTo(3, 1);
  expect(fold.crossings).toBeGreaterThan(0);
  expect(fold.cusps).toBeGreaterThan(0);
});

test('T34.4: a through road’s far edge bulging across the junction', () => {
  const { city, net, m } = fixture();
  expect(throughAudit(city, net, m)).toMatchObject({ farM: 0, nearM: 0, laneM: 0 });
  // The outline's north edge (the far side; the side street leaves south) moves 1 m out.
  m.outline = m.outline.map((p) => (p.y < -3.4 ? { x: p.x, y: p.y - 1 } : p));
  const through = throughAudit(city, net, m)!;
  expect(through.farM).toBeCloseTo(1, 2);
  expect(through.nearM).toBe(0);
  expect(through.signedM).toBeCloseTo(1, 2);
});

test('T34.4: a through road’s lanes dipping toward the node', () => {
  const { city, net, m, me } = fixture();
  relayLanes(net, me, 0, 0.8);
  expect(throughAudit(city, net, m)!.laneM).toBeCloseTo(0.8, 6);
});

test('T34.5: two overlapping unrelated roads', () => {
  const { city, net, pq } = fixture();
  expect(unrelatedOverlaps(city, net)).toEqual([]);
  // The road 40 m north moves onto the street: its 3.5 m overlap the street's 7 m.
  pq.surface = shift(pq.surface, 0, 40);
  const overlaps = unrelatedOverlaps(city, net);
  expect(overlaps.length).toBeGreaterThan(0);
  // Over the street's ends from x -100 to 100 less the side street's own pair: 3.5 m wide.
  const total = overlaps.reduce((sum, o) => sum + o.areaM2, 0);
  expect(total).toBeGreaterThan(3.5 * 150);
});

test('T34.6: a bulging and a self-intersecting junction outline', () => {
  const { city, net, m } = fixture();
  expect(junctionShapeAudit(city, net, m)).toMatchObject({ selfIntersections: 0, bulgeM2: 0 });
  const outline = [...m.outline];
  // A lobe 20 m north of the junction, 4 m wide at its base.
  const north = outline.reduce((best, p, i) => (p.y < outline[best]!.y ? i : best), 0);
  const base = outline[north]!;
  m.outline = [
    ...outline.slice(0, north + 1),
    { x: base.x + 2, y: base.y - 20 },
    { x: base.x + 4, y: base.y },
    ...outline.slice(north + 1),
  ];
  const bulging = junctionShapeAudit(city, net, m)!;
  expect(bulging.bulgeM2).toBeGreaterThan(10);
  expect(bulging.outlineBulgeM2).toBe(bulging.bulgeM2);
  // Two vertices a third of the ring apart swapped: the ring crosses itself.
  const crossed = [...outline];
  const i = Math.floor(crossed.length / 6),
    j = i + Math.floor(crossed.length / 3);
  [crossed[i], crossed[j]] = [crossed[j]!, crossed[i]!];
  m.outline = crossed;
  expect(junctionShapeAudit(city, net, m)!.selfIntersections).toBeGreaterThan(0);
});

test('T34.7: a broken through join', () => {
  const { net, k, km } = fixture();
  expect(joinAudit(net, k)).toMatchObject({ maxM: 0, joins: 2, over: 0 });
  relayLanes(net, km, 0, 0.4);
  expect(joinAudit(net, k)).toMatchObject({ maxM: 0.4, over: 1 });
});

test('T34.8: a marking off its offset', () => {
  const { net, em } = fixture();
  const lines = markingLines(net, em);
  expect(lines.length).toBeGreaterThan(0);
  expect(markingAudit(net, em, lines)).toMatchObject({ maxM: 0, over: 0 });
  const off = markingAudit(
    net,
    em,
    lines.map((line) => shift(line, 0, 0.3)),
  )!;
  expect(off.maxM).toBeCloseTo(0.3, 6);
  expect(off.over).toBe(lines.length);
});

test('T34.9: a junction at another grade hides no lane overlap (TASK-231, TASK-233)', () => {
  // Two unrelated one-way roads in a tunnel (layer -1) 2 m apart, their 3.5 m lanes overlapping,
  // and with `street` a three-arm junction at grade 0 right above them (Munich's r:196/r:416 under
  // n:204, Trappentreustraße).
  const tunnel = (street: boolean) => {
    const { city, node, road } = buildCity('T34.9', 1);
    const a = road(node(-100, 0, -1), node(100, 0, -1), { roadClass: 'secondary' });
    const b = road(node(100, 2, -1), node(-100, 2, -1), { roadClass: 'secondary' });
    if (street) {
      const m = node(0, 1);
      for (const [x, y, group] of [
        [0, -100, 'g:n'],
        [0, 100, 'g:s'],
        [100, -40, 'g:e'],
      ] as const) {
        const end = node(x, y);
        road(m, end, { roadClass: 'secondary', streetGroupId: group });
        road(end, m, { roadClass: 'secondary', streetGroupId: group });
      }
    }
    const result = compile(city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return { city: city as City, net: result.compiled, pair: `${a.id}/${b.id}` };
  };
  const area = ({ city, net, pair }: ReturnType<typeof tunnel>) =>
    laneOverlaps(city, net).find((o) => o.roads === pair)?.areaM2;
  const above = tunnel(true);
  const junction = above.net.nodes.find((n) => n.pos.x === 0 && n.pos.y === 1)!;
  expect(junction.outline.length).toBeGreaterThan(2);
  const alone = area(tunnel(false))!;
  expect(alone).toBeGreaterThan(150);
  expect(area(above)).toBe(alone);
});

test('T34.9: measure 9 leaves out inner-road overlap under the drawn group surface (TASK-375)', () => {
  const { city, node, road } = buildCity('T34 group overlap', 1);
  const a = node(0, 0, 1);
  const b = node(12, 0, 1);
  const inner = [road(a, b), road(a, b)];
  const id = 'jg:1';
  city.junctionGroups = {
    [id]: {
      id,
      nodes: [a.id, b.id],
      innerRoads: inner.map((r) => r.id),
      signal: null,
      provenance: { source: 'generated' },
    },
  };
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const net = result.compiled;
  const pair = inner.map((r) => r.id).join('/');
  const area = laneOverlaps(city, net, false).find((o) => o.roads === pair)!.areaM2;
  expect(area).toBeGreaterThan(0);
  expect(endOverlaps(city, net)).toContainEqual(
    expect.objectContaining({ roads: pair, areaM2: area }),
  );
  expect(laneOverlaps(city, net)).toEqual([]);

  for (const r of net.roads) relayLanes(net, r, 0, 20);
  expect(laneOverlaps(city, net)).toEqual([expect.objectContaining({ roads: pair, areaM2: area })]);
});

test('T34.13: the audit reads a bundled archive as it reads the city it was made from', async () => {
  expect(bundledIds('all')).toHaveLength(10);
  expect(bundledIds('york,heathrow')).toEqual(['york', 'heathrow']);
  expect(() => bundledIds('york,leeds')).toThrow('Unknown bundled city leeds');
  const [archive, source] = await Promise.all([compileBundled('grid5x5'), compileCity('grid')]);
  expect(totals(auditGeometry(archive.city, archive.net))).toEqual(
    totals(auditGeometry(source.city, source.net)),
  );
});

test('T34.14: the audit draws a UK city in its own marking theme, with --bundled only (TASK-438)', () => {
  const { city, net, me } = fixture();
  // The UK centre line is 0.15 m wide, not the German divider's 0.12 m, so the default pass is blind to it.
  city.markingTheme = 'uk';
  expect(markingLines(net, me, city, markingThemes.uk)).not.toEqual([]);
  const lines = markingLines(net, me, city, markingThemes.uk);
  expect(markingAudit(net, me, lines)).toMatchObject({ maxM: 0, over: 0 });
  const off = markingAudit(
    net,
    me,
    lines.map((line) => shift(line, 0, 0.3)),
  )!;
  expect(off.maxM).toBeCloseTo(0.3, 6);
  expect(off.over).toBe(lines.length);
  const german = auditGeometry(city, net);
  const themed = auditGeometry(city, net, true);
  expect(german.markings.length).toBeGreaterThan(0);
  expect(themed.markings.map((m) => m.lines)).not.toEqual(german.markings.map((m) => m.lines));
  expect(themed.lengths).toEqual(markingLengths(net, city, markingThemes.uk));
  expect(german.lengths).toEqual(markingLengths(net));
});

test('T34.15: measure 13 sees a lane drawn off its road and one longer than its centreline (TASK-438)', () => {
  const { city, net, me, wk } = fixture();
  expect(laneExtent(city, net, me).outsideM).toBeLessThanOrEqual(0.05);
  expect(laneExtent(city, net, me).overCenterlineM).toBeLessThanOrEqual(0.05);
  relayLanes(net, me, 0, 9);
  const off = laneExtent(city, net, me);
  expect(off.outsideM).toBeGreaterThan(3);
  expect(off.overCenterlineM).toBeLessThanOrEqual(0.05);
  const lane = net.lanes[wk.lanes[0]!]!;
  lane.polyline = [
    ...lane.polyline,
    { x: lane.polyline.at(-1)!.x + 6, y: lane.polyline.at(-1)!.y },
  ];
  lane.cumulative = cumulativeLengths(lane.polyline);
  lane.lengthM = lane.cumulative.at(-1)!;
  const long = laneExtent(city, net, wk);
  expect(long.overCenterlineM).toBeGreaterThan(3);
  expect(laneExtentTotals([off, long, laneExtent(city, net, net.roads[0]!)])).toMatchObject({
    outsideOver3m: 1,
    overCenterlineOver3m: 1,
  });
});
