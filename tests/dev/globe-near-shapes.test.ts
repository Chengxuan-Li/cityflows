// Prototype (not for main): what a summary says as JSON is of the types that the makers take it for
// (dev/globe/near-shapes.ts): a value of any other is refused wherever it stands, whoever wrote the summary.
import { describe, expect, it } from 'vitest';
import { full, west } from './globe-pack-fixture';
import { isAbout, isAirport, isAirside, isLayout, type InJson } from '../../dev/globe/near-shapes';
import {
  readOwnSummary,
  readSummary,
  summaryBytes,
  type Summary,
} from '../../dev/globe/near-summary';
import type { Vec2 } from '../../src/geo/vec2';
import type { AirsideGraph } from '../../src/network/airside';
import type { AllotmentLayout } from '../../src/render/allotments';
import type { Airport } from '../../src/schema/airport';

const at: Vec2 = { x: 1, y: 2 };
const line = [at, { x: 3, y: 4 }];
const operations = {
  configurations: [{ id: 'west', arrivalEnds: ['27'], departureEnds: ['27'] }],
  concepts: [{ startS: 0, endS: 9, configurationId: 'west' }],
  tailwindLimitKt: 5,
};
const airportEnd = {
  ...{ designator: '09', node: 'an:0', pos: at, threshold: { node: 'an:0', pos: at } },
  ...{ displacedM: 0, heading: 1 },
};
/** With all that one may have, once. */
const airport: InJson<Airport> = {
  ...{ name: 'Field', iata: 'FLD', icao: 'EFLD', boundary: [line], runwayOperations: operations },
  nodes: { 'an:0': { id: 'an:0', pos: at, layer: 0 } },
  edges: {
    'ae:0': {
      ...{ id: 'ae:0', from: 'an:0', to: 'an:1', line, kind: 'taxiway', layer: 0, widthM: 23 },
      ...{ maxCode: 'E', ref: 'A', name: 'Alpha', surface: 'asphalt', oneway: true },
      ...{ runway: 'rw:0', stand: 'st:0' },
    },
  },
  runways: {
    'rw:0': {
      ...{ id: 'rw:0', ref: '09/27', ends: [airportEnd, airportEnd], edges: ['ae:0'] },
      ...{ lengthM: 9, widthM: 45, surface: 'asphalt', maxCode: 'F', stopways: [line] },
    },
  },
  holdingPositions: {
    'hp:0': {
      ...{ id: 'hp:0', node: 'an:0', ref: 'A1', kind: 'runway', runway: 'rw:0' },
      ...{ side: 'left', toward: 'ae:0' },
    },
  },
  stands: {
    'st:0': {
      ...{ id: 'st:0', ref: '1', kind: 'contact', pos: at, heading: 1, leadIn: ['ae:0'] },
      ...{ gate: 'gt:0', maxCode: 'C' },
    },
  },
  gates: { 'gt:0': { id: 'gt:0', ref: '1', pos: at, terminal: 'tm:0' } },
  terminals: { 'tm:0': { id: 'tm:0', name: 'One', rings: [line], group: 0 } },
  jetBridges: [{ line, stand: 'st:0' }],
  helipads: { 'hl:0': { id: 'hl:0', pos: at, ring: line, ref: 'H', name: 'Pad' } },
  surfaces: [{ kind: 'apron', rings: [line], name: 'Apron', ref: 'N', surface: 'concrete' }],
  hangars: [{ rings: [line], name: 'Hangar', ref: '7' }],
  windsocks: [{ pos: at, lit: true }],
  approachAids: [{ kind: 'papi', pos: at, facing: 1, runway: 'rw:0', end: '09' }],
  turnPads: [{ pos: at, node: 'an:0' }],
  roadCrossings: [{ edge: 'ae:0', pos: at, roads: ['r1'], roadOsmIds: [7] }],
};
const end = { designator: '09', node: 0, threshold: 0, stationM: 0, thresholdM: 0, heading: 1 };
const airside: InJson<AirsideGraph> = {
  ...{ name: 'Field', icao: 'EFLD', maxSpanM: 65, runwayOperations: operations },
  nodes: [{ idx: 0, id: 'an:0', pos: at, edges: [0], runways: [0] }],
  edges: [
    {
      ...{ idx: 0, id: 'ae:0', from: 0, to: 1, line, cumulative: [0, 9], lengthM: 9, widthM: 23 },
      ...{ kind: 'taxiway', maxCode: 4, ref: 'A', oneway: false, runway: -1, stand: -1 },
    },
  ],
  runways: [
    {
      ...{ idx: 0, id: 'rw:0', ref: '09/27', ends: [end, end], edges: [0], nodes: [0, 1] },
      ...{ stationsM: [0, 9], line, lengthM: 9, widthM: 45, maxCode: 5 },
    },
  ],
  holds: [{ idx: 0, id: 'hp:0', ref: 'A1', node: 0, runway: 0, toward: 0 }],
  stands: [
    {
      ...{ idx: 0, id: 'st:0', ref: '1', kind: 'contact', pos: at, heading: 1, leadIn: [0] },
      ...{ root: 0, stop: 1, maxCode: 2, roadBandsM: [[1, 2]], aheadM: 9 },
    },
  ],
  helipads: [{ id: 'hl:0', ref: 'H', pos: at }],
  hangars: [{ pos: at, node: 0 }],
  crossings: [{ idx: 0, edge: 0, pos: at, stationM: 1, stops: [{ lane: 0, positionM: 3 }] }],
};
const planted = {
  fences: [{ from: at, to: at, kind: 'picket' as const, heightM: 1 }],
  hedges: [{ from: at, to: at, heightM: 1, widthM: 1 }],
  ...{ shrubs: [at], trees: [at] },
};
const layout: InJson<AllotmentLayout> = {
  ...{ axis: 1, ...planted },
  plots: [
    {
      ...{ ring: line, raised: [line], bushes: [at], ...planted },
      props: [{ kind: 'bench', pos: at, angle: 1, widthM: 1, depthM: 1, colour: 7 }],
      sheds: [
        {
          ...{ kind: 'den', pos: at, angle: 1, widthM: 3, depthM: 3, wallM: 2, roofKind: 'gable' },
          ...{ roofM: 1, pitch: 1, walls: 7, roof: 7, trim: 7, door: 7, porchM: 1, facing: at },
          openings: [{ kind: 'door', side: 'front', alongM: 0, widthM: 1, heightM: 2, sillM: 0 }],
        },
      ],
    },
  ],
};
const about = {
  ...{ kind: 'line', class: 'power_line', sub: 'line', name: 'North', cemt: 'IV' },
  ...{ structure: 'lattice', heightM: 30, widthM: 2, crownM: 5, diameterM: 3, eleM: 400 },
  ...{ maxheightM: 5, spacingM: 8, layer: 1, voltageKv: 110, cables: 6, circuits: 2, bundle: 2 },
  ...{ boat: false, walkway: true, bridge: true },
};

