import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { cumulativeLengths, distance, pointAtDistance } from '../../src/geo/polyline';
import { compile } from '../../src/network';
import { roadMarkingGeometry, transitionMarkings } from '../../src/render/marking-geometry';
import { markingThemes } from '../../src/render/style';

test.each([
  ['de', 'uk', true],
  ['ch', 'de', true],
  ['gb', 'de', false],
  ['us', 'us', true],
  ['fr', 'uk', true],
  [undefined, 'de', true],
] as const)('M7 with country %s and style %s (solid: %s)', (country, style, solid) => {
  const { city, node, street, signal } = buildCity('Signal lane gain', 1);
  const junction = node(0, 0);
  const seam = node(-120, 0);
  street(node(-240, 0), seam);
  const west = street(seam, junction, 2);
  const east = street(node(120, 0), junction, 2);
  signal(junction, [west, east, street(node(0, 120), junction)]);
  if (country) city.country = country;
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const net = result.compiled;
  const theme = markingThemes[style];
  const dashM = theme.classes.residential.lane.dash![0];

  for (const [approach, tapered] of [
    [east[0], false],
    [west[0], true],
  ] as const) {
    const road = net.roads[net.index.road.get(approach.id)!]!;
    expect(road.lanes.some((i) => net.lanes[i]!.taperStartM > 0)).toBe(tapered);
    const { below, above } = roadMarkingGeometry(net, road, city, theme);
    const shapes = tapered ? transitionMarkings(net, road, theme, city) : [...below, ...above];
    const dividers = shapes.filter((s) => s.role === 'lane' && s.kind === 'line');
    const lengths = dividers.map((s) => cumulativeLengths(s.points).at(-1)!);
    expect(lengths.some((m) => m > 0.1 && m <= dashM + 0.001)).toBe(true);
    expect(
      lengths.some((m) => m > dashM + 0.001),
      approach.id,
    ).toBe(solid);
    expect(above.filter((s) => s.role === 'stop')).toHaveLength(1);
    if (!tapered) {
      const lane = net.lanes[road.lanes[0]!]!;
      const stop = pointAtDistance(lane.polyline, lane.cumulative, lane.stopM);
      const toStop = (line: (typeof dividers)[number]) => distance(line.points.at(-1)!, stop);
      const last = dividers.toSorted((a, b) => toStop(a) - toStop(b))[0]!;
      expect(toStop(last)).toBeCloseTo(lane.widthM / 2, 1);
      expect(cumulativeLengths(last.points).at(-1)).toBeCloseTo(solid ? 30 : dashM, 1);
    }
  }
});
