// Prototype (not for main): the makers that the local half of a near detail has of its own, beside those of
// the app that they are copies of (dev/globe/near-copies.ts).
import { readFileSync } from 'node:fs';
import { InstancedMesh, type BufferGeometry, type Mesh } from 'three';
import { expect, it } from 'vitest';
import { beaconMeshes, pavingOf } from '../../dev/globe/near-copies';
import { importOsm } from '../../src/importers/osm';
import { compile } from '../../src/network';
import { zebraBeacons } from '../../src/render/marking-geometry';
import { markingThemes } from '../../src/render/style';
import type { CityGeometry } from '../../src/render/types';
import { buildAirside, buildGeometry } from '../../src/render3d/geometry';
import { roadSurfaceAt } from '../../src/render3d/heights';
import { buildBeacons } from '../../src/render3d/markings';
import { createTerrain } from '../../src/render3d/terrain';
import type { Airport } from '../../src/schema/airport';
import type { ContextFeature } from '../../src/schema/city';

const numbersOf = ({ attributes, index }: BufferGeometry) => ({
  ...Object.fromEntries(Object.entries(attributes).map(([name, { array }]) => [name, [...array]])),
  index: index && [...index.array],
});

it('the beacons of zebra crossings are the app’s', () => {
  const imported = importOsm(readFileSync('tests/importers/osm/york-piccadilly.osm', 'utf8'), {
    importerVersion: 'test',
    drivingSide: 'left',
  });
  if (!imported.ok) throw new Error('no import');
  const source = { ...imported.city, markingTheme: 'uk' as const };
  const made = compile(source);
  if (!made.ok) throw new Error('no compile');
  const city = made.compiled;
  const { heights } = buildGeometry(city, source);
  const beacons = zebraBeacons(city, source, markingThemes.uk).map(({ pos, road }) => ({
    pos,
    baseM: roadSurfaceAt(city.roads[road]!, heights.roads[road]!, pos),
  }));
  expect(beacons.length).toBeGreaterThan(1);
  const said = (group: ReturnType<typeof buildBeacons>) =>
    (group.children as Mesh[]).map((mesh) => ({
      ...{ shadow: mesh.castShadow, material: { ...mesh.material, uuid: '' } },
      shape: numbersOf(mesh.geometry),
      places: mesh instanceof InstancedMesh && [...mesh.instanceMatrix.array],
    }));
  expect(said(beaconMeshes(beacons))).toEqual(said(buildBeacons(city, source, heights)));
  expect(beaconMeshes([]).children).toEqual([]);
});

it('the paving of an airport is the app’s, on uneven ground with a pond in it', () => {
  const box = (x: number, y: number, w: number, h: number) => [
    ...[
      { x, y },
      { x: x + w, y },
    ],
    ...[
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  ];
  const edge = (id: string, kind: string, widthM: number, line: { x: number; y: number }[]) => ({
    ...{ id, kind, widthM, line },
  });
  const airport = {
    surfaces: [
      { kind: 'apron', rings: [box(60, 60, 120, 90), box(100, 90, 20, 20).reverse()] },
      { kind: 'helipad', rings: [box(10, 10, 20, 20)] },
    ],
    edges: {
      taxi: edge('taxi', 'taxiway', 15, [
        { x: 120, y: 140 },
        { x: 130, y: 240 },
      ]),
      run: edge('run', 'runway', 30, [
        { x: 20, y: 240 },
        { x: 280, y: 250 },
      ]),
    },
    runways: { one: { id: 'one', edges: ['run'], stopways: [], widthM: 30 } },
  } as unknown as Airport;
  const [cols, rows] = [31, 31];
  const grid = {
    ...{ source: '', originM: { x: 0, y: 0 }, cellM: 10, cols, rows, baseM: 300 },
    heights: '',
  };
  const heights = Float64Array.from({ length: cols * rows }, (_, i) => (i % 7) / 3 + (i % 11) / 5);
  const pond = { kind: 'area', class: 'water', rings: [box(70, 130, 60, 40)] } as ContextFeature;
  const terrain = createTerrain(grid, [pond], heights);
  expect(terrain.patches).toHaveLength(1);
  const theirs = buildAirside(
    { airport, terrain: grid } as unknown as CityGeometry,
    { terrain } as Parameters<typeof buildAirside>[1],
  );
  const said = (parts: typeof theirs) =>
    parts.map(({ kind, geometry }) => ({ kind, ...numbersOf(geometry) }));
  expect(theirs.map(({ kind }) => kind)).toEqual(['apron', 'taxiway', 'runway']);
  expect(said(pavingOf(airport, terrain))).toEqual(said(theirs));
});
