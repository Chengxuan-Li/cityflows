import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { cumulativeLengths, nearestOnPolyline, pointAtDistance } from '../../src/geo/polyline';
import { compile, type CompiledCity } from '../../src/network';
import { insideRings, junctionFill } from '../../src/render/layers/nodes';
import { limit } from '../timeouts';

// TASK-437 phase 4 (sprint batch 3d): the slivers a junction's surface paves between its arms, and
// the side-by-side block that is not laid where its ease would turn lanes like a turn.

async function compiled(id: string) {
  const { city } = await openBundled(id);
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return { city, net: result.compiled };
}

const node = (net: CompiledCity, id: string) =>
  net.nodes[net.index.node.get(id as `n:${number}`)!]!;

test(
  'T437.4a: a needle between two arms is paved; a median that keeps its width is not',
  async () => {
    // Freiburg n:1152 (D r1171-r1174): r:1171 and r:1174 close in to under a metre apart.
    const freiburg = (await compiled('freiburg')).net;
    const needle = junctionFill(freiburg, node(freiburg, 'n:1152'));
    expect(needle.length).toBeGreaterThan(0);
    const roads = freiburg.roads.map((r) => r.surface);
    for (const ring of needle) {
      // The sliver was open ground: its middle lies on no road's surface.
      const middle = ring.reduce(
        (m, p) => ({ x: m.x + p.x / ring.length, y: m.y + p.y / ring.length }),
        {
          x: 0,
          y: 0,
        },
      );
      expect(insideRings(roads, middle, 0)).toBe(false);
    }
    // Sindelfingen n:453 (D): the medians either side keep their 1.5 m to a rounded nose.
    const sindelfingen = (await compiled('sindelfingen')).net;
    const at = node(sindelfingen, 'n:453').pos;
    for (const n of sindelfingen.nodes)
      if (Math.hypot(n.pos.x - at.x, n.pos.y - at.y) < 60)
        expect([n.id, junctionFill(sindelfingen, n)]).toEqual([n.id, []]);
  },
  limit(240_000),
);

test(
  'T437.4b: a side-by-side block whose ease would turn lanes over 30 degrees is not laid',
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
