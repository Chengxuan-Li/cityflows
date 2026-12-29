import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { citySchema, type City, type ContextFeature } from '../../src/schema';
import {
  checkFacts,
  checkFootprints,
  decodeFacts,
  decodeFootprints,
  encodeFacts,
  encodeFootprints,
  factsFile,
  factsJson,
  factsOf,
  footprintsFile,
  ownsByCentre,
  REF_PATTERN,
  type Box,
  type BuildingFacts,
  type FactsFile,
  type FactsTile,
} from '../../src/tiled/facts';

// TASK-705: the facts format, version 1.

const square = (x: number, y: number, side: number): Vec2[] => [
  { x, y },
  { x: x + side, y },
  { x: x + side, y: y + side },
  { x, y: y + side },
  { x, y },
];

/** A small valid City with sources, others, parts, a structure point made from an outline and
 * features the facts leave out. */
function smallCity(): City {
  const features: ContextFeature[] = [
    {
      kind: 'area',
      class: 'building',
      ref: 'osm:way/10',
      rings: [square(0, 0, 20)],
      sub: 'apartments',
      heightM: 18,
      levels: 6,
      roof: { shape: 'gabled', colour: '#aa3322' },
      sources: { heightM: { source: 'lidar', confidence: 0.9 }, 'roof.colour': { source: 'lod2' } },
      others: {
        heightM: [{ value: 15, source: 'import' }],
        levels: [{ value: 5, source: 'lod2', confidence: 0.4 }],
      },
      parts: [
        { ref: 'osm:way/11', rings: [square(0, 0, 10)], heightM: 18, sub: 'yes' },
        { ref: 'osm:way/12', rings: [square(10, 0, 10)], minHeightM: 3 },
      ],
    },
    // Neither height nor levels mapped: nothing is filled in.
    { kind: 'area', class: 'building', ref: 'osm:relation/20#node/7', rings: [square(100, 0, 8)] },
    // A round tank: its structure point carries the outline's ref.
    {
      kind: 'area',
      class: 'building',
      ref: 'osm:way/30',
      rings: [square(40, 40, 6)],
      sub: 'storage_tank',
      heightM: 9,
    },
    {
      kind: 'point',
      class: 'structure',
      ref: 'osm:way/30',
      pos: { x: 43, y: 43 },
      sub: 'storage_tank',
      heightM: 9,
      diameterM: 6.8,
    },
    {
      kind: 'point',
      class: 'tree',
      ref: 'osm:node/40',
      pos: { x: 150, y: 150 },
      heightM: 12,
      crownM: 8,
      sources: { heightM: { source: 'lidar' } },
      others: { crownM: [{ value: 6, source: 'import' }] },
    },
    { kind: 'point', class: 'landform', ref: 'osm:node/41', pos: { x: 60, y: 160 }, name: 'Kuppe' },
    // Left out: no ref, not a building, a line.
    { kind: 'area', class: 'building', rings: [square(200, 0, 5)], heightM: 4 },
    { kind: 'point', class: 'street_lamp', pos: { x: 1, y: 1 } },
    { kind: 'area', class: 'water', ref: 'osm:way/50', rings: [square(0, 100, 30)] },
    {
      kind: 'line',
      class: 'rail',
      ref: 'osm:way/60',
      line: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
      ],
    },
  ];
  return {
    schemaVersion: 3,
    version: 1,
    name: 'Facts',
    drivingSide: 'right',
    geo: {
      origin: { lon: 8.68, lat: 50.11 },
      scale: 0.64,
      bbox: [8.67, 50.1, 8.69, 50.12],
      source: {
        kind: 'osm',
        snapshotDate: '2026-12-01',
        attribution: '© OpenStreetMap contributors',
        importerVersion: 'test',
        inferredCount: 0,
      },
    },
    nodes: {},
    roads: {},
    places: {},
    context: { features },
    sources: {
      lidar: {
        name: 'State LiDAR 2024',
        licence: 'dl-de/by-2-0',
        attribution: 'GeoBasis-DE',
        date: '2024-05-01',
        how: 'measured',
      },
      lod2: { name: 'LoD2', licence: 'dl-de/by-2-0', attribution: 'GeoBasis-DE', how: 'mapped' },
      unused: { name: 'Unused', licence: 'CC0', attribution: 'none' },
    },
    nextId: 1,
  };
}

