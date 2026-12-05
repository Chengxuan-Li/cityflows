import { expect, test } from 'vitest';
import { distance, polylineCrossings } from '../../src/geo/polyline';
import { importOsm } from '../../src/importers/osm';
import { compile } from '../../src/network';
import { osm } from './junction-group-osm';

// TASK-432 (sprint group C): a car-park aisle meets a road only at a junction. One that crosses a
// road at a node both mapped ways share ends there: joined to a plain public service road, or
// else at the road's kerb on each side, through mapped portals. It is never drawn through it.

type Point = [number, number];
const road = (tags: Record<string, string>, points: Point[]) => ({ id: 10, tags, points });
const aisle = (points: Point[]) => ({
  id: 11,
  tags: { highway: 'service', service: 'parking_aisle' },
  points,
});
const lot = (ring: Point[]) => ({
  id: 12,
  tags: { amenity: 'parking', parking: 'surface' },
  points: [...ring, ring[0]!],
});
const ring: Point[] = [
  [-90, -25],
  [90, -25],
  [90, 25],
  [-90, 25],
];

function load(ways: Parameters<typeof osm>[0]) {
  const imported = importOsm(osm(ways), { importerVersion: 'test', terrain: false });
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
  const { city } = imported;
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const net = result.compiled;
  const of = (way: number) =>
    Object.values(city.roads).filter((r) => r.provenance.osmIds![0] === way);
  const facility = Object.values(city.parking!).find((p) => p.kind === 'lot')!;
  return { city, net, roads: of(10), aisles: of(11), facility };
}

test.each([
  { highway: 'service', joined: true },
  { highway: 'residential', joined: false },
])('an aisle crossing a $highway road at a shared node ends there', ({ highway, joined }) => {
  const { city, net, roads, aisles, facility } = load([
    road({ highway }, [
      [0, -150],
      [0, 0],
      [0, 150],
    ]),
    aisle([
      [-80, 0],
      [0, 0],
      [80, 0],
    ]),
    lot(ring),
  ]);
  const node = Object.values(city.nodes).find((n) => n.provenance.osmIds?.[0] === 2)!;
  expect(node).toBeDefined();
  // Both halves of the aisle, each way, end at the shared node; none crosses the road.
  expect(aisles).toHaveLength(4);
  for (const a of aisles) {
    expect([a.from, a.to]).toContain(node.id);
    for (const r of roads)
      for (const { point } of polylineCrossings(a.centerline, r.centerline))
        expect(
          Math.min(...[a.centerline[0]!, a.centerline.at(-1)!].map((e) => distance(e, point))),
        ).toBeLessThan(0.5);
  }
  expect(new Set(facility.aisles)).toEqual(new Set(aisles.map((r) => r.id)));
  if (joined) {
    expect(roads).toHaveLength(4);
    expect(facility.entries).toContain(node.id);
    expect(roads.every((r) => r.from === node.id || r.to === node.id)).toBe(true);
  } else {
    expect(roads).toHaveLength(2);
    expect(roads.some((r) => r.from === node.id || r.to === node.id)).toBe(false);
    expect(new Set(facility.mappedPortals!.map((p) => p.nodeId))).toEqual(new Set([node.id]));
    expect(new Set(facility.mappedPortals!.map((p) => p.aisleRoadId))).toEqual(
      new Set(aisles.map((r) => r.id)),
    );
  }
  const graph = net.lots![0]!.circulation!;
  expect(graph.unreachable).toEqual([]);
  expect(net.lots![0]!.stallCount).toBeGreaterThan(10);
});
