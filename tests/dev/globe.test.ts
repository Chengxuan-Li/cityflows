// Prototype (not for main): the pure parts of the globe prototype under dev/globe.
import { describe, expect, it } from 'vitest';
import { assembleBuildings, neighboursNeeded } from '../../dev/globe/assemble';
import { GENERATOR, cacheKey } from '../../dev/globe/cache';
import {
  EXTENT,
  factsOf,
  joinPieces,
  lonLatToUnit,
  ownerOf,
  refOf,
  tileFrame,
  unitToLonLat,
  type RawFeature,
  type Unit,
} from '../../dev/globe/overture';
import {
  draw,
  drawnAs,
  resolve,
  scopeAt,
  sheetKey,
  worldSheet,
  type Region,
  type Sheets,
} from '../../dev/globe/sheets';

const sources = (entry: Record<string, unknown>) => ({
  sources: JSON.stringify([{ property: '', ...entry }]),
});

describe('refOf', () => {
  it('reads an OSM way, relation and node from record_id', () => {
    const osm = { provider: 'osm', dataset: 'OpenStreetMap' };
    expect(refOf(sources({ ...osm, record_id: 'w291779618@5' }), 'a').ref).toBe(
      'osm:way/291779618',
    );
    expect(refOf(sources({ ...osm, record_id: 'r386590@12' }), 'a').ref).toBe(
      'osm:relation/386590',
    );
    expect(refOf(sources({ ...osm, record_id: 'n42' }), 'a').ref).toBe('osm:node/42');
  });

  it('falls back to the Overture id for other datasets', () => {
    const google = { provider: 'google', dataset: 'Google Open Buildings' };
    const found = refOf(sources({ ...google, record_id: '6G5XR5RR+7M75' }), 'abc');
    expect(found).toMatchObject({ ref: 'overture:building/abc', osm: false });
    expect(found.dataset).toBe('Google Open Buildings');
    const microsoft = { provider: 'microsoft', dataset: 'Microsoft ML Buildings' };
    expect(refOf(sources(microsoft), 'abc').ref).toBe('overture:building/abc');
    // An id shaped like OSM's from another provider is not an OSM id.
    expect(refOf(sources({ ...google, record_id: 'w12' }), 'abc').osm).toBe(false);
  });

  it('reads the entry for the whole feature, not one for a property', () => {
    const props = {
      sources: JSON.stringify([
        {
          property: '/properties/height',
          provider: 'microsoft',
          dataset: 'Microsoft ML Buildings',
        },
        { property: '', provider: 'osm', dataset: 'OpenStreetMap', record_id: 'w7@1' },
      ]),
    };
    expect(refOf(props, 'x').ref).toBe('osm:way/7');
  });

  it('survives a missing or broken attribute', () => {
    expect(refOf({}, 'x').ref).toBe('overture:building/x');
    expect(refOf({ sources: '{not json' }, 'x', 'segment').ref).toBe('overture:segment/x');
  });
});

describe('units', () => {
  it('round-trips longitude and latitude', () => {
    const [ux, uy] = lonLatToUnit(7.8522, 47.9959);
    const back = unitToLonLat(ux, uy);
    expect(back.lon).toBeCloseTo(7.8522, 9);
    expect(back.lat).toBeCloseTo(47.9959, 9);
  });

  it('gives a tile frame whose side is the tile at its own latitude', () => {
    const frame = tileFrame({ z: 14, x: 8549, y: 5695 });
    expect(frame.sideM).toBeGreaterThan(1630);
    expect(frame.sideM).toBeLessThan(1650);
    expect(frame.mPerUnit * EXTENT).toBeCloseTo(frame.sideM, 9);
  });
});