const at: { frame: string; tile: FactsTile } = {
  frame: 'test:local',
  tile: { z: 16, x: 1, y: 2, square: [-1000, -1000, 1000, 1000] },
};
const everything = () => true;
const fileOf = (city: City) => factsFile(city, at, factsOf(city, everything).objects);
const bundled = (id: string) =>
  (JSON.parse(readFileSync(`fixtures/projects/${id}.cityflows.json`, 'utf8')) as { city: City })
    .city;

test('the small City is a valid City', () => {
  expect(citySchema.safeParse(smallCity()).error?.issues).toBeUndefined();
});

describe('factsOf on a City with sources', () => {
  const city = smallCity();
  const { objects, footprints } = factsOf(city, everything);
  const byRef = new Map(objects.map((o) => [o.ref, o]));

  test('buildings, parts and points with refs, in ref order; the tank once, as its outline', () => {
    expect(objects.map((o) => [o.ref, o.class, 'parent' in o ? o.parent : undefined])).toEqual([
      ['osm:node/40', 'tree', undefined],
      ['osm:node/41', 'landform', undefined],
      ['osm:relation/20#node/7', 'building', undefined],
      ['osm:way/10', 'building', undefined],
      ['osm:way/11', 'building', 'osm:way/10'],
      ['osm:way/12', 'building', 'osm:way/10'],
      ['osm:way/30', 'building', undefined],
    ]);
    expect(footprints.map((f) => f.ref)).toEqual([
      'osm:relation/20#node/7',
      'osm:way/10',
      'osm:way/11',
      'osm:way/12',
      'osm:way/30',
    ]);
    expect(footprints[1]!.rings).toEqual([[0, 0, 20, 0, 20, 20, 0, 20, 0, 0]]);
  });

  test('values, sources and others are the City own', () => {
    expect(byRef.get('osm:way/10')).toEqual({
      ref: 'osm:way/10',
      class: 'building',
      values: {
        sub: 'apartments',
        heightM: 18,
        levels: 6,
        roof: { shape: 'gabled', colour: '#aa3322' },
      },
      sources: { heightM: { source: 'lidar', confidence: 0.9 }, 'roof.colour': { source: 'lod2' } },
      others: {
        heightM: [{ value: 15, source: 'import' }],
        levels: [{ value: 5, source: 'lod2', confidence: 0.4 }],
      },
      box: [0, 0, 20, 20],
      topM: 18,
    });
    expect(byRef.get('osm:node/40')).toEqual({
      ref: 'osm:node/40',
      class: 'tree',
      values: { heightM: 12, crownM: 8 },
      sources: { heightM: { source: 'lidar' } },
      others: { crownM: [{ value: 6, source: 'import' }] },
      box: [150, 150, 150, 150],
      topM: 12,
    });
    expect(byRef.get('osm:node/41')!.values).toEqual({ name: 'Kuppe' });
    expect(byRef.get('osm:way/12')).toMatchObject({
      values: { minHeightM: 3 },
      box: [10, 0, 20, 10],
    });
  });

  test('no value a rule fills in: an unmapped building has none, and no top', () => {
    expect(byRef.get('osm:relation/20#node/7')).toEqual({
      ref: 'osm:relation/20#node/7',
      class: 'building',
      values: {},
      box: [100, 0, 108, 8],
    });
    expect(byRef.get('osm:way/12')).not.toHaveProperty('topM');
    expect(factsJson(fileOf(city))).not.toMatch(/seed|diameterM|filled/);
  });

  test('the file names the import and only the sources its objects name', () => {
    const file = fileOf(city);
    expect(file.import).toEqual(city.geo!.source);
    expect(Object.keys(file.sources)).toEqual(['lidar', 'lod2']);
    expect(checkFacts(file).ok).toBe(true);
    // Only the tree: lidar alone.
    const tree = factsOf(city, (f) => f.kind === 'point' && f.class === 'tree').objects;
    expect(Object.keys(factsFile(city, at, tree).sources)).toEqual(['lidar']);
  });

  test('a frame placement and a drawn top', () => {
    const moved = factsOf(city, everything, {
      toFrame: (p) => ({ x: p.x + 1000, y: p.y - 500 }),
      topM: (f) => ('pos' in f ? undefined : 99),
    });
    const one = moved.objects.find((o) => o.ref === 'osm:way/10')!;
    expect(one.box).toEqual([1000, -500, 1020, -480]);
    expect(one.topM).toBe(99);
    expect(moved.objects.find((o) => o.ref === 'osm:node/40')).not.toHaveProperty('topM');
    expect(moved.footprints[1]!.rings[0]!.slice(0, 2)).toEqual([1000, -500]);
  });

  test('two other features sharing a ref are refused', () => {
    const twice = smallCity();
    twice.context!.features.push({
      kind: 'point',
      class: 'tree',
      ref: 'osm:node/40',
      pos: { x: 0, y: 0 },
    });
    expect(() => factsOf(twice, everything)).toThrow('share the ref osm:node/40');
  });
});

