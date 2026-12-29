// Prototype (not for main): what a hosted pack is (dev/globe/street-pack.ts): when it is refused, the hash
// of the outlines its ground was cut round, and which edits it outlives.
import { describe, expect, it } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import type { LaneStreet } from '../../dev/globe/lanes';
import { tileFrame } from '../../dev/globe/overture';
import type { PatchValues } from '../../dev/globe/patches';
import { worldSheet, type Region, type Sheet, type Sheets } from '../../dev/globe/sheets';
import {
  outlinesHash,
  packFiles,
  packForm,
  packPath,
  readManifest,
  sha256,
  spoiledBy,
  worldHash,
  type Outline,
  type PackManifest,
  type PageBasis,
} from '../../dev/globe/street-pack';
import { patched, placeOf, street } from './globe-street';

const here = { z: 14, x: 8549, y: 5695 };
const world: Sheets = { world: worldSheet };
const withRules = (sheet: Partial<Sheet>): Sheets => ({ world: { ...worldSheet, ...sheet } });

const page: PageBasis = {
  release: '2026-12-16.0',
  versions: { facts: '4', layout: 'g10', detail: '9', lanes: 'ab', heights: '1', three: '180' },
  baker: '2',
  form: packForm,
  options: { unit: 'tile', cells: 160, landCover: false, crowns: 'model' },
  heights: 'mapterhorn',
  sheets: world,
  world: await worldHash(),
};
const oneWay: LaneStreet = {
  ...{ ref: 'osm:way/7', class: 'primary', at: placeOf(here, 0) },
  ...{ oneWay: true, rule: 'lanes.primary.one-way', lanes: 2 },
};
const record = (name: string) => ({
  file: `${name}.pack`,
  bytes: 3,
  sha256: 'a'.repeat(64),
  form: 'packed' as const,
  sources: { data: [{ name: 'OpenStreetMap', of: 'the map', credit: 'a credit' }], note: '' },
});
const box: [number, number, number, number] = [0, 0, 4096, 4096];
const manifest: PackManifest = {
  tile: '14/8549/5695',
  ...{ release: page.release, versions: page.versions, baker: page.baker, form: packForm },
  world: page.world,
  ...{ heights: 'mapterhorn', options: { ...page.options, unit: 'tile' } },
  ...{ counts: { roads: 1 }, ok: true, errors: [], stages: { 'streets: kerbs': 12.5 } },
  lanes: [oneWay],
  outlines: 'b'.repeat(64),
  read: box,
  region: { own: box, near: box, along: [], read: box },
  readsHeights: ['osm:way/100'],
  layers: {
    ...(Object.fromEntries(
      packFiles.map((name) => [name, record(name)]),
    ) as PackManifest['layers']),
    airport: null,
  },
};
const read = (change: object = {}, by: Partial<PageBasis> = {}) =>
  readManifest(JSON.stringify({ ...manifest, ...change }), here, { ...page, ...by });
const refusal = (...args: Parameters<typeof read>) => read(...args).refusal;

