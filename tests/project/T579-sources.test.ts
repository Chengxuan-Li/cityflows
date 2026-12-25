import { expect, it } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { openProject } from '../../src/project/open';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { citySchema, scenarioSchema, type City } from '../../src/schema';

const square = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 0 },
];

function sourcedCity(): City {
  const city = grid5x5();
  city.sources = {
    'usgs-3dep': {
      name: 'USGS 3DEP Central Finger Lakes',
      licence: 'public domain',
      attribution: 'USGS 3D Elevation Program',
      date: '2020-04-15',
    },
  };
  city.context = {
    features: [
      {
        kind: 'area',
        class: 'building',
        rings: [square],
        heightM: 7.4,
        roof: { shape: 'gabled', heightM: 2.6, directionDeg: 90 },
        sources: {
          heightM: { source: 'usgs-3dep', confidence: 0.9 },
          roof: { source: 'usgs-3dep', confidence: 0.6 },
        },
      },
      {
        kind: 'point',
        class: 'tree',
        pos: { x: 20, y: 20 },
        heightM: 14,
        crownM: 9,
        sub: 'broadleaved',
        sources: { pos: { source: 'usgs-3dep' }, heightM: { source: 'usgs-3dep' } },
      },
    ],
  };
  return city;
}

it.each([saveProject, saveProjectJson])(
  'T579 context sources survive save/open and join the attribution',
  async (save) => {
    const city = sourcedCity();
    const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
    const json = JSON.parse(await saveProjectJson(project));
    expect(json.manifest.attribution).toContain('USGS 3D Elevation Program');
  },
);

it('T579 a feature naming a source the city lacks is rejected, also on a building part', () => {
  const city = sourcedCity();
  expect(citySchema.safeParse(city).success).toBe(true);
  const building = city.context!.features[0]!;
  if (building.kind !== 'area') throw new Error('expected the building');
  building.parts = [{ rings: [square], heightM: 4, sources: { heightM: { source: 'overture' } } }];
  const result = citySchema.safeParse(city);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toEqual([
    ['context', 'features', 0, 'sources'],
  ]);
  delete city.sources;
  building.parts = undefined;
  expect(citySchema.safeParse(city).success).toBe(false);
});

it('T579 confidence lies in [0, 1] and a source field must be one of the kind', () => {
  const city = sourcedCity();
  const tree = city.context!.features[1]!;
  if (tree.kind !== 'point') throw new Error('expected the tree');
  tree.sources = { heightM: { source: 'usgs-3dep', confidence: 1.2 } };
  expect(citySchema.safeParse(city).success).toBe(false);
  tree.sources = { roof: { source: 'usgs-3dep' } } as never;
  expect(citySchema.safeParse(city).success).toBe(false);
});

// TASK-593: losing values, how a source was made and by whom, and the features' map ids.

it.each([saveProject, saveProjectJson])(
  'T593 others, how, by and refs survive save/open',
  async (save) => {
    const city = sourcedCity();
    city.sources!['field-check'] = {
      name: 'Field check',
      licence: 'CC0-1.0',
      attribution: 'CityFlows field checks',
      date: '2026-12-01',
      how: 'observed',
      by: 'agent:field-check-1',
    };
    city.sources!['usgs-3dep']!.how = 'measured';
    const building = city.context!.features[0]!;
    if (building.kind !== 'area') throw new Error('expected the building');
    building.ref = 'osm:way/288924186';
    building.colour = '#a0522d';
    building.roof = { ...building.roof!, material: 'slate' };
    building.sources = {
      ...building.sources,
      colour: { source: 'field-check', confidence: 0.8 },
      'roof.material': { source: 'field-check' },
    };
    building.others = {
      heightM: [
        { value: 9, source: 'import' },
        { value: 7.9, source: 'field-check', confidence: 0.4 },
      ],
      'roof.material': [{ value: 'roof_tiles', source: 'import' }],
    };
    building.parts = [{ rings: [square], heightM: 4, ref: 'osm:relation/17368390#node/4401' }];
    const tree = city.context!.features[1]!;
    if (tree.kind !== 'point') throw new Error('expected the tree');
    tree.ref = 'osm:node/900';
    tree.others = { heightM: [{ value: 12, source: 'import' }] };
    const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
  },
);

it('T593 an observed source names who observed, and no source is called import', () => {
  const city = sourcedCity();
  city.sources!['usgs-3dep']!.how = 'observed';
  expect(citySchema.safeParse(city).success).toBe(false);
  city.sources!['usgs-3dep']!.by = 'person:surveyor';
  expect(citySchema.safeParse(city).success).toBe(true);
  city.sources!.import = { name: 'x', licence: 'x', attribution: 'x' };
  expect(citySchema.safeParse(city).success).toBe(false);
});

it('T593 a losing value names a known source, and a ref has the form and is one outline only', () => {
  const city = sourcedCity();
  const building = city.context!.features[0]!;
  if (building.kind !== 'area') throw new Error('expected the building');
  building.others = { heightM: [{ value: 9, source: 'overture' }] };
  expect(citySchema.safeParse(city).success).toBe(false);
  building.others = { heightM: [{ value: 9, source: 'import' }] };
  expect(citySchema.safeParse(city).success).toBe(true);
  building.others = { heightM: [{ value: 'tall', source: 'import' }] } as never;
  expect(citySchema.safeParse(city).success).toBe(false);
  delete building.others;
  for (const ref of [
    'osm:way/1',
    'overture:building/08b2a100d2c9afff0200f5a2e8a3bb42',
    'gen:way/12',
  ])
    expect(
      citySchema.safeParse({ ...city, context: { features: [{ ...building, ref }] } }).success,
    ).toBe(true);
  for (const ref of ['way/1', 'OSM:way/1', 'osm:way', 'osm:way/1#node'])
    expect(
      citySchema.safeParse({ ...city, context: { features: [{ ...building, ref }] } }).success,
    ).toBe(false);
  const twice = { ...building, ref: 'osm:way/1' };
  expect(citySchema.safeParse({ ...city, context: { features: [twice, twice] } }).success).toBe(
    false,
  );
});
