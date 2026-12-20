import { expect, test } from 'vitest';
import { pointInPolygon, segmentDistance } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import {
  allotmentLayout,
  allotmentLayouts,
  allotmentSize,
  withAllotmentAreas,
} from '../../src/render/allotments';
import { landCoverOf } from '../../src/render/land-cover';
import type { ContextFeature } from '../../src/schema';

/** A `w` by `h` m rectangle about the origin, turned `angle`, closed and anticlockwise. */
const rotated = (angle: number, w: number, h: number): Vec2[] => {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const ring = [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
    [-w / 2, -h / 2],
  ].map(([x, y]) => ({ x: c * x! - s * y!, y: s * x! + c * y! }));
  return ring;
};
const area = (ring: readonly Vec2[]) => {
  let sum = 0;
  for (let i = 0; i + 1 < ring.length; i++)
    sum += ring[i]!.x * ring[i + 1]!.y - ring[i + 1]!.x * ring[i]!.y;
  return sum / 2;
};
const centre = (ring: readonly Vec2[]) => {
  const n = ring.length - 1;
  let x = 0,
    y = 0;
  for (let i = 0; i < n; i++) {
    x += ring[i]!.x;
    y += ring[i]!.y;
  }
  return { x: x / n, y: y / n };
};

test('a site is laid out in plots of some 300 m², each inside it and apart from the others', () => {
  const site = rotated(0.6, 220, 130);
  const layout = allotmentLayout([site]);
  // Blocks of two rows across 130 m, some 15 plots a row along 220 m.
  expect(layout.plots.length).toBeGreaterThan(40);
  expect(layout.plots.length).toBeLessThan(110);
  for (const plot of layout.plots) {
    const m2 = area(plot.ring);
    expect(m2).toBeGreaterThan(allotmentSize.minPlotM2);
    expect(m2).toBeLessThan(420);
    for (const p of plot.ring) expect(pointInPolygon(p, site, 1e-3)).toBe(true);
  }
  // No plot's middle in another's lawn.
  for (const [i, a] of layout.plots.entries())
    for (const [j, b] of layout.plots.entries())
      if (i !== j) expect(pointInPolygon(centre(a.ring), b.ring)).toBe(false);
  // The rows run along the site's long side.
  expect(layout.axis).toBeCloseTo(0.6, 2);
});

test("a plot's shed, beds and trees stand in its lawn; the shed keeps to the law's size", () => {
  const layout = allotmentLayout([rotated(-0.3, 180, 110)]);
  let sheds = 0,
    beds = 0,
    trees = 0;
  for (const plot of layout.plots) {
    for (const shed of plot.sheds) {
      if (shed.kind === 'greenhouse') continue;
      sheds++;
      if (shed.kind === 'shed')
        expect(shed.widthM * shed.depthM).toBeLessThanOrEqual(allotmentSize.shedM2 + 1e-9);
      else
        expect(shed.widthM * (shed.depthM + shed.porchM)).toBeLessThanOrEqual(
          allotmentSize.denM2 + 1e-9,
        );
      // A door on every shed and garden house.
      expect(shed.openings.filter((o) => o.kind === 'door')).toHaveLength(1);
      expect(pointInPolygon(shed.pos, plot.ring)).toBe(true);
    }
    for (const bed of plot.beds) {
      beds++;
      for (const p of bed) expect(pointInPolygon(p, plot.ring, 0.02)).toBe(true);
      // Clear of the shed.
      for (const shed of plot.sheds) expect(pointInPolygon(shed.pos, bed)).toBe(false);
    }
    for (const tree of plot.trees) {
      trees++;
      expect(pointInPolygon(tree, plot.ring)).toBe(true);
    }
  }
  // Nearly every plot has a shed, most beds, and there are trees.
  expect(sheds).toBeGreaterThan(layout.plots.length * 0.8);
  expect(beds).toBeGreaterThan(layout.plots.length * 0.6);
  expect(trees).toBeGreaterThan(layout.plots.length * 0.8);
});

