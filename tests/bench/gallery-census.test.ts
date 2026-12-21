import { expect, test } from 'vitest';
import {
  bestSquares,
  Census,
  CENSUS_COLUMNS,
  censusPieces,
  classify,
  datedQuery,
  fetchedBy,
  insideSegments,
  parseCensus,
  queryStatements,
  type CensusRow,
  type OsmType,
} from '../../bench/gallery-census';
import { probeContext } from '../../bench/gallery-probe';
import { buildQuery } from '../../src/importers/overpass';

const statements = queryStatements(buildQuery([8.105, 50.02, 8.133, 50.038]));

test('the app`s query reads as filters that fetch what it asks for and nothing else', () => {
  expect(fetchedBy(statements, 'way', { landuse: 'vineyard' })).toBe(true);
  expect(fetchedBy(statements, 'relation', { landuse: 'vineyard', type: 'multipolygon' })).toBe(
    true,
  );
  expect(fetchedBy(statements, 'relation', { landuse: 'vineyard' })).toBe(false);
  expect(fetchedBy(statements, 'way', { highway: 'residential' })).toBe(true);
  // service=parking_aisle is fetched by the lots' statement, a driveway by none.
  expect(fetchedBy(statements, 'way', { highway: 'service', service: 'driveway' })).toBe(false);
  expect(fetchedBy(statements, 'node', { aeroway: 'windsock' })).toBe(true);
  expect(fetchedBy(statements, 'node', { power: 'generator' })).toBe(false);
  expect(fetchedBy(statements, 'way', { waterway: 'weir' })).toBe(false);
  expect(fetchedBy(statements, 'way', { building: 'no' })).toBe(false);
  expect(fetchedBy(statements, 'way', { 'building:part': 'yes' })).toBe(true);
});

test('census rows are counted once by key=value, with refinements and structures', () => {
  const line = (type: string, id: number, tags: Record<string, string>) =>
    [type, id, 50.1, 8.5, ...CENSUS_COLUMNS.map((c) => tags[c] ?? '')].join('\t');
  const turbine = { power: 'generator', 'generator:source': 'wind' };
  const rows = parseCensus(
    [
      line('node', 1, turbine),
      line('node', 1, turbine),
      line('way', 2, { landuse: 'farmland' }),
      line('node', 3, { amenity: 'school' }),
      'census_end\t1',
    ].join('\n'),
  );
  expect(rows[0]!.tags).toEqual(turbine);
  const census = new Census(statements);
  for (const row of rows) census.add(row);
  census.add({ type: 'way', id: 4, tags: { highway: 'residential', bridge: 'yes', layer: '1' } });
  census.add({ type: 'way', id: 5, tags: { highway: 'bridleway', tunnel: 'yes' } });
  census.add({ type: 'way', id: 6, tags: { highway: 'pedestrian', area: 'yes' } });
  const counts = Object.fromEntries(
    [...census.entries].map(([label, e]) => [label, e.node + e.way]),
  );
  expect(counts).toEqual({
    'power=generator': 1,
    'power=generator generator:source=wind': 1,
    'landuse=farmland': 1,
    'highway+bridge=yes': 1,
    'highway+layer=1': 1,
    'highway+tunnel=yes (way not fetched)': 1,
    'highway=pedestrian area=yes': 1,
  });
  // An amenity node (school) is not counted; the turbine and the field are Wetterau points.
  expect(census.points.map((p) => p.kind)).toEqual(['turbine', 'field']);
  expect(() => parseCensus('node\t1\t50\t8\n')).toThrow(/incomplete/);
});