type Holder = Record<string, unknown>;
/** Every place where a value stands, by the names on the way to it. */
function placesIn(value: unknown, way: readonly string[] = []): (readonly string[])[] {
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([name, item]) => {
    const here = [...way, name];
    return [here, ...placesIn(item, here)];
  });
}
/** A copy of the value in which another stands at a place. */
function put(value: object, way: readonly string[], change: (of: unknown) => unknown): object {
  // Each value once: some stand at several places above.
  const copy = JSON.parse(JSON.stringify(value)) as object;
  let holder = copy as Holder;
  for (const name of way.slice(0, -1)) holder = holder[name] as Holder;
  const last = way.at(-1)!;
  holder[last] = change(holder[last]);
  return copy;
}
/** What else may stand where a value is expected: all that JSON has. */
const others: [string, (value: unknown) => unknown][] = [
  ['a list of it', (value) => [value]],
  ['a list in a list', (value) => [[value]]],
  ['an object', () => ({})],
  ['an object that says how long it is', () => ({ length: 1e9 })],
  ['an object with a number for a name', (value) => ({ 0: value, length: 1 })],
  ['a number', () => 3e8],
  ['a text', (value) => (typeof value === 'string' ? 7 : String(value))],
  ['a flag', () => true],
  ['a flag that is not set', () => false],
  ['nothing', () => null],
];
const typeOf = (value: unknown) =>
  value === null ? 'null' : Array.isArray(value) ? 'list' : typeof value;
/** Places where there may be nothing: src/schema/airport.ts says so. */
const nullable =
  /^(name|(concepts\.0\.)?configurationId|maxCode|runway|side|toward|gate|terminal|stand)$/;

const values: [string, object, (value: unknown) => string | undefined][] = [
  ['an airport', airport, isAirport],
  ["an airport's network", airside, isAirside],
  ['the plots of a site', layout, isLayout],
  ['a feature of the land', about, isAbout],
];

describe.each(values)('%s', (_, whole, wrongIn) => {
  const places = placesIn(whole);

  it('is what it is', () => {
    expect(places.length).toBeGreaterThan(20);
    expect(wrongIn(whole)).toBeUndefined();
    for (const [, change] of others) expect(wrongIn(change(whole))).toBeDefined();
  });

  it.each(others)('is none where %s stands in place of another value', (_, change) => {
    const passed: string[] = [];
    for (const way of places) {
      let before = '',
        now = '';
      const changed = put(whole, way, (value) => {
        const other = change(value);
        [before, now] = [typeOf(value), typeOf(other)];
        return other;
      });
      const wrong = wrongIn(changed);
      // It says where.
      if (wrong) expect(wrong).toContain(`.${way.findLast((name) => !/^\d+$|:/.test(name))}`);
      if (!wrong && before !== now) passed.push(`${now} for ${way.join('.')}`);
    }
    const isLetPass = (what: string) => {
      const [now, name] = what.split(' for ') as [string, string];
      return now === 'null' && nullable.test(name.split('.').at(-1)!);
    };
    expect(passed.filter((what) => !isLetPass(what))).toEqual([]);
  });

  it('is one with more names, which no maker knows', () => {
    expect(wrongIn({ ...whole, more: [[{ length: 1e9 }]] })).toBeUndefined();
    const inherited = Object.create(whole) as object;
    if (wrongIn !== isAbout) expect(wrongIn(inherited)).toBeDefined();
  });
});