describe('the manifest of a pack', () => {
  it('is taken as it is where all of it is the page’s', () => {
    expect(read()).toEqual({ manifest });
    // What more a baker says of it is left in it.
    expect(read({ commit: 'abc' }).manifest).toMatchObject({ commit: 'abc' });
  });

  it('is refused for another release', () => {
    expect(refusal({ release: '2026-11-18.0' })).toEqual({
      reason: 'release',
      detail: 'the pack has 2026-11-18.0, the page 2026-12-16.0',
    });
  });

  it.each(Object.keys(page.versions))('is refused for another version: %s', (name) => {
    const versions = { ...page.versions, [name]: 'old' };
    expect(refusal({ versions })?.reason).toBe('version');
    expect(refusal({ versions })?.detail).toContain(name);
  });

  it('is refused for a version that only one of the two has, another baker, another form', () => {
    const { three, ...fewer } = page.versions;
    expect(three).toBeDefined();
    expect(refusal({ versions: fewer })?.reason).toBe('version');
    expect(refusal({}, { versions: fewer })?.reason).toBe('version');
    expect(refusal({ baker: '1' })?.reason).toBe('version');
    for (const form of [{ linked: '0' }, { summary: '0' }, { tileBits: 20 }, { heightStep: 1 }])
      expect(refusal({ form: { ...packForm, ...form } })?.reason).toBe('version');
  });

  it('is refused for its version also where the rest of it is of another shape', () => {
    expect(refusal({ baker: '1', layers: undefined, read: 'another' })?.reason).toBe('version');
  });

  it('is refused as another version where it was baked by another world sheet, or does not say', async () => {
    const taller = await worldHash({ ...worldSheet, 'height.default': 12 });
    expect(refusal({ world: taller })).toEqual({
      reason: 'version',
      detail: `world sheet: the pack has ${taller}, the page ${page.world}`,
    });
    expect(refusal({}, { world: taller })?.reason).toBe('version');
    for (const none of [undefined, null, 7]) {
      expect(refusal({ world: none })?.reason).toBe('version');
      expect(refusal({ world: none })?.detail).toContain('world sheet');
    }
  });

  it('is refused for another option', () => {
    for (const option of [{ cells: 80 }, { landCover: true }, { crowns: 'kit' }, { unit: 'half' }])
      expect(refusal({ options: { ...manifest.options, ...option } })?.reason).toBe('option');
    expect(refusal({}, { options: { ...page.options, unit: 'quarter' } })?.reason).toBe('option');
  });

  it('is refused for other heights, and always for synthetic ones', () => {
    expect(refusal({}, { heights: 'synthetic' })?.reason).toBe('heights');
    expect(refusal({ heights: 'synthetic' })?.reason).toBe('heights');
    expect(refusal({ heights: 'synthetic' }, { heights: 'synthetic' })?.reason).toBe('heights');
  });

  it('is refused where the page’s sheets give one of its streets other lanes, and for no other rule', () => {
    const three = withRules({ 'lanes.primary.one-way': 3 });
    expect(refusal({}, { sheets: three })).toEqual({
      reason: 'lanes',
      detail: 'osm:way/7: the pack has 2, the page 3',
    });
    for (const sheet of [
      { 'lanes.primary.one-way': 2 },
      { 'lanes.minor.two-way': 2 },
      { 'height.default': 30, 'roof.shape': { flat: 1 }, 'wall.colour': { '#cc0000': 1 } },
    ])
      expect(refusal({}, { sheets: withRules(sheet) })).toBeUndefined();
    // A rule of a region that does not hold at the near detail.
    const region: Region = {
      ...{ name: 'all', sheet: { 'lanes.primary.one-way': 3 } },
      polygon: [
        [0, 40],
        [20, 40],
        [20, 55],
        [0, 55],
      ],
    };
    const far = { ...region, levels: { 'lanes.primary.one-way': { from: 'L1', to: 'L1' } } };
    expect(refusal({}, { sheets: { ...world, region } })?.reason).toBe('lanes');
    expect(refusal({}, { sheets: { ...world, region: far } as Sheets })).toBeUndefined();
  });

  it('is refused as damaged for an error that may not last, and not for one that lasts', () => {
    const lost = 'import: car parks left out';
    expect(refusal({ errors: [lost], lasting: 1 })).toBeUndefined();
    expect(refusal({ errors: [lost, 'rail: x'], lasting: 1 })?.reason).toBe('damaged');
    expect(refusal({ errors: ['rail: x'] })?.detail).toContain('rail: x');
    expect(refusal({ ok: false })?.reason).toBe('damaged');
  });

  it('is refused as damaged where it cannot be read, or is another tile’s', () => {
    for (const text of ['', '<!doctype html>', 'null', '[]', '{}', '{"tile":'])
      expect(readManifest(text, here, page).refusal?.reason).toBe('damaged');
    expect(refusal({ tile: '14/8549/5696' })?.reason).toBe('damaged');
    const { water, ...others } = manifest.layers;
    for (const layers of [
      others,
      { ...manifest.layers, summary: null },
      ...['../x.pack', 'https://a.b/x', '.', 'a/b'].map((file) => ({
        ...others,
        water: { ...water, file },
      })),
      { ...others, water: { ...water, sha256: 'none' } },
      { ...others, water: { ...water, sources: undefined } },
    ])
      expect(refusal({ layers })?.reason).toBe('damaged');
  });
});

describe('the place of a pack', () => {
  it('is one folder a tile', () => {
    expect(packPath(here, 'streets.pack')).toBe('14/8549/5695/streets.pack');
    expect(packPath(here)).toBe('14/8549/5695/manifest.json');
  });
});

