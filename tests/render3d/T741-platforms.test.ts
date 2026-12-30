import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { InstancedMesh, Mesh, type Object3D } from 'three';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { trainTimetable } from '../../src/network/trains';
import { placeStationFurniture } from '../../src/render/station-furniture';
import { platformSlabs, platformLevel } from '../../src/render3d/platforms';
import { buildCity } from '../../src/fixtures/build-city';
import { compileRail, railHeights } from '../../src/network/rail';
import { railEnvelope, cityHeights } from '../../src/render3d/heights';
import { Stations3D } from '../../src/render3d/stations';
import { cityTest } from '../tier';

const canvas = (width: number, height: number) =>
  ({
    width,
    height,
    getContext: () =>
      new Proxy(
        {},
        {
          get: (_, k) =>
            k === 'measureText' ? (s: string) => ({ width: s.length * 12 }) : () => {},
          set: () => true,
        },
      ),
  }) as unknown as HTMLCanvasElement;
function cost(root: Object3D) {
  let triangles = 0,
    calls = 0;
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const count = o instanceof InstancedMesh ? o.count : 1;
    if (!count) return;
    triangles += (count * (o.geometry.index?.count ?? o.geometry.attributes.position.count)) / 3;
    calls += Array.isArray(o.material) ? o.geometry.groups.length : 1;
  });
  return { triangles, calls };
}

cityTest('T741 Donnersbergerbrücke station draw budget', () => {
  const imported = importOsmCached(readFileSync('fixtures/osm/munich-donnersberger.osm', 'utf8'), {
    importerVersion: '1',
  });
  if (!imported.ok) throw Error('import');
  const city = imported.city,
    result = compile(city);
  if (!result.ok) throw Error('compile');
  const cc = result.compiled,
    graph = cc.rail!,
    heights = cityHeights(cc, city);
  const furniture = placeStationFurniture(cc, city);
  furniture.slabs = platformSlabs(graph, railHeights(cc, [], []), () => 0.44);
  const stations = new Stations3D(furniture, graph, trainTimetable(graph), heights, canvas);
  const budget = cost(stations.group);
  console.info(
    'Donnersbergerbrücke',
    budget,
    furniture.platforms.map((p) => [p.ref, p.layer, p.shelters.length, p.display]),
    city.country,
  );
  expect(budget.calls).toBeLessThanOrEqual(51);
});
test('T741 brand follows country and service', async () => {
  const { railBrand } = await import('../../src/render/rail-brands');
  expect(railBrand({ country: 'de' }, 'rail')).toBe('db');
  expect(railBrand({ country: 'us' }, 'rail')).toBe('generic');
});
test('T741 cuts back both sides of a crossing track and clears the ends of a stub', () => {
  const { city } = buildCity('Cut', 1);
  const ring = [
    { x: -40, y: -4 },
    { x: 40, y: -4 },
    { x: 40, y: 4 },
    { x: -40, y: 4 },
    { x: -40, y: -4 },
  ];
  city.rail = {
    nodes: {},
    tracks: {},
    platforms: {
      p: {
        id: 'p',
        shape: { kind: 'polygon', ring },
        mode: 'rail',
        layer: 0,
        name: '',
        station: null,
        tracks: [],
      },
    },
  };
  for (const [id, line] of Object.entries({
    along: [
      { x: -50, y: 5 },
      { x: 50, y: 5 },
    ],
    across: [
      { x: 0, y: -9 },
      { x: 0, y: 9 },
    ],
    stub: [
      { x: 24, y: -9 },
      { x: 24, y: 0 },
    ],
  })) {
    for (const [i, pos] of line.entries())
      city.rail.nodes[id + i] = { id: id + i, pos, layer: 0, kind: 'plain' };
    city.rail.tracks[id] = { id, from: id + 0, to: id + 1, line, kind: 'rail', layer: 0 };
  }
  const graph = compileRail(city)!;
  const [slab] = platformSlabs(
    graph,
    railHeights(
      { rail: graph, roads: [], nodes: [] } as unknown as Parameters<typeof railHeights>[0],
      [],
      [],
    ),
    () => 0.44,
  );
  expect(slab!.rings.length).toBeGreaterThanOrEqual(2);
  for (const r of slab!.rings)
    for (const p of r) {
      expect(Math.abs(p.x)).toBeGreaterThanOrEqual(railEnvelope.halfM);
      expect(5 - p.y).toBeGreaterThanOrEqual(railEnvelope.halfM);
      expect(Math.hypot(p.x - 24, Math.max(0, p.y))).toBeGreaterThanOrEqual(railEnvelope.halfM);
    }
  expect(platformLevel(slab!, { x: 12, y: 0 })).toBeCloseTo(1.2);
});
