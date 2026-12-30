import { describe, expect, it } from 'vitest';
import type { OsmData } from '../../src/importers/osm/parse';
import { clearOfEdge, groundOf, pieceOf, tilesOn } from '../../src/earth/scene/piece';
import { rulesFor } from '../../src/earth/rules/regional';
import { unitToLonLat } from '../../src/earth/scene/streets/facts';

const { box, mPerUnit } = groundOf({ lon: 7.85, lat: 48 }, 400);

/** Streets by the metres of their corners from the north-west corner of the box. */
function streets(lines: [number, number][][]): OsmData {
  const node: OsmData['node'] = [];
  const ids = new Map<string, number>();
  const way = lines.map((line, i) => ({
    id: 1000 + i,
    nd: line.map(([x, y]) => {
      const key = `${x},${y}`;
      const known = ids.get(key);
      if (known) return known;
      const id = ids.size + 1;
      ids.set(key, id);
      node.push({
        id,
        ...unitToLonLat(box.minX + x / mPerUnit, box.minY + y / mPerUnit),
        tag: {},
      });
      return id;
    }),
    tag: { highway: 'residential' },
  }));
  return { node, way, relation: [] };
}
const cross: [number, number][][] = [
  [
    [-50, 200],
    [200, 200],
    [450, 200],
  ],
  [
    [200, -50],
    [200, 200],
    [200, 450],
  ],
];
const build = (lines: [number, number][][]) =>
  pieceOf({ box, streets: streets(lines), tiles: [], rules: rulesFor('DE') });

describe('a piece of ground as a city', () => {
  it('has the streets of its box, cut at the edge', () => {
    const { compiled, without } = build(cross);
    expect(without).toEqual([]);
    // Four arms, a road each way.
    expect(compiled.roads.length).toBe(8);
    // The city's frame has its middle in the box's.
    for (const { pos } of compiled.nodes)
      expect(Math.max(Math.abs(pos.x), Math.abs(pos.y))).toBeLessThan(200.2);
  });

  it('stands with a street that ends on the edge or centimetres inside it', () => {
    const { compiled, without } = build([
      ...cross,
      [
        [460, 90],
        [399.95, 90],
      ],
      [
        [100, 0],
        [100, -80],
      ],
    ]);
    expect(without).toEqual([]);
    // Four arms, a road each way.
    expect(compiled.roads.length).toBe(8);
  });

  it('moves only the corners of streets at the edge', () => {
    const data = streets([
      [
        [399.5, 90],
        [395, 90],
      ],
    ]);
    data.node.push({ id: 99, ...unitToLonLat(box.maxX, box.maxY), tag: { natural: 'tree' } });
    const { node } = clearOfEdge(data, box, mPerUnit);
    expect(node[0]!.lon).toBeGreaterThan(unitToLonLat(box.maxX, box.minY).lon);
    expect(node.slice(1)).toEqual(data.node.slice(1));
  });

  it('names the tiles it stands on', () => {
    const { x, y } = { x: 8548 * 4096, y: 5684 * 4096 };
    expect(tilesOn({ minX: x - 10, minY: y + 10, maxX: x + 10, maxY: y + 20 })).toEqual([
      { x: 8547, y: 5684 },
      { x: 8548, y: 5684 },
    ]);
  });
});