describe('the hash of the world sheet', () => {
  it('is of its rules by name, whatever their order, and of nothing that is undefined', async () => {
    const sheet = { ...worldSheet, 'roof.shape': { hipped: 0.25, flat: 0.75 } };
    const hash = await worldHash(sheet);
    // Written out: another text makes every pack stale.
    const text =
      'world sheet 1\n{"height.default":10,"height.outbuilding":3,"roof.flat-above-m2":600,' +
      '"roof.shape":{"flat":0.75,"hipped":0.25},"storey.height":3,"urban.built-missing":0.14}';
    expect(hash).toBe(await sha256(new TextEncoder().encode(text)));
    const turned = Object.fromEntries(Object.entries(sheet).reverse()) as unknown as Sheet;
    expect(await worldHash({ ...turned, 'wall.colour': undefined })).toBe(hash);
  });

  it('is of the world sheet of the code if none is named, and changes with each rule', async () => {
    expect(await worldHash()).toBe(await worldHash(worldSheet));
    const others: Partial<Sheet>[] = [
      { 'storey.height': 3.1 },
      { 'roof.shape': { flat: 1 } },
      { 'wall.colour': { '#cc0000': 1 } },
      { 'lanes.primary.one-way': 3 },
    ];
    const all = await Promise.all(others.map((rule) => worldHash({ ...worldSheet, ...rule })));
    expect(new Set([...all, await worldHash()]).size).toBe(others.length + 1);
  });
});

describe('the hash of the outlines', () => {
  const ring = (...corners: number[]) => Int32Array.from(corners);
  const court = ring(2, 2, 4, 2, 4, 4),
    shaft = ring(6, 6, 7, 6, 7, 7);
  const houses: Outline[] = [
    { ref: 'osm:way/2', rings: [ring(0, 0, 9, 0, 9, 9, 0, 9), court, shaft] },
    { ref: 'osm:way/10', rings: [ring(20, 0, 29, 0, 29, 9)] },
    { ref: 'osm:relation/3', rings: [ring(40, 0, 49, 0, 49, 9)] },
    { ref: 'osm:relation/3', rings: [ring(60, 0, 69, 0, 69, 9)] },
  ];
  const [first, ...rest] = houses as [Outline, ...Outline[]];
  const [outer] = first.rings as [Int32Array];

  it('is a SHA-256, the same each time and for plain arrays', async () => {
    const hash = await outlinesHash(houses);
    expect(hash).toMatch(/^[\da-f]{64}$/);
    const plain = houses.map(({ ref, rings }) => ({ ref, rings: rings.map((r) => Array.from(r)) }));
    expect(await outlinesHash(plain)).toBe(hash);
    // The text that it is of, written out: another one makes every pack stale.
    const text = [
      'outlines 1',
      '["osm:relation/3",[40,0,49,0,49,9]]',
      '["osm:relation/3",[60,0,69,0,69,9]]',
      '["osm:way/10",[20,0,29,0,29,9]]',
      '["osm:way/2",[0,0,9,0,9,9,0,9],[2,2,4,2,4,4],[6,6,7,6,7,7]]',
    ].join('\n');
    expect(hash).toBe(await sha256(new TextEncoder().encode(text)));
  });

  it('does not depend on the order of the buildings, of the holes, or of the corner told first', async () => {
    const hash = await outlinesHash(houses);
    expect(await outlinesHash([...houses].reverse())).toBe(hash);
    expect(await outlinesHash([{ ...first, rings: [outer, shaft, court] }, ...rest])).toBe(hash);
    const turned = ring(9, 9, 0, 9, 0, 0, 9, 0);
    expect(await outlinesHash([{ ...first, rings: [turned, court, shaft] }, ...rest])).toBe(hash);
    const closed = ring(0, 0, 9, 0, 9, 9, 0, 9, 0, 0);
    expect(await outlinesHash([{ ...first, rings: [closed, court, shaft] }, ...rest])).toBe(hash);
    // The numbers that tell the outlines of one object apart follow the order its pieces came in.
    const numbered = (from: number) =>
      houses.map((one, i) => (i < 2 ? one : { ...one, ref: `${one.ref}#${Math.abs(from - i)}` }));
    expect(await outlinesHash(numbered(2))).toBe(hash);
    expect(await outlinesHash(numbered(3))).toBe(hash);
  });

  it('begins a ring that passes its least corner twice at the same place', async () => {
    const loops = [0, 0, 5, 1, 5, 2, 0, 0, 3, 8, 2, 9];
    const other = [...loops.slice(6), ...loops.slice(0, 6)];
    const of = (corners: number[]) => outlinesHash([{ ref: 'a', rings: [corners] }]);
    expect(await of(other)).toBe(await of(loops));
  });

  it('is another when a hole, an outer ring or a ref changes, comes or goes', async () => {
    const lists: Outline[][] = [
      houses,
      [{ ...first, rings: [outer, court] }, ...rest],
      [{ ...first, rings: [outer, ring(2, 2, 4, 2, 4, 5), shaft] }, ...rest],
      [{ ...first, rings: [court, outer, shaft] }, ...rest],
      [{ ...first, rings: [ring(0, 0, 9, 0, 9, 9, 0, 8), court, shaft] }, ...rest],
      [{ ...first, ref: 'osm:way/3' }, ...rest],
      rest,
      [...houses, { ref: 'osm:way/11', rings: [outer] }],
    ];
    expect(new Set(await Promise.all(lists.map(outlinesHash))).size).toBe(lists.length);
  });

  it('refuses what is no whole number: a place in metres would differ between engines', async () => {
    await expect(outlinesHash([{ ref: 'a', rings: [[0, 0, 1.5, 0, 1, 1]] }])).rejects.toThrow(
      'whole',
    );
  });
});

