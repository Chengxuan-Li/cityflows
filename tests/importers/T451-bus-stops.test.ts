import { expect, test } from 'vitest';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { importOsm } from '../../src/importers/osm';
import type { ImportOptions } from '../../src/importers/types';
import { compile } from '../../src/network';
import { openProject } from '../../src/project/open';
import { saveProjectJson } from '../../src/project/save';
import type { City, TransitStopSpec } from '../../src/schema';
import { lonLat, osm } from './junction-group-osm';

// TASK-451: an extract's bus stops in the imported city's operations plan, behind the switch.

type Tags = Record<string, string>;
const element = (kind: string, id: number, tags: Tags, inner = '', attributes = '') =>
  `<${kind} id="${id}"${attributes}>${inner}${Object.entries(tags)
    .map(([k, v]) => `<tag k="${k}" v="${v}"/>`)
    .join('')}</${kind}>`;
const node = (id: number, x: number, y: number, tags: Tags = {}) => {
  const { lat, lon } = lonLat(x, y);
  return element('node', id, tags, '', ` lat="${lat.toFixed(10)}" lon="${lon.toFixed(10)}"`);
};
const pole = (id: number, x: number, y: number, name: string, tags: Tags = {}) =>
  node(id, x, y, { highway: 'bus_stop', ...(name && { name }), ...tags });

/** A two-way street eastward through the map (way 1), a one-way street east 100 m to the south of
 * it (way 2), one back west 100 m further on (way 3), and `extra` elements. */
function extract(extra: string[], main: Tags = {}, south: Tags = {}) {
  const oneway = { highway: 'secondary', lanes: '1', oneway: 'yes' };
  return osm([
    {
      id: 1,
      tags: { highway: 'secondary', lanes: '2', name: 'Main', ...main },
      points: [
        [-400, 0],
        [0, 0],
        [400, 0],
      ],
    },
    {
      id: 2,
      tags: { ...oneway, name: 'South', ...south },
      points: [
        [-400, 100],
        [400, 100],
      ],
    },
    {
      id: 3,
      tags: { ...oneway, name: 'Back' },
      points: [
        [400, 200],
        [-400, 200],
      ],
    },
  ]).replace('</osm>', `${extra.join('')}</osm>`);
}