const square = (x: number, y: number, w: number, h: number): Unit[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

describe('buildings a tile edge cut', () => {
  // A building 200 units wide across the edge between tiles 10 and 11.
  const edge = 11 * EXTENT;
  const left = [square(edge - 150, 100, 150, 80)];
  const right = [square(edge, 100, 50, 80)];

  it('are joined into one outline', () => {
    const joined = joinPieces([left, right]);
    expect(joined).toHaveLength(1);
    const xs = joined[0]![0]!.map((p) => p[0]);
    expect(Math.min(...xs)).toBe(edge - 150);
    expect(Math.max(...xs)).toBe(edge + 50);
  });

  it('have one owner, whichever tile asks', () => {
    expect(ownerOf([left, right])).toEqual({ z: 14, x: 10, y: 0 });
    expect(ownerOf([right, left])).toEqual({ z: 14, x: 10, y: 0 });
  });

  const feature = (id: string, rings: Unit[][], crosses: boolean): RawFeature => ({
    id,
    type: 3,
    props: { id, ...sources({ provider: 'osm', dataset: 'OpenStreetMap', record_id: 'w5@1' }) },
    geometry: rings,
    crosses,
  });
  const sheets: Sheets = { world: worldSheet };

  it('are drawn by the owner and by no other tile', () => {
    const a = { z: 14, x: 10, y: 0 },
      b = { z: 14, x: 11, y: 0 };
    const inA = { buildings: [feature('g', left, true)], parts: [] },
      inB = { buildings: [feature('g', right, true)], parts: [] };
    expect(neighboursNeeded(a, inA)).toContainEqual([1, 0]);
    const fromA = assembleBuildings(tileFrame(a), inA, [inB], sheets);
    const fromB = assembleBuildings(tileFrame(b), inB, [inA], sheets);
    expect(fromA.features).toHaveLength(1);
    expect(fromA.counts.joined).toBe(1);
    expect(fromA.picks[0]!.ref).toBe('osm:way/5');
    expect(fromB.features).toHaveLength(0);
    expect(fromB.counts.elsewhere).toBe(1);
  });
});

describe('factsOf', () => {
  it('maps the attributes the generator reads', () => {
    const facts = factsOf({
      height: 12.5,
      num_floors: 4,
      roof_shape: 'half_hipped',
      roof_height: 3,
      subtype: 'residential',
      class: 'apartments',
    });
    expect(facts).toMatchObject({ heightM: 12.5, levels: 4, roofShape: 'half-hipped' });
    expect(Object.values(factsOf({}))).not.toContain(undefined);
  });
});

describe('sheets', () => {
  const region: Region = {
    name: 'test region',
    polygon: [
      [7, 48],
      [8, 48],
      [8, 49],
      [7, 49],
    ],
    sheet: { 'height.default': 7, 'roof.shape': { hipped: 1 } },
  };
  const sheets: Sheets = { world: worldSheet, region };

  it('a region overrides only what it sets, inside its polygon', () => {
    const inside = scopeAt(sheets, 7.5, 48.5);
    expect(inside.sheet['height.default']).toBe(7);
    expect(inside.from['height.default']).toBe('test region');
    expect(inside.sheet['storey.height']).toBe(worldSheet['storey.height']);
    expect(inside.from['storey.height']).toBe('world');
    const outside = scopeAt(sheets, 9, 48.5);
    expect(outside.sheet['height.default']).toBe(worldSheet['height.default']);
    expect(outside.region).toBeUndefined();
  });

  it('a mapped height or roof shape is never changed', () => {
    const scope = scopeAt(sheets, 7.5, 48.5);
    const r = resolve({ heightM: 21, roofShape: 'mansard' }, 'osm:way/1', 100, scope);
    expect(r.heightM).toBe(21);
    expect(r.roofShape).toBe('mansard');
    expect(r.why.height.source).toBe('mapped');
    expect(r.why.roof.source).toBe('mapped');
  });

  it('an open height and roof come from the scope, with the rule named', () => {
    const scope = scopeAt(sheets, 7.5, 48.5);
    const r = resolve({}, 'osm:way/1', 100, scope);
    expect(r.heightM).toBe(7);
    expect(r.roofShape).toBe('hipped');
    expect(r.why.height).toMatchObject({
      source: 'rule',
      rule: 'height.default',
      scope: 'test region',
    });
    expect(r.why.roof).toMatchObject({ source: 'rule', rule: 'roof.shape', scope: 'test region' });
  });

  it('floors alone take the storey height', () => {
    const world = scopeAt({ world: { ...worldSheet, 'storey.height': 3.6 } }, 0, 0);
    const r = resolve({ levels: 5 }, 'osm:way/1', 100, world);
    expect(r.heightM).toBeUndefined();
    expect(r.levels).toBeCloseTo((5 * 3.6) / 3, 9);
    expect(r.why.height.rule).toBe('storey.height');
  });

  it('large footprints and outbuildings stay flat', () => {
    const world = scopeAt({ world: worldSheet }, 0, 0);
    expect(resolve({}, 'osm:way/1', 5000, world).roofShape).toBe('flat');
    const shed = resolve({ sub: 'garage' }, 'osm:way/1', 20, world);
    expect(shed.roofShape).toBe('flat');
    expect(shed.heightM).toBe(worldSheet['height.outbuilding']);
  });

  it('draws the same shape for the same ref, and shares close to the sheet', () => {
    const shares = { flat: 0.3, gabled: 0.55, hipped: 0.15 };
    const count: Record<string, number> = { flat: 0, gabled: 0, hipped: 0 };
    for (let i = 0; i < 20000; i++) count[draw(i * 2654435761, 'roof.shape', shares)!]!++;
    expect(count.flat! / 20000).toBeCloseTo(0.3, 1);
    expect(count.gabled! / 20000).toBeCloseTo(0.55, 1);
    expect(count.hipped! / 20000).toBeCloseTo(0.15, 1);
    expect(draw(77, 'roof.shape', shares)).toBe(draw(77, 'roof.shape', shares));
    expect(draw(77, 'roof.shape', { gabled: 0, hipped: 0 })).toBeUndefined();
  });

  it('raising one share never moves a building away from that shape', () => {
    // The property of the exponential race: a building that drew `gabled` keeps it when only the
    // share of `gabled` rises.
    const low = { flat: 0.3, gabled: 0.4, hipped: 0.3 },
      high = { flat: 0.3, gabled: 0.8, hipped: 0.3 };
    for (let seed = 1; seed < 3000; seed++)
      if (draw(seed, 'roof.shape', low) === 'gabled')
        expect(draw(seed, 'roof.shape', high)).toBe('gabled');
  });

  it('describes a drawing so that a change can be counted', () => {
    const world = scopeAt({ world: worldSheet }, 0, 0);
    const a = resolve({}, 'osm:way/1', 100, world);
    const taller = scopeAt({ world: { ...worldSheet, 'height.default': 12 } }, 0, 0);
    expect(drawnAs(resolve({}, 'osm:way/1', 100, taller))).not.toBe(drawnAs(a));
    expect(drawnAs(resolve({ heightM: 9 }, 'osm:way/1', 100, taller))).toBe(
      drawnAs(resolve({ heightM: 9 }, 'osm:way/1', 100, world)),
    );
  });
});

describe('keys', () => {
  // The tile of Freiburg's old town lies inside the region; a tile in Nepal does not.
  const freiburg = { z: 14, x: 8549, y: 5695 },
    bhaktapur = { z: 14, x: 12079, y: 6880 };
  const region: Region = {
    name: 'r',
    polygon: [
      [7, 47],
      [9, 47],
      [9, 49],
      [7, 49],
    ],
    sheet: { 'height.default': 7 },
  };

  it('a region changes the key of the tiles it touches and of no other', () => {
    const world: Sheets = { world: worldSheet };
    const withRegion: Sheets = { world: worldSheet, region };
    expect(sheetKey(withRegion, freiburg)).not.toBe(sheetKey(world, freiburg));
    expect(sheetKey(withRegion, bhaktapur)).toBe(sheetKey(world, bhaktapur));
  });

  it('a world rule changes every key', () => {
    const world: Sheets = { world: worldSheet };
    const other: Sheets = { world: { ...worldSheet, 'storey.height': 3.2 } };
    expect(sheetKey(other, freiburg)).not.toBe(sheetKey(world, freiburg));
    expect(sheetKey(other, bhaktapur)).not.toBe(sheetKey(world, bhaktapur));
  });

  it('the cache key names the release, the generator, the detail, the tile and the sheets', () => {
    const key = cacheKey('2026-12-16.0', freiburg, 'near', 2048, 'abcd1234');
    expect(key).toBe(`2026-12-16.0|${GENERATOR}|near|2048|14/8549/5695|abcd1234`);
    expect(cacheKey('2027-01-20.0', freiburg, 'near', 2048, 'abcd1234')).not.toBe(key);
    expect(cacheKey('2026-12-16.0', freiburg, 'far', 1024, 'abcd1234')).not.toBe(key);
  });
});