describe('an edit and the pack', () => {
  const frame = tileFrame(here);
  const { picks } = assembleBuildings(frame, street(here), [], world);
  // 0 is a house of which nothing is said, 5 is flats of which one part has floors alone.
  const pack = { lanes: [oneWay], readsHeights: ['osm:way/100', 'osm:way/105'] };
  const by = (sheets: Sheets, sets: Record<number, PatchValues> = {}, of = pack) =>
    spoiledBy(frame, of, picks, { sheets, patches: patched(here, sets).round(here).patches });

  it('leaves the pack without an edit, and for one that paints', () => {
    expect(by(world)).toBeUndefined();
    const paint = { 'wall.colour': { '#cc0000': 1 }, 'wall.material': { brick: 1 } };
    expect(by(withRules(paint))).toBeUndefined();
    expect(by(world, { 0: { wallColour: '#cc0000', wallMaterial: 'brick' } })).toBeUndefined();
  });

  it('leaves the pack for a roof or a height of a building that no hosted part reads', () => {
    const none = { ...pack, readsHeights: [] };
    expect(by(withRules({ 'roof.shape': { hipped: 1 } }), {}, none)).toBeUndefined();
    expect(by(world, { 1: { height: 30 }, 4: { roofShape: 'hipped' } })).toBeUndefined();
  });

  it('spoils it for another height, floors or roof of one that it reads', () => {
    for (const set of [
      { height: 30 },
      { levels: 9 },
      { roofShape: 'dome' },
      { roofHeight: 2 },
    ] satisfies PatchValues[])
      expect(by(world, { 0: set })).toBe('heights');
    expect(by(withRules({ 'height.default': 12 }))).toBe('heights');
    expect(by(withRules({ 'storey.height': 4 }))).toBe('heights');
  });

  it('spoils it for the lanes of one of its streets, and for no other rule for lanes', () => {
    expect(by(withRules({ 'lanes.primary.one-way': 3 }))).toBe('lanes');
    expect(by(withRules({ 'lanes.minor.two-way': 2 }))).toBeUndefined();
  });

  it('gives it back when the edit is taken back', () => {
    expect(by(world, { 0: { height: 30 } })).toBe('heights');
    expect(by(world, {})).toBeUndefined();
  });

  it('knows an object by its ref, also where its outlines are numbered', () => {
    const many = picks.map((pick) => ({ ...pick, ref: `${pick.ref}#1` }));
    const patches = patched(here, { 0: { height: 30 } }).round(here).patches;
    expect(spoiledBy(frame, pack, many, { sheets: world, patches })).toBe('heights');
    expect(spoiledBy(frame, pack, many, { sheets: world })).toBeUndefined();
  });

  it('spoils it where a building that it reads is not among those given: nothing is known of it', () => {
    expect(spoiledBy(frame, pack, picks.slice(1), { sheets: world })).toBe('heights');
  });
});
