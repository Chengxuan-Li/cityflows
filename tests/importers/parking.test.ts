import { expect, test } from 'vitest';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { pointAtDistance } from '../../src/geo/polyline';
import { lonLatToLocal } from '../../src/geo/projection';
import { importOsm } from '../../src/importers/osm';
import { addParkingEntranceConnectors } from '../../src/importers/osm/parking';
import { compile } from '../../src/network';
import { openProject } from '../../src/project/open';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { scenarioSchema } from '../../src/schema';

const road = `<node id="1" lat="0" lon="-0.001"/><node id="2" lat="0" lon="0.002"/>
  <way id="10"><nd ref="1"/><nd ref="2"/><tag k="highway" v="residential"/></way>`;

function rectangle(id: number, x: number, y: number, width: number, height: number, tags = '') {
  return (
    [
      [x, y],
      [x + width, y],
      [x + width, y + height],
      [x, y + height],
    ]
      .map(([lon, lat], i) => `<node id="${id + i}" lon="${lon}" lat="${lat}"/>`)
      .join('') +
    `<way id="${id}">${[0, 1, 2, 3, 0].map((i) => `<nd ref="${id + i}"/>`).join('')}${tags}</way>`
  );
}

function load(features: string, roads = road) {
  const result = importOsm(`<osm>${roads}${features}</osm>`, {
    importerVersion: 'test',
    bbox: [-0.001, -0.001, 0.002, 0.002],
    context: false,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.city;
}

function explicit(city: ReturnType<typeof load>) {
  // The surface lot below is TASK-104's `lot` facility, not a garage.
  return Object.values(city.parking ?? {}).filter(
    (p) => p.provenance.source === 'osm' && p.kind === 'garage',
  );
}

test('T48 imports garage ways and nodes with mapped access, capacity and capped inference', () => {
  const city = load(
    rectangle(
      20,
      0,
      0.0001,
      0.0002,
      0.0001,
      '<tag k="amenity" v="parking"/><tag k="parking" v="underground"/><tag k="capacity" v="42"/>',
    ) +
      rectangle(
        30,
        0.0003,
        0.0001,
        0.0002,
        0.0001,
        '<tag k="building" v="parking"/><tag k="parking:levels" v="3"/><tag k="access" v="customers"/>',
      ) +
      rectangle(
        40,
        0.0006,
        0.0001,
        0.0002,
        0.0001,
        '<tag k="building" v="garages"/><tag k="building:levels" v="10000"/>',
      ) +
      '<node id="50" lat="0.0001" lon="0.001"><tag k="building" v="garage"/><tag k="capacity" v="2"/><tag k="access" v="permissive"/></node>' +
      rectangle(
        60,
        0,
        0.0005,
        0.0002,
        0.0001,
        '<tag k="amenity" v="parking"/><tag k="parking" v="surface"/>',
      ),
  );
  const garages = explicit(city);
  expect(garages).toHaveLength(4);
  expect(garages.map((p) => p.kind)).toEqual(['garage', 'garage', 'garage', 'garage']);
  const bySource = (id: number) => garages.find((p) => p.provenance.osmIds?.includes(id))!;
  expect(bySource(20)).toMatchObject({ capacity: 42, access: 'public' });
  expect(bySource(20).provenance.inferred).not.toContain('capacity');
  expect(bySource(30)).toMatchObject({ capacity: 30, access: 'customers' });
  expect(bySource(30).provenance.inferred).toContain('capacity');
  expect(bySource(40)).toMatchObject({ capacity: 198, access: 'private' });
  expect(bySource(40).provenance.inferred).toContain('building:levels');
  expect(bySource(50)).toMatchObject({ capacity: 2, access: 'public', shape: { kind: 'point' } });
  expect(garages.every((p) => p.connectors.length > 0)).toBe(true);
});

test('T48 reuses multipolygon assembly, subtracts courtyards and avoids duplicate members', () => {
  const city = load(
    rectangle(20, 0, 0.0001, 0.0004, 0.0002, '<tag k="building" v="parking"/>') +
      rectangle(30, 0.0001, 0.00015, 0.0002, 0.0001) +
      `<relation id="40"><member type="way" ref="20" role="outer"/><member type="way" ref="30" role="inner"/>
      <tag k="type" v="multipolygon"/><tag k="amenity" v="parking"/><tag k="parking" v="multi-storey"/>
      <tag k="building:levels" v="2"/></relation>`,
  );
  expect(explicit(city)).toHaveLength(1);
  expect(explicit(city)[0]).toMatchObject({ capacity: 59, provenance: { osmIds: [40] } });
});

test('T48 a garage relation with separate wings keeps one tagged capacity', () => {
  const city = load(
    rectangle(20, 0, 0.0001, 0.0002, 0.0001) +
      rectangle(30, 0.0003, 0.0001, 0.0002, 0.0001) +
      `<relation id="40"><member type="way" ref="20" role="outer"/><member type="way" ref="30" role="outer"/>
      <tag k="type" v="multipolygon"/><tag k="building" v="parking"/><tag k="capacity" v="80"/></relation>`,
  );
  expect(explicit(city)).toHaveLength(1);
  expect(explicit(city)[0]!.capacity).toBe(80);
});

test('T48 invalid capacities infer a small node garage or a capped footprint capacity', () => {
  const city = load(
    '<node id="20" lat="0.0001" lon="0"><tag k="building" v="garage"/><tag k="capacity" v="unknown"/></node>' +
      rectangle(
        30,
        -0.0005,
        0.0002,
        0.002,
        0.001,
        '<tag k="amenity" v="parking"/><tag k="parking" v="multi-storey"/><tag k="capacity" v="-2"/><tag k="parking:levels" v="20"/>',
      ),
  );
  expect(
    explicit(city)
      .map((p) => p.capacity)
      .sort((a, b) => a - b),
  ).toEqual([1, 10000]);
  expect(explicit(city).every((p) => p.provenance.inferred?.includes('capacity'))).toBe(true);
});

test('T48 assigns a touching garage to its building and snaps the mapped entrance to car lanes', () => {
  const home = rectangle(20, 0.0001, 0.0001, 0.0003, 0.0004, '<tag k="building" v="apartments"/>');
  const garage = rectangle(
    30,
    0.0004,
    0.0001,
    0.0002,
    0.0004,
    '<tag k="building" v="garage"/><tag k="capacity" v="30"/>',
  );
  const entrance = '<node id="40" lat="0.0001" lon="0.00059"><tag k="entrance" v="garage"/></node>';
  const city = load(home + garage + entrance);
  const facility = explicit(city)[0]!;
  const place = Object.values(city.places).find((p) => p.kind === 'residential')!;
  expect(facility.placeId).toBe(place.id);
  expect(Object.values(city.parking!).filter((p) => p.placeId === place.id)).toHaveLength(1);
  expect(place.population).toBe(
    Object.values(load(home).places).find((p) => p.kind === 'residential')!.population,
  );
  const compiled = compile(city);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
  const entry = facility.connectors[0]!;
  const road = city.roads[entry.roadId]!;
  expect(road.lanes[entry.lane]!.allowed).toContain('car');
  expect(road.access?.car ?? road.access?.all ?? 'yes').not.toBe('no');
  // The entrance is near the east end, well away from the footprint's centre.
  const lane = compiled.compiled.lanes.find((l) => l.id === `${entry.roadId}#${entry.lane}`)!;
  const position = pointAtDistance(lane.polyline, lane.cumulative, entry.positionM);
  const entrancePoint = lonLatToLocal(city.geo!, { lon: 0.00059, lat: 0.0001 });
  expect(position.x).toBeCloseTo(entrancePoint.x, 3);
});

test('TASK-290 uses separate mapped entry and exit nodes on the correct garage', () => {
  const tags = '<tag k="amenity" v="parking"/><tag k="parking" v="underground"/>';
  const city = load(
    rectangle(20, 0.0001, 0.00004, 0.0004, 0.0002, tags) +
      rectangle(30, 0.0002, 0.00004, 0.0001, 0.0002, tags) +
      '<node id="40" lat="0.00002" lon="0.00022"><tag k="amenity" v="parking_entrance"/><tag k="exit" v="no"/></node>' +
      '<node id="41" lat="0.00004" lon="0.00028"><tag k="amenity" v="parking_entrance"/><tag k="entrance" v="exit"/></node>' +
      '<node id="42" lat="0.00004" lon="0.00025"><tag k="amenity" v="parking_entrance"/><tag k="motorcar" v="no"/></node>',
  );
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const [larger, smaller] = explicit(city);
  expect(larger!.connectors.map((c) => c.direction)).toEqual(['both']);
  expect(smaller!.connectors.map((c) => c.direction)).toEqual(['in', 'out']);
  for (const [i, entry] of smaller!.connectors.entries()) {
    const lane =
      result.compiled.lanes[result.compiled.index.lane.get(`${entry.roadId}#${entry.lane}`)!]!;
    const point = pointAtDistance(lane.polyline, lane.cumulative, entry.positionM);
    const entrance = lonLatToLocal(city.geo!, { lon: [0.00022, 0.00028][i]!, lat: 0 });
    expect(point.x).toBeCloseTo(entrance.x, 3);
  }
});

test('TASK-290 treats an inward one-way driveway as an entry and retains the existing departure', () => {
  const garage = rectangle(20, 0.0001, 0.00004, 0.0004, 0.0002, '<tag k="building" v="garage"/>');
  const entrance =
    '<node id="40" lat="0.00004" lon="0.00015"><tag k="amenity" v="parking_entrance"/></node>';
  const driveway =
    '<node id="41" lat="0.00014" lon="0.00015"/><way id="50"><nd ref="40"/><nd ref="41"/><tag k="highway" v="service"/><tag k="service" v="driveway"/><tag k="oneway" v="yes"/></way>';
  const [legacy] = explicit(load(garage))[0]!.connectors;
  const connectors = explicit(load(garage + entrance + driveway))[0]!.connectors;
  expect(connectors.map((c) => c.direction)).toEqual(['in', 'out']);
  expect(connectors[1]).toEqual({ ...legacy, direction: 'out' });
});

test('TASK-290 keeps a car prohibition on the mapped approach', () => {
  const garage = rectangle(20, 0.0001, 0.00004, 0.0004, 0.0002, '<tag k="building" v="garage"/>');
  const entrance =
    '<node id="40" lat="0.00004" lon="0.00015"><tag k="amenity" v="parking_entrance"/></node>';
  const driveway =
    '<node id="41" lat="0.00014" lon="0.00015"/><way id="50"><nd ref="40"/><nd ref="41"/><tag k="highway" v="service"/><tag k="service" v="driveway"/><tag k="motorcar" v="no"/></way>';
  expect(explicit(load(garage + entrance + driveway))[0]!.connectors).toEqual(
    explicit(load(garage))[0]!.connectors,
  );
});

test('TASK-290 uses the requested garage type when mapped footprints overlap', () => {
  const tags = (kind: string) => `<tag k="amenity" v="parking"/><tag k="parking" v="${kind}"/>`;
  const underground = rectangle(20, 0.0001, 0.00004, 0.0004, 0.0002, tags('underground'));
  const surface = rectangle(30, 0.0002, 0.00004, 0.0001, 0.0002, tags('multi-storey'));
  const entrance =
    '<node id="40" lat="0.00004" lon="0.00022"><tag k="amenity" v="parking_entrance"/><tag k="parking" v="underground"/></node>';
  const [garage, other] = explicit(load(underground + surface + entrance));
  expect(garage!.provenance.inferred).not.toContain('connectedLane');
  expect(other!.provenance.inferred).toContain('connectedLane');
});

test('TASK-290 restores a surface lot through its mapped entrance', () => {
  const polygon = rectangle(20, 0.0001, 0.0003, 0.0004, 0.0003, '<tag k="amenity" v="parking"/>');
  const entrance =
    '<node id="40" lat="0.00024" lon="0.00025"><tag k="amenity" v="parking_entrance"/></node>';
  const lot = (city: ReturnType<typeof load>) =>
    Object.values(city.parking ?? {}).find((p) => p.provenance.osmIds?.includes(20));
  expect(lot(load(polygon))).toBeUndefined();
  const city = load(polygon + entrance);
  const restored = lot(city)!;
  expect(restored).toMatchObject({
    kind: 'lot',
    connectors: [{ direction: 'both' }],
  });
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const { compiled } = result;
  const facility = compiled.parking[compiled.index.parking.get(restored.id)!]!;
  expect(facility.capacity).toBeGreaterThan(0);
  expect(facility.connectorsIn).toHaveLength(1);
  expect(facility.connectorsOut).toHaveLength(1);
  expect(compiled.lots!.find((l) => l.id === restored.id)!.circulation!.entries).toHaveLength(1);
});

test('TASK-290 keeps the original two-way aisle when a lot gains an entry-only connector', () => {
  const streets = road.replace(
    '<nd ref="1"/><nd ref="2"/>',
    '<nd ref="1"/><nd ref="50"/><nd ref="52"/><nd ref="2"/>',
  );
  const polygon = rectangle(20, 0.00015, 0.00003, 0.0005, 0.0005, '<tag k="amenity" v="parking"/>');
  const aisle =
    '<node id="50" lat="0" lon="0.0003"/><node id="51" lat="0.0004" lon="0.00045"/><node id="52" lat="0" lon="0.0006"/><way id="60"><nd ref="50"/><nd ref="51"/><nd ref="52"/><tag k="highway" v="service"/><tag k="service" v="parking_aisle"/></way>';
  const city = load(polygon + aisle, streets);
  const lot = Object.values(city.parking ?? {}).find((p) => p.kind === 'lot')!;
  // Exercise the saved form with implicit aisle connectors at its source-proven street mouths.
  const approach = city.roads[lot.aisles![0]!]!;
  lot.entries = [approach.from, approach.to];
  lot.connectors = [];
  delete lot.mappedPortals;
  const before = compile(city);
  if (!before.ok) throw new Error(JSON.stringify(before.diagnostics));
  const compiledLot = before.compiled.parking[before.compiled.index.parking.get(lot.id)!]!;
  expect(compiledLot.connectorsOut.length).toBeGreaterThan(0);
  const point = lonLatToLocal(city.geo!, { lat: 0.00002, lon: 0.0005 });
  addParkingEntranceConnectors(
    city,
    before.compiled,
    new Map([[lot, [{ id: 40, point, direction: 'in', roads: new Set() }]]]),
    [],
  );
  expect(lot.connectors.some((c) => c.direction === 'in')).toBe(true);
  expect(lot.connectors.some((c) => c.direction !== 'in')).toBe(true);
});

test('T48 garage entries bypass bus lanes and roads closed to ordinary cars', () => {
  const city = load(
    '<node id="11" lat="0.00008" lon="-0.001"/><node id="12" lat="0.00008" lon="0.002"/>' +
      '<way id="11"><nd ref="11"/><nd ref="12"/><tag k="highway" v="service"/><tag k="motorcar" v="no"/></way>' +
      '<node id="13" lat="0.00009" lon="-0.001"/><node id="14" lat="0.00009" lon="0.002"/>' +
      '<way id="13"><nd ref="13"/><nd ref="14"/><tag k="highway" v="service"/><tag k="oneway" v="yes"/><tag k="bus:lanes" v="designated"/></way>' +
      rectangle(20, 0, 0.0001, 0.0002, 0.0001, '<tag k="building" v="garage"/>'),
  );
  const entry = explicit(city)[0]!.connectors[0]!;
  expect(city.roads[entry.roadId]!.provenance.osmIds).toEqual([10]);
});

test('T48 a small mapped garage preserves implicit parking for the other aggregated buildings', () => {
  const buildings =
    rectangle(20, 0, 0.0001, 0.0002, 0.0001, '<tag k="building" v="office"/>') +
    rectangle(40, 0.0004, 0.0001, 0.0002, 0.0001, '<tag k="building" v="office"/>');
  const city = load(
    buildings +
      rectangle(
        60,
        0.0002,
        0.0001,
        0.0001,
        0.0001,
        '<tag k="building" v="garage"/><tag k="capacity" v="2"/>',
      ),
  );
  const work = Object.values(city.places).find((p) => p.kind === 'work')!;
  const facilities = Object.values(city.parking!).filter((p) => p.placeId === work.id);
  expect(work.provenance.osmIds).toEqual([20, 40]);
  expect(work.jobs).toBe(
    Object.values(load(buildings).places).find((p) => p.kind === 'work')!.jobs,
  );
  expect(facilities).toHaveLength(2);
  expect(explicit(city)[0]!.capacity).toBe(2);
  expect(facilities.reduce((sum, p) => sum + p.capacity, 0)).toBe(work.jobs);
});

test.each([saveProject, saveProjectJson])(
  'T48 imported garages survive save/open',
  async (save) => {
    const city = load(rectangle(20, 0, 0.0001, 0.0002, 0.0001, '<tag k="building" v="garage"/>'));
    expect(explicit(city)).toHaveLength(1);
    const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
  },
);

test.each([
  { label: 'garage', tags: '<tag k="building" v="parking"/><tag k="amenity" v="parking"/>' },
  { label: 'surface lot', tags: '<tag k="amenity" v="parking"/><tag k="parking" v="surface"/>' },
])('TASK-447: a $label beside a motorway tunnel joins the street, not the tunnel', ({ tags }) => {
  // The tunnel passes 5 m from the car park, its middle 11 m away; the street is 28 m away.
  const tunnel = `<node id="3" lat="0.0004" lon="-0.0008"/><node id="4" lat="0.0004" lon="0.0018"/>
      <way id="11"><nd ref="3"/><nd ref="4"/><tag k="highway" v="motorway"/><tag k="oneway" v="yes"/><tag k="tunnel" v="yes"/><tag k="layer" v="-1"/></way>
      <way id="12"><nd ref="1"/><nd ref="3"/><tag k="highway" v="motorway_link"/><tag k="oneway" v="yes"/></way>
      <way id="13"><nd ref="4"/><nd ref="2"/><tag k="highway" v="motorway_link"/><tag k="oneway" v="yes"/></way>`;
  const city = load(rectangle(20, 0.0001, 0.00025, 0.0003, 0.0001, tags), road + tunnel);
  const [facility] = Object.values(city.parking ?? {}).filter(
    (p) => p.provenance.source === 'osm' && p.kind !== 'roadside',
  );
  expect(facility!.connectors.length).toBeGreaterThan(0);
  for (const entry of facility!.connectors)
    expect(city.roads[entry.roadId]!.provenance.osmIds).toEqual([10]);
});

test.each([
  { label: 'a large garage joins the street past it', width: 0.001, height: 0.0006, joins: true },
  { label: 'a small garage is left out', width: 0.0003, height: 0.0001, joins: false },
])(
  'TASK-447: beside a motorway tunnel, with the street 67 m from its outline, $label',
  ({ width, height, joins }) => {
    // The tunnel passes 11 m below the garage; the street is 67 m below it. The reach grows with the
    // car park's size (half its diagonal more than the 30 m snap limit): 95 m for the large garage,
    // 47 m for the small one.
    const tunnel = `<node id="3" lat="0.0005" lon="-0.0008"/><node id="4" lat="0.0005" lon="0.0018"/>
      <way id="11"><nd ref="3"/><nd ref="4"/><tag k="highway" v="motorway"/><tag k="oneway" v="yes"/><tag k="tunnel" v="yes"/><tag k="layer" v="-1"/></way>
      <way id="12"><nd ref="1"/><nd ref="3"/><tag k="highway" v="motorway_link"/><tag k="oneway" v="yes"/></way>
      <way id="13"><nd ref="4"/><nd ref="2"/><tag k="highway" v="motorway_link"/><tag k="oneway" v="yes"/></way>`;
    const garage = '<tag k="building" v="parking"/><tag k="amenity" v="parking"/>';
    const city = load(rectangle(20, 0.0001, 0.0006, width, height, garage), road + tunnel);
    const garages = explicit(city);
    expect(garages).toHaveLength(1);
    // One without a way in and out is left out at compile (`compileDroppingParking`).
    if (!joins) return expect(garages[0]!.connectors).toEqual([]);
    expect(garages[0]!.connectors.length).toBeGreaterThan(0);
    for (const entry of garages[0]!.connectors)
      expect(city.roads[entry.roadId]!.provenance.osmIds).toEqual([10]);
  },
);
