import { expect, test } from 'vitest';
import { nearestOnPolyline, pointInPolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { importOsm } from '../../src/importers/osm';
import { compile } from '../../src/network';
import { markingPolygons, roadMarkingGeometry } from '../../src/render/marking-geometry';
import { paintedCity } from '../../src/render/road-paint';
import { markingThemes } from '../../src/render/style';
import { buildGeometry } from '../../src/render3d/geometry';
import { osm } from '../importers/junction-group-osm';

// TASK-432: a lot aisle on a street it is not joined to is drawn up to the kerb; the compiled city
// keeps its lanes.

type Point = [number, number];

function load(oneWay: boolean, far: Point) {
  const ring: Point[] = [
    [10, -25],
    [90, -25],
    [90, 70],
    [10, 70],
    [10, -25],
  ];
  const imported = importOsm(
    osm([
      {
        id: 10,
        tags: { highway: 'secondary', lanes: '4' },
        points: [
          [0, -150],
          [0, 0],
          [0, 150],
        ],
      },
      {
        id: 11,
        tags: {
          highway: 'service',
          service: 'parking_aisle',
          ...(oneWay ? { oneway: 'yes' } : {}),
        },
        points: [[0, 0], far],
      },
      { id: 12, tags: { amenity: 'parking', parking: 'surface' }, points: ring },
    ]),
    { importerVersion: 'test', terrain: false },
  );
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
  const result = compile(imported.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return { city: imported.city, net: result.compiled };
}

test.each([
  { label: 'square', oneWay: false, far: [80, 0] as Point },
  { label: 'one-way', oneWay: true, far: [80, 0] as Point },
  { label: 'oblique', oneWay: false, far: [80, 60] as Point },
])('an aisle on an unsplit street is drawn up to its kerb: $label', ({ oneWay, far }) => {
  const { city, net } = load(oneWay, far);
  const text = () =>
    JSON.stringify([net.roads, net.lanes, net.nodes], (_, v: unknown) =>
      ArrayBuffer.isView(v) ? [...(v as Float64Array)] : v,
    );
  const compiled = text();
  const of = (way: number) =>
    net.roads.filter((r) => city.roads[r.id]!.provenance.osmIds![0] === way);
  const streets = of(10),
    aisles = of(11);
  const onStreet = (p: Vec2) =>
    streets.some((r) => {
      const kerb = [...r.surface, r.surface[0]!];
      return pointInPolygon(p, kerb) && nearestOnPolyline(kerb, p).away > 0.1;
    });
  const portal = Object.values(city.parking!).find((p) => p.mappedPortals?.length)!
    .mappedPortals![0]!;
  const mouth = net.nodes[net.index.node.get(portal.nodeId)!]!;
  expect(aisles.some((r) => r.surface.some(onStreet)) || mouth.outline.some(onStreet)).toBe(true);

  const drawn = paintedCity(net);
  expect(paintedCity(drawn)).toBe(drawn);
  const surface = (p: Vec2[]) => [...p, p[0]!];
  for (const { idx, surface: ring } of aisles) {
    const road = drawn.roads[idx]!;
    expect(road.surface.some(onStreet)).toBe(false);
    expect(road.surface).toHaveLength(2 * road.stations.length);
    // The rest of the pavement stays where it was.
    for (const p of road.surface)
      expect(nearestOnPolyline(surface(ring), p).away).toBeLessThan(1e-6);
    for (const theme of Object.values(markingThemes)) {
      const { below, above } = roadMarkingGeometry(net, net.roads[idx]!, city, theme);
      for (const shape of [...below, ...above])
        for (const piece of markingPolygons(shape)) expect(piece.some(onStreet)).toBe(false);
    }
  }
  // The strip between the cut and the kerb lies off the street and reaches it.
  const { outline } = drawn.nodes[mouth.idx]!;
  expect(outline).toHaveLength(5);
  const gap = (p: Vec2, roads: number[]) =>
    Math.min(...roads.map((i) => nearestOnPolyline(surface(drawn.roads[i]!.surface), p).away));
  for (const p of outline) expect(onStreet(p)).toBe(false);
  for (const p of outline.slice(1, 3))
    expect(
      gap(
        p,
        streets.map((r) => r.idx),
      ),
    ).toBeLessThan(0.1);
  for (const p of [outline[0]!, outline[3]!])
    expect(
      gap(
        p,
        aisles.map((r) => r.idx),
      ),
    ).toBeLessThan(1e-6);
  // The 3D surfaces are the same ones.
  const { surfaces } = buildGeometry(net, city);
  const position = surfaces.getAttribute('position');
  const at = (p: Vec2) =>
    Array.from({ length: position.count }, (_, i) =>
      Math.hypot(position.getX(i) - p.x, position.getZ(i) - p.y),
    ).some((d) => d < 1e-3);
  for (const { surface: ring } of aisles)
    for (const p of ring) if (onStreet(p)) expect(at(p)).toBe(false);
  for (const { idx } of aisles) for (const p of drawn.roads[idx]!.surface) expect(at(p)).toBe(true);

  expect(text()).toBe(compiled);
  expect(drawn.lanes).toBe(net.lanes);
});
