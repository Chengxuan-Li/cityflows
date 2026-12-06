import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { servedSignal } from '../../src/network/crossings';
import { waitsClear } from '../../src/network/stops';
import { limit } from '../timeouts';

// TASK-471: Boston n:541 (a six-arm node at the 10 m setback cap, where 310 of the recount's 334
// pairs of a car waiting at its line stood). Every lane with room for a clear place has its line
// there; r:3479#0 has none within 14 m and keeps its end. Moved, per lane (m): r:1912#1 11.2,
// r:542#0 2.8, r:1912#0 2.2 (phase 1's lanes.csv); since TASK-471's leftovers (2026-12-05)
// r:1912#0 stops at r:1912#1's line (one line per approach) and r:542#0 behind the crossing its
// car stood on (11.5). The morning's car-overlap counts are in docs/tasks/TASK-471.md.
test(
  'Boston n:541: every waiting car with a clear place within reach stands clear',
  async () => {
    const { city } = await openBundled('boston-logan');
    const result = compile(city);
    if (!result.ok) throw new Error('Boston did not compile');
    const net = result.compiled;
    const node = net.index.node.get('n:541')!;
    const lanes = net.lanes.filter((lane) => {
      const road = net.roads[lane.road]!;
      return road.to === node && lane.out.length && road.group === undefined;
    });
    expect(lanes.some((lane) => servedSignal(net, net.roads[lane.road]!))).toBe(false);
    const moved = Object.fromEntries(
      lanes
        .filter((lane) => lane.stopMoved)
        .map((lane) => [lane.id, Math.round((lane.lengthM - lane.stopM) * 10) / 10]),
    );
    expect(moved).toEqual({ 'r:1912#1': 11.2, 'r:542#0': 11.5, 'r:1912#0': 11.2 });
    expect(lanes.filter((lane) => !waitsClear(net, lane)).map((lane) => lane.id)).toEqual([
      'r:3479#0',
    ]);
  },
  limit(120_000),
);
