// Prototype (not for main): what a hosted pack is (dev/globe/street-pack.ts): when it is refused, and which
// edits it outlives.
import { describe, expect, it } from 'vitest';
import type { LaneStreet } from '../../dev/globe/lanes';
import { readSummary } from '../../dev/globe/near-summary';
import { worldSheet, type Region, type Sheet, type Sheets } from '../../dev/globe/sheets';
import {
  packFiles,
  packForm,
  packPath,
  readManifest,
  sha256,
  spoiledBy,
  worldHash,
  type PackManifest,
  type PageBasis,
} from '../../dev/globe/street-pack';
import { placeOf } from './globe-street';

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
  form: 'linked' as const,
  sources: { data: [{ name: 'OpenStreetMap', of: 'the map', credit: 'a credit' }], note: '' },
});
const box: [number, number, number, number] = [0, 0, 4096, 4096];
const manifest: PackManifest = {
  tile: '14/8549/5695',
  ...{ release: page.release, versions: page.versions, baker: page.baker, form: packForm },
  world: page.world,
  ...{ heights: 'mapterhorn', options: { ...page.options, unit: 'tile' } },
  ...{ counts: { roads: 1 }, ok: true, errors: [] },
  lanes: [oneWay],
  read: box,
  region: { own: box, near: box, along: [], read: box },
  layers: {
    ...(Object.fromEntries(
      packFiles.map((name) => [name, record(name)]),
    ) as PackManifest['layers']),
    rail: null,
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
    const { bridges, ...others } = manifest.layers;
    for (const layers of [
      others,
      { ...manifest.layers, summary: null },
      ...['../x.pack', 'https://a.b/x', '.', 'a/b'].map((file) => ({
        ...others,
        bridges: { ...bridges, file },
      })),
      { ...others, bridges: { ...bridges, sha256: 'none' } },
      { ...others, bridges: { ...bridges, sources: undefined } },
    ])
      expect(refusal({ layers })?.reason).toBe('damaged');
  });
});

describe('what a pack holds', () => {
  it('is nothing that is made of a building', () => {
    expect(packFiles).toEqual(['streets', 'ground', 'summary', 'rail', 'bridges']);
  });

  it('is a summary of the form that this code reads', () => {
    const bytes = new Uint8Array(new Uint32Array([0x5241454e, 99, 0, 0]).buffer);
    expect(() => readSummary(bytes)).toThrow(`this code reads ${packForm.summary}`);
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

describe('an edit and the pack', () => {
  const by = (sheets: Sheets) => spoiledBy(manifest, sheets);

  it('leaves the pack without an edit, and for every rule of a building', () => {
    expect(by(world)).toBeUndefined();
    for (const rule of [
      { 'wall.colour': { '#cc0000': 1 } },
      { 'roof.shape': { hipped: 1 } },
      { 'height.default': 12 },
      { 'storey.height': 4 },
    ])
      expect(by(withRules(rule))).toBeUndefined();
  });

  it('spoils it for the lanes of one of its streets, and for no other rule for lanes', () => {
    expect(by(withRules({ 'lanes.primary.one-way': 3 }))).toBe('lanes');
    expect(by(withRules({ 'lanes.minor.two-way': 2 }))).toBeUndefined();
  });
});