describe('the validator', () => {
  const good = () => fileOf(smallCity());
  const issues = (file: unknown) => {
    const checked = checkFacts(file);
    return checked.ok ? [] : checked.issues;
  };

  test('a good file passes', () => expect(issues(good())).toEqual([]));

  test.for<[string, (file: FactsFile) => void, RegExp]>([
    ['a wrong kind', (f) => ((f as { kind: string }).kind = 'cityflows-tile'), /kind/],
    ['another version', (f) => ((f as { version: number }).version = 2), /version/],
    ['an empty frame', (f) => (f.frame = ''), /frame/],
    ['a reversed box', (f) => (f.objects[0]!.box = [5, 0, 1, 1]), /box/],
    [
      'an unknown source',
      (f) => (f.objects[3]!.sources!.heightM!.source = 'overture'),
      /Unknown source overture/,
    ],
    [
      'an unknown source of a losing value',
      (f) => ((f.objects[3] as BuildingFacts).others!.levels![0]!.source = 'gers'),
      /Unknown source gers/,
    ],
    [
      'an import source',
      (f) => (f.objects[3]!.sources!.heightM!.source = 'import'),
      /Unknown source import/,
    ],
    ['import as a source key', (f) => (f.sources.import = f.sources.lidar!), /reserved/],
    [
      'an unknown sourced field',
      (f) => ((f.objects[3]!.sources as Record<string, unknown>).height = { source: 'lidar' }),
      /sources/,
    ],
    ['a globe index suffix', (f) => (f.objects[2]!.ref = 'osm:relation/20#3'), /Not a ref/],
    ['a globe part number', (f) => (f.objects[4]!.ref = 'osm:way/10#2'), /Not a ref/],
    ['no ref', (f) => ((f.objects[0] as { ref?: string }).ref = undefined), /ref/],
    [
      'a duplicate ref',
      (f) => (f.objects[1]!.ref = f.objects[0]!.ref),
      /share the ref osm:node\/40/,
    ],
    [
      'a parent not in the file',
      (f) => ((f.objects[4] as { parent: string }).parent = 'osm:way/99'),
      /parent/,
    ],
    [
      'a part as a parent',
      (f) => ((f.objects[5] as { parent: string }).parent = 'osm:way/11'),
      /parent/,
    ],
    ['an unknown class', (f) => ((f.objects[0] as { class: string }).class = 'bench'), /class/],
    [
      'a bad colour',
      (f) => ((f.objects[3]!.values as { colour?: string }).colour = 'red'),
      /colour/,
    ],
    [
      'a zero height',
      (f) => ((f.objects[0]!.values as { heightM?: number }).heightM = 0),
      /heightM/,
    ],
    ['an observed source without by', (f) => (f.sources.lidar!.how = 'observed'), /by/],
  ])('refuses %s', ([, spoil, message]) => {
    const file = structuredClone(good());
    spoil(file);
    expect(issues(file).join('\n')).toMatch(message);
  });

  test('a field this version does not know is dropped, not refused (adding one bumps no version)', () => {
    const file = good() as FactsFile & { extra?: number };
    file.extra = 1;
    (file.objects[3]!.values as Record<string, unknown>).seed = 12345;
    const checked = checkFacts(file);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.file).not.toHaveProperty('extra');
    expect(checked.file.objects[3]!.values).not.toHaveProperty('seed');
    expect(factsJson(file)).not.toMatch(/seed|extra/);
  });

  test('the ref pattern is the schema one', () => {
    const city = (ref: string) => {
      const c = smallCity();
      c.context = { features: [{ kind: 'point', class: 'tree', ref, pos: { x: 0, y: 0 } }] };
      return citySchema.safeParse(c).success;
    };
    for (const ref of [
      'osm:way/1',
      'osm:relation/2#node/3',
      'gen:way/4',
      'local:node/-5',
      'overture:building/08b1f-aa',
      'osm:way/1#3',
      'osm:relation/2',
      'OSM:way/1',
      'osm:way/1#node/2#node/3',
      'osm/way/1',
    ])
      expect(REF_PATTERN.test(ref), ref).toBe(city(ref));
  });

  test('footprints: good, and refused for an open ring, a duplicate, another tile, a stray ref', () => {
    const city = smallCity();
    const facts = fileOf(city);
    const file = footprintsFile(at, factsOf(city, everything).footprints);
    expect(checkFootprints(file, facts)).toMatchObject({ ok: true });
    const spoilt = (spoil: (f: typeof file) => void) => {
      const f = structuredClone(file);
      spoil(f);
      const checked = checkFootprints(f, facts);
      return checked.ok ? '' : checked.issues.join('\n');
    };
    expect(spoilt((f) => f.footprints[0]!.rings[0]!.splice(-2, 2))).toMatch(/closed/);
    expect(spoilt((f) => f.footprints[0]!.rings[0]!.push(1))).toMatch(/pairs/);
    expect(spoilt((f) => (f.footprints[1]!.ref = f.footprints[0]!.ref))).toMatch(/share/);
    expect(spoilt((f) => (f.tile.x = 2))).toMatch(/tile/);
    expect(spoilt((f) => (f.frame = 'world-z14'))).toMatch(/frame/);
    expect(spoilt((f) => (f.footprints[0]!.ref = 'osm:node/40'))).toMatch(/no building/);
  });
});

