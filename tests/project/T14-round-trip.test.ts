import { expect, it } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { compile } from '../../src/network';
import { openProject } from '../../src/project/open';
import { saveProject, saveProjectJson } from '../../src/project/save';
import type { Project } from '../../src/project/types';
import { citySchema, scenarioSchema } from '../../src/schema';

it.each([saveProject, saveProjectJson])(
  'V105 terrain survives save/open with source attribution',
  async (save) => {
    const city = grid5x5();
    city.terrain = {
      source: 'AWS Terrain Tiles',
      originM: { x: 0, y: 0 },
      cellM: 10,
      cols: 2,
      rows: 2,
      baseM: 500,
      heights: 'AAAAAAAAAAA=',
    };
    const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
    const opened = await openProject(await save(project));
    expect(opened).toEqual({ ok: true, project });
    const json = JSON.parse(await saveProjectJson(project));
    expect(json.manifest.attribution).toContain('AWS Terrain Tiles');
    delete city.terrain;
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
  },
);

it.each([saveProject, saveProjectJson])(
  'Phase 2 parking facilities, walk network, crossing markings, covered, handrails and sidewalk tags survive save/open',
  async (save) => {
    const city = grid5x5();
    const road = Object.values(city.roads)[0]!;
    const place = Object.values(city.places)[0]!;
    const provenance = { source: 'osm' as const, osmIds: [1] };
    road.sidewalk = { right: 'yes', left: 'separate' };
    city.parking = {
      'pk:900': {
        id: 'pk:900',
        kind: 'garage',
        name: null,
        capacity: 40,
        access: 'private',
        placeId: place.id,
        connectors: [{ ...place.connectors[0]!, id: 'c:901' }],
        shape: { kind: 'point', pos: { x: 0, y: 0 } },
        provenance: { ...provenance, inferred: ['capacity'] },
      },
      'pk:902': {
        id: 'pk:902',
        kind: 'roadside',
        name: 'Kerb',
        capacity: 8,
        access: 'public',
        placeId: null,
        connectors: [],
        shape: null,
        strip: { roadId: road.id, side: 'right', fromM: 10, toM: 58, layout: 'parallel' },
        occupancyAtStart: 0.6,
        provenance,
      },
    };
    city.walk = {
      nodes: {
        'wn:903': { id: 'wn:903', pos: { x: 0, y: 0 }, layer: 0, provenance },
        'wn:904': {
          id: 'wn:904',
          pos: { x: 20, y: 0 },
          layer: 0,
          entrance: { placeId: place.id },
          provenance,
        },
      },
      links: {
        'wl:905': {
          id: 'wl:905',
          from: 'wn:903',
          to: 'wn:904',
          line: [
            { x: 0, y: 0 },
            { x: 20, y: 0 },
          ],
          kind: 'footway',
          widthM: null,
          provenance,
        },
        // TASK-257: a crossing's marking (absent on the footway, as in older files).
        'wl:906': {
          id: 'wl:906',
          from: 'wn:904',
          to: 'wn:903',
          line: [
            { x: 20, y: 0 },
            { x: 0, y: 0 },
          ],
          kind: 'crossing',
          marking: 'none',
          widthM: null,
          provenance,
        },
        // TASK-275: covered steps with a handrail on the right (absent on the others).
        'wl:907': {
          id: 'wl:907',
          from: 'wn:903',
          to: 'wn:904',
          line: [
            { x: 0, y: 0 },
            { x: 20, y: 0 },
          ],
          kind: 'steps',
          covered: true,
          handrail: ['right'],
          widthM: null,
          provenance,
        },
      },
    };
    city.nextId = 908;
    const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
    delete city.parking;
    delete city.walk;
    delete road.sidewalk;
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
  },
);

it.each([
  ['ZIP', saveProject],
  ['JSON', saveProjectJson],
])('T14 round-trips an edited grid in %s', async (_format, save) => {
  const city = grid5x5();
  const road = Object.values(city.roads)[0]!;
  const patch = { set: { roads: { [road.id]: { ...road, speedLimitMps: 8 } } }, remove: {} };
  const inverse = { set: { roads: { [road.id]: road } }, remove: {} };
  city.roads[road.id] = patch.set.roads[road.id]!;
  city.version += 1;
  const [home, work] = Object.values(city.places);
  const project: Project = {
    city,
    scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))],
    population: [
      {
        id: 'person-1',
        homePlaceId: home!.id,
        householdId: `hh:${home!.id}:0`,
        workPlaceId: work!.id,
        hasCar: true,
        agenda: [{ kind: 'work', placeId: work!.id, startS: 28800, durationS: 32400 }],
      },
    ],
    history: [{ label: 'Lower speed limit', patch, inverse, version: city.version }],
    view: { camera: { x: 30, y: 60, zoom: 2 }, layers: { roads: true }, selection: [road.id] },
  };

  const opened = await openProject(await save(project));
  expect(opened).toEqual({ ok: true, project });
  if (!opened.ok) throw new Error(opened.error);
  const compiled = compile(city);
  expect(compiled.ok).toBe(true);
  expect(compile(opened.project.city)).toEqual(compiled);
});

it.each([
  ['ZIP', saveProject],
  ['JSON', saveProjectJson],
])('T44 preserves surroundings and the TASK-042 baseline in %s', async (_format, save) => {
  const city = grid5x5();
  city.context = {
    features: [
      {
        kind: 'area',
        class: 'building',
        sub: 'apartments',
        heightM: 12,
        levels: 4,
        rings: [
          [
            { x: 0, y: 0 },
            { x: 10, y: 0 },
            { x: 10, y: 10 },
            { x: 0, y: 0 },
          ],
        ],
      },
      {
        kind: 'line',
        class: 'rail',
        line: [
          { x: 0, y: 0 },
          { x: 10, y: 20 },
        ],
        layer: 1,
        widthM: 2,
      },
    ],
  };
  const project: Project = {
    city,
    scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))],
    baseline: { city, scenario: scenarioSchema.parse(defaultScenario('grid5x5')) },
  };
  expect(await openProject(await save(project))).toEqual({ ok: true, project });
});

it('T44 opens an older project without surroundings', async () => {
  const project: Project = {
    city: grid5x5(),
    scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))],
  };
  const result = await openProject(await saveProject(project));
  expect(result).toEqual({ ok: true, project });
  if (result.ok) expect(result.project.city).not.toHaveProperty('context');
});

it.each([saveProject, saveProjectJson])(
  'T497 a road side room survives save/open; old projects omit it; it must be finite and not negative',
  async (save) => {
    const city = grid5x5();
    const road = Object.values(city.roads)[0]!;
    road.sideRoomM = {
      left: [
        [0, 6.4],
        [12.5, 3.1],
        [40, 15],
      ],
      right: [[0, 0]],
    };
    const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
    const roadIn = (city: unknown) => citySchema.safeParse(city).success;
    for (const bad of [[[0, -1]], [[0, Infinity]], [[Number.NaN, 2]], [[0]]])
      expect(
        roadIn({
          ...city,
          roads: { ...city.roads, [road.id]: { ...road, sideRoomM: { left: bad } } },
        }),
        JSON.stringify(bad),
      ).toBe(false);
    delete road.sideRoomM;
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
    expect(roadIn(city)).toBe(true);
  },
);
