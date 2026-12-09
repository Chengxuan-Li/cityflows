import { expect, test } from 'vitest';
import { distance, nearestOnPolyline, polylineCrossings } from '../../src/geo/polyline';
import { importOsm } from '../../src/importers/osm';
import { compile } from '../../src/network';
import { junctionCorners, LOT_CURB_RADIUS_M } from '../../src/network/junctions';
import { keepClearBoxes } from '../../src/render/marking-geometry';
import { placeStreet } from '../../src/render/street';
import { markingThemes } from '../../src/render/style';
import { osm } from './junction-group-osm';

// TASK-432 (sprint group C): a car-park aisle meets a road only at a junction. One that crosses a
// road at a node both mapped ways share ends there: joined to a plain public service road, or
// else at the road's kerb on each side, through mapped portals. It is never drawn through it.
// The lot's own junction (the service road runs through the lot, as its drive) is an ordinary
// junction with tight curbs (`LOT_CURB_RADIUS_M`), bays up to its corners and no access sign;
// the kerb mouths across the residential street are one mouth, its KEEP CLEAR legend painted once. An aisle
// cut at a private drive's kerb inside the lot keeps its bays up to that kerb.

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
  { highway: 'service', access: 'yes', joined: true },
  { highway: 'residential', access: 'yes', joined: false },
  { highway: 'service', access: 'private', joined: false },
])(
  'an aisle crossing a $highway road (access $access) at a shared node ends there',
  ({ highway, access, joined }) => {
    const { city, net, roads, aisles, facility } = load([
      road({ highway, access }, [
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
    const at = net.nodes[net.index.node.get(node.id)!]!;
    expect(at.lotInterior).toBe(true);
    // The bays stand up to the corners, or to a cut aisle's kerb, not six metres off the node.
    // TASK-503: at a joined junction a van turning the corner sweeps the corner bay (5.1 m off), so
    // that one bay is left out and the next stands one bay on (7.2 m off).
    expect(
      net.lots![0]!.stalls.some(
        (stall) =>
          nearestOnPolyline([...stall.corners, stall.corners[0]!], at.pos).away < (joined ? 8 : 6),
      ),
    ).toBe(true);
    if (joined) {
      const curbs = junctionCorners(at).filter((c) => c.kind === 'curb');
      expect(curbs).toHaveLength(4);
      for (const curb of curbs) expect(curb.radius).toBeLessThanOrEqual(LOT_CURB_RADIUS_M + 1e-9);
      const signs = placeStreet(net, city, []).signs;
      expect(signs.filter((sign) => net.roads[sign.road]!.from === at.idx)).toEqual([]);
    } else if (highway === 'residential') {
      const marked = (theme: keyof typeof markingThemes) =>
        roads.filter((r) =>
          net.roads[net.index.road.get(r.id)!]!.lanes.some(
            (i) => keepClearBoxes(net, net.lanes[i]!, markingThemes[theme]).length > 0,
          ),
        );
      // The KEEP CLEAR legend once, on one carriageway; the German hatched box across both.
      expect(marked('uk')).toHaveLength(1);
      expect(marked('us')).toHaveLength(1);
      expect(marked('de')).toHaveLength(2);
    }
  },
);

test('a one-way aisle between two joined drives leaves the lot where it arrives', () => {
  // Heathrow's long-stay rows: a one-way aisle crosses two service drives at shared nodes. Its
  // piece between them is entered at the first join and left at the second, where an exit
  // stands at the aisle's end (the join replaced the portal the aisle's end had).
  const drive = (id: number, x: number) => ({
    id,
    tags: { highway: 'service', access: 'yes' },
    points: [
      [x, -150],
      [x, 0],
      [x, 150],
    ] as Point[],
  });
  const { city, net, facility } = load([
    drive(10, -40),
    drive(13, 40),
    {
      id: 11,
      tags: { highway: 'service', service: 'parking_aisle', oneway: 'yes' },
      points: [
        [-80, 0],
        [-40, 0],
        [40, 0],
        [80, 0],
      ],
    },
    lot(ring),
  ]);
  const middle = facility
    .aisles!.map((id) => city.roads[id]!)
    .find(
      (r) =>
        facility.entries!.includes(r.from) &&
        facility.entries!.includes(r.to) &&
        r.centerline[0]!.x < r.centerline.at(-1)!.x,
    )!;
  expect(middle).toBeDefined();
  const lane = net.lanes[net.roads[net.index.road.get(middle.id)!]!.lanes[0]!]!;
  expect(
    facility.connectors.some(
      (c) => c.roadId === middle.id && c.direction !== 'in' && lane.lengthM - c.positionM < 1e-6,
    ),
  ).toBe(true);
  const lotC = net.lots![0]!;
  const bays = lotC.stalls.flatMap((s, i) => (s.aisleRoad === middle.id ? [i] : []));
  expect(bays.length).toBeGreaterThan(5);
  expect(bays.filter((i) => lotC.circulation!.unreachable.includes(i))).toEqual([]);
});