describe('encode and decode', () => {
  test('a round trip through gzip gives the checked file back', async () => {
    const city = smallCity();
    const file = fileOf(city);
    const bytes = await encodeFacts(file);
    expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
    const back = await decodeFacts(bytes);
    expect(back).toEqual(checkFacts(file).ok && (checkFacts(file) as { file: FactsFile }).file);
    expect(factsJson(back)).toBe(factsJson(file));
    // Unpacked bytes (a server's Content-Encoding) read the same.
    expect(await decodeFacts(new TextEncoder().encode(factsJson(file)))).toEqual(back);
    const prints = footprintsFile(at, factsOf(city, everything).footprints);
    expect(await decodeFootprints(await encodeFootprints(prints), back)).toEqual(prints);
  });

  test('decode refuses a file that is not one', async () => {
    const file = fileOf(smallCity());
    file.objects[0]!.ref = 'osm:node/40#1';
    await expect(decodeFacts(new TextEncoder().encode(JSON.stringify(file)))).rejects.toThrow(
      /Not a valid facts file: objects.0.ref/,
    );
    await expect(encodeFacts(file)).rejects.toThrow(/Not a valid facts file/);
  });

  test('the same input gives the same bytes, whatever the feature and key order', async () => {
    const a = smallCity();
    const b = smallCity();
    b.context!.features.reverse();
    // The same building with its keys in another order.
    const i = b.context!.features.findIndex((f) => f.kind === 'area' && f.ref === 'osm:way/10');
    b.context!.features[i] = Object.fromEntries(
      Object.entries(b.context!.features[i]!).reverse(),
    ) as ContextFeature;
    const text = factsJson(fileOf(a));
    expect(factsJson(fileOf(b))).toBe(text);
    expect(await encodeFacts(fileOf(b))).toEqual(await encodeFacts(fileOf(a)));
    expect(
      text.startsWith('{"kind":"cityflows-facts","version":1,"frame":"test:local","tile":{"z":16'),
    ).toBe(true);
    // The golden vector of this input.
    expect(createHash('sha256').update(text).digest('hex')).toBe(
      '7f8b0d9b85684654a359870df4f6e79476aaca7e6f9e25094694a03664703955',
    );
  });
});

