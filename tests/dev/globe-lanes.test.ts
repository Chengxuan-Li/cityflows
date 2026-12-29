// Prototype (not for main): the globe's lane counts (dev/globe/lanes.ts): the table's rows, what a sheet overrides,
// and that the importer reads the tags as the table means them.
import { describe, expect, it } from 'vitest';
import { laneRows, lanesOf, singapore, type LaneRule } from '../../dev/globe/lanes';
import type { Props } from '../../dev/globe/overture';
import { scopeAt, worldSheet, type Region } from '../../dev/globe/sheets';
import { drivableClass } from '../../src/importers/osm/filter';
import { roadSpecs } from '../../src/importers/osm/roads';

const world = scopeAt({ world: worldSheet }, 7.85, 48);
const inRegion = (sheet: Partial<Record<LaneRule, number | 'shared'>>) => {
  const polygon: [number, number][] = [
    [7, 47],
    [9, 47],
    [9, 49],
    [7, 49],
  ];
  const region = { name: 'here', polygon, sheet } as Region;
  return scopeAt({ world: worldSheet, region }, 7.85, 48);
};

const oneWay = { access_restrictions: '[{"access_type":"denied","when":{"heading":"backward"}}]' };
const against = { access_restrictions: '[{"access_type":"denied","when":{"heading":"forward"}}]' };
const width = (value: number) => ({ width_rules: JSON.stringify([{ value }]) });
const road = (kind: string, ...more: Props[]): Props =>
  Object.assign({ subtype: 'road', class: kind }, ...more) as Props;

describe('the lane table', () => {
  const cases: [string, Props, LaneRule, Record<string, string>][] = [
    ['a primary one-way street', road('primary', oneWay), 'lanes.primary.one-way', { lanes: '2' }],
    ['one against its line', road('primary', against), 'lanes.primary.one-way', { lanes: '2' }],
    ['a primary road', road('primary'), 'lanes.primary.two-way', {}],
    ['a secondary one', road('secondary', oneWay), 'lanes.secondary.one-way', { lanes: '2' }],
    ['a tertiary one', road('tertiary', oneWay), 'lanes.tertiary.one-way', { lanes: '2' }],
    ['a tertiary road', road('tertiary'), 'lanes.tertiary.two-way', {}],
    ['half a motorway', road('motorway', oneWay), 'lanes.motorway', {}],
    ['half a trunk road', road('trunk', oneWay), 'lanes.trunk.one-way', {}],
    ['a trunk road in one piece', road('trunk'), 'lanes.trunk.two-way', {}],
    ['a residential street', road('residential'), 'lanes.minor.two-way', {}],
    ['a residential one-way street', road('residential', oneWay), 'lanes.residential.one-way', {}],
    ['a narrow one', road('residential', width(5.5)), 'lanes.minor.narrow', { lanes: '1' }],
    ['a wide one', road('residential', width(7)), 'lanes.minor.two-way', {}],
    // Too few mapped ones to say that these are shared (task 3D, fix 1).
    ['a living street', road('living_street'), 'lanes.minor.two-way', {}],
    ['an alley', road('service', { subclass: 'alley' }), 'lanes.minor.two-way', {}],
    [
      'a primary street too narrow for two lanes',
      road('primary', oneWay, width(4.5)),
      'lanes.one-way.narrow',
      {},
    ],
    // No narrow motorway or trunk road has a mapped count: the importer's own stands.
    ['half a trunk road as narrow', road('trunk', oneWay, width(4.5)), 'lanes.trunk.one-way', {}],
  ];
  it.each(cases)('%s', (_, props, rule, tags) => {
    const found = lanesOf(props, world)!;
    expect(found.why).toMatchObject({ source: 'rule', rule, scope: 'world' });
    expect(found.tags).toEqual(tags);
    expect(found.why.reason).not.toBe('');
  });

  it('gives a one-way motorway link one lane, by its subclass or by its flag', () => {
    const flag = { road_flags: '[{"values":["is_link"]}]' };
    for (const link of [{ subclass: 'link' }, flag]) {
      const found = lanesOf(road('motorway', oneWay, link), world)!;
      expect(found.why).toMatchObject({ rule: 'lanes.link', value: '1' });
      // It is what the importer takes for a ramp, so nothing is written.
      expect(found.tags).toEqual({});
    }
  });

  it('reads what holds at the place along the segment', () => {
    const props = road('primary', {
      access_restrictions:
        '[{"access_type":"denied","when":{"heading":"backward"},"between":[0,0.3]}]',
    });
    expect(lanesOf(props, world, 0.1)!.why.rule).toBe('lanes.primary.one-way');
    expect(lanesOf(props, world, 0.9)!.why.rule).toBe('lanes.primary.two-way');
    expect(lanesOf(props, world)!.why.rule).toBe('lanes.primary.two-way');
  });

  it('is not one-way where only some vehicles or hours are', () => {
    const props = road('primary', {
      access_restrictions:
        '[{"access_type":"denied","when":{"heading":"backward","mode":["hgv"]}}]',
    });
    expect(lanesOf(props, world)!.why.rule).toBe('lanes.primary.two-way');
  });

  it('says nothing of what has no lanes', () => {
    for (const kind of ['footway', 'track', 'unknown'])
      expect(lanesOf(road(kind), world)).toBeUndefined();
    expect(lanesOf(road('service', { subclass: 'driveway' }), world)).toBeUndefined();
    expect(lanesOf({ subtype: 'rail', class: 'tram' }, world)).toBeUndefined();
  });

  it('says for each row how many mapped streets have its count', () => {
    for (const { reason } of laneRows) expect(reason).toMatch(/\(\d+ of \d+\)$/);
  });

  it('names each row once', () => {
    expect(new Set(laneRows.map(({ rule }) => rule)).size).toBe(laneRows.length);
  });
});

