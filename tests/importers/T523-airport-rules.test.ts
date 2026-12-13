import { expect, test } from 'vitest';
import { pointInPolygon } from '../../src/geo/polyline';
import { importOsm } from '../../src/importers/osm';

// TASK-523: the airside reading rules Lübeck-Blankensee (EDHL) needs, on a small synthetic
// airport: a runway 09/27 with a displaced threshold, a parallel taxiway, an apron beside it and
// no mapped stand, an aerodrome outline, a helipad off it, and a short unnamed strip on it, a road.
type Node = [number, number, number, Record<string, string>?];
type Way = [number, number[], Record<string, string>];
const nodes: Node[] = [
  [1, 0.0, 51.5],
  [2, 0.001, 51.5],
  [3, 0.009, 51.5],
  [4, 0.01, 51.5],
  [5, 0.001, 51.4995],
  [6, 0.009, 51.4995],
  // Apron, south of the taxiway.
  [10, 0.003, 51.498],
  [11, 0.007, 51.498],
  [12, 0.007, 51.4994],
  [13, 0.003, 51.4994],
  // Aerodrome outline.
  [20, -0.0003, 51.4978],
  [21, 0.0101, 51.4978],
  [22, 0.0101, 51.5012],
  [23, -0.0003, 51.5012],
  // A helipad off the outline, a short strip on it.
  [30, 0.0103, 51.5013, { aeroway: 'helipad' }],
  [31, 0.0005, 51.501],
  [32, 0.003, 51.501],
  // A road south of the field.
  [50, 0.0, 51.4976],
  [51, 0.01, 51.4976],
];
const ways: Way[] = [
  [101, [1, 2], { aeroway: 'runway', runway: 'displaced_threshold', width: '45' }],
  [102, [2, 3, 4], { aeroway: 'runway', ref: '09/27', width: '45' }],
  [103, [2, 5], { aeroway: 'taxiway', ref: 'B' }],
  [104, [3, 6], { aeroway: 'taxiway', ref: 'C' }],
  [105, [5, 6], { aeroway: 'taxiway', ref: 'A' }],
  [106, [10, 11, 12, 13, 10], { aeroway: 'apron' }],
  [107, [20, 21, 22, 23, 20], { aeroway: 'aerodrome', icao: 'XXXX', name: 'Test field' }],
  [108, [31, 32], { aeroway: 'runway', name: 'Model strip', width: '15' }],
  [109, [50, 51], { highway: 'service' }],
];
const tags = (t: Record<string, string> = {}) =>
  Object.entries(t)
    .map(([k, v]) => `<tag k="${k}" v="${v}"/>`)
    .join('');
const osm = (points: Node[], lines: Way[]) =>
  `<osm version="0.6">${points
    .map(([id, lon, lat, t]) => `<node id="${id}" lat="${lat}" lon="${lon}">${tags(t)}</node>`)
    .join('')}${lines
    .map(
      ([id, nd, t]) =>
        `<way id="${id}">${nd.map((r) => `<nd ref="${r}"/>`).join('')}${tags(t)}</way>`,
    )
    .join('')}</osm>`;
const imported = (points = nodes, lines = ways) => {
  const result = importOsm(osm(points, lines), {
    importerVersion: '1',
    bbox: [-0.0005, 51.4975, 0.0105, 51.5015],
    terrain: false,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  return result;
};

test('an airport that maps no stand gets stands inferred along the taxi edges by its apron', () => {
  const { city, diagnostics } = imported();
  const airport = city.airport!;
  const apron = airport.surfaces.find((s) => s.kind === 'apron')!.rings[0]!;
  const stands = Object.values(airport.stands);
  expect(stands.length).toBeGreaterThan(1);
  for (const stand of stands) {
    expect(stand.provenance).toMatchObject({
      source: 'generated',
      inferred: ['stand', 'kind', 'maxCode'],
    });
    expect(stand.osmIds).toEqual([106]);
    expect(stand.maxCode).not.toBeNull();
    expect(pointInPolygon(stand.pos, [...apron, apron[0]!])).toBe(true);
    const lead = airport.edges[stand.leadIn[0]!]!;
    expect(lead.kind).toBe('lead_in');
    // The lead-in leaves taxiway A, north of the apron, and the aircraft faces away from it.
    expect(airport.nodes[lead.from]!.pos.y).toBeLessThan(stand.pos.y);
    expect(Math.sin(stand.heading)).toBeCloseTo(1, 3);
  }
  expect(diagnostics.find((d) => d.code === 'airport_stands_inferred')?.message).toContain(
    `${stands.length} stands inferred`,
  );
});

test('an inferred stand takes no larger code than it was laid out for', () => {
  // An apron by taxiway A only deep and wide enough for one code A stand (tail 12 m from the
  // taxiway, nose 27 m): a larger aircraft parked there would stand across the taxiway. Nothing
  // else limits the stand, so its clearance to buildings and stands alone would allow code F.
  const south = 51.4995 - 28.5 / 111_320;
  const narrow: Node[] = [
    ...nodes.filter(([id]) => id < 10 || id > 13),
    [10, 0.0049, south],
    [11, 0.0052, south],
    [12, 0.0052, 51.4994],
    [13, 0.0049, 51.4994],
  ];
  const stands = Object.values(imported(narrow, ways).city.airport!.stands);
  expect(stands.map((s) => s.maxCode)).toEqual(['A']);
});

test('an airport with a mapped stand keeps exactly its mapped stands', () => {
  const { city, diagnostics } = imported(
    [...nodes, [40, 0.005, 51.4992, { aeroway: 'parking_position', ref: '1' }]],
    ways,
  );
  const stands = Object.values(city.airport!.stands);
  expect(stands.map((s) => [s.ref, s.osmIds, s.provenance.source])).toEqual([['1', [40], 'osm']]);
  expect(diagnostics.some((d) => d.code === 'airport_stands_inferred')).toBe(false);
});

test('a helipad off the aerodrome outline and a short unnamed strip are left out, a displaced threshold stays', () => {
  const { city, diagnostics } = imported();
  const airport = city.airport!;
  expect(Object.values(airport.runways).map((r) => r.ref)).toEqual(['09/27']);
  expect(Object.values(airport.runways)[0]!.ends.some((e) => e.displacedM > 0)).toBe(true);
  expect(Object.keys(airport.helipads)).toEqual([]);
  expect(diagnostics.find((d) => d.code === 'osm_airport_outside')?.refs).toEqual(['node/30']);
  expect(diagnostics.find((d) => d.code === 'osm_airport_light_strip')?.refs).toEqual(['way/108']);
  // Without the outline, the helipad is read as before.
  const open = imported(
    nodes,
    ways.filter(([id]) => id !== 107),
  ).city.airport!;
  expect(Object.keys(open.helipads)).toHaveLength(1);
});
