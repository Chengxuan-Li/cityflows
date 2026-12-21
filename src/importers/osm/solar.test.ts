import { expect, test } from 'vitest';
import type { Vec2 } from '../../geo/vec2';
import type { Diagnostic } from '../../network';
import type { ContextFeature } from '../../schema';
import { buildQuery } from '../overpass';
import { importContext } from './context';
import { landCoverSinceV16 } from './land-cover';
import type { OsmData, OsmTags } from './parse';
import { solarCover } from './solar';

const park = { power: 'plant', 'plant:source': 'solar' };
const generator = { power: 'generator', 'generator:source': 'solar' };

test.each<[OsmTags, string | undefined]>([
  [park, 'solar'],
  [{ ...park, 'plant:source': 'biogas;solar' }, 'solar'],
  [{ ...park, landuse: 'industrial' }, 'solar'],
  [{ ...park, landuse: 'meadow' }, 'solar'],
  [{ ...park, floating: 'yes' }, 'solar:floating'],
  [{ ...park, location: 'roof' }, undefined],
  [{ ...park, 'plant:source': 'wind' }, undefined],
  [generator, 'solar:array'],
  [{ ...generator, location: 'surface' }, 'solar:array'],
  [{ ...generator, location: 'roof' }, undefined],
  [{ ...generator, location: 'rooftop' }, undefined],
  [{ ...generator, location: 'roof;yes' }, undefined],
  [{ ...generator, location: 'overhead' }, undefined],
  [{ ...generator, 'generator:place': 'roof' }, undefined],
  [{ ...generator, building: 'yes' }, undefined],
  [{ ...generator, amenity: 'parking' }, undefined],
  [{ ...generator, parking: 'surface' }, undefined],
  [{ ...park, amenity: 'parking' }, undefined],
  [{ power: 'generator', 'generator:source': 'wind' }, undefined],
])('ground solar of %o is %s', (tag, key) => {
  expect(solarCover(tag)?.key).toBe(key);
  if (key) expect(solarCover(tag)?.class).toBe('landuse');
});

test('a plain solar park is land cover since version 16; one on industrial land was a place', () => {
  expect(landCoverSinceV16(park)).toBe(true);
  expect(landCoverSinceV16({ ...park, landuse: 'industrial' })).toBe(false);
});

/** OSM data built from rectangles and lines in the local frame (positions given directly). */
function osm() {
  const data: OsmData = { node: [], way: [], relation: [] };
  const positions = new Map<number, Vec2>();
  let id = 1;
  const node = (p: Vec2) => {
    data.node.push({ id, lat: 0, lon: 0, tag: {} });
    positions.set(id, p);
    return id++;
  };
  const way = (points: Vec2[], tag: OsmTags) =>
    data.way.push({ id: id++, nd: points.map(node), tag });
  const rect = (x0: number, y0: number, x1: number, y1: number, tag: OsmTags) => {
    const a = node({ x: x0, y: y0 });
    const nd = [a, node({ x: x1, y: y0 }), node({ x: x1, y: y1 }), node({ x: x0, y: y1 }), a];
    data.way.push({ id: id++, nd, tag });
  };
  const read = (omitLots = false) => {
    const diagnostics: Diagnostic[] = [];
    const bounds = { min: { x: -1000, y: -1000 }, max: { x: 1000, y: 1000 } };
    const features = importContext(data, positions, bounds, diagnostics, omitLots);
    return { features, diagnostics };
  };
  return { rect, way, read };
}
const subs = (features: ContextFeature[]) =>
  features.flatMap((f) => (f.kind === 'area' && f.sub?.startsWith('solar') ? [f.sub] : []));

