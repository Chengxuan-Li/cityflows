import { expect, test } from 'vitest';
import { compile } from '../../src/network';
import { importOsm } from '../../src/importers/osm';
import { compileDroppingParking } from '../../src/importers/osm/parking';
import { openProject } from '../../src/project/open';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { allocateId, scenarioSchema } from '../../src/schema';
import { osm } from './junction-group-osm';

export const lotXml = `<osm version="0.6">
  <bounds minlat="0" minlon="0" maxlat="0.002" maxlon="0.002"/>
  <node id="1" lat="0.001" lon="0.0001"/>
  <node id="2" lat="0.001" lon="0.0003"/>
  <node id="3" lat="0.001" lon="0.0017"/>
  <node id="4" lat="0.0008" lon="0.0003"/>
  <node id="5" lat="0.0008" lon="0.0018"/>
  <node id="6" lat="0.0012" lon="0.0018"/>
  <node id="7" lat="0.0012" lon="0.0003"/>
  <node id="8" lat="0.0018" lon="0.0001"/>
  <node id="9" lat="0.0018" lon="0.0018"/>
  <way id="10"><nd ref="1"/><nd ref="2"/><tag k="highway" v="residential"/></way>
  <way id="11"><nd ref="2"/><nd ref="3"/><tag k="highway" v="service"/><tag k="service" v="parking_aisle"/><tag k="access" v="customers"/></way>
  <way id="12"><nd ref="4"/><nd ref="5"/><nd ref="6"/><nd ref="7"/><nd ref="4"/><tag k="amenity" v="parking"/><tag k="parking" v="surface"/><tag k="capacity" v="99"/><tag k="access" v="customers"/></way>
  <way id="13"><nd ref="8"/><nd ref="9"/><tag k="highway" v="service"/><tag k="service" v="parking_aisle"/></way>
  <way id="14"><nd ref="2"/><nd ref="8"/><tag k="highway" v="service"/><tag k="service" v="driveway"/></way>
</osm>`;

