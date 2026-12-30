import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { InstancedMesh, Mesh, type Object3D } from 'three';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { trainTimetable } from '../../src/network/trains';
import { placeStationFurniture } from '../../src/render/station-furniture';
import { cityHeights } from '../../src/render3d/heights';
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