describe('factsOf on bundled cities', () => {
  const counts = (city: City) => {
    const features = city.context!.features;
    const outlines = new Set(
      features.flatMap((f) =>
        f.kind === 'area' && f.class === 'building' && f.ref ? [f.ref] : [],
      ),
    );
    let buildings = 0;
    let parts = 0;
    let points = 0;
    for (const f of features)
      if (f.kind === 'area' && f.class === 'building' && f.ref) {
        buildings++;
        parts += (f.parts ?? []).filter((p) => p.ref).length;
      } else if (f.kind === 'point' && f.ref && !outlines.has(f.ref)) points++;
    return { buildings, parts, points };
  };

  test.for(['freiburg', 'sindelfingen'])('%s: every object once, as the City has it', (id) => {
    const city = bundled(id);
    const { objects, footprints } = factsOf(city, everything);
    const expected = counts(city);
    const parts = objects.filter((o) => o.class === 'building' && o.parent).length;
    expect({
      buildings: objects.filter((o) => o.class === 'building' && !o.parent).length,
      parts,
      points: objects.filter((o) => o.class !== 'building').length,
    }).toEqual(expected);
    expect(footprints.length).toBe(expected.buildings + expected.parts);
    // No bundled city has sources yet.
    expect(objects.filter((o) => o.sources || o.others)).toEqual([]);
    const file = factsFile(city, at, objects);
    expect(file.sources).toEqual({});
    expect(checkFacts(file)).toMatchObject({ ok: true });
    expect(checkFootprints(footprintsFile(at, footprints), file)).toMatchObject({ ok: true });

    // Values: exactly the City's fields, nothing filled in.
    const feature = new Map<string, object>();
    for (const f of city.context!.features)
      if (f.kind === 'area' && f.class === 'building' && f.ref) {
        feature.set(f.ref, f);
        for (const p of f.parts ?? []) if (p.ref) feature.set(p.ref, p);
      } else if (f.kind === 'point' && f.ref && !feature.has(f.ref)) feature.set(f.ref, f);
    const fields = ['sub', 'heightM', 'levels', 'minHeightM', 'roof', 'colour', 'material'];
    const pointFields = ['sub', 'heightM', 'crownM', 'name'];
    for (const o of objects) {
      const f = feature.get(o.ref) as Record<string, unknown>;
      const own = Object.fromEntries(
        (o.class === 'building' ? fields : pointFields).flatMap((k) =>
          f[k] === undefined ? [] : [[k, f[k]]],
        ),
      );
      expect(o.values, o.ref).toEqual(own);
    }
  });

  test('ownership by a predicate: a split owns every object once, parts with their building', () => {
    const city = bundled('freiburg');
    const all = factsOf(city, everything).objects;
    const boxes = all.map((o) => o.box);
    const x0 = Math.min(...boxes.map((b) => b[0]));
    const y0 = Math.min(...boxes.map((b) => b[1]));
    const x1 = Math.max(...boxes.map((b) => b[2])) + 1;
    const y1 = Math.max(...boxes.map((b) => b[3])) + 1;
    const n = 4;
    const tiles: Box[] = [];
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        tiles.push([
          x0 + ((x1 - x0) * i) / n,
          y0 + ((y1 - y0) * j) / n,
          x0 + ((x1 - x0) * (i + 1)) / n,
          y0 + ((y1 - y0) * (j + 1)) / n,
        ]);
    const owner = new Map<string, number>();
    tiles.forEach((tile, t) => {
      const { objects } = factsOf(city, ownsByCentre(tile));
      for (const o of objects) {
        expect(owner.has(o.ref), o.ref).toBe(false);
        owner.set(o.ref, t);
      }
      for (const o of objects)
        if (o.class === 'building' && o.parent) expect(owner.get(o.parent)).toBe(t);
    });
    expect([...owner.keys()].sort()).toEqual(all.map((o) => o.ref).sort());
    expect(new Set(owner.values()).size).toBeGreaterThan(4);

    // Any predicate: the churches and their parts.
    const churches = factsOf(city, (f) => f.kind === 'area' && f.sub === 'church').objects;
    expect(churches.length).toBeGreaterThan(0);
    for (const o of churches)
      if (o.class === 'building' && !o.parent) expect(o.values.sub).toBe('church');
  });
});