test.each([
  { label: 'room under right-hand traffic', endX: 95, side: 'right', turns: true },
  { label: 'room under left-hand traffic', endX: 95, side: 'left', turns: true },
  { label: 'close boundary', endX: 82, side: 'right', turns: false },
  { label: 'building in the swept path', endX: 95, side: 'right', blocked: true, turns: false },
  { label: 'one-way aisle', endX: 95, side: 'right', oneWay: true, turns: false },
  { label: 'mapped restriction', endX: 95, side: 'right', prohibited: true, turns: false },
  { label: 'owner lot rejected', endX: 95, side: 'right', dropped: true, turns: false },
] as const)('TASK-387: dead-end aisle turnaround, $label', (options) => {
  const { endX, side, turns } = options;
  const xml = osm([
    {
      id: 10,
      tags: { highway: 'residential' },
      points: [
        [0, -80],
        [0, 0],
        [0, 80],
      ],
    },
    {
      id: 11,
      tags: {
        highway: 'service',
        service: 'parking_aisle',
        ...('oneWay' in options && { oneway: 'yes' }),
      },
      points: [
        [0, 0],
        [80, 0],
      ],
    },
    {
      id: 12,
      tags: { amenity: 'parking', parking: 'surface' },
      points: [
        [0, -16],
        [endX, -16],
        [endX, 16],
        [0, 16],
        [0, -16],
      ],
    },
    ...('blocked' in options
      ? [
          {
            id: 13,
            tags: { building: 'yes' },
            points: [
              [81, -7],
              [91, -7],
              [91, 7],
              [81, 7],
              [81, -7],
            ] as [number, number][],
          },
        ]
      : []),
  ]);
  const prohibition =
    '<relation id="14"><member type="way" ref="11" role="from"/><member type="node" ref="4" role="via"/><member type="way" ref="11" role="to"/><tag k="type" v="restriction"/><tag k="restriction" v="no_u_turn"/></relation>';
  const imported = importOsm(
    'prohibited' in options ? xml.replace('</osm>', prohibition + '</osm>') : xml,
    {
      importerVersion: 'test',
      drivingSide: side,
      terrain: false,
    },
  );
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
  const road = Object.values(imported.city.roads).find(
    (r) => r.provenance.osmIds?.includes(11) && imported.city.nodes[r.to]!.pos.x > 70,
  )!;
  const diagnostics: Parameters<typeof compileDroppingParking>[1] = [];
  if ('dropped' in options) {
    const lot = Object.values(imported.city.parking!).find((p) => p.kind === 'lot')!;
    lot.placeId = 'p:999';
  }
  const result =
    'dropped' in options
      ? compileDroppingParking(imported.city, diagnostics)
      : compile(imported.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  if ('dropped' in options) expect(diagnostics.map((d) => d.code)).toContain('parking_dropped');
  const lane = result.compiled.lanes[result.compiled.index.lane.get(`${road.id}#0`)!]!;
  const movements = lane.out.map((idx) => result.compiled.movements[idx]!);
  expect(movements.map((m) => m.turn)).toEqual(turns ? ['uturn'] : []);
  if (turns) {
    const movement = movements[0]!;
    const receiving = result.compiled.lanes[movement.toLane]!;
    expect(receiving.id).not.toBe(lane.id);
    expect(movement.polyline[0]).toEqual(lane.polyline.at(-1));
    expect(movement.polyline.at(-1)).toEqual(receiving.polyline[0]);
    expect(movement.lengthM).toBeGreaterThan(12);
  }
});

test('T49 imports surface facilities and only their aisles, retaining capacity, access and entries', () => {
  const result = importOsm(lotXml, { importerVersion: 'test', terrain: false });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const lots = Object.values(result.city.parking ?? {}).filter((p) => p.kind === 'lot');
  expect(lots).toHaveLength(1);
  const lot = lots[0]!;
  // TASK-124 materializes repaired aisle portals so their car exits survive save/open.
  expect(lot).toMatchObject({ kind: 'lot', capacity: 99, access: 'customers' });
  expect(lot.connectors).toHaveLength(3);
  expect(lot.connectors.map((c) => c.direction).sort()).toEqual(['both', 'in', 'out']);
  expect(lot.aisles).toHaveLength(2);
  expect(lot.entries).toHaveLength(1);
  for (const id of lot.aisles!)
    expect(result.city.roads[id]).toMatchObject({
      roadClass: 'service',
      speedLimitMps: 10 / 3.6,
      access: { all: 'private' },
    });
  expect(
    Object.values(result.city.roads).some(
      (r) => r.provenance.osmIds?.includes(13) || r.provenance.osmIds?.includes(14),
    ),
  ).toBe(false);
});

test.each(['<tag k="oneway" v="-1"/>', '<tag k="access" v="no"/>'])(
  'T52 gives an outbound-only or closed aisle a nearby inferred driveway: %s',
  (tag) => {
    const xml = lotXml.replace(
      '<tag k="service" v="parking_aisle"/><tag k="access" v="customers"/>',
      '<tag k="service" v="parking_aisle"/>' + tag,
    );
    const result = importOsm(xml, { importerVersion: 'test', terrain: false });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.diagnostics.filter((d) => d.code === 'parking_unreachable')).toHaveLength(0);
    const lot = Object.values(result.city.parking ?? {}).find((p) => p.kind === 'lot')!;
    expect(lot.provenance.inferred).toContain('driveway');
    expect(lot.connectors).toHaveLength(1);
  },
);