function load(xml: string, options: Partial<ImportOptions> = {}): City {
  const result = importOsm(xml, {
    importerVersion: 'test',
    drivingSide: 'right',
    busStops: true,
    ...options,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
  return result.city;
}
const stopsOf = (city: City) => Object.values(city.transit?.stops ?? {});
const named = (city: City, name: string) => stopsOf(city).filter((s) => s.name === name);
/** East or west, from the stop's road. */
function heading(city: City, stop: TransitStopSpec) {
  if (stop.at.kind !== 'road') throw new Error(`${stop.id} is not on a road`);
  const line = city.roads[stop.at.roadId]!.centerline;
  return line.at(-1)!.x > line[0]!.x ? 'east' : 'west';
}

const poles = [pole(901, 60, 6, 'Market'), pole(902, 90, -6, 'Market'), pole(903, 60, 50, 'Field')];

test('stop ids come after every existing id', async () => {
  const off = load(extract(poles), { busStops: false });
  expect('transit' in off).toBe(false);
  const on = load(extract(poles));
  const { transit, nextId, ...rest } = on;
  expect({ ...rest, nextId: off.nextId }).toEqual(off);
  expect(Object.keys(transit!.stops)).toEqual([0, 1, 2].map((i) => `sp:${off.nextId + i}`));
  expect(nextId).toBe(off.nextId + 3);
  // Compiled without a warning on the plan, saved and opened.
  const result = compile(on);
  if (!result.ok) throw new Error('the city does not compile');
  expect(result.diagnostics.filter((d) => d.code.startsWith('transit_'))).toEqual([]);
  expect(result.compiled.transit!.stops.map((s) => s.kind)).toEqual(['road', 'road', 'unused']);
  const scenario = defaultScenario('grid5x5');
  const opened = await openProject(
    await saveProjectJson(
      { city: on, population: [], scenarios: [scenario] },
      { projectId: 'stops', savedAt: '2026-11-30T00:00:00.000Z' },
    ),
  );
  if (!opened.ok) throw new Error(opened.error);
  expect(opened.project.city.transit).toEqual(transit);
});

test('an unused element is kept with its reason', () => {
  const city = load(
    extract([
      ...poles,
      pole(904, 120, 6, ''),
      pole(905, 60, 94, 'Far kerb'), // the south street runs east: its kerb is on its south side
      pole(906, 60, 1000, 'Away'),
    ]),
  );
  const unused = stopsOf(city).flatMap(({ at, osmIds, name }) =>
    at.kind === 'unused' ? [[osmIds![0], name, at.reason]] : [],
  );
  expect(unused).toEqual([
    [903, 'Field', 'no_road'],
    [904, '', 'unnamed'],
    [905, 'Far kerb', 'wrong_side'],
    [906, 'Away', 'outside'],
  ]);
  expect(stopsOf(city)).toHaveLength(6);
});

test('a stop on the inner road of a junction group is refused', () => {
  // The carriageways of Main cross Side 24 m apart: Side's piece between them is an inner road.
  const main = { highway: 'secondary', oneway: 'yes', lanes: '2', name: 'Main' };
  const xml = osm([
    {
      id: 1,
      tags: main,
      points: [
        [-400, 12],
        [0, 12],
        [400, 12],
      ],
    },
    {
      id: 2,
      tags: main,
      points: [
        [400, -12],
        [0, -12],
        [-400, -12],
      ],
    },
    {
      id: 3,
      tags: { highway: 'residential', name: 'Side' },
      points: [
        [0, 400],
        [0, 12],
        [0, -12],
        [0, -400],
      ],
    },
  ]).replace('</osm>', `${pole(901, 4, 0, 'Middle')}${pole(902, 4, -100, 'Side')}</osm>`);
  const city = load(xml);
  expect(Object.values(city.junctionGroups!)[0]!.innerRoads.length).toBeGreaterThan(0);
  expect(named(city, 'Middle').map((s) => s.at)).toMatchObject([
    { kind: 'unused', reason: 'junction_group' },
  ]);
  expect(named(city, 'Side')[0]!.at.kind).toBe('road');
});

test('a bay tagged right on a left-hand two-way road belongs to the other direction', () => {
  const xml = extract(poles, { bus_bay: 'right' });
  const bays = (city: City) =>
    Object.fromEntries(named(city, 'Market').map((s) => [heading(city, s), s.bay.kind]));
  // Driven on the right, the way's right kerb is that of the traffic along it, eastbound.
  const right = load(xml);
  expect(bays(right)).toEqual({ east: 'layby', west: 'lane' });
  expect(named(right, 'Market').find((s) => s.bay.kind === 'layby')!.provenance!.inferred).toEqual([
    'bayLength',
  ]);
  // On the left, it is that of the traffic against it.
  expect(bays(load(xml, { drivingSide: 'left' }))).toEqual({ east: 'lane', west: 'layby' });
  const both = extract(poles, { bus_bay: 'both' });
  expect(bays(load(both, { drivingSide: 'left' }))).toEqual({ east: 'layby', west: 'layby' });
  // At the far side of a one-way street no bus stands.
  const oneway = extract([pole(901, 60, 106, 'South')], {}, { bus_bay: 'left' });
  expect(named(load(oneway), 'South')[0]!.bay.kind).toBe('lane');
});

test('a bus platform in `rail.platforms` is not counted twice', () => {
  const platform = [
    node(910, 50, 6),
    node(911, 70, 6),
    element(
      'way',
      920,
      { public_transport: 'platform', bus: 'yes', name: 'Market', shelter: 'yes' },
      '<nd ref="910"/><nd ref="911"/>',
    ),
  ];
  const track = [
    node(912, -200, -100),
    node(913, 200, -100),
    element('way', 921, { railway: 'tram' }, '<nd ref="912"/><nd ref="913"/>'),
  ];
  const xml = extract([...platform, ...track, pole(901, 62, 5, 'Market')]);
  const city = load(xml);
  const platforms = Object.values(city.rail!.platforms);
  expect(platforms.map((p) => [p.mode, p.osmId])).toEqual([['bus', 920]]);
  expect(load(xml, { busStops: false }).rail).toEqual(city.rail);
  expect(stopsOf(city)).toHaveLength(1);
  expect(stopsOf(city)[0]).toMatchObject({
    name: 'Market',
    at: { kind: 'road' },
    shelter: true,
    osmIds: [901, 920],
  });
});