describe('a mapped lane count', () => {
  it('wins over the table and over a sheet', () => {
    const found = lanesOf(
      road('primary', oneWay, { lanes: 4 }),
      inRegion({ 'lanes.primary.one-way': 3 }),
    )!;
    expect(found.tags).toEqual({ lanes: '4' });
    expect(found.why).toMatchObject({ source: 'mapped', value: '4' });
    expect(found.why.rule).toBeUndefined();
  });

  it('is written for each direction where the tile has it so', () => {
    const lanes = { lanes: '3', 'lanes:forward': '2', 'lanes:backward': '1' };
    expect(lanesOf(road('secondary', lanes), world)!.tags).toEqual(lanes);
  });

  it('is passed over where it is no count', () => {
    expect(lanesOf(road('primary', oneWay, { lanes: 'many' }), world)!.tags).toEqual({
      lanes: '2',
    });
  });
});

describe('a sheet', () => {
  it('overrides a row where its region holds, and is named', () => {
    const scope = inRegion({ 'lanes.primary.one-way': 3 });
    const found = lanesOf(road('primary', oneWay), scope)!;
    expect(found.tags).toEqual({ lanes: '3' });
    expect(found.why).toMatchObject({ rule: 'lanes.primary.one-way', scope: 'here', value: '3' });
    expect(found.why.reason).toMatch(/^a sheet sets it/);
    // The other rows stay the world's.
    expect(lanesOf(road('secondary', oneWay), scope)!.why.scope).toBe('world');
  });

  it('can set lanes a direction, or one lane for both', () => {
    const wide = lanesOf(road('primary'), inRegion({ 'lanes.primary.two-way': 2 }))!;
    expect(wide.tags).toEqual({ lanes: '4' });
    const shared = lanesOf(road('residential'), inRegion({ 'lanes.minor.two-way': 'shared' }))!;
    expect(shared.tags).toEqual({ lanes: '1' });
  });

  it('is passed over where its count is none the importer reads', () => {
    for (const count of [0, -1, 1.5, 33, NaN]) {
      const found = lanesOf(road('primary', oneWay), inRegion({ 'lanes.primary.one-way': count }))!;
      expect(found.tags).toEqual({ lanes: '2' });
      expect(found.why).toMatchObject({ value: '2', scope: 'world' });
    }
    // 17 each way are 34 together, more than the importer takes.
    const both = lanesOf(road('primary'), inRegion({ 'lanes.primary.two-way': 17 }))!;
    expect(both).toMatchObject({ tags: {}, why: { value: '1', scope: 'world' } });
    const most = lanesOf(road('primary'), inRegion({ 'lanes.primary.two-way': 16 }))!;
    expect(most.tags).toEqual({ lanes: '32' });
  });

  it('gives Singapore a second lane on one-way residential streets', () => {
    const scope = scopeAt({ world: worldSheet, region: singapore as Region }, 103.905, 1.405);
    const found = lanesOf(road('residential', oneWay), scope)!;
    expect(found.tags).toEqual({ lanes: '2' });
    expect(found.why).toMatchObject({ rule: 'lanes.residential.one-way', scope: singapore.name });
    // Its tertiary streets, and two-way residential ones, are the world's.
    expect(lanesOf(road('tertiary', oneWay), scope)!.why).toMatchObject({
      value: '2',
      scope: 'world',
    });
    expect(lanesOf(road('residential'), scope)!.tags).toEqual({});
  });

  it('gives Singapore a third lane on one-way secondary streets, and not Johor Bahru', () => {
    const sheets = { world: worldSheet, region: singapore as Region };
    const at = (lon: number, lat: number) =>
      lanesOf(road('secondary', oneWay), scopeAt(sheets, lon, lat))!;
    expect(at(103.905, 1.405)).toMatchObject({
      tags: { lanes: '3' },
      why: { scope: singapore.name },
    });
    expect(at(103.76, 1.49)).toMatchObject({ tags: { lanes: '2' }, why: { scope: 'world' } });
  });
});

describe('the importer', () => {
  const link = { subclass: 'link' };
  const segments: [string, Props][] = [
    ...['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].flatMap(
      (kind): [string, Props][] => [
        [kind, road(kind, oneWay)],
        [kind, road(kind)],
        [`${kind}_link`, road(kind, oneWay, link)],
        [`${kind}_link`, road(kind, link)],
      ],
    ),
    ...['residential', 'unclassified', 'living_street', 'service'].flatMap(
      (kind): [string, Props][] => [
        [kind, road(kind, oneWay)],
        [kind, road(kind)],
        [kind, road(kind, width(5))],
      ],
    ),
    ['service', road('service', { subclass: 'alley' })],
  ];
  it.each(segments)('draws %s with the lanes the table names', (highway, props) => {
    const { tags, why } = lanesOf(props, world)!;
    const isOneWay = 'access_restrictions' in props;
    const way = {
      id: 1,
      nd: [1, 2],
      tag: { highway, ...(isOneWay && { oneway: 'yes' }), ...tags },
    };
    const specs = roadSpecs(way, drivableClass(way)!, []);
    expect(specs).toHaveLength(isOneWay || highway === 'motorway' ? 1 : 2);
    const shared = why.value === 'shared';
    for (const spec of specs) {
      expect(spec.lanes).toHaveLength(shared ? 1 : Number(why.value));
      expect(spec.provenance.inferred.includes('sharedLane')).toBe(shared);
    }
  });
});
