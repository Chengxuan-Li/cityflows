// Prototype (not for main): the lanes of a tile's streets from the table and the sheets (dev/globe/lanes.ts)
// as they reach the importer (osm.ts) and the near detail (detail.ts), and what the near detail does with
// a tile the importer stops on.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { town } from './globe-town';
import { buildDetail, type DetailOptions } from '../../dev/globe/detail';
import type { LaneCount } from '../../dev/globe/lanes';
import { eachOnce, tileOsm } from '../../dev/globe/osm';
import {
  EXTENT,
  tileFrame,
  unitToLonLat,
  type Props,
  type RawFeature,
  type Unit,
} from '../../dev/globe/overture';
import { factsOfUnit } from '../../dev/globe/seams';
import { lanesAt, worldSheet, type Region, type Sheet, type Sheets } from '../../dev/globe/sheets';

/** What the importer was given, and whether it stops on whatever that is. */
const importer = vi.hoisted(() => ({
  /** What it stops with each time, or the next time and then the last one of a list for good. */
  stops: undefined as Error | Error[] | undefined,
  given: [] as { way: object[] }[],
}));
vi.mock('../../src/importers/osm/index', async (original) => {
  const real = await original<typeof import('../../src/importers/osm/index')>();
  return {
    ...real,
    importOsmData: (...args: Parameters<typeof real.importOsmData>) => {
      importer.given.push(args[0]);
      const { stops } = importer;
      if (stops) throw Array.isArray(stops) ? (stops.length > 1 ? stops.shift() : stops[0]) : stops;
      return real.importOsmData(...args);
    },
  };
});
/** On which side each city is driven that is compiled. */
const compiled = vi.hoisted(() => ({ sides: [] as string[] }));
vi.mock('../../src/network/compile', async (original) => {
  const real = await original<typeof import('../../src/network/compile')>();
  return {
    ...real,
    compile: (...args: Parameters<typeof real.compile>) => {
      compiled.sides.push(args[0].drivingSide);
      return real.compile(...args);
    },
  };
});
beforeEach(() => {
  Object.assign(importer, { stops: undefined, given: [] });
  compiled.sides = [];
});

const here = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(here);
const at = (x: number, y: number): Unit => [here.x * EXTENT + x, here.y * EXTENT + y];
const none = { land: [], landUse: [], water: [], infrastructure: [], landCover: [] };
const oneWay = '[{"access_type":"denied","when":{"heading":"backward"}}]';

/** A street from west to east at a height of the tile. */
const street = (id: string, y: number, props: Props, from = 200, to = 3900): RawFeature => ({
  ...{ id, type: 2, crosses: false, geometry: [[at(from, y), at((from + to) / 2, y), at(to, y)]] },
  props: { subtype: 'road', ...props },
});
/** Of a tile with these streets, the lanes tag of each. */
function tagsOf(segments: RawFeature[], sheets?: Sheets) {
  const { data, streets } = tileOsm(frame, { ...none, segments, connectors: [] }, { sheets });
  const byName = new Map(data.way.map(({ tag }) => [tag.name, tag.lanes]));
  return { streets, tags: segments.map(({ props }) => byName.get(String(props['@name']))) };
}
/** A region over the west half of the tile. */
const west = (sheet: Partial<Sheet>): Region => {
  const [a, b] = [unitToLonLat(...at(-200, -200)), unitToLonLat(...at(2048, 4300))];
  const polygon: Region['polygon'] = [
    [a.lon, a.lat],
    [b.lon, a.lat],
    [b.lon, b.lat],
    [a.lon, b.lat],
  ];
  return { name: 'west', polygon, sheet };
};