test('values are drawn only when the app fetches them and the importer makes something of them', () => {
  const census = new Census(statements);
  const rows: CensusRow[] = [
    { type: 'way', id: 1, tags: { landuse: 'vineyard' } },
    { type: 'way', id: 2, tags: { landuse: 'quarry' } },
    { type: 'node', id: 3, tags: { power: 'generator', 'generator:source': 'wind' } },
    { type: 'way', id: 4, tags: { waterway: 'weir' } },
    { type: 'node', id: 5, tags: { railway: 'switch' } },
    { type: 'node', id: 6, tags: { barrier: 'gate' } },
    { type: 'way', id: 7, tags: { waterway: 'stream', tunnel: 'culvert' } },
    { type: 'way', id: 8, tags: { highway: 'pedestrian', area: 'yes' } },
    { type: 'way', id: 9, tags: { landuse: 'residential' } },
    { type: 'node', id: 10, tags: { highway: 'bus_stop' } },
    { type: 'node', id: 11, tags: { highway: 'elevator' } },
    { type: 'node', id: 12, tags: { aeroway: 'fuel' } },
  ];
  for (const row of rows) census.add(row);
  const entries = [...census.entries.values()];
  const probes = probeContext(
    entries
      .filter((e) => !e.structure)
      .map((e) => ({
        id: e.label,
        tags: e.tags,
        shapes: e.node ? ['point' as const] : ['area' as const, 'line' as const],
      })),
  );
  const verdict = Object.fromEntries(
    entries.map((e) => {
      const c = classify(e, statements, probes.get(e.label));
      return [e.label, `${c.status}: ${c.how}`];
    }),
  );
  expect(verdict['landuse=vineyard']).toBe('drawn: context area green:vineyard (own look)');
  expect(verdict['landuse=quarry']).toBe('drawn: context area landuse:quarry (own look)');
  expect(verdict['landuse=residential']).toBe(
    'drawn: context area landuse:residential (class colour)',
  );
  expect(verdict['power=generator generator:source=wind']).toMatch(
    /^dropped: not in the app`s query/,
  );
  expect(verdict['waterway=weir']).toMatch(/^dropped: not in the app`s query/);
  expect(verdict['railway=switch']).toMatch(/^drawn: a rail node/);
  expect(verdict['barrier=gate']).toMatch(/^dropped/);
  expect(verdict['waterway+tunnel=culvert']).toMatch(/^dropped: a covered waterway/);
  expect(verdict['highway=pedestrian area=yes']).toMatch(/^dropped: its outline/);
  expect(verdict['highway=bus_stop']).toMatch(/^drawn: a bus stop/);
  expect(verdict['highway=elevator']).toMatch(/^drawn: an elevator/);
  expect(verdict['aeroway=fuel']).toMatch(/^dropped: fetched/);
});

test('pieces tile the box; the best square holds every kind', () => {
  const pieces = censusPieces([8, 50, 9, 51], 4, 2);
  expect(pieces).toHaveLength(8);
  expect(pieces[0]).toEqual([8, 50, 8.25, 50.5]);
  expect(pieces[7]).toEqual([8.75, 50.5, 9, 51]);
  const square = [
    [8, 50],
    [9, 50],
    [9, 51],
    [8, 51],
    [8, 50],
  ];
  const segments = square
    .slice(1)
    .map(([x, y], i): [number, number, number, number] => [square[i]![0]!, square[i]![1]!, x!, y!]);
  expect(insideSegments(segments, 8.5, 50.5)).toBe(true);
  expect(insideSegments(segments, 9.5, 50.5)).toBe(false);
  // Many fields in the west, all four kinds together in the east.
  const points = [
    ...Array.from({ length: 50 }, () => ({ kind: 'field' as const, lon: 8.1, lat: 50.5 })),
    { kind: 'turbine' as const, lon: 8.8, lat: 50.5 },
    { kind: 'solar' as const, lon: 8.801, lat: 50.501 },
    { kind: 'field' as const, lon: 8.802, lat: 50.5 },
    { kind: 'orchard' as const, lon: 8.803, lat: 50.502 },
  ];
  const [best] = bestSquares(points, [8, 50, 9, 51], (lon, lat) =>
    insideSegments(segments, lon, lat),
  );
  expect(best!.counts).toEqual({ turbine: 1, solar: 1, field: 1, orchard: 1 });
  expect(best!.box[0]).toBeLessThanOrEqual(8.8);
  expect(best!.box[2]).toBeGreaterThanOrEqual(8.803);
});

test('the dated query fetches what the app`s query fetches', () => {
  const query = buildQuery([8.105, 50.02, 8.133, 50.038]);
  const dated = datedQuery(query, '2026-12-15T00:00:00Z');
  expect(dated.startsWith('[out:xml][timeout:900][date:"2026-12-15T00:00:00Z"];')).toBe(true);
  expect(dated).not.toMatch(/\[[^\]!~]+=[^\]]+\]/);
  expect(dated).toContain('[highway~"^service$"][service~"^parking_aisle$"]');
  const after = queryStatements(dated);
  expect(after).toHaveLength(statements.length);
  const cases: [OsmType, Record<string, string>][] = [
    ['way', { highway: 'service', service: 'parking_aisle' }],
    ['way', { highway: 'service', service: 'parking_aisles' }],
    ['way', { amenity: 'parking' }],
    ['way', { amenity: 'parking_space' }],
    ['relation', { amenity: 'parking', type: 'multipolygon' }],
    ['node', { power: 'catenary_mast' }],
    ['way', { 'building:part': 'yes' }],
    ['way', { building: 'no' }],
    ['node', { historic: 'city_gate' }],
  ];
  for (const [type, tags] of cases)
    expect(fetchedBy(after, type, tags)).toBe(fetchedBy(statements, type, tags));
});