// The public service road passes through the aisle's endpoint, rather than ending there.
const sharedInterior = lotXml
  .replace('<tag k="highway" v="residential"/>', '<tag k="highway" v="service"/>')
  .replace('<node id="1" lat="0.001" lon="0.0001"/>', '<node id="1" lat="0.0009" lon="0.0003"/>')
  .replace('<node id="9" lat="0.0018" lon="0.0018"/>', '<node id="9" lat="0.0015" lon="0.0003"/>')
  .replace(
    '<way id="10"><nd ref="1"/><nd ref="2"/>',
    '<way id="10"><nd ref="1"/><nd ref="2"/><nd ref="9"/>',
  );

test.each([false, true])(
  'a mapped interior lot join connects the real service road (one-way aisle: %s)',
  (oneway) => {
    const xml = sharedInterior.replace(
      '<tag k="access" v="customers"/></way>',
      `${oneway ? '<tag k="oneway" v="yes"/>' : ''}<tag k="access" v="customers"/></way>`,
    );
    const imported = importOsm(xml, { importerVersion: 'test', terrain: false });
    if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
    const { city } = imported;
    const join = Object.values(city.nodes).find((n) => n.provenance.osmIds?.includes(2))!;
    const publicRoads = Object.values(city.roads).filter((r) => r.provenance.osmIds?.includes(10));
    const aisles = Object.values(city.roads).filter((r) => r.provenance.osmIds?.includes(11));
    expect(publicRoads).toHaveLength(4);
    expect(publicRoads.every((r) => r.from === join.id || r.to === join.id)).toBe(true);
    expect(aisles).toHaveLength(oneway ? 1 : 2);
    const result = compile(city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const { compiled } = result;
    const pairs = compiled.movements.map((m) => [
      compiled.roads[compiled.lanes[m.fromLane]!.road]!.id,
      compiled.roads[compiled.lanes[m.toLane]!.road]!.id,
    ]);
    expect(
      pairs.some(
        ([from, to]) => publicRoads.some((r) => r.id === from) && aisles.some((r) => r.id === to),
      ),
    ).toBe(true);
    if (!oneway)
      expect(
        pairs.some(
          ([from, to]) => aisles.some((r) => r.id === from) && publicRoads.some((r) => r.id === to),
        ),
      ).toBe(true);
  },
);

test('a grade-separated aisle does not gain an interior service-road join', () => {
  const xml = sharedInterior.replace(
    '<tag k="access" v="customers"/></way>',
    '<tag k="layer" v="1"/><tag k="access" v="customers"/></way>',
  );
  const imported = importOsm(xml, { importerVersion: 'test', terrain: false });
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
  expect(
    Object.values(imported.city.roads).filter((r) => r.provenance.osmIds?.includes(10)),
  ).toHaveLength(2);
});

test('a same-grade aisle cannot attach an overpass sibling through their shared node', () => {
  const xml = sharedInterior.replace(
    '</osm>',
    '<way id="16"><nd ref="2"/><nd ref="5"/><tag k="highway" v="service"/><tag k="service" v="parking_aisle"/><tag k="layer" v="1"/></way></osm>',
  );
  const imported = importOsm(xml, { importerVersion: 'test', terrain: false });
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
  expect(
    Object.values(imported.city.roads).filter((r) => r.provenance.osmIds?.includes(10)),
  ).toHaveLength(2);
});

test('a bus-only public lane cannot supply a car lot junction', () => {
  const xml = sharedInterior
    .replace(
      '<tag k="highway" v="service"/></way>',
      '<tag k="highway" v="service"/><tag k="bus:lanes:forward" v="designated"/><tag k="bus:lanes:backward" v="designated"/></way>',
    )
    .replace(
      '</osm>',
      '<way id="17"><nd ref="8"/><nd ref="9"/><tag k="highway" v="service"/></way></osm>',
    );
  const imported = importOsm(xml, { importerVersion: 'test', terrain: false });
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
  const roads = Object.values(imported.city.roads).filter((r) => r.provenance.osmIds?.includes(10));
  expect(roads.every((r) => !r.lanes[0]!.allowed.includes('car'))).toBe(true);
  expect(roads).toHaveLength(2);
});

test('splitting a one-way service street does not create a reverse direction', () => {
  const xml = sharedInterior.replace(
    '<tag k="highway" v="service"/></way>',
    '<tag k="highway" v="service"/><tag k="oneway" v="yes"/></way>',
  );
  const imported = importOsm(xml, { importerVersion: 'test', terrain: false });
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
  const publicRoads = Object.values(imported.city.roads).filter((r) =>
    r.provenance.osmIds?.includes(10),
  );
  expect(publicRoads).toHaveLength(2);
  const end = Object.values(imported.city.nodes).find((n) => n.provenance.osmIds?.includes(9))!;
  expect(publicRoads.some((r) => r.from === end.id)).toBe(false);
});

test('a restored lot junction leaves a real downstream restriction at its original endpoint', () => {
  const xml = sharedInterior.replace(
    '</osm>',
    `<way id="15"><nd ref="9"/><nd ref="8"/><tag k="highway" v="service"/></way>
    <relation id="20"><member type="way" ref="10" role="from"/><member type="node" ref="9" role="via"/><member type="way" ref="15" role="to"/><tag k="type" v="restriction"/><tag k="restriction" v="no_left_turn"/></relation></osm>`,
  );
  const imported = importOsm(xml, { importerVersion: 'test', terrain: false });
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
  const node = Object.values(imported.city.nodes).find((n) => n.provenance.osmIds?.includes(9))!;
  const rule = node.turnRules.find((r) => r.provenance.osmIds?.includes(20))!;
  expect(rule).toBeDefined();
  expect(imported.city.roads[rule.from]!.to).toBe(node.id);
  expect(imported.city.roads[rule.to]!.from).toBe(node.id);
  expect(rule.allowed).toBe(false);
  const join = Object.values(imported.city.nodes).find((n) => n.provenance.osmIds?.includes(2))!;
  expect(join.turnRules.some((r) => r.provenance.osmIds?.includes(20))).toBe(false);
});

test.each([true, false])(
  'qualifies the actual shared point against lot holes (inside: %s)',
  (inside) => {
    const xml = sharedInterior
      .replaceAll('lon="0.0003"/>', 'lon="0.0002"/>')
      .replace('<node id="2" lat="0.001" lon="0.0002"/>', '<node id="2" lat="0.001" lon="0.0003"/>')
      .replace(
        '<tag k="amenity" v="parking"/><tag k="parking" v="surface"/><tag k="capacity" v="99"/><tag k="access" v="customers"/>',
        '',
      )
      .replace(
        '</osm>',
        `<node id="21" lat="0.00095" lon="${inside ? 0.00025 : 0.00055}"/><node id="22" lat="0.00095" lon="${inside ? 0.00035 : 0.00065}"/><node id="23" lat="0.00105" lon="${inside ? 0.00035 : 0.00065}"/><node id="24" lat="0.00105" lon="${inside ? 0.00025 : 0.00055}"/>
      <way id="18"><nd ref="21"/><nd ref="22"/><nd ref="23"/><nd ref="24"/><nd ref="21"/></way>
      <relation id="30"><member type="way" ref="12" role="outer"/><member type="way" ref="18" role="inner"/><tag k="type" v="multipolygon"/><tag k="amenity" v="parking"/><tag k="parking" v="surface"/></relation></osm>`,
      );
    const result = importOsm(xml, { importerVersion: 'test', terrain: false });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(
      Object.values(result.city.roads).filter((r) => r.provenance.osmIds?.includes(10)),
    ).toHaveLength(inside ? 2 : 4);
  },
);

test('late lot halves append to legacy ID order and survive save/open', async () => {
  const repaired = importOsm(sharedInterior, { importerVersion: 'test', terrain: false });
  const ordinary = importOsm(lotXml, { importerVersion: 'test', terrain: false });
  if (!repaired.ok || !ordinary.ok) throw new Error('Fixture import failed');
  const result = compile(repaired.city),
    legacy = compile(ordinary.city);
  if (!result.ok || !legacy.ok) throw new Error('Fixture compile failed');
  const { compiled } = result;
  expect(legacy.compiled.roads.map((r) => r.id)).toEqual(Object.keys(ordinary.city.roads).sort());
  const roads = Object.values(repaired.city.roads);
  const originalIds = roads
    .filter((r) => !r.provenance.inferred?.includes('lotJunction'))
    .map((r) => r.id)
    .sort();
  const addedIds = roads
    .filter((r) => r.provenance.inferred?.includes('lotJunction'))
    .map((r) => r.id)
    .sort();
  expect(addedIds).toHaveLength(2);
  expect(compiled.roads.map((r) => r.id)).toEqual([...originalIds, ...addedIds]);
  const opened = await openProject(
    await saveProject({
      city: repaired.city,
      scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))],
    }),
  );
  if (!opened.ok) throw new Error(opened.error);
  const reopened = compile(opened.project.city);
  if (!reopened.ok) throw new Error('Reopened fixture invalid');
  expect(reopened.compiled.roads.map((r) => r.id)).toEqual(compiled.roads.map((r) => r.id));
  expect(reopened.compiled.lanes.map((l) => l.id)).toEqual(compiled.lanes.map((l) => l.id));
  const json = await openProject(await saveProjectJson(opened.project));
  if (!json.ok) throw new Error(json.error);
  for (const city of [repaired.city, json.project.city]) {
    const ids = [...Object.values(city.places), ...Object.values(city.parking ?? {})].flatMap(
      (owner) => owner.connectors.map((c) => Number(c.id.slice(2))),
    );
    expect(Number(allocateId(city, 'c').slice(2))).toBeGreaterThan(Math.max(...ids));
  }
});
test('refreshed directional aisle portals use car lanes without duplicate anchors', () => {
  const xml = sharedInterior.replace(
    '<tag k="service" v="parking_aisle"/><tag k="access" v="customers"/>',
    '<tag k="service" v="parking_aisle"/><tag k="lanes" v="3"/><tag k="lanes:forward" v="2"/><tag k="lanes:backward" v="1"/><tag k="bus:lanes:forward" v="designated|no"/><tag k="access" v="customers"/>',
  );
  const result = importOsm(xml, { importerVersion: 'test', terrain: false });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const lot = Object.values(result.city.parking!).find((f) => f.kind === 'lot')!;
  const anchors = lot.connectors.map((c) => `${c.roadId}#${c.lane}@${c.positionM.toFixed(6)}`);
  expect(new Set(anchors).size).toBe(anchors.length);
  for (const c of lot.connectors)
    expect(result.city.roads[c.roadId]!.lanes[c.lane]!.allowed).toContain('car');
  expect(lot.connectors.some((c) => c.lane === 1)).toBe(true);
  expect(lot.connectors.some((c) => c.direction !== 'out')).toBe(true);
  expect(lot.connectors.some((c) => c.direction !== 'in')).toBe(true);
});