describe('a tile’s streets as OSM data', () => {
  const primary = { class: 'primary', access_restrictions: oneWay };
  const segments = [
    street('a', 500, { ...primary, '@name': 'half of a divided street' }),
    street('b', 900, {
      ...{ class: 'residential', '@name': 'narrow' },
      width_rules: '[{"value":5}]',
    }),
    street('c', 1300, { class: 'residential', '@name': 'plain' }),
    street('d', 1700, { class: 'footway', '@name': 'path' }),
  ];

  it('have the lanes the table names, and none where the importer comes to them itself', () => {
    const { tags, streets } = tagsOf(segments);
    expect(tags).toEqual(['2', '1', undefined, undefined]);
    expect(streets).toMatchObject([
      { rule: 'lanes.primary.one-way', class: 'primary', oneWay: true, lanes: 2 },
      { rule: 'lanes.minor.narrow', class: 'residential', oneWay: false, lanes: 1 },
      // It is told with the importer's own count: another sheet may say another.
      { rule: 'lanes.minor.two-way', class: 'residential', oneWay: false, lanes: 2 },
    ]);
    const { lon, lat } = unitToLonLat(...at(2050, 500));
    expect(streets[0]!.ref).toBe('overture:segment/a');
    expect(streets[0]!.at[0]).toBeCloseTo(lon, 6);
    expect(streets[0]!.at[1]).toBeCloseTo(lat, 6);
  });

  it('have those of the sheet that holds where they are', () => {
    const inEast = street('e', 2100, { ...primary, '@name': 'east' }, 2500, 3900);
    const inWest = street('f', 2500, { ...primary, '@name': 'west' }, 200, 1800);
    const region = west({ 'lanes.primary.one-way': 4 });
    const { tags, streets } = tagsOf([inEast, inWest], { world: worldSheet, region });
    expect(tags).toEqual(['2', '4']);
    const sheets = { world: worldSheet, region };
    expect(streets.map((street) => lanesAt(sheets, street))).toEqual([
      { lanes: 2, count: 2, scope: 'world' },
      { lanes: 4, count: 4, scope: 'west' },
    ]);
    const world = { ...worldSheet, 'lanes.primary.one-way': 3 };
    expect(tagsOf([inEast, inWest], { world }).tags).toEqual(['3', '3']);
  });

  it('are read at each piece where a segment is cut', () => {
    const bridged = street('g', 2900, {
      ...{ class: 'secondary', '@name': 'bridged' },
      connectors: '[{"connector_id":"c0","at":0},{"connector_id":"c1","at":1}]',
      road_flags: '[{"values":["is_bridge"],"between":[0.5,1]}]',
      access_restrictions: oneWay.replace('}}', '},"between":[0.5,1]}'),
    });
    const connectors = [at(200, 2900), at(3900, 2900)].map((p, i): RawFeature => ({
      ...{ id: `c${i}`, type: 1, crosses: false, geometry: [[p]], props: {} },
    }));
    const { data } = tileOsm(frame, { ...none, segments: [bridged], connectors });
    expect(data.way).toHaveLength(2);
    const byBridge = (yes: boolean) => data.way.find(({ tag }) => !!tag.bridge === yes)!.tag;
    expect(byBridge(true)).toMatchObject({ oneway: 'yes', lanes: '2' });
    expect(byBridge(false).oneway ?? byBridge(false).lanes).toBeUndefined();
  });
});

describe('a rule of access for some vehicles or some hours', () => {
  const height = { vehicle: [{ dimension: 'height', comparison: 'greater_than', value: 3.7 }] };
  const hours = { during: 'Mo-Fr 07:00-09:00' };
  /** The tags of a street with one rule that denies, and its lanes. */
  const denied = (when?: object) => {
    const rules = JSON.stringify([{ access_type: 'denied', ...(when && { when }) }]);
    const facts = {
      ...none,
      segments: [street('a', 500, { class: 'primary', access_restrictions: rules })],
      connectors: [],
    };
    const { data, streets } = tileOsm(frame, facts);
    const { access, oneway, motor_vehicle: motor, lanes } = data.way[0]!.tag;
    return { tags: { access, oneway, motor, lanes }, oneWay: streets[0]!.oneWay };
  };
  const open = { tags: {}, oneWay: false };

  it.each([
    ['a height', height],
    ['hours', hours],
  ])('with %s closes the street to nobody, nor one way of it', (_, when) => {
    expect(denied(when)).toEqual(open);
    expect(denied({ ...when, heading: 'backward' })).toEqual(open);
    expect(denied({ ...when, heading: 'forward' })).toEqual(open);
    expect(denied({ ...when, mode: ['motor_vehicle'] })).toEqual(open);
  });

  it('is told from one for all, which closes it', () => {
    expect(denied()).toEqual({ tags: { access: 'no' }, oneWay: false });
    expect(denied({ mode: ['motor_vehicle'] })).toEqual({ tags: { motor: 'no' }, oneWay: false });
    const lanes = '2';
    expect(denied({ heading: 'backward' })).toEqual({
      tags: { oneway: 'yes', lanes },
      oneWay: true,
    });
    expect(denied({ heading: 'forward' })).toEqual({ tags: { oneway: '-1', lanes }, oneWay: true });
  });
});