test('an untagged array centred on a warehouse roof is left out; one beside it stays', () => {
  const { rect, read } = osm();
  rect(0, 0, 60, 40, { building: 'warehouse' });
  rect(10, 10, 50, 30, generator);
  rect(100, 0, 140, 20, generator);
  const { features, diagnostics } = read();
  expect(subs(features)).toEqual(['solar:array']);
  expect(diagnostics).toMatchObject([
    {
      severity: 'info',
      code: 'osm_solar_roof',
      message: 'Left out 1 solar area on building roofs or over car parks',
    },
  ]);
});

test('a car park with solar tags stays a car park; an array over one is left out', () => {
  // Tagged on the car park itself: the car park, as before ground solar.
  let { rect, read } = osm();
  rect(0, 0, 60, 40, { amenity: 'parking', ...generator });
  let { features, diagnostics } = read();
  expect(features).toMatchObject([{ kind: 'area', class: 'parking' }]);
  expect(subs(features)).toEqual([]);
  expect(diagnostics).toEqual([]);
  // Mapped on its own over a car park, drawn by the context or (a surface lot) by the lots
  // importer: a carport, left out.
  for (const omitLots of [false, true]) {
    ({ rect, read } = osm());
    rect(0, 0, 60, 40, { amenity: 'parking', parking: 'surface' });
    rect(5, 5, 55, 15, generator);
    rect(100, 0, 140, 20, generator);
    ({ features, diagnostics } = read(omitLots));
    expect(subs(features)).toEqual(['solar:array']);
    expect(diagnostics).toMatchObject([{ code: 'osm_solar_roof' }]);
  }
});

test('a park lying within a building is a roof plant; one round its inverter house stays', () => {
  let { rect, read } = osm();
  rect(0, 0, 80, 50, { building: 'industrial' });
  rect(2, 2, 78, 48, park);
  let { features, diagnostics } = read();
  expect(subs(features)).toEqual([]);
  expect(diagnostics).toMatchObject([{ code: 'osm_solar_roof' }]);
  ({ rect, read } = osm());
  rect(0, 0, 200, 100, park);
  rect(95, 45, 105, 55, { building: 'service' });
  ({ features, diagnostics } = read());
  expect(subs(features)).toEqual(['solar']);
  expect(diagnostics).toEqual([]);
});

test("a park's mapped arrays are its panels where they cover a tenth of it, else it is filled", () => {
  // 15%: the park is its grounds, the arrays stay.
  let { rect, read } = osm();
  rect(0, 0, 200, 100, park);
  rect(10, 10, 110, 40, generator);
  expect(subs(read().features).sort()).toEqual(['solar:array', 'solar:grounds']);
  // 1%: the park's own rows; the array goes.
  ({ rect, read } = osm());
  rect(0, 0, 200, 100, { ...park, landuse: 'industrial' });
  rect(10, 10, 30, 20, generator);
  const { features, diagnostics } = read();
  expect(subs(features)).toEqual(['solar']);
  expect(diagnostics).toEqual([]);
});

test('a track through a solar park is a path the tables keep off', () => {
  const { rect, way, read } = osm();
  rect(0, 0, 200, 100, park);
  way(
    [
      { x: -20, y: 50 },
      { x: 220, y: 50 },
    ],
    { highway: 'track' },
  );
  const paths = read().features.filter((f) => f.kind === 'area' && f.sub === 'path');
  expect(paths).toHaveLength(1);
});

test('the query asks for solar parks and ground arrays with the surroundings only', () => {
  const bbox: [number, number, number, number] = [8.074, 49.7847, 8.102, 49.8027];
  const clauses = [
    'way[power=plant]["plant:source"~"solar"](49.7847,8.074,49.8027,8.102);',
    'rel[power=plant]["plant:source"~"solar"][type=multipolygon](49.7847,8.074,49.8027,8.102);',
    'way[power=generator]["generator:source"~"solar"][location!~"roof|overhead"]["generator:place"!=roof][!building](49.7847,8.074,49.8027,8.102);',
  ];
  for (const clause of clauses) expect(buildQuery(bbox)).toContain(clause);
  expect(buildQuery(bbox, false)).not.toContain('solar');
});
