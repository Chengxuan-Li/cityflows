import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { headingAtDistance, pointAtDistance } from '../../src/geo/polyline';
import { compile, type CompiledCity } from '../../src/network';
import { crossingSpan } from '../../src/network/crossings';
import { bandTouches, startFields, waitingBody } from '../../src/network/stops';
import { limit } from '../timeouts';

// TASK-471's leftovers (sprint 2026-12-05, docs/tasks/TASK-471.md): places of the 12-05 audit.
async function open(id: string) {
  const { city } = await openBundled(id);
  const result = compile(city);
  if (!result.ok) throw new Error(`${id} did not compile`);
  return { city, net: result.compiled };
}
const laneOf = (net: CompiledCity, id: string) => net.lanes[net.index.lane.get(id)!]!;

test(
  'Sindelfingen: no moved line puts its car into the lanes of the node behind it',
  async () => {
    const { net } = await open('sindelfingen');
    // r:1578#0 moved 1.2 m into r:1570#0 at n:1566 before; it has no clear place now.
    const moved = net.lanes.filter((lane) => lane.stopMoved);
    expect(moved.length).toBeGreaterThan(0);
    for (const lane of moved)
      expect(
        startFields(net, lane).some((line) => bandTouches(line, waitingBody(lane, lane.stopM))),
        lane.id,
      ).toBe(false);
    const lane = laneOf(net, 'r:1578#0');
    expect(lane.stopMoved).toBeUndefined();
    expect(lane.stopM).toBe(lane.lengthM);
  },
  limit(120_000),
);

test(
  'London City n:507: the give-way line of r:1220 is one line across its lanes',
  async () => {
    const { net } = await open('london-city-airport');
    const lanes = net.roads[net.index.road.get('r:1220')!]!.lanes.map((i) => net.lanes[i]!);
    const back = lanes.map((lane) => lane.lengthM - lane.stopM);
    expect(back[0]).toBeGreaterThan(1);
    for (const b of back) expect(b).toBeCloseTo(back[0]!, 9);
  },
  limit(120_000),
);

test(
  'TASK-447 A, Philadelphia: a signal line moves back as one line or not at all',
  async () => {
    const { city, net } = await open('philadelphia');
    const signalLine = (id: string) => {
      const lane = laneOf(net, id);
      const span = crossingSpan(net, lane, true, city);
      return (span ? span.farM - 0.5 : lane.lengthM - 3) - lane.stopM;
    };
    // r:624 at n:625: both lanes 3.3 m behind their signal's line, which the crossing skews.
    const shifts = ['r:624#0', 'r:624#1'].map(signalLine);
    expect(shifts[0]).toBeGreaterThan(3);
    expect(shifts[1]).toBeCloseTo(shifts[0]!, 9);
    // r:1226 at n:642: only its fifth lane had a clear place; its line would have drawn a dog-leg.
    const road = net.roads[net.index.road.get('r:1226')!]!;
    for (const i of road.lanes) expect(net.lanes[i]!.stopMoved, net.lanes[i]!.id).toBeUndefined();
  },
  limit(120_000),
);

test(
  'York n:18: the crossing on the bending approach r:940 is one straight band, its stop line behind it',
  async () => {
    const { city, net } = await open('york');
    const lanes = net.roads[net.index.road.get('r:940')!]!.lanes.map((i) => net.lanes[i]!);
    const edges = lanes.map((lane) => {
      const span = crossingSpan(net, lane, true, city)!;
      return {
        near: pointAtDistance(lane.polyline, lane.cumulative, span.nearM),
        far: pointAtDistance(lane.polyline, lane.cumulative, span.farM),
        stop: pointAtDistance(lane.polyline, lane.cumulative, lane.stopM),
        heading: headingAtDistance(lane.polyline, lane.cumulative, span.farM),
      };
    });
    // Along the lanes where they cross it, each edge and the stop line step by under 0.25 m
    // across the lanes (it stepped by about a metre).
    const h = (edges[0]!.heading + edges[1]!.heading) / 2;
    const along = (p: { x: number; y: number }) => p.x * Math.cos(h) + p.y * Math.sin(h);
    for (const key of ['near', 'far', 'stop'] as const)
      expect(Math.abs(along(edges[0]![key]) - along(edges[1]![key])), key).toBeLessThan(0.25);
  },
  limit(120_000),
);