describe('a property that is JSON, but not of its kind', () => {
  it.each(['null', '{}', '[null]', '"text"', '3'])('is taken for none: %s', (text) => {
    const names = ['road_flags', 'level_rules', 'access_restrictions', 'speed_limits', 'routes'];
    const more = ['road_surface', 'width_rules', 'connectors', 'sources', 'rail_flags'];
    const props = Object.fromEntries([...names, ...more].map((name) => [name, text]));
    const segments = [street('a', 500, { class: 'primary', ...props })];
    const pond: RawFeature = {
      ...{ id: 'b', type: 1, crosses: false, geometry: [[at(9, 9)]] },
      props: { source_tags: text, sources: text },
    };
    const { data } = tileOsm(frame, { ...none, segments, connectors: [], water: [pond] });
    expect(data.way.map(({ tag }) => ({ ...tag }))).toEqual([{ highway: 'primary' }]);
    expect(data.node.filter(({ tag }) => Object.keys(tag).length)).toEqual([]);
  });
});

describe('a street that crosses a tile, and the edge of a region in it', () => {
  // Joints along it, where the pieces that a quarter reads may end.
  const xs = [100, 700, 1300, 1900, 2500, 3100, 3700];
  const long: RawFeature = {
    ...{ id: 'long', type: 2, crosses: false, geometry: [xs.map((x) => at(x, 1000))] },
    props: { subtype: 'road', class: 'primary', access_restrictions: oneWay },
  };
  const connectors = xs.map((x, i): RawFeature => ({
    ...{ id: `c${i}`, type: 1, crosses: false, geometry: [[at(x, 1000)]], props: {} },
  }));
  const sheets = { world: worldSheet, region: west({ 'lanes.primary.one-way': 4 }) };
  const of = (quarter?: number) => {
    const { facts, read } = factsOfUnit(frame, { ...none, segments: [long], connectors }, quarter);
    const { data, streets } = tileOsm(frame, facts, { sheets, box: read });
    return { streets, tags: data.way.map(({ tag }) => tag.lanes) };
  };

  it('has the same lanes in the quarters of the tile as in the whole of it, and is told once', () => {
    const whole = of();
    expect(whole.streets).toHaveLength(1);
    const quarters = [0, 1, 2, 3].map(of).filter(({ streets }) => streets.length);
    expect(quarters).toHaveLength(2);
    for (const { streets, tags } of quarters) {
      expect(streets).toEqual(whole.streets);
      expect(new Set(tags)).toEqual(new Set(whole.tags));
    }
    expect(eachOnce(quarters.flatMap(({ streets }) => streets))).toEqual(whole.streets);
  });
});

