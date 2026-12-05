import { expect, it } from 'vitest';
import { sixArms } from '../../src/fixtures/junctions';
import { nearestOnPolyline } from '../../src/geo/polyline';
import { compile, type CLane, type CompiledCity } from '../../src/network';
import { crossingSpan } from '../../src/network/crossings';
import { roadMarkingGeometry } from '../../src/render/marking-geometry';

// TASK-471: the paint follows a moved line. With two lanes a way, the 0 and 180 degree streets'
// inbound lanes move back; they give way, so their lines are drawn.
function city() {
  const source = sixArms({ lanes: 2 });
  source.nodes['n:1']!.control = 'yield';
  source.nodes['n:1']!.minorRoads = ['r:4', 'r:13'];
  const result = compile(source);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const moved = net.lanes.filter((lane) => lane.stopMoved);
  expect(moved.map((lane) => lane.id).sort()).toEqual(['r:13#0', 'r:4#0']);
  return { net, source, moved };
}

/** Where a road's paint of `role` lies along a lane, for the points over it. */
function along(net: CompiledCity, source: object, lane: CLane, role: 'stop' | 'arrow') {
  const { above, below } = roadMarkingGeometry(net, net.roads[lane.road]!, source);
  return [...above, ...below]
    .filter((s) => s.role === role)
    .flatMap((s) => s.points.map((p) => nearestOnPolyline(lane.polyline, p)))
    .filter((hit) => hit.away < lane.widthM / 2)
    .map((hit) => hit.along);
}

it('stop lines are drawn where cars wait', () => {
  const { net, source, moved } = city();
  for (const lane of moved) {
    const marks = along(net, source, lane, 'stop');
    expect(marks.length, lane.id).toBeGreaterThan(0);
    // Give-way marks reach 1 m back from their front, which is at the line or, off the
    // crossing's paint (TASK-241), behind it: never between the moved line and the lane's end.
    expect(Math.max(...marks), lane.id).toBeLessThanOrEqual(lane.stopM + 1e-6);
    expect(Math.min(...marks), lane.id).toBeGreaterThan(lane.stopM - 6);
  }
});

it('no arrow or crossing under a moved line', () => {
  const { net, source, moved } = city();
  for (const lane of moved) {
    const arrows = along(net, source, lane, 'arrow');
    expect(arrows.length, lane.id).toBeGreaterThan(0);
    expect(Math.max(...arrows), lane.id).toBeLessThan(lane.stopM - 2);
    const end = crossingSpan(net, lane, true, source)!;
    for (const at of along(net, source, lane, 'stop'))
      expect(at < end.farM || at > end.nearM, lane.id).toBe(true);
  }
});