describe('the land', () => {
  it.each([
    ['a building', { kind: 'area', class: 'building' }, '.class'],
    ['an area of a class that lines have', { kind: 'area', class: 'waterway' }, '.class'],
    ['a line of a class that is none', { kind: 'line', class: 'wall' }, '.class'],
    ['a point that every object has', { kind: 'point', class: 'constructor' }, '.class'],
    ['nothing of a class', { kind: 'point' }, '.class'],
    ['a kind that every object has', { kind: 'toString', class: 'tree' }, '.kind'],
    ['classes in a list', { kind: 'line', class: ['weir'] }, '.class'],
    ['a kind in a list', { kind: ['line'], class: 'weir' }, '.kind'],
    ['a place among what is said', { kind: 'point', class: 'tree', pos: at }, '.pos'],
    ['corners among it', { kind: 'area', class: 'green', rings: [] }, '.rings'],
    ['a line among it', { kind: 'line', class: 'weir', line: [] }, '.line'],
    ['a name among it', { kind: 'line', class: 'weir', ref: {} }, '.ref'],
    ['parts, which a building has', { kind: 'area', class: 'green', parts: [] }, '.parts'],
  ])('has no %s', (_, about, where) => {
    expect(isAbout(about)).toBe(where);
  });
});

const { summary } = full(west);
function bytesWith(change: (told: Summary) => void) {
  const { terrain, ...told } = summary;
  const own = { ...structuredClone(told), terrain };
  change(own);
  return summaryBytes(own);
}
const readers = [
  ['a page', readSummary],
  ['its own job', (bytes: Uint8Array) => readOwnSummary(bytes).summary],
] as const;

describe.each(readers)('for %s', (_, read) => {
  const square = (m: number): Vec2[] => [at, { x: m, y: 0 }, { x: m, y: m }, { x: 0, y: m }, at];
  const land = (told: Summary, feature: object) =>
    told.land.push(feature as Summary['land'][number]);
  const refused = (change: (told: Summary) => void) => {
    const bytes = bytesWith(change);
    return expect(() => read(bytes));
  };

  it.each<[string, unknown]>([
    ['a list of one', [60]],
    ['a list of one that is large', [3e8]],
    ['a list in a list', [[60]]],
    ['an object', { length: 60 }],
    ['a text', '60'],
    ['a flag', true],
    ['nothing', null],
  ])('there is no summary with a width that is %s', (_, widthM) => {
    const own = 'not a summary of a near detail: its ';
    refused(({ airside }) => void Object.assign(airside!.runways[0]!, { widthM })).toThrow(
      `${own}airside.runways[].widthM`,
    );
    refused(
      ({ airport }) => void Object.assign(Object.values(airport!.runways)[0]!, { widthM }),
    ).toThrow(`${own}airport.runways{}.widthM`);
    refused(({ plots }) => void Object.assign(plots[0]!.layout.hedges[0]!, { widthM })).toThrow(
      `${own}plots[].layout.hedges[].widthM`,
    );
    for (const name of ['heightM', 'widthM', 'crownM', 'spacingM', 'layer'])
      refused((told) =>
        land(told, { kind: 'line', class: 'city_wall', line: [at, at], [name]: widthM }),
      ).toThrow(`${own}land[].${name}`);
  });

  it('but a list of numbers is one where a list belongs', () => {
    const [runway] = read(bytesWith(() => undefined)).airside!.runways;
    expect(runway!.stationsM.length).toBeGreaterThan(1);
  });

  it('nor one with a building, high or not, on the land or by the water', () => {
    for (const heightM of [5000, 5, undefined])
      for (const where of ['land', 'waters'] as const)
        refused((told) =>
          told[where].push({
            ...{ kind: 'area', class: 'building', sub: 'terminal', rings: [square(80)] },
            ...(heightM && { heightM }),
          }),
        ).toThrow(`not a summary of a near detail: its ${where}[].class`);
  });

  it.each<[string, object]>([
    ['cells that are a text', { cellM: '10' }],
    ['cells that are a list', { cellM: [10] }],
    ['a base that is a text', { baseM: '0' }],
    ['a base that is nothing', { baseM: null }],
  ])('nor one with %s', (_, grid) => {
    refused(({ ground }) => void Object.assign(ground, grid)).toThrow(': its grid');
  });

  it('nor one of a country that is no text', () => {
    refused((told) => void Object.assign(told, { country: ['de'] })).toThrow(': its country');
  });
});