describe('whether an edit gives a street other lanes', () => {
  const primary = { class: 'primary', access_restrictions: oneWay };
  const segments = [
    street('a', 500, { ...primary, '@name': 'west' }, 200, 1800),
    street('b', 900, { ...primary, '@name': 'east' }, 2500, 3900),
    street('c', 1300, { class: 'residential', '@name': 'side street' }, 200, 1800),
  ];
  /** As tiles.ts finds it, from the streets as they were given their lanes. */
  const edited = (from: Sheets, to: Sheets) =>
    tagsOf(segments, from).streets.some((street) => lanesAt(to, street).lanes !== street.lanes);
  const world: Sheets = { world: worldSheet };
  const set = (sheet: Partial<Sheet>): Sheets => ({ world: { ...worldSheet, ...sheet } });

  it('is told by its streets and the count that each comes to', () => {
    expect(edited(world, world)).toBe(false);
    expect(edited(world, set({ 'lanes.primary.one-way': 3 }))).toBe(true);
    // What the table says, what the importer would not read, and what no street here asks.
    expect(edited(world, set({ 'lanes.primary.one-way': 2 }))).toBe(false);
    expect(edited(world, set({ 'lanes.primary.one-way': 0 }))).toBe(false);
    // Of a one-way street that is one lane too.
    const one = set({ 'lanes.primary.one-way': 1 });
    expect(edited(one, set({ 'lanes.primary.one-way': 'shared' }))).toBe(false);
    expect(edited(world, set({ 'lanes.secondary.one-way': 3 }))).toBe(false);
    expect(edited(world, set({ 'height.default': 20 }))).toBe(false);
  });

  it('is told of a region by the streets in it', () => {
    const region = (sheet: Partial<Sheet>, sheets = world): Sheets => ({
      ...sheets,
      region: west(sheet),
    });
    // Its outline alone gives no street another count, nor does its name.
    expect(edited(world, region({}))).toBe(false);
    expect(edited(world, region({ 'lanes.primary.one-way': 3 }))).toBe(true);
    expect(edited(region({}), region({ 'lanes.minor.two-way': 'shared' }))).toBe(true);
    const own = region({ 'lanes.primary.one-way': 3 });
    expect(edited(own, { ...own, region: { ...own.region!, name: 'another' } })).toBe(false);
    expect(edited(own, region({}))).toBe(true);
    expect(edited(own, world)).toBe(true);
    // The world's rule for the side street, which stands in the region, where that has its own.
    const side = region({ 'lanes.minor.two-way': 2 });
    const all = region({ 'lanes.minor.two-way': 2 }, set({ 'lanes.minor.two-way': 'shared' }));
    expect(edited(side, all)).toBe(false);
  });

  it('is never missed, and never told for nothing', () => {
    let seed = 7;
    const pick = <T>(list: readonly T[]) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return list[(seed >>> 8) % list.length]!;
    };
    const rules = ['lanes.primary.one-way', 'lanes.minor.two-way', 'lanes.motorway'] as const;
    const counts: (LaneCount | undefined)[] = [undefined, 1, 2, 3, 0];
    const some = () =>
      Object.fromEntries(
        rules.flatMap((rule) => {
          const count = pick(counts);
          return count === undefined ? [] : [[rule, count]];
        }),
      ) as Partial<Sheet>;
    const narrow = (region: Region): Region => ({
      ...region,
      polygon: region.polygon.map(([lon, lat], i) => [i === 1 || i === 2 ? lon + 0.02 : lon, lat]),
    });
    const sheetsBy = (): Sheets => {
      const own = pick([undefined, west(some()), narrow(west(some()))]);
      return { ...set(some()), ...(own && { region: own }) };
    };
    let changes = 0;
    for (let n = 0; n < 600; n++) {
      const [from, to] = [sheetsBy(), sheetsBy()];
      const lanesOf = (sheets: Sheets) => tagsOf(segments, sheets).tags.map(String).join();
      const other = lanesOf(from) !== lanesOf(to);
      if (other) changes++;
      expect(edited(from, to), `edit ${n}`).toBe(other);
    }
    expect(changes).toBeGreaterThan(200);
  });
});

const options: DetailOptions = {
  layers: ['streets'],
  ...{ cells: 80, landCover: false, crowns: 'kit' },
};
const build = (facts: ReturnType<typeof town>['facts'], more: Partial<DetailOptions> = {}) =>
  buildDetail(frame, facts, [], town(here).heightAt, { ...options, ...more });
const triangles = ({ stats }: ReturnType<typeof build>) => stats.sizes.streets!.triangles;

describe('the near detail', () => {
  it('draws the lanes of the sheets, and says what gave them', () => {
    const world = { ...worldSheet, 'lanes.minor.two-way': 2 };
    const plain = build(town(here).facts),
      wide = build(town(here).facts, { sheets: { world } });
    expect(plain.stats.errors).toEqual([]);
    expect(wide.stats.errors).toEqual([]);
    const all = (lanes: number) =>
      new Array(plain.stats.lanes.length).fill(
        expect.objectContaining({ rule: 'lanes.minor.two-way', lanes }),
      ) as object[];
    expect(plain.stats.lanes.length).toBeGreaterThan(1);
    expect(plain.stats.lanes).toEqual(all(2));
    expect(wide.stats.lanes).toEqual(all(4));
    // Each street has a line more to either side of its middle.
    expect(triangles(wide)).toBeGreaterThan(triangles(plain));
  });

  it('tells each street once of a tile that is built in quarters', () => {
    const names = ({ stats }: ReturnType<typeof build>) =>
      stats.lanes.map(({ ref, at }) => `${ref} ${at.join()}`).sort();
    const whole = names(build(town(here).facts));
    expect(new Set(whole).size).toBe(whole.length);
    expect(names(build(town(here).facts, { quarters: [0, 1, 2, 3] }))).toEqual(whole);
  });
});