test('multiple mapped joins keep a downstream turn restriction at the real end', () => {
  const xml = sharedInterior
    .replaceAll('lat="0.0012"', 'lat="0.0014"')
    .replace(
      '<nd ref="1"/><nd ref="2"/><nd ref="9"/>',
      '<nd ref="1"/><nd ref="2"/><nd ref="25"/><nd ref="9"/>',
    )
    .replace(
      '</osm>',
      `<node id="25" lat="0.00125" lon="0.0003"/><node id="26" lat="0.00125" lon="0.0017"/>
      <way id="16"><nd ref="25"/><nd ref="26"/><tag k="highway" v="service"/><tag k="service" v="parking_aisle"/></way>
      <way id="15"><nd ref="9"/><nd ref="8"/><tag k="highway" v="service"/></way>
      <relation id="20"><member type="way" ref="10" role="from"/><member type="node" ref="9" role="via"/><member type="way" ref="15" role="to"/><tag k="type" v="restriction"/><tag k="restriction" v="no_left_turn"/></relation></osm>`,
    );
  const result = importOsm(xml, { importerVersion: 'test', terrain: false });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(
    Object.values(result.city.roads).filter((r) => r.provenance.osmIds?.includes(10)),
  ).toHaveLength(6);
  const end = Object.values(result.city.nodes).find((n) => n.provenance.osmIds?.includes(9))!;
  const rule = end.turnRules.find((r) => r.provenance.osmIds?.includes(20))!;
  expect(result.city.roads[rule.from]!.to).toBe(end.id);
  expect(rule.allowed).toBe(false);
  for (const node of Object.values(result.city.nodes).filter((n) =>
    n.provenance.osmIds?.some((id) => [2, 25].includes(id)),
  ))
    expect(node.turnRules.some((r) => r.provenance.osmIds?.includes(20))).toBe(false);
});

