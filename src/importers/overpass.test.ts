import { afterEach, expect, test, vi } from 'vitest';
import { areaError, buildQuery, fetchOverpass, queryVersion } from './overpass';

afterEach(() => vi.unstubAllGlobals());

test('validates bounds and the 50 square kilometer cap before requesting', () => {
  expect(areaError([-74.008, 40.711, -74.004, 40.715])).toBeNull();
  expect(areaError([-74, 40, -70, 41])).toContain('50 km²');
  expect(areaError([NaN, 40, -74, 41])).toContain('valid');
  expect(() => buildQuery([-74, 41, -73, 40])).toThrow('valid');
  expect(buildQuery([-74.008, 40.711, -74.004, 40.715])).toContain(
    'rel(bw.roads)[type=restriction]',
  );
});

test('allows one abortable request and releases the slot on cancellation or failure', async () => {
  const bbox: [number, number, number, number] = [-74.008, 40.711, -74.004, 40.715];
  const controller = new AbortController();
  const fetchMock = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () =>
          reject(new DOMException('Cancelled', 'AbortError')),
        );
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const pending = fetchOverpass(bbox, controller.signal, 'https://example.test/interpreter');
  await expect(fetchOverpass(bbox, controller.signal)).rejects.toThrow('already running');
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchMock.mock.calls[0]![0]).toBe('https://example.test/interpreter');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('busy', { status: 429 })));
  await expect(fetchOverpass(bbox, new AbortController().signal)).rejects.toThrow('429');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<osm/>')));
  await expect(fetchOverpass(bbox, new AbortController().signal)).resolves.toBe('<osm/>');
});

test('T44 includes surroundings in the same bbox while preserving the road query', () => {
  const bbox: [number, number, number, number] = [-74.008, 40.711, -74.004, 40.715];
  const roads = buildQuery(bbox, false);
  const full = buildQuery(bbox);
  expect(full.split('->.roads;')[0]).toBe(roads.split('->.roads;')[0]);
  for (const tag of ['building', 'natural', 'landuse', 'leisure', 'amenity', 'railway', 'waterway'])
    expect(full).toContain('[' + tag);
  expect(roads).not.toContain('[building][building!=no]');
});

test('T48 garage data is requested independently of decorative surroundings', () => {
  const query = buildQuery([-74.008, 40.711, -74.004, 40.715], false);
  expect(query).toContain('nwr[building~"^(parking|garage|garages)$"]');
  expect(query).toContain('nwr[amenity=parking][parking~"^(underground|multi-storey)$"]');
  expect(query).toContain('node[entrance=garage]');
  expect(query).toContain('[service!~"^(parking_aisle|driveway)$"]');
});

test('TASK-290 requests parking entrance nodes with and without surroundings', () => {
  const bbox: [number, number, number, number] = [-74.008, 40.711, -74.004, 40.715];
  for (const context of [true, false]) {
    const query = buildQuery(bbox, context);
    expect(query).toContain(
      'node[amenity=parking_entrance](40.711,-74.008,40.715,-74.004)->.parkingEntrances;',
    );
    expect(query).toContain('way(bn.parkingEntrances)[highway=service][service=driveway];');
  }
  expect(queryVersion).toBe(17);
});

test('TASK-273 fetches city walls and their gates with the surroundings', () => {
  const bbox: [number, number, number, number] = [-1.0975, 53.9514, -1.0713, 53.9655];
  const full = buildQuery(bbox);
  for (const clause of [
    'way[barrier=city_wall]',
    'way[historic=citywalls]',
    'nwr[historic=city_gate]',
  ])
    expect(full).toContain(clause + '(53.9514,-1.0975,53.9655,-1.0713);');
  expect(buildQuery(bbox, false)).not.toContain('city_wall');
});

test('query version 17 fetches landforms with the surroundings: summits and rocks, cliffs and ridges', () => {
  const bbox: [number, number, number, number] = [8.408, 50.218, 8.436, 50.236];
  const full = buildQuery(bbox);
  expect(full).toContain(
    'node[natural~"^(peak|volcano|saddle|rock|stone)$"](50.218,8.408,50.236,8.436);',
  );
  expect(full).toContain(
    'way[natural~"^(cliff|ridge|arete|rock|stone)$"](50.218,8.408,50.236,8.436);',
  );
  expect(buildQuery(bbox, false)).not.toContain('peak');
});

test('TASK-295 fetches the airside and terminal and hangar buildings, with or without surroundings', () => {
  const bbox: [number, number, number, number] = [0.0356, 51.4995, 0.0724, 51.509];
  for (const context of [true, false]) {
    const query = buildQuery(bbox, context);
    expect(query).toContain('nwr[aeroway](51.4995,0.0356,51.509,0.0724);');
    expect(query).toContain('nwr[building~"^(terminal|hangar)$"](51.4995,0.0356,51.509,0.0724);');
  }
});

test('fetches wind turbines with the surroundings only', () => {
  const bbox: [number, number, number, number] = [9.02483, 50.39377, 9.053, 50.41176];
  const clause = 'nwr[power=generator]["generator:source"=wind](50.39377,9.02483,50.41176,9.053);';
  expect(buildQuery(bbox)).toContain(clause);
  expect(buildQuery(bbox, false)).not.toContain('"generator:source"=wind');
});
