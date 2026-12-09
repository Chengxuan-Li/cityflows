import { describe, expect, test } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { transitTown } from '../../src/fixtures/transit-plan';
import { compile } from '../../src/network';
import { openProject } from '../../src/project/open';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { readZip } from '../../src/project/zip';
import {
  allocateId,
  citySchema,
  migrateCity,
  scenarioSchema,
  type City,
  type OperationsPlan,
} from '../../src/schema';

const scenarios = [scenarioSchema.parse(defaultScenario('grid5x5'))];
const metadata = { projectId: 'T450', savedAt: '2026-11-30T00:00:00.000Z' };
const empty = (): OperationsPlan => ({
  stops: {},
  lines: {},
  vehicleTypes: {},
  depots: {},
  disruptions: [],
  source: 'authored',
});

/** The fixture plan with every optional field the plan has. */
function fullPlan() {
  const { city, lines } = transitTown();
  const plan = city.transit;
  const [stop] = Object.values(plan.stops);
  const [place] = Object.keys(city.places);
  Object.assign(stop!, { capacity: 2, places: [place], shelter: true, osmIds: [11, 12] });
  stop!.bay = { kind: 'layby', lengthM: 40, capacity: 3 };
  const unused = allocateId(city, 'sp');
  plan.stops[unused] = {
    id: unused,
    name: 'Terminal',
    at: { kind: 'unused', pos: { x: 10, y: 20 }, reason: 'no_road' },
    bay: { kind: 'bulge' },
    provenance: { source: 'osm', osmIds: [13] },
  };
  const depot = allocateId(city, 'dp');
  plan.depots[depot] = {
    id: depot,
    at: { roadId: Object.keys(city.roads)[0]!, lane: 0, positionM: 30 },
    capacity: 4,
  };
  plan.lines[lines.ring]!.depot = depot;
  plan.lines[lines.cross]!.patterns[0]!.turn = { kind: 'gateway', out: place!, in: place! };
  plan.lines[lines.cross]!.patterns[1]!.turn = {
    kind: 'loop',
    roads: Object.keys(city.roads).slice(0, 2),
  };
  // Until six in the morning of the next day.
  plan.lines[lines.ring]!.patterns[0]!.service = {
    kind: 'headway',
    windows: [{ fromS: 5 * 3600, toS: 30 * 3600, headwayS: 1200 }],
  };
  plan.disruptions = [
    { kind: 'cancelTrips', line: lines.ring, fromS: 28800, toS: 32400 },
    { kind: 'closeStop', stop: stop!.id, fromS: 28800, toS: 32400 },
    { kind: 'blockTrack', track: Object.keys(city.rail!.tracks)[0]!, fromS: 28800, toS: 29100 },
    { kind: 'speedLimit', line: lines.cross, factor: 0.5, fromS: 28800, toS: 32400 },
  ];
  return city;
}

describe('a plan survives JSON and ZIP', () => {
  test.for([
    ['ZIP', saveProject],
    ['JSON', saveProjectJson],
  ] as const)('%s', async ([, save]) => {
    const project = { city: fullPlan(), scenarios };
    const bytes = await save(project, metadata);
    const opened = await openProject(bytes);
    if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
    expect(opened.project).toEqual(project);
    // fflate stamps each ZIP entry with the time it is written (2 s resolution), so two saves either
    // side of a tick differ in bytes (CI, 2026-12-09): compare what the archives hold.
    const [a, b] = [await save(opened.project, metadata), await save(opened.project, metadata)];
    if (typeof a === 'string') expect(a).toEqual(b);
    else expect(readZip(a)).toEqual(readZip(b as Uint8Array));
  });

  test('versions 1 and 2 pass it through', () => {
    const city = fullPlan();
    for (const schemaVersion of [1, 2])
      expect(migrateCity({ ...city, schemaVersion }).transit).toEqual(city.transit);
  });

  test('a plan that cannot be served still opens', () => {
    const { city } = transitTown();
    const [line] = Object.values(city.transit.lines);
    line!.vehicleType = 'vt:9999';
    line!.patterns[0]!.stops = [{ stop: 'sp:9999', minDwellS: -5 }];
    expect(migrateCity(structuredClone(city)).transit).toEqual(city.transit);
  });

  // TASK-480: a window of one run a microsecond made 10^8 departures a hour and ran out of memory.
  test('a headway under a minute does not', () => {
    const { city } = transitTown();
    const [line] = Object.values(city.transit.lines);
    const window = { fromS: 6 * 3600, toS: 7 * 3600, headwayS: 60 };
    line!.patterns[0]!.service = { kind: 'headway', windows: [window] };
    expect(citySchema.safeParse(city).success).toBe(true);
    window.headwayS = 1e-6;
    expect(citySchema.safeParse(city).error?.issues[0]!.path.slice(-2)).toEqual([0, 'headwayS']);
  });

  test('ids that disagree or exist twice do not', () => {
    const { city } = transitTown();
    const [a, b] = Object.values(city.transit.lines);
    b!.patterns[0]!.id = a!.patterns[0]!.id;
    const twice = citySchema.safeParse(city);
    expect(twice.error?.issues[0]).toMatchObject({
      path: ['transit', 'lines', expect.any(String), 'patterns'],
    });
    const other = transitTown().city;
    Object.values(other.transit.depots)[0]!.id = 'dp:9999';
    expect(citySchema.safeParse(other).error?.issues[0]!.path.slice(0, 2)).toEqual([
      'transit',
      'depots',
    ]);
  });
});

test('an empty plan equals none', async () => {
  const none = grid5x5();
  const city: City = { ...grid5x5(), transit: empty() };
  expect(compile(city)).toEqual(compile(none));
  expect('transit' in (compile(city) as { compiled: object }).compiled).toBe(false);
  // Opened from a file that has one, and saved from a city that has one.
  expect(migrateCity(structuredClone(city))).toEqual(none);
  expect('transit' in migrateCity(structuredClone(city))).toBe(false);
  expect(await saveProjectJson({ city, scenarios }, metadata)).toBe(
    await saveProjectJson({ city: none, scenarios }, metadata),
  );
  // One disruption or depot is a plan.
  expect(citySchema.parse({ ...city, transit: { ...empty(), disruptions: [] } }).transit).toEqual(
    empty(),
  );
  const { city: town } = transitTown();
  expect(migrateCity({ ...town, transit: { ...town.transit, lines: {} } }).transit).toBeDefined();
});

test('a stop id is not a tram stop', () => {
  const { city } = transitTown();
  const plan = city.transit;
  // routing/transit.ts reads `ts:` as a tram stop.
  for (const id of Object.keys(plan.stops)) expect(id).toMatch(/^sp:\d+$/);
  expect(allocateId(city, 'sp')).toMatch(/^sp:\d+$/);
  const [stop] = Object.values(plan.stops);
  plan.stops['ts:900'] = { ...stop!, id: 'ts:900' };
  expect(citySchema.safeParse(city).success).toBe(false);
  delete plan.stops['ts:900'];
  expect(citySchema.safeParse(city).success).toBe(true);
  // A tram line's stop has an id of its own and names the tram stop it is.
  const tramStops = Object.values(plan.stops).filter(({ at }) => at.kind === 'tramStop');
  expect(tramStops.map(({ at }) => 'id' in at && city.rail!.tramStops![at.id]?.id)).toEqual(
    Object.keys(city.rail!.tramStops!),
  );
});