describe('a city where one drives on the left', () => {
  // The importer by itself takes Sydney for one on the right, and Calais for one on the left.
  it.each([
    ['Sydney', { z: 14, x: 15073, y: 9832 }, 'left'],
    ['Calais', { z: 14, x: 8276, y: 5488 }, 'right'],
  ])('is built so, and one on the right is not: %s', (_, tile, side) => {
    const { facts, heightAt } = town(tile);
    const made = (more: Partial<typeof facts>, detail: Partial<DetailOptions> = {}) =>
      buildDetail(tileFrame(tile), { ...facts, ...more }, [], heightAt, { ...options, ...detail });
    expect(made({}).stats.counts.roads).toBeGreaterThan(0);
    expect(new Set(compiled.sides)).toEqual(new Set([side]));
    // Without a street, and in quarters.
    for (const more of [{}, { quarters: [0, 3] }]) {
      compiled.sides = [];
      expect(made({ segments: [], connectors: [] }, more).stats.counts.roadless).toBeGreaterThan(0);
      expect(new Set(compiled.sides)).toEqual(new Set([side]));
    }
  });
});

describe('a tile that the importer stops on', () => {
  /** A car park that no street reaches, and beside it a closed street that the edge cuts: the importer
   * looks for a way out of it and reads lanes that are not there (Zurich airport). */
  const lot = () => {
    const { facts } = town(here);
    const closed = street(
      'gers-w950',
      3400,
      { class: 'service', access_restrictions: '[{"access_type":"denied"}]' },
      3700,
      5200,
    );
    const ring = [at(3750, 3520), at(3900, 3520), at(3900, 3620), at(3750, 3620)];
    const parking: RawFeature = {
      ...{ id: 'gers-w951', type: 3, crosses: false, geometry: [ring] },
      props: { source_tags: '{"amenity":"parking"}' },
    };
    return {
      ...facts,
      segments: [closed],
      connectors: [],
      landUse: [...facts.landUse, parking],
    };
  };
  const isParking = ({ tag }: { tag?: Record<string, string> }) => tag?.amenity === 'parking';

  it('for a car park is built without its car parks', () => {
    const { parts, stats } = build(lot());
    expect(stats.ok).toBe(true);
    expect(stats.counts).toMatchObject({ withoutParking: 1 });
    expect(stats.counts).not.toHaveProperty('streetless');
    expect(stats.errors).toHaveLength(1);
    expect(stats.errors[0]).toMatch(/^import: car parks left out after .*reading 'lane'/s);
    expect(importer.given.map(({ way }) => way.filter(isParking).length)).toEqual([1, 0]);
    expect(parts.map(({ name }) => name)).toContain('streets');
    expect(triangles({ parts, stats })).toBeGreaterThan(0);
  });

  const outgoing = () => new TypeError("Cannot read properties of undefined (reading 'outgoing')");

  it('whatever is left out is built without its streets', () => {
    importer.stops = outgoing();
    const { facts, heightAt } = town(here);
    const { parts, stats } = buildDetail(frame, facts, [], heightAt, {
      ...options,
      layers: ['streets', 'ground', 'trees'],
    });
    expect(importer.given).toHaveLength(2);
    expect(stats.ok).toBe(true);
    expect(stats.counts).toMatchObject({ streetless: 1, roadless: 1 });
    expect(stats.errors[0]).toMatch(/^import: streets and rails left out after .*'outgoing'/s);
    expect(parts.map(({ name }) => name)).toEqual(expect.arrayContaining(['ground', 'trees']));
    expect(stats.sizes.ground!.triangles).toBeGreaterThan(0);
    // The streets are told all the same: the importer may not stop on another count.
    expect(stats.lanes.length).toBeGreaterThan(0);
  });

  it('is told from one that may come out whole the next time', () => {
    // The same facts stop it again.
    const lots = build(lot()).stats;
    expect(lots.lasting).toBe(1);
    importer.stops = outgoing();
    const streets = build(town(here).facts).stats;
    expect(streets.errors).toHaveLength(1);
    expect(streets.lasting).toBe(1);
    // A worker that has no room now may have it then.
    importer.stops = new RangeError('Array buffer allocation failed');
    const full = build(town(here).facts).stats;
    expect(full.errors).toHaveLength(1);
    expect(full.lasting).toBeUndefined();
    // Not every browser begins the stack with the name of the error.
    importer.stops.stack = 'grow@pack.js:1:2';
    expect(build(town(here).facts).stats.lasting).toBeUndefined();
  });
});