test('mapped private-spine portals preserve source mouths without splitting through roads', () => {
  const xml = sharedInterior.replace(
    '<tag k="highway" v="service"/></way>',
    '<tag k="highway" v="residential"/><tag k="access" v="private"/></way>',
  );
  const imported = importOsm(xml, { importerVersion: 'test', terrain: false });
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics));
  const { city } = imported;
  const lot = Object.values(city.parking!).find((p) => p.kind === 'lot')!;
  const publicRoads = Object.values(city.roads).filter((r) => r.provenance.osmIds?.includes(10));
  expect(publicRoads).toHaveLength(2);
  expect(publicRoads.every((r) => r.access?.all === 'private')).toBe(true);
  expect(lot.provenance.inferred).toContain('mappedLotPortals');
  const portals = lot.connectors.filter((c) => publicRoads.some((r) => r.id === c.roadId));
  expect(portals.filter((c) => c.direction !== 'out')).toHaveLength(2);
  expect(portals.filter((c) => c.direction !== 'in')).toHaveLength(2);
  const join = Object.values(city.nodes).find((n) => n.provenance.osmIds?.includes(2))!;
  expect(lot.entries).not.toContain(join.id);
});

// TASK-281: a lot no car reaches (Lübeck's Am Güterbahnhof, OSM way 228636016, whose road the
// polygon prunes) is left out with the aisles only it owns, and reported; its neighbour stays.
test('a lot with no reachable aisle or road within 30 m is left out with its own aisles', () => {
  const far = [
    [20, 0.0015, 0.0005],
    [21, 0.0015, 0.0015],
    [22, 0.0019, 0.0015],
    [23, 0.0019, 0.0005],
  ]
    .map(([id, lat, lon]) => `<node id="${id}" lat="${lat}" lon="${lon}"/>`)
    .join('');
  const xml = lotXml.replace(
    '</osm>',
    `${far}<way id="20"><nd ref="20"/><nd ref="21"/><nd ref="22"/><nd ref="23"/><nd ref="20"/><tag k="amenity" v="parking"/><tag k="parking" v="surface"/></way></osm>`,
  );
  const result = importOsm(xml, { importerVersion: 'test', terrain: false });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const lots = Object.values(result.city.parking ?? {}).filter((p) => p.kind === 'lot');
  expect(lots.map((lot) => lot.provenance.osmIds)).toEqual([[12]]);
  // Way 13, the far lot's aisle, reaches no public road (its driveway, way 14, is not imported).
  expect(Object.values(result.city.roads).some((r) => r.provenance.osmIds?.includes(13))).toBe(
    false,
  );
  const report = result.diagnostics.filter((d) => d.code === 'parking_unreachable');
  expect(report).toHaveLength(1);
  expect(report[0]!.message).toMatch(/left out$/);
  expect(compile(result.city).ok).toBe(true);
});
