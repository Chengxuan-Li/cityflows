import { describe, expect, it } from 'vitest';
import type { OsmData } from '../../src/importers/osm/parse';
import {
  clearOfEdge,
  groundOf,
  NoStreets,
  onTheGround,
  pieceOf,
} from '../../src/earth/scene/piece';
import { rulesFor } from '../../src/earth/rules/regional';
import {
  tilesOn,
  unitToLonLat,
  type RawFeature,
  type Unit,
} from '../../src/earth/scene/streets/facts';
import { osmOf } from '../../src/earth/scene/streets/osm';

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
  it('is the same from streets that were imported before, under other rules', () => {
    const imports = new Map();
    const input = { box, streets: streets(cross), tiles: [], imports };
    pieceOf({ ...input, rules: rulesFor('DE') });
    expect([...imports.keys()]).toEqual(['']);
    const rules = rulesFor('FR');
    // Without a street the importer would have nothing to go by.
    const again = pieceOf({ ...input, streets: streets([]), rules });
    const fresh = pieceOf({ ...input, imports: undefined, rules });
    expect(again.city).toEqual(fresh.city);
    expect(again.compiled.roads).toEqual(fresh.compiled.roads);
  });
  it('has the streets of its box, cut at the edge', () => {
    const { compiled, without } = build(cross);
    expect(without).toEqual([]);
    // Four arms, a road each way.
    expect(compiled.roads.length).toBe(8);
    // The city's frame has its middle in the box's.
    for (const { pos } of compiled.nodes)
      expect(Math.max(Math.abs(pos.x), Math.abs(pos.y))).toBeLessThan(200.2);
  });

  it('is none where there is no street', () => {
    expect(() => build([])).toThrow(NoStreets);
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

  it('stands with a street that only crosses a corner of it', () => {
    for (const inside of [1e-4, 0.01, 0.1, 0.4, 1, 3])
      for (const steep of [0.3, 1, 2.7]) {
        // It goes on beyond on both sides, and one end comes back to the town.
        const { compiled, without } = build([
          ...cross,
          [
            [400 - inside - 100, -100 * steep],
            [400 - inside + 100, 100 * steep],
            [460, 200],
            [450, 200],
          ],
        ]);
        expect(without).toEqual([]);
        expect(compiled.roads.length).toBeGreaterThanOrEqual(8);
      }
  });

  it('drives on the side of the country and one way where a part of a street is', () => {
    const at = ([x, y]: [number, number]): Unit => [
      Math.round(box.minX + x / mPerUnit),
      Math.round(box.minY + y / mPerUnit),
    ];
    const feature = (id: string, type: 1 | 2, points: [number, number][], props: object) =>
      ({ id, type, geometry: [points.map(at)], crosses: false, props }) as unknown as RawFeature;
    // From the west to the middle eastwards only, from there on westwards only.
    const segment = feature('s', 2, [[50, 200], [350, 200]], {
      ...{ subtype: 'road', class: 'residential' },
      connectors: JSON.stringify([
        { connector_id: 'west', at: 0 },
        { connector_id: 'east', at: 1 },
      ]),
      access_restrictions: JSON.stringify(
        ['backward', 'forward'].map((heading, i) => ({
          ...{ access_type: 'denied', when: { heading }, between: [i / 2, (i + 1) / 2] },
        })),
      ),
    }); // prettier-ignore
    const none = { land: [], landUse: [], water: [], infrastructure: [] };
    const connectors = [feature('west', 1, [[50, 200]], {}), feature('east', 1, [[350, 200]], {})];
    const osm = osmOf({ ...none, segments: [segment], connectors }, box, mPerUnit);
    const input = { box, streets: osm, tiles: [], rules: rulesFor('JP') };
    const { city, compiled } = pieceOf({ ...input, country: 'JP' });
    expect(city.drivingSide).toBe('left');
    const x = new Map(compiled.nodes.map(({ id, pos }) => [id, 10 * Math.round(pos.x / 10) + 0]));
    const ways = Object.values(city.roads).map(({ from, to }) => [x.get(from), x.get(to)]);
    expect(ways.sort()).toEqual([
      [-150, 0],
      [150, 0],
    ]);
    // Nobody knows the country: on the right.
    expect(pieceOf(input).city.drivingSide).toBe('right');
  });

  it('names the tiles it stands on', () => {
    const { x, y } = { x: 8548 * 4096, y: 5684 * 4096 };
    expect(tilesOn({ minX: x - 10, minY: y + 10, maxX: x + 10, maxY: y + 20 })).toEqual([
      { z: 14, x: 8547, y: 5684 },
      { z: 14, x: 8548, y: 5684 },
    ]);
    // At 180 degrees there is none on the other side of the line.
    for (const lon of [179.999, -179.999])
      for (const { x } of tilesOn(groundOf({ lon, lat: -16.8 }).box))
        expect(x >= 0 && x < 2 ** 14).toBe(true);
  });
});

describe('a street with the level of the bridge it leads to', () => {
  const layers = (...tags: Record<string, string>[]) => {
    const way = tags.map((tag, i) => ({ id: i, nd: [i, i + 1], tag }));
    return onTheGround({ node: [], way, relation: [] }).way.map(({ tag }) => tag.layer);
  };
  const ground = { highway: 'residential' };
  const raised = { highway: 'residential', layer: '2' };
  const bridge = { ...raised, bridge: 'yes' };
  it('is on the ground where a street on the ground meets it, and the bridge is not', () => {
    expect(layers(ground, raised, raised, bridge)).toEqual([undefined, undefined, undefined, '2']);
    expect(layers(ground, { railway: 'tram', layer: '1' })).toEqual([undefined, undefined]);
  });
  it('keeps its level between two bridges, and a railway and stairs keep theirs', () => {
    expect(layers(ground, bridge, raised, bridge, ground)).toEqual([
      ...[undefined, '2', '2', '2', undefined],
    ]);
    expect(layers(ground, { railway: 'rail', layer: '1' })[1]).toBe('1');
    expect(layers(ground, { highway: 'steps', layer: '1' })[1]).toBe('1');
  });
});
