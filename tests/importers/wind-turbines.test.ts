import { expect, test } from 'vitest';
import { importContext } from '../../src/importers/osm/context';
import type { OsmData, OsmTags } from '../../src/importers/osm/parse';
import { metres, ratedKw, turbineSize } from '../../src/importers/osm/turbines';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { scenarioSchema } from '../../src/schema';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { openProject } from '../../src/project/open';

const wind = { power: 'generator', 'generator:source': 'wind' };
const bounds = { min: { x: 0, y: 0 }, max: { x: 1000, y: 1000 } };

function run(nodes: [number, number, number, OsmTags?][], ways: OsmData['way'] = []) {
  const data: OsmData = {
    node: nodes.map(([id, , , tag]) => ({ id, lon: 0, lat: 0, tag: tag ?? {} })),
    way: ways,
    relation: [],
  };
  const positions = new Map(nodes.map(([id, x, y]) => [id, { x, y }]));
  return importContext(data, positions, bounds);
}

test('wind turbine sizes: tagged, tip height, hub height, estimated, typical', () => {
  const size = (tag: OsmTags) => turbineSize({ ...wind, ...tag });
  expect(size({ 'height:hub': '140', 'rotor:diameter': '112 m' })).toEqual({
    hubM: 140,
    rotorM: 112,
  });
  // `height` is the tip when the blade clears the ground by 10 m (196 = 140 + 112 / 2) ...
  expect(size({ height: '196', 'rotor:diameter': '112' })).toEqual({ hubM: 140, rotorM: 112 });
  // ... else the hub (SWT-DD-130 nodes tagged `height=135`, rotor estimated from 4.3 MW).
  expect(size({ height: '135', 'generator:output:electricity': '4.3 MW' })).toEqual({
    hubM: 135,
    rotorM: 146,
  });
  expect(size({ 'generator:output:electricity': '0.6 MW' })).toEqual({ hubM: 65, rotorM: 44 });
  expect(size({ 'generator:output:electricity': '2,3 MW' })).toEqual({ hubM: 120, rotorM: 95.8 });
  expect(size({ 'generator:output:electricity': '9 MW' })).toEqual({ hubM: 166, rotorM: 162 });
  expect(size({ 'generator:output:electricity': '5 kW' })).toEqual({ hubM: 18, rotorM: 7 });
  expect(size({})).toEqual({ hubM: 135, rotorM: 115 });
  expect(size({ 'height:hub': '199,5', 'rotor:diameter': '380 ft' })).toEqual({
    hubM: 199.5,
    rotorM: 115.8,
  });
  // A tagged hub without a power: the rotor by the hub's height in the table.
  expect(size({ 'height:hub': '105' })).toEqual({ hubM: 105, rotorM: 82 });
  // Out of range, or a blade into the ground: the estimate.
  expect(size({ 'height:hub': '400', 'rotor:diameter': '2' })).toEqual({ hubM: 135, rotorM: 115 });
  expect(size({ 'height:hub': '60', 'rotor:diameter': '160' })).toEqual({ hubM: 60, rotorM: 41.2 });
});

test('rated power parses W, kW, MW and bare numbers', () => {
  expect(ratedKw('3050 kW')).toBe(3050);
  expect(ratedKw('0.6 MW')).toBe(600);
  expect(ratedKw('2,3 MW')).toBe(2300);
  expect(ratedKw('2300000 W')).toBe(2300);
  expect(ratedKw('800')).toBe(800);
  expect(ratedKw('2300000')).toBe(2300);
  expect(ratedKw('3')).toBe(3000);
  // Junk: a list, thousands separators.
  expect(ratedKw('3 MW;3 MW')).toBe(3000);
  expect(ratedKw('2.300 kW')).toBe(2300);
  expect(ratedKw('3,050 kW')).toBe(3050);
  expect(ratedKw('2,3 kW')).toBe(2.3);
  expect(ratedKw('yes')).toBeUndefined();
  expect(ratedKw(undefined)).toBeUndefined();
  expect(metres('380 ft')).toBeCloseTo(115.824);
  expect(metres('yes')).toBeUndefined();
});

const turbine = (x: number, y: number, heightM: number, crownM: number) => ({
  kind: 'point',
  class: 'wind_turbine',
  pos: { x, y },
  heightM,
  crownM,
});

test('wind turbines import as points from nodes and outlines', () => {
  const ring = (id: number, nd: number[], tag: OsmTags) => ({ id, nd, tag });
  const features = run(
    [
      [1, 100, 100, { ...wind, 'generator:output:electricity': '0.6 MW' }],
      [2, 1500, 100, wind],
      [3, 200, 200, { ...wind, 'generator:type': 'vertical_axis' }],
      // An outline that is also a building: the turbine, not a building.
      [10, 300, 300],
      [11, 310, 300],
      [12, 310, 310],
      [13, 300, 310],
      // An outline round a turbine node: the node alone.
      [20, 500, 500],
      [21, 510, 500],
      [22, 510, 510],
      [23, 500, 510],
      [24, 505, 505, { ...wind, 'rotor:diameter': '82', 'height:hub': '108' }],
      // A plant site relation's member, a building nearby.
      [30, 600, 600],
      [31, 610, 600],
      [32, 610, 610],
      [33, 600, 610],
    ],
    [
      ring(100, [10, 11, 12, 13, 10], { ...wind, building: 'yes' }),
      ring(101, [20, 21, 22, 23, 20], wind),
      ring(102, [30, 31, 32, 33, 30], { building: 'yes' }),
    ],
  );
  expect(features).toEqual([
    { kind: 'area', class: 'building', rings: expect.any(Array), sub: 'yes', ref: 'osm:way/102' },
    { ...turbine(100, 100, 65, 44), ref: 'osm:node/1' },
    { ...turbine(505, 505, 108, 82), ref: 'osm:node/24' },
    { ...turbine(305, 305, 135, 115), ref: 'osm:way/100' },
  ]);
});

test('wind plants are not imported', () => {
  const features = importContext(
    {
      node: [{ id: 1, lon: 0, lat: 0, tag: wind }],
      way: [],
      relation: [
        {
          id: 9,
          member: [{ type: 'node', ref: 1, role: '' }],
          tag: { type: 'site', power: 'plant', 'plant:source': 'wind' },
        },
      ],
    },
    new Map([[1, { x: 50, y: 50 }]]),
    bounds,
  );
  expect(features.map((f) => f.class)).toEqual(['wind_turbine']);
});

test.each([saveProject, saveProjectJson])('wind turbines round trip (%#)', async (save) => {
  const city = grid5x5();
  const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
  city.context = {
    features: [
      { kind: 'point', class: 'wind_turbine', pos: { x: 40, y: 40 }, heightM: 140, crownM: 112 },
    ],
  };
  expect(await openProject(await save(project))).toEqual({ ok: true, project });
});
