import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compile, type CompiledCity } from '../../src/network';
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