test('the layout is the same every time for a site, and differs between sites', () => {
  const site = rotated(0.2, 160, 90);
  expect(allotmentLayout([site])).toEqual(allotmentLayout([site]));
  const other = site.map((p) => ({ x: p.x + 7, y: p.y }));
  const shift = (ring: Vec2[]) => ring.map((p) => ({ x: p.x - 7, y: p.y }));
  expect(allotmentLayout([other]).plots.map((p) => shift(p.ring))).not.toEqual(
    allotmentLayout([site]).plots.map((p) => p.ring),
  );
});

test('mapped paths and buildings keep their place: no plot on a path, a mapped shed stands for its plot', () => {
  const site = rotated(0, 200, 110);
  const path = [
    { x: -100, y: 5 },
    { x: 100, y: -5 },
  ];
  const plain = allotmentLayout([site]);
  // A small building in the middle of one plot of the plain layout.
  const target = plain.plots[Math.floor(plain.plots.length / 2)]!;
  const middle = centre(target.ring);
  const shed = rotated(0, 3, 3).map((p) => ({ x: p.x + middle.x, y: p.y + middle.y }));
  const layout = allotmentLayout([site], {
    buildings: [shed],
    lines: [{ line: path, halfM: 1.2 }],
  });
  for (const plot of layout.plots)
    for (const p of plot.ring) expect(segmentDistance(p, path[0]!, path[1]!)).toBeGreaterThan(1);
  const mapped = layout.plots.find((plot) => pointInPolygon(middle, plot.ring));
  if (mapped) expect(mapped.sheds.filter((s) => s.kind !== 'greenhouse')).toEqual([]);
  // A building larger than a shed (a club house) takes its plots' place.
  const club = rotated(0, 14, 10).map((p) => ({ x: p.x + middle.x, y: p.y + middle.y }));
  const withClub = allotmentLayout([site], { buildings: [club], lines: [] });
  expect(withClub.plots.some((plot) => pointInPolygon(middle, plot.ring))).toBe(false);
});

test('the plots, beds and paths are land cover areas drawn over the site, the same list each time', () => {
  const site: ContextFeature = {
    kind: 'area',
    class: 'green',
    sub: 'allotments',
    rings: [rotated(0.4, 150, 80)],
  };
  const features: ContextFeature[] = [site];
  const source = { context: { features } };
  const drawn = withAllotmentAreas(features, source);
  expect(drawn).toBe(withAllotmentAreas(features, source));
  const keys = drawn.slice(1).map((f) => (f.kind === 'area' ? landCoverOf(f)?.key : undefined));
  const plots = keys.filter((k) => k === 'allotments:plot').length;
  expect(plots).toBe(allotmentLayouts(source).get(site as never)!.plots.length);
  expect(keys.filter((k) => k?.startsWith('allotments:bed')).length).toBeGreaterThan(plots / 2);
  // Every one an allotment kind: the plots, their beds and terraces, and the worn paths.
  expect(keys.every((k) => k?.startsWith('allotments:'))).toBe(true);
  expect(keys).toContain('allotments:path');
  // A place without allotments draws its own list.
  const none: ContextFeature[] = [];
  expect(withAllotmentAreas(none, { context: { features: none } })).toBe(none);
});

test('a strip between two paths is filled: its rows are fitted to it, its plots reach both paths', () => {
  // A 60 m strip between paths along its long sides: two rows back to back, some 30 m deep.
  const site = rotated(0.3, 240, 60);
  const c = Math.cos(0.3),
    s = Math.sin(0.3);
  const along = (y: number) => [
    { x: c * -130 - s * y, y: s * -130 + c * y },
    { x: c * 130 - s * y, y: s * 130 + c * y },
  ];
  const layout = allotmentLayout([site], {
    buildings: [],
    lines: [
      { line: along(-31), halfM: 1.2 },
      { line: along(31), halfM: 1.2 },
    ],
  });
  const plotted = layout.plots.reduce((sum, plot) => sum + area(plot.ring), 0);
  expect(plotted / (240 * 60)).toBeGreaterThan(0.8);
  // Every plot's hedge is on a path, the strip's edge.
  for (const plot of layout.plots)
    for (const hedge of plot.hedges) {
      const v = -s * hedge.from.x + c * hedge.from.y;
      expect(Math.abs(Math.abs(v) - 30)).toBeLessThan(1.5);
    }
});

