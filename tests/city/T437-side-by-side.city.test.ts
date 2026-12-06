import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { cumulativeLengths, nearestOnPolyline, pointAtDistance } from '../../src/geo/polyline';
import { compile } from '../../src/network';
import { limit } from '../timeouts';

// TASK-437 phase 4 (sprint batch 3d): a side-by-side block is not laid where its ease would turn
// lanes like a turn.

async function compiled(id: string) {
  const { city } = await openBundled(id);
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return { city, net: result.compiled };
}

test(
  'T437.4: a side-by-side block whose ease would turn lanes over 30 degrees is not laid',
  async () => {
    // Freiburg n:390: laid side by side, r:396's lanes turned 72 degrees off its line.
    const { city, net } = await compiled('freiburg');
    const road = net.roads[net.index.road.get('r:396')!]!;
    const line = city.roads[road.id]!.centerline;
    for (const lane of road.lanes) {
      const points = net.lanes[lane]!.polyline;
      const lengths = cumulativeLengths(points);
      for (let s = 0; s + 1 <= lengths.at(-1)!; s += 1) {
        const p = pointAtDistance(points, lengths, s),
          q = pointAtDistance(points, lengths, s + 1);
        const { direction } = nearestOnPolyline(line, p);
        const cos =
          ((q.x - p.x) * direction.x + (q.y - p.y) * direction.y) /
          Math.hypot(q.x - p.x, q.y - p.y);
        expect(Math.abs(cos)).toBeGreaterThan(Math.cos(Math.PI / 6));
      }
    }
  },
  limit(240_000),
);
