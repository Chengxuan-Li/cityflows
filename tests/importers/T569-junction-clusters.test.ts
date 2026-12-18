import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { junctionMix, junctionsOf } from '../../src/importers/reference/fingerprint';

// TASK-569: junction nodes of one crossing (two carriageways of a street crossed by another) are one
// junction; junctions of different streets a few metres apart stay apart.

const rect = { minX: -500, minY: -500, maxX: 500, maxY: 500 };

/** Streets as polylines with tags; equal points become one node. */
function network(ways: { points: Vec2[]; tag?: Record<string, string> }[]) {
  const ids = new Map<string, number>();
  const position = new Map<number, Vec2>();
  const id = (p: Vec2) => {
    const key = `${p.x},${p.y}`;
    if (!ids.has(key)) {
      ids.set(key, ids.size + 1);
      position.set(ids.size, p);
    }
    return ids.get(key)!;
  };
  const streets = ways.map((w) => ({ nodes: w.points.map(id), tag: w.tag ?? {} }));
  return { streets, position };
}

const named = (name: string, ...points: [number, number][]) => ({
  points: points.map(([x, y]) => ({ x, y })),
  tag: { name },
});
const unnamed = (...points: [number, number][]) => ({ points: points.map(([x, y]) => ({ x, y })) });

describe('TASK-569 junction clusters', () => {
  it('counts a dual carriageway crossed by a street as one four-way junction', () => {
    const { streets, position } = network([
      named('Gran Via', [-200, 0], [0, 0], [200, 0]),
      named('Gran Via', [200, 20], [0, 20], [-200, 20]),
      named('Carrer B', [0, -200], [0, 0], [0, 20], [0, 200]),
    ]);
    expect(junctionMix(streets, position, rect, 0)).toMatchObject({ 3: 0, 4: 2 });
    expect(junctionMix(streets, position, rect)).toMatchObject({ 3: 0, 4: 1 });
    const [j] = junctionsOf(streets, position).filter((x) => x.degree >= 3);
    expect(j!.nodes).toHaveLength(2);
    expect(j!.at.y).toBeCloseTo(10);
  });

  it('reads a bracketed side road as its street', () => {
    const { streets, position } = network([
      named('Gran Via', [-200, 0], [0, 0], [200, 0]),
      named('Gran Via (lateral mar)', [200, 25], [0, 25], [-200, 25]),
      named('Carrer B', [0, -200], [0, 0], [0, 25], [0, 200]),
    ]);
    expect(junctionMix(streets, position, rect)).toMatchObject({ 3: 0, 4: 1 });
  });

  it('keeps junctions of different streets 12 m apart (a medieval lane)', () => {
    const { streets, position } = network([
      named('Hauptgasse', [-100, 0], [0, 0], [12, 0], [100, 0]),
      named('Krebsgasse', [0, 0], [0, 80]),
      named('Weingasse', [12, 0], [12, -80]),
    ]);
    expect(junctionMix(streets, position, rect)).toMatchObject({ 3: 2, 4: 0 });
  });

  it('keeps unnamed lanes 10 m apart apart (a Japanese block)', () => {
    const { streets, position } = network([
      unnamed([-100, 0], [0, 0], [10, 0], [100, 0]),
      unnamed([0, 0], [0, 50]),
      unnamed([10, 0], [10, -50]),
      unnamed([0, 50], [10, 50], [10, -50]),
    ]);
    const merged = junctionMix(streets, position, rect);
    expect(merged).toEqual(junctionMix(streets, position, rect, 0));
  });

  it('keeps a crossing of the same streets farther apart than the merge distance', () => {
    const { streets, position } = network([
      named('Gran Via', [-200, 0], [0, 0], [200, 0]),
      named('Gran Via', [200, 40], [0, 40], [-200, 40]),
      named('Carrer B', [0, -200], [0, 0], [0, 40], [0, 200]),
    ]);
    expect(junctionMix(streets, position, rect)).toMatchObject({ 4: 2 });
  });

  it('drops a node where a street parts near its own junction, keeps a lone one', () => {
    // Rambla: two carriageways that part at (-15, 10) next to the junction with Carrer B at (0, 0).
    const near = network([
      named('Rambla', [-200, 10], [-15, 10], [0, 0], [200, 0]),
      named('Rambla', [-15, 10], [0, 20], [200, 20]),
      named('Carrer B', [0, -200], [0, 0], [0, 20], [0, 200]),
    ]);
    const lone = network([
      named('Rambla', [-200, 10], [-100, 10], [0, 0], [200, 0]),
      named('Rambla', [-100, 10], [0, 20], [200, 20]),
      named('Carrer B', [0, -200], [0, 0], [0, 20], [0, 200]),
    ]);
    expect(junctionMix(near.streets, near.position, rect, 0)).toMatchObject({ 3: 1, 4: 2 });
    expect(junctionMix(near.streets, near.position, rect)).toMatchObject({ 3: 0, 4: 1 });
    expect(junctionMix(lone.streets, lone.position, rect)).toMatchObject({ 3: 1, 4: 1 });
  });

  it('reads a slip road (a link) as part of its junction, not a street', () => {
    const { streets, position } = network([
      named('Avenue A', [-200, 0], [-40, 0], [0, 0], [200, 0]),
      named('Avenue B', [0, -200], [0, 0], [0, 40], [0, 200]),
      {
        points: [
          { x: -40, y: 0 },
          { x: -20, y: 20 },
          { x: 0, y: 40 },
        ],
        tag: { highway: 'secondary_link' },
      },
    ]);
    expect(junctionMix(streets, position, rect)).toMatchObject({ 1: 4, 3: 0, 4: 1 });
  });

  it('counts dead ends as before and a merged T as three-way', () => {
    const { streets, position } = network([
      named('Gran Via', [-200, 0], [0, 0], [200, 0]),
      named('Gran Via', [200, 16], [100, 16], [0, 16], [-200, 16]),
      named('Carrer B', [0, 200], [0, 16], [0, 0]),
      named('Cul', [100, 16], [100, 100]),
    ]);
    // Carrer B ends on the far carriageway: a T with the dual carriageway. Dead ends: the four
    // carriageway ends, Carrer B's and Cul's.
    const mix = junctionMix(streets, position, rect);
    expect(mix[1]).toBe(6);
    expect(mix[3]).toBe(2);
    expect(mix[4]).toBe(0);
  });
});