test("a site's fence runs along its boundary but where a path comes in; fences and raised beds in it", () => {
  const site = rotated(0, 200, 110);
  // A path in across the short side.
  const path = [
    { x: -130, y: 0 },
    { x: -60, y: 0 },
  ];
  const layout = allotmentLayout([site], { buildings: [], lines: [{ line: path, halfM: 1.2 }] });
  const perimeter = layout.fences.filter((f) => f.kind === 'perimeter');
  const length = (fs: { from: Vec2; to: Vec2 }[]) =>
    fs.reduce((sum, f) => sum + Math.hypot(f.to.x - f.from.x, f.to.y - f.from.y), 0);
  // Nearly all the way round, the gate's width short.
  expect(length(perimeter)).toBeGreaterThan(2 * (200 + 110) - 20);
  expect(length(perimeter)).toBeLessThan(2 * (200 + 110) - 3);
  for (const f of perimeter)
    for (const p of [f.from, f.to]) expect(Math.hypot(p.x + 100, p.y)).toBeGreaterThan(2);
  // A hedge inside the fence, and fences between plots: wooden ones back to back, some wire.
  expect(length(layout.hedges)).toBeGreaterThan(length(perimeter) * 0.7);
  expect(layout.fences.some((f) => f.kind === 'wood')).toBe(true);
  expect(layout.fences.some((f) => f.kind === 'wire')).toBe(true);
  // No plot in the band the fence and hedge stand in.
  for (const plot of layout.plots)
    for (const p of plot.ring) {
      expect(Math.abs(p.x)).toBeLessThan(100 - allotmentSize.perimeterM + 1e-6);
      expect(Math.abs(p.y)).toBeLessThan(55 - allotmentSize.perimeterM + 1e-6);
    }
  // Some plots' beds are raised, and those are beds of the plot's.
  const raised = layout.plots.flatMap((plot) => plot.raised.map((r) => plot.beds.includes(r)));
  expect(raised.length).toBeGreaterThan(5);
  expect(raised.every(Boolean)).toBe(true);
  // Garden houses as well as tool sheds.
  const kinds = new Set(layout.plots.flatMap((plot) => plot.sheds.map((s) => s.kind)));
  expect(kinds.has('den') && kinds.has('shed')).toBe(true);
});

test('a plot has more in it than a shed: bins, butts, benches and shrubs, beds of several crops; paths round the plots', () => {
  const layout = allotmentLayout([rotated(0.2, 220, 130)]);
  const plots = layout.plots;
  const props = plots.flatMap((plot) => plot.props);
  const kinds = new Set(props.map((p) => p.kind));
  for (const kind of ['compost', 'butt', 'bench'] as const) expect(kinds.has(kind)).toBe(true);
  // Every thing on its plot's lawn.
  for (const plot of plots)
    for (const prop of plot.props) expect(pointInPolygon(prop.pos, plot.ring)).toBe(true);
  expect(props.length).toBeGreaterThan(plots.length * 1.5);
  const crops = new Set(plots.flatMap((plot) => plot.crops));
  expect(crops.size).toBeGreaterThanOrEqual(3);
  for (const plot of plots) expect(plot.crops).toHaveLength(plot.beds.length);
  // Bushes and shrubs: some five a plot on average.
  const plants = plots.reduce((sum, plot) => sum + plot.bushes.length + plot.shrubs.length, 0);
  expect(plants / plots.length).toBeGreaterThan(4);
  // Paths round the plots, none over a plot.
  expect(layout.paths.length).toBeGreaterThan(0);
  for (const plot of plots) {
    const mid = centre(plot.ring);
    expect(
      layout.paths.some(
        (rings) =>
          pointInPolygon(mid, rings[0]!) && !rings.slice(1).some((h) => pointInPolygon(mid, h)),
      ),
    ).toBe(false);
  }
});
