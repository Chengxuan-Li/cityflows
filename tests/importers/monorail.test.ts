// Map objects (2026-12-21): `railway=monorail` ways, the Frankfurt Airport SkyLine's tagging, read as
// `monorail` context lines (render3d/monorail.ts draws them), never as rail tracks.
import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { importContext } from '../../src/importers/osm/context';
import type { OsmData } from '../../src/importers/osm/parse';
import { importRail } from '../../src/importers/osm/rail';
import type { City, ContextFeature } from '../../src/schema';

type Line = Extract<ContextFeature, { kind: 'line' }>;
const far = { min: { x: -1e5, y: -1e5 }, max: { x: 1e5, y: 1e5 } };
const skyline = { railway: 'monorail', monorail: 'rubber_tyres', electrified: 'rail' };

/** One way each, 100 m long, 20 m apart, tagged `tags[i]`. */
function data(tags: Record<string, string>[]): { data: OsmData; positions: Map<number, Vec2> } {
  const positions = new Map<number, Vec2>();
  const node: OsmData['node'] = [],
    way: OsmData['way'] = [];
  tags.forEach((tag, i) => {
    const a = 2 * i + 1,
      b = 2 * i + 2;
    positions.set(a, { x: 0, y: 20 * i });
    positions.set(b, { x: 100, y: 20 * i });
    node.push({ id: a, lat: 0, lon: 0, tag: {} }, { id: b, lat: 0, lon: 0, tag: {} });
    way.push({ id: 100 + i, nd: [a, b], tag });
  });
  return { data: { node, way, relation: [] }, positions };
}

const monorails = (features: ContextFeature[]) =>
  features.filter((f): f is Line => f.kind === 'line' && f.class === 'monorail');

test('a monorail way is a guideway line: bridge and layer, service, width; none in a tunnel', () => {
  const { data: osm, positions } = data([
    { ...skyline, bridge: 'yes', layer: '2' },
    { ...skyline, service: 'yard', width: '4.2' },
    { ...skyline, tunnel: 'building_passage', layer: '2' },
    { ...skyline, tunnel: 'yes' },
    { ...skyline, bridge: 'no', layer: '1' },
  ]);
  const lines = monorails(importContext(osm, positions, far));
  expect(lines).toHaveLength(3);
  expect(lines[0]).toMatchObject({ class: 'monorail', bridge: true, layer: 2 });
  expect(lines[0]!.line).toEqual([
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ]);
  expect(lines[1]).toMatchObject({ sub: 'yard', widthM: 4.2 });
  expect(lines[1]).not.toHaveProperty('bridge');
  // At grade: `layer` only orders, as for rail.
  expect(lines[2]).toMatchObject({ layer: 1 });
  expect(lines[2]).not.toHaveProperty('bridge');
});

test('a monorail way makes no rail track', () => {
  const { data: osm, positions } = data([{ ...skyline, bridge: 'yes', layer: '2' }]);
  const city = { rail: undefined } as unknown as City;
  importRail(city, osm, positions, far, []);
  expect(city.rail).toBeUndefined();
});
