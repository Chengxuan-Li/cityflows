// Prototype (not for main): what an agent asks of the rules and proposes to them (dev/globe/tools.ts), on
// made-up tiles, without a page. What a preview does to a page is tested in globe-edit.test.ts.
import { describe, expect, it } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import type { LaneRule, LaneStreet } from '../../dev/globe/lanes';
import { tileFrame, tileKey, type TileId } from '../../dev/globe/overture';
import { changeSection, previewSection, rulesSection, type PanelApp } from '../../dev/globe/panel';
import { patchSet, type PatchSet } from '../../dev/globe/patches';
import { usesOf } from '../../dev/globe/rebuild';
import {
  rulingVersion,
  worldSheet,
  type Property,
  type Region,
  type Sheets,
} from '../../dev/globe/sheets';
import {
  agentTools,
  compareSets,
  type Accepted,
  type HeldTile,
  type Rejected,
  type StyledObject,
} from '../../dev/globe/tools';
import { patched, placeOf, street } from './globe-street';

const here = { z: 14, x: 8549, y: 5695 },
  beside = { z: 14, x: 8550, y: 5695 },
  over = { z: 12, x: 2137, y: 1423 };

/** A square round the first house, which says nothing of its height. */
const oldTown = (sheet: Region['sheet']): Region => {
  const [lon, lat] = placeOf(here, 0),
    r = 0.0004;
  return {
    name: 'old town',
    polygon: [
      [lon - r, lat - r],
      [lon + r, lat - r],
      [lon + r, lat + r],
      [lon - r, lat + r],
    ],
    sheet,
  };
};

/** The buildings of a tile; those of another tile than `here` have refs of their own. */
const buildingsOf = (tile: TileId, count: number) => {
  const text = JSON.stringify(street(tile, { count }));
  return JSON.parse(tile === here ? text : text.replace(/w(\d+)/g, 'w9$1')) as ReturnType<
    typeof street
  >;
};

/** A page that shows an edit at once: 48 buildings, 8 more in the tile beside, and a coarse tile. */
function pageOf(
  sheets: Sheets = { world: worldSheet },
  patches?: PatchSet,
  streets?: readonly LaneStreet[],
) {
  const force = { sheets, patches };
  const puts: string[] = [];
  const zoom14 = (tile: TileId, count: number, drawn: boolean): HeldTile => {
    const frame = tileFrame(tile),
      ruling = { sheets: force.sheets, patches: force.patches?.at(tile).patches };
    const { picks } = assembleBuildings(
      frame,
      buildingsOf(tile, count),
      [],
      ruling.sheets,
      ruling.patches,
    );
    return { tile, level: 'L1', drawn, rebuilding: false, picks };
  };
  const held = (): HeldTile[] => {
    const [first, second] = [
      { ...zoom14(here, 48, true), ...(streets && { streets }) },
      zoom14(beside, 8, false),
    ];
    const coarse = usesOf(
      tileFrame(over),
      first.picks!,
      force.sheets && { sheets: force.sheets },
      {},
    );
    return [
      second,
      first,
      { tile: over, level: 'L2', drawn: true, rebuilding: false, uses: coarse },
    ];
  };
  const tools = agentTools({
    inForce: () => ({ ...force }),
    held,
    put(sheets, patches, how) {
      puts.push(how);
      Object.assign(force, { sheets, patches });
    },
  });
  return { tools, force, held, puts };
}
type Tools = ReturnType<typeof pageOf>['tools'];

const rule = (rule: Property, value: unknown, more: object = {}) => ({
  rules: [{ rule, value, ...more }],
});
const patchFile = (i: number, set: object, header: object = {}) => ({
  header: {
    ...{ id: 'agent', licence: 'CC0-1.0', credit: 'an agent', source: 'a test' },
    ...{ date: '2026-12-28', ...header },
  },
  patches: [{ ref: `osm:way/${100 + i}`, anchor: placeOf(here, i), set }],
});
const accepted = (tools: Tools, edit: unknown) => {
  const answer = tools.propose(edit, tools.read().readVersion);
  expect(answer).toMatchObject({ status: 'accepted' });
  return answer as Accepted;
};
const refused = (tools: Tools, edit: unknown) => {
  const answer = tools.propose(edit, tools.read().readVersion);
  expect(answer).toMatchObject({ status: 'rejected', reason: 'invalid' });
  return (answer as Extract<Rejected, { reason: 'invalid' }>).problems;
};
/** It can go through a shell as it is. */
const isPlain = (answer: unknown) =>
  expect(JSON.parse(JSON.stringify(answer))).toStrictEqual(answer);

describe('the version that is read', () => {
  const world: Sheets = { world: worldSheet };
  it('is another for another rule, region or patch, and the same for the same content', () => {
    const { files } = patched(here, { 0: { height: 14 } });
    const versions = [
      rulingVersion(world),
      rulingVersion({ world: { ...worldSheet, 'height.default': 11 } }),
      rulingVersion({ ...world, region: oldTown({}) }),
      rulingVersion({ ...world, region: oldTown({ 'height.default': 7 }) }),
      rulingVersion(world, files),
      rulingVersion(world, patched(here, { 0: { height: 15 } }).files),
    ];
    expect(new Set(versions).size).toBe(versions.length);
    expect(rulingVersion(structuredClone(world), [])).toBe(rulingVersion(world));
    // As the page leaves it when a region is taken away.
    expect(rulingVersion({ ...world, region: undefined })).toBe(rulingVersion(world));
  });

  it('comes with the rules and patches it is of', () => {
    const { tools, force } = pageOf(world, patched(here, { 0: { height: 14 } }));
    const read = tools.read();
    expect(read.readVersion).toBe(rulingVersion(force.sheets, force.patches!.files));
    expect(read.sheets).toEqual(world);
    expect(read.patches[0]!.patches[0]).toMatchObject({ ref: 'osm:way/100', set: { height: 14 } });
    expect(read.preview).toBeNull();
    isPlain(read);
  });
});

describe('where a rule wins', () => {
  it('is counted and sampled by tile', () => {
    const { tools } = pageOf();
    const found = tools.where('height.default');
    expect(found).toMatchObject({
      ...{ rule: 'height.default', settings: { world: 10 }, won: 14, read: 14, rebuilding: 0 },
      coarse: [{ tile: '12/2137/1423', level: 'L2' }],
    });
    expect(found.tiles).toHaveLength(2);
    expect(found.tiles[0]).toMatchObject({
      ...{ tile: '14/8549/5695', drawn: true, won: 12, read: 12, scopes: { world: 12 } },
    });
    expect(found.tiles[1]).toMatchObject({ tile: '14/8550/5695', drawn: false, won: 2 });
    const { sample } = found.tiles[0]!;
    expect(sample).toHaveLength(3);
    expect(sample[0]).toMatchObject({
      ...{ ref: 'osm:way/100', class: 'house', value: '10 m', scope: 'world' },
    });
    const [lon, lat] = placeOf(here, 0);
    expect(sample[0]!.at[0]).toBeCloseTo(lon, 3);
    expect(sample[0]!.at[1]).toBeCloseTo(lat, 3);
    isPlain(found);
    expect(tools.where('height.default', 50).tiles[0]!.sample).toHaveLength(12);
  });

  it('tells the scopes apart, and what a patch wins over', () => {
    const region = oldTown({ 'height.default': 7 });
    const { tools } = pageOf({ world: worldSheet, region }, patched(here, { 8: { height: 14 } }));
    const found = tools.where('height.default');
    expect(found.settings).toEqual({ world: 10, region: { name: 'old town', value: 7 } });
    expect(found.tiles[0]).toMatchObject({
      ...{ won: 11, read: 12, scopes: { 'old town': 1, world: 10 } },
    });
  });

  it('counts a building whose parts take the height of a storey, with a height of its own', () => {
    // These flats are in parts, of which one has floors alone.
    const { tools } = pageOf({ world: worldSheet }, patched(here, { 5: { height: 20 } }));
    const found = tools.where('storey.height', 100);
    expect(found).toMatchObject({ won: 14, read: 14 });
    expect(found.tiles[0]!.sample.find(({ ref }) => ref === 'osm:way/105')).toMatchObject({
      ...{ value: '3 m a storey, in parts', scope: 'world' },
    });
  });

  it('is by the rules in force, also in a tile that is still drawn by others', () => {
    const { tools, held } = pageOf();
    // The buildings keep the reasons they were drawn by until they are built again.
    const old = held();
    const force = { sheets: { world: { ...worldSheet, 'height.default': 17 } } as Sheets };
    const late = agentTools({
      inForce: () => force,
      held: () => old.map((tile) => ({ ...tile, rebuilding: true })),
      put: () => undefined,
    });
    expect(late.where('height.default')).toMatchObject({
      ...{ won: tools.where('height.default').won, rebuilding: 3 },
      tiles: [{ sample: [{ value: '17 m' }, {}, {}] }, {}],
    });
  });

  it('is worked out once for the same rules', () => {
    const { held, force } = pageOf();
    let asked = 0;
    const tiles = held().map((tile) => ({
      ...tile,
      ...(tile.picks && {
        picks: tile.picks.map((pick) =>
          Object.defineProperty({ ...pick }, 'facts', { get: () => (asked++, pick.facts) }),
        ),
      }),
    }));
    const host = { sheets: force.sheets as Sheets };
    const tools = agentTools({
      inForce: () => host,
      held: () => tiles,
      put: (sheets, patches) => Object.assign(host, { sheets, patches }),
    });
    const during = (call: () => unknown) => {
      const before = asked;
      call();
      return asked - before;
    };
    const where = (name: Property) => during(() => tools.where(name, 0));
    expect(where('height.default')).toBeGreaterThan(0);
    // For any rule, and for the rules below a preview once it is dropped.
    expect([where('height.default'), where('wall.colour')]).toEqual([0, 0]);
    tools.preview(accepted(tools, rule('height.default', 12)));
    expect(where('height.default')).toBeGreaterThan(0);
    expect(where('height.default')).toBe(0);
    expect(tools.drop()).toMatchObject({ dropped: true });
    expect(where('height.default')).toBe(0);
    // The rules below stay known through any number of previews, one over the other.
    for (const value of [13, 14, 15]) {
      tools.preview(accepted(tools, rule('height.default', value)));
      expect(where('height.default')).toBeGreaterThan(0);
    }
    tools.drop();
    expect(where('height.default')).toBe(0);
  });

  it('tells a tile that failed apart from one that is to come', () => {
    const { held, force } = pageOf();
    const [second, first, coarse] = held();
    const tools = agentTools({
      inForce: () => force,
      held: () => [{ ...second!, failed: true }, { ...first!, rebuilding: true }, coarse!],
      put: () => undefined,
    });
    const { rebuilding, failed, tiles } = tools.where('height.default');
    expect([rebuilding, failed]).toEqual([1, 1]);
    expect(tiles.map((tile) => tile.failed ?? false)).toEqual([false, true]);
  });

  it('says which preview it tells of', () => {
    const { tools } = pageOf();
    const { readVersion } = tools.read();
    expect(tools.where('height.default')).toMatchObject({ preview: null, readVersion });
    const proposal = accepted(tools, rule('height.default', 12));
    tools.preview(proposal);
    expect(tools.where('height.default')).toMatchObject({
      ...{ preview: proposal.id, readVersion, settings: { world: 12 } },
    });
    tools.drop();
    expect(tools.where('height.default')).toMatchObject({ preview: null, readVersion });
  });

  it('gives a copy of what a rule is set to', () => {
    const { tools, force } = pageOf({
      world: worldSheet,
      region: oldTown({ 'roof.shape': { flat: 1 } }),
    });
    const { settings } = tools.where('roof.shape');
    expect(settings.world).toEqual(force.sheets.world['roof.shape']);
    expect(settings.world).not.toBe(force.sheets.world['roof.shape']);
    expect(settings.region!.value).not.toBe(force.sheets.region!.sheet['roof.shape']);
  });

  it('is nowhere for a rule that nothing asks, and no answer for one there is not', () => {
    const { tools } = pageOf();
    expect(tools.where('urban.built-missing')).toMatchObject({ won: 0, tiles: [] });
    expect(() => tools.where('height.defualt')).toThrow(/height\.defualt.*height\.default/);
  });
});

describe('a proposal', () => {
  it('is accepted with what it was read at', () => {
    const { tools, puts } = pageOf();
    const proposal = accepted(tools, rule('height.default', 12));
    expect(proposal).toMatchObject({
      readVersion: tools.read().readVersion,
      edit: { scope: 'world', rules: [{ rule: 'height.default', value: 12 }] },
    });
    isPlain(proposal);
    accepted(tools, patchFile(0, { height: 14 }));
    expect(puts).toEqual([]);
  });

  it('is rejected as stale once the rules are others, and names both versions', () => {
    const { tools, force } = pageOf();
    const { readVersion } = tools.read();
    const early = accepted(tools, rule('height.default', 12));
    force.sheets = { world: { ...worldSheet, 'storey.height': 3.4 } };
    const now = tools.read().readVersion;
    const stale = { status: 'rejected', reason: 'stale', readVersion, now };
    const answer = tools.propose(rule('height.default', 12), readVersion);
    expect(answer).toMatchObject(stale);
    expect((answer as Rejected).message).toContain(readVersion);
    expect((answer as Rejected).message).toContain(now);
    // Also one that was accepted before.
    expect(tools.preview(early)).toMatchObject(stale);
    expect(tools.compare(early)).toMatchObject(stale);
    isPlain(answer);
  });

  it('is stale after a patch too', () => {
    const { tools, force } = pageOf();
    const { readVersion } = tools.read();
    force.patches = patched(here, { 0: { height: 14 } });
    expect(tools.propose(rule('height.default', 12), readVersion)).toMatchObject({
      reason: 'stale',
    });
  });

  it.each([
    ['no edit at all', undefined],
    ['a rule there is not', rule('height.defualt' as Property, 12)],
    ['a value out of range', rule('height.default', -3)],
    ['a value of another type', rule('height.default', '12')],
    ['no value', { rules: [{ rule: 'height.default' }] }],
    ['a roof there is not', rule('roof.shape', { onion: 1 })],
    ['shares of nothing', rule('roof.shape', { flat: 0 })],
    ['a colour that is none', rule('wall.colour', { red: 1 })],
    ['a rule the world has to have, taken away', rule('height.default', null)],
    ['a region there is not', { scope: 'new town', ...rule('height.default', 12) }],
    [
      'one rule twice',
      { rules: [...rule('height.default', 12).rules, ...rule('height.default', 13).rules] },
    ],
    ['a word that is not known', { ...rule('height.default', 12), sheet: 'world' }],
    ['a patch without a licence', patchFile(0, { height: 14 }, { licence: undefined })],
    ['a patch of nothing', patchFile(0, {})],
    ['a patch file without patches', { ...patchFile(0, {}), patches: [] }],
  ])('is rejected as invalid: %s', (_, edit) => {
    const { tools } = pageOf();
    const problems = refused(tools, edit);
    expect(problems[0]).toMatchObject({ code: 'schema' });
    expect(problems[0]!.message).toBeTruthy();
    isPlain(problems);
  });

  it('may take away a rule that the world need not have', () => {
    const { tools } = pageOf({ world: { ...worldSheet, 'wall.colour': { '#2255cc': 1 } } });
    const preview = tools.preview(accepted(tools, rule('wall.colour', null)));
    expect(preview).toMatchObject({ byProperty: { wallColour: { objects: 49, tiles: 2 } } });
  });

  it('is rejected where its rule wins on an example that it must not match', () => {
    const { tools } = pageOf();
    // The house 100 says nothing of its height, the house 101 has floors.
    const examples = { match: ['osm:way/100'], noMatch: ['osm:way/101'] };
    accepted(tools, rule('height.default', 12, { examples }));
    const wrong = { match: ['osm:way/101'], noMatch: ['osm:way/100', 'osm:way/103'] };
    expect(refused(tools, rule('height.default', 12, { examples: wrong }))).toMatchObject([
      { code: 'match', rule: 'height.default', ref: 'osm:way/101' },
      { code: 'noMatch', rule: 'height.default', ref: 'osm:way/100' },
    ]);
    // It would win there only by the rules it proposes.
    const roofs = { examples: { noMatch: ['osm:way/100'] } };
    accepted(tools, rule('roof.flat-above-m2', 5000, roofs));
    expect(refused(tools, rule('roof.flat-above-m2', 1, roofs))[0]).toMatchObject({
      code: 'noMatch',
    });
  });

  it('is rejected for a building of which it changes the parts alone', () => {
    const { tools } = pageOf({ world: worldSheet }, patched(here, { 5: { height: 20 } }));
    const flats = { ref: 'osm:way/105' };
    const storeys = (examples: object) => rule('storey.height', 4, { examples });
    expect(refused(tools, storeys({ noMatch: [flats.ref] }))).toMatchObject([
      { code: 'noMatch', rule: 'storey.height', ref: flats.ref },
    ]);
    const proposal = accepted(tools, storeys({ match: [flats.ref] }));
    // It does change that one.
    expect(
      tools.compare({ ...proposal, edit: { ...proposal.edit, select: { classes: ['house'] } } }),
    ).toMatchObject({ ok: false, outside: { byProperty: { partStorey: {} } } });
  });

  it('is held to the scope it edits in its examples', () => {
    const { tools } = pageOf({ world: worldSheet, region: oldTown({}) });
    const inside = { examples: { match: ['osm:way/100'], noMatch: ['osm:way/108'] } };
    accepted(tools, { scope: 'old town', ...rule('height.default', 7, inside) });
    const outside = { examples: { match: ['osm:way/108'] } };
    expect(
      refused(tools, { scope: 'old town', ...rule('height.default', 7, outside) })[0],
    ).toMatchObject({ code: 'match', ref: 'osm:way/108' });
  });

  it('is rejected where an example is not on the page: it could not be tried', () => {
    const { tools } = pageOf();
    const examples = { noMatch: ['osm:way/9'] };
    expect(refused(tools, rule('height.default', 12, { examples }))).toMatchObject([
      { code: 'example-not-here', ref: 'osm:way/9' },
    ]);
  });
});

describe('a preview', () => {
  it('counts the objects and tiles that change by property, with samples before and after', () => {
    const { tools, force, puts } = pageOf();
    const preview = tools.preview(accepted(tools, rule('height.default', 12)));
    expect(preview).toMatchObject({
      ...{ status: 'previewed', looked: { tiles: 2, objects: 56 }, objects: 14, tiles: 2 },
      byProperty: { height: { objects: 14, tiles: 2 } },
    });
    if (preview.status !== 'previewed') throw new Error();
    expect(preview.sample).toHaveLength(12);
    expect(preview.sample[0]).toMatchObject({
      ...{ ref: 'osm:way/100', tile: '14/8549/5695', changed: ['height'] },
      ...{ before: { height: 10, roofHeight: null }, after: { height: 12, roofHeight: null } },
    });
    // From both tiles.
    expect(new Set(preview.sample.map(({ tile }) => tile)).size).toBe(2);
    isPlain(preview);
    expect(puts).toEqual(['preview']);
    expect(force.sheets.world['height.default']).toBe(12);
  });

  it('counts each property of an object by itself', () => {
    const { tools } = pageOf();
    const both = {
      rules: [
        { rule: 'height.outbuilding', value: 4 },
        { rule: 'storey.height', value: 3.4 },
        { rule: 'wall.material', value: { brick: 1 } },
      ],
    };
    const preview = tools.preview(accepted(tools, both));
    expect(preview).toMatchObject({
      byProperty: {
        // Garages, and houses and flats with floors alone.
        height: { objects: 21, tiles: 2 },
        // Of the flats in parts one part has floors alone.
        partStorey: { objects: 7, tiles: 2 },
        wallMaterial: { objects: 56, tiles: 2 },
      },
    });
  });

  it('of a patch changes one object, and says which it did not find', () => {
    const { tools } = pageOf();
    const file = patchFile(0, { height: 14, roofShape: 'flat' });
    file.patches.push({ ...file.patches[0]!, ref: 'osm:way/9' });
    expect(tools.preview(accepted(tools, file))).toMatchObject({
      ...{ objects: 1, tiles: 1, notHere: { count: 1, refs: ['osm:way/9'] } },
      sample: [{ ref: 'osm:way/100', after: { height: 14, roofShape: 'flat' } }],
    });
  });

  it('names the first few of many patches, and says how many there are', () => {
    const { tools, force } = pageOf();
    const file = patchFile(0, { height: 14 });
    for (let i = 0; i < 40; i++)
      file.patches.push({ ...file.patches[0]!, ref: `osm:way/${9000 + i}` });
    const preview = tools.preview(accepted(tools, file));
    if (preview.status !== 'previewed') throw new Error();
    expect(preview.notHere!.count).toBe(40);
    expect(preview.notHere!.refs).toHaveLength(12);
    expect(preview.notHere!.refs[0]).toBe('osm:way/9000');
    const { patches } = pageOf(force.sheets, force.patches).tools.read();
    expect(patches).toMatchObject([{ header: { id: 'agent' }, count: 41 }]);
    expect(patches[0]!.patches).toHaveLength(12);
    expect(pageOf(force.sheets, force.patches).tools.read(100).patches[0]!.patches).toHaveLength(
      41,
    );
  });

  it('can be made of a whole file, which is read by its id', () => {
    const file = patchFile(0, { height: 14 });
    for (let i = 0; i < 40; i++)
      file.patches.push({ ...file.patches[0]!, ref: `osm:way/${9000 + i}` });
    const { tools, force } = pageOf();
    tools.preview(accepted(tools, file));
    const page = pageOf(
      force.sheets,
      patchSet([...force.patches!.files, ...patched(here, { 1: { height: 9 } }).files]),
    );
    const read = page.tools.read(undefined, 'agent');
    isPlain(read);
    expect(read).toMatchObject({ readVersion: page.tools.read().readVersion });
    expect(read.patches).toHaveLength(1);
    const [{ header, count, patches }] = read.patches as [(typeof read.patches)[0]];
    expect([count, patches.length]).toEqual([41, 41]);
    // Proposed again as it was read it changes nothing, and with one patch less that one building.
    const select = { refs: [] };
    const again = accepted(page.tools, { header, patches, select });
    expect(page.tools.compare(again)).toMatchObject({ ok: true, inside: { objects: 0 } });
    const less = accepted(page.tools, { header, patches: patches.slice(1), select });
    expect(page.tools.compare(less)).toMatchObject({ ok: false, outside: { objects: 1 } });
    expect(() => page.tools.read(12, 'agnet')).toThrow(/"agnet".*agent/);
    expect(() => tools.read(12, 'agent')).toThrow(/No patch file is in force/);
  });

  it('that says what the map says changes nothing', () => {
    const { tools } = pageOf();
    // The flats have this colour on the map.
    const same = patchFile(5, { wallColour: '#cc8844' });
    expect(tools.preview(accepted(tools, same))).toMatchObject({
      ...{ objects: 0, tiles: 0, byProperty: {}, sample: [] },
    });
  });

  it('is a layer over the rules: they are read as before, and are there again once it is dropped', () => {
    const { tools, force, held, puts } = pageOf();
    const before = structuredClone({ read: tools.read(), held: held() }),
      { sheets } = force;
    const proposal = accepted(tools, rule('height.default', 12));
    tools.preview(proposal);
    expect(tools.read()).toEqual({ ...before.read, preview: proposal.id });
    // A second one takes its place, and does not lie over it.
    const roofs = accepted(tools, rule('roof.shape', { flat: 1 }));
    expect(tools.preview(roofs)).not.toHaveProperty('byProperty.height');
    expect(force.sheets.world['height.default']).toBe(10);
    expect(tools.drop()).toEqual({
      ...{ dropped: true, id: roofs.id, readVersion: before.read.readVersion },
    });
    expect(puts).toEqual(['preview', 'preview', 'drop']);
    expect(force.sheets).toBe(sheets);
    expect({ read: tools.read(), held: held() }).toEqual(before);
    expect(tools.drop()).toMatchObject({ dropped: false });
    expect(puts).toHaveLength(3);
  });

  it('can be dropped where the page failed at drawing it', () => {
    const force = { sheets: { world: worldSheet } as Sheets };
    let fails: '' | 'early' | 'late' = '';
    const tools = agentTools({
      inForce: () => force,
      held: () => pageOf().held(),
      put(sheets, patches) {
        if (fails === 'early') throw new Error('made to fail');
        Object.assign(force, { sheets, patches });
        if (fails === 'late') throw new Error('made to fail');
      },
    });
    const first = accepted(tools, rule('height.default', 12)),
      second = accepted(tools, rule('height.default', 17));
    // The tiles have the rules already.
    fails = 'late';
    expect(() => tools.preview(first)).toThrow('made to fail');
    expect(tools.read()).toMatchObject({ preview: first.id, sheets: { world: worldSheet } });
    // They have not got them: the preview from before is still there.
    fails = 'early';
    expect(() => tools.preview(second)).toThrow('made to fail');
    expect(tools.read().preview).toBe(first.id);
    fails = '';
    expect(tools.drop()).toMatchObject({ dropped: true, id: first.id });
    expect(force.sheets.world).toBe(worldSheet);
  });

  it('ends with an edit of the rules, which dropping it does not undo', () => {
    const { tools, force, puts } = pageOf();
    tools.preview(accepted(tools, rule('height.default', 12)));
    // What the page does for an edit takes the rules without the preview (main.ts).
    expect(tools.base().sheets.world['height.default']).toBe(10);
    const edited = { world: { ...worldSheet, 'storey.height': 3.4 } };
    force.sheets = edited;
    expect(tools.read()).toMatchObject({ preview: null, sheets: edited });
    expect(tools.drop()).toMatchObject({ dropped: false });
    expect(force.sheets).toBe(edited);
    expect(puts).toEqual(['preview']);
  });

  it('is taken from JSON, and checked again', () => {
    const { tools } = pageOf();
    const proposal = JSON.parse(JSON.stringify(accepted(tools, rule('height.default', 12)))) as {
      edit: { rules: { value: unknown }[] };
    };
    expect(tools.preview(proposal)).toMatchObject({ status: 'previewed', objects: 14 });
    proposal.edit.rules[0]!.value = -1;
    expect(tools.preview(proposal)).toMatchObject({ status: 'rejected', reason: 'invalid' });
    expect(tools.preview('p-1')).toMatchObject({ status: 'rejected', reason: 'invalid' });
  });
});

describe('the comparison of two sets', () => {
  const object = (ref: string, height: number, more: Partial<StyledObject> = {}): StyledObject => ({
    ...{ ref, tile: tileKey(here), class: 'house', at: [7.8, 47.9], asks: [] },
    ...{ values: { height, roofShape: 'flat' } },
    ...more,
  });
  const isA = ({ ref }: StyledObject) => ref === 'a';

  it('is well where only selected objects changed', () => {
    const found = compareSets(
      [object('a', 3), object('b', 4)],
      [object('b', 4), object('a', 5)],
      isA,
    );
    expect(found).toMatchObject({
      ...{ ok: true, selected: 1, looked: { objects: 2, tiles: 1 } },
      inside: { objects: 1, tiles: 1, byProperty: { height: { objects: 1, tiles: 1 } } },
      outside: { objects: 0, tiles: 0, byProperty: {}, sample: [] },
    });
  });

  it('finds a change that was not meant', () => {
    const other = object('b', 4, { values: { height: 4, roofShape: 'hipped' } });
    const found = compareSets([object('a', 3), object('b', 4)], [object('a', 5), other], isA);
    expect(found).toMatchObject({
      ...{ ok: false, inside: { objects: 1 } },
      outside: {
        ...{ objects: 1, byProperty: { roofShape: { objects: 1, tiles: 1 } } },
        sample: [{ ref: 'b', changed: ['roofShape'], before: { roofShape: 'flat' } }],
      },
    });
  });

  it('takes two outlines of one ref for two', () => {
    const two = [object('b', 4), object('b', 9)];
    expect(compareSets(two, structuredClone(two), isA)).toMatchObject({
      ...{ ok: true, looked: { objects: 2, tiles: 1 }, selected: 0 },
    });
    expect(compareSets(two, [object('b', 4), object('b', 7)], isA)).toMatchObject({
      outside: { objects: 1, sample: [{ before: { height: 9 }, after: { height: 7 } }] },
    });
    // One of them alone is meant.
    const isLow = ({ values }: StyledObject) => values.height === 4;
    expect(compareSets(two, [object('b', 5), object('b', 7)], isLow)).toMatchObject({
      ...{ ok: false, selected: 1, inside: { objects: 1 }, outside: { objects: 1 } },
    });
  });

  it('finds an object that is in one of them alone, and tells tiles apart', () => {
    const there = object('b', 4, { tile: tileKey(beside) });
    expect(compareSets([object('b', 4)], [object('b', 4), there], isA)).toMatchObject({
      outside: {
        ...{ objects: 1, sample: [{ tile: tileKey(beside), changed: ['there'], before: null }] },
      },
    });
    expect(compareSets([object('b', 4), there], [object('b', 4)], isA)).toMatchObject({
      outside: { objects: 1, sample: [{ changed: ['there'], after: null }] },
    });
  });
});

describe('the comparison of a proposal', () => {
  it('is well for a rule whose own objects alone change', () => {
    const { tools, puts } = pageOf();
    const found = tools.compare(accepted(tools, rule('height.default', 12)));
    expect(found).toMatchObject({
      ...{ status: 'compared', ok: true, selection: 'asks', selected: 14 },
      ...{ inside: { objects: 14 }, outside: { objects: 0 } },
      // It could not be otherwise, and it says so.
      ...{ canFail: false, note: expect.stringContaining('select') as string },
    });
    expect(puts).toEqual([]);
    isPlain(found);
    // Parts take their height from the storeys too, and so ask the rule that does not win on them.
    const storeys = tools.compare(accepted(tools, rule('storey.height', 3.4)));
    expect(storeys).toMatchObject({ ok: true, inside: { objects: 14 } });
  });

  it('finds what changes beside the objects that the proposal names', () => {
    const { tools } = pageOf();
    const compare = (select: object) =>
      tools.compare(accepted(tools, { ...rule('height.default', 12), select }));
    expect(compare({ refs: ['osm:way/100', 'osm:way/101'] })).toMatchObject({
      ...{ ok: false, selection: 'select', selected: 2, canFail: true },
      ...{ inside: { objects: 1 }, outside: { objects: 13 } },
    });
    expect(compare({ refs: ['osm:way/100'] })).not.toHaveProperty('note');
    // Those that are residential and no more are changed too.
    const houses = compare({ classes: ['house'] });
    expect(houses).toMatchObject({ ok: false, inside: { objects: 7 }, outside: { objects: 7 } });
    if (houses.status !== 'compared') throw new Error();
    expect(new Set(houses.outside.sample.map((object) => object.class))).toEqual(
      new Set(['residential']),
    );
    expect(compare({ classes: ['house', 'residential'] })).toMatchObject({ ok: true });
  });

  it('finds the building that a patch file of the same name no longer patches', () => {
    const { tools } = pageOf({ world: worldSheet }, patched(here, { 8: { height: 14 } }));
    const file = patchFile(0, { height: 20 }, { id: 'test' });
    expect(tools.compare(accepted(tools, file))).toMatchObject({
      ...{ ok: false, selection: 'refs', selected: 1, canFail: true, inside: { objects: 1 } },
      outside: {
        ...{ objects: 1, sample: [{ ref: 'osm:way/108', before: { height: 14 } }] },
      },
    });
    const own = patchFile(0, { height: 20 });
    expect(tools.compare(accepted(tools, own))).toMatchObject({ ok: true });
  });

  it('is against the rules in force, whatever is previewed', () => {
    const { tools } = pageOf();
    const proposal = accepted(tools, rule('height.default', 12));
    const before = tools.compare(proposal);
    tools.preview(accepted(tools, rule('height.default', 30)));
    expect(tools.compare(proposal)).toEqual(before);
  });
});

describe('a rule for lanes', () => {
  /** Streets by the houses of these numbers, as a near detail tells them. */
  const lane = (i: number, rule: LaneRule, more: Partial<LaneStreet> = {}): LaneStreet => {
    const [lon, lat] = placeOf(here, i);
    return {
      ...{ ref: `osm:way/${7000 + i}`, class: 'primary', at: [lon, lat] },
      ...{ oneWay: true, rule, lanes: 2, ...more },
    };
  };
  const past = placeOf(beside, 0);
  const streets = [
    lane(0, 'lanes.primary.one-way'),
    lane(1, 'lanes.primary.one-way'),
    // Another part of that street, where it is two-way.
    lane(1, 'lanes.primary.two-way', { oneWay: false }),
    lane(3, 'lanes.minor.two-way', { class: 'residential', oneWay: false }),
    // Read past the edge: the tile beside is to tell it.
    lane(4, 'lanes.primary.one-way', { at: [past[0], past[1]] }),
  ];
  const page = (region?: Region) =>
    pageOf({ world: worldSheet, ...(region && { region }) }, undefined, streets);
  const note = expect.stringMatching(
    /near details alone: 1 of the 2 zoom-14 tiles held have one\. A street whose middle is in a tile without one is not counted/,
  ) as string;

  it('is asked where it wins, of the streets of the near details', () => {
    const { tools } = page(oldTown({ 'lanes.primary.one-way': 3 }));
    const found = tools.where('lanes.primary.one-way');
    expect(found).toMatchObject({
      ...{ settings: { world: null, region: { value: 3 } }, won: 2, read: 2, coarse: [], note },
      tiles: [{ tile: '14/8549/5695', won: 2, read: 2, scopes: { 'old town': 1, world: 1 } }],
    });
    expect(found.tiles[0]!.sample).toEqual(
      [
        { ...streets[0], class: 'street:primary', value: '3 one way', scope: 'old town' },
        { ...streets[1], class: 'street:primary', value: '2 one way', scope: 'world' },
      ].map(({ ref, class: kind, at, value, scope }) => ({ ref, class: kind, at, value, scope })),
    );
    isPlain(found);
    expect(tools.where('lanes.minor.two-way').tiles[0]!.sample[0]!.value).toBe('1 a direction');
    expect(tools.where('lanes.motorway')).toMatchObject({ won: 0, tiles: [], note });
    expect(tools.where('height.default')).not.toHaveProperty('note');
  });

  it('is proposed with a count that the importer reads, and with examples', () => {
    const { tools } = page();
    const problems = (rule: LaneRule, value: unknown, examples?: object) =>
      refused(tools, { rules: [{ rule, value, ...(examples && { examples }) }] });
    for (const value of [0, 17, 1.5, '2', { 2: 1 }])
      expect(problems('lanes.primary.one-way', value)).toMatchObject([{ code: 'schema' }]);
    expect(
      problems('lanes.primary.one-way', 3, {
        match: ['osm:way/7001', 'osm:way/7003', 'osm:way/7004'],
        noMatch: ['osm:way/7000', 'osm:way/7003'],
      }),
    ).toMatchObject([
      { code: 'match', ref: 'osm:way/7003' },
      { code: 'example-not-here', ref: 'osm:way/7004' },
      { code: 'noMatch', ref: 'osm:way/7000' },
    ]);
    const examples = { match: ['osm:way/7001'], noMatch: ['osm:way/7003'] };
    accepted(tools, rule('lanes.primary.one-way', 3, { examples }));
    accepted(tools, rule('lanes.minor.two-way', 'shared'));
  });

  it('is previewed and dropped: what changes is counted by streets', () => {
    const { tools, force } = page();
    const before = structuredClone(tools.read());
    const proposal = accepted(tools, rule('lanes.primary.one-way', 3));
    const preview = tools.preview(proposal);
    expect(preview).toMatchObject({
      ...{ status: 'previewed', looked: { objects: 60, tiles: 2 }, objects: 2, tiles: 1, note },
      byProperty: { lanes: { objects: 2, tiles: 1 } },
    });
    expect((preview as { sample: object[] }).sample[0]).toMatchObject({
      ...{ ref: 'osm:way/7000', class: 'street:primary', changed: ['lanes'] },
      ...{ before: { lanes: 2 }, after: { lanes: 3 } },
    });
    isPlain(preview);
    expect(tools.where('lanes.primary.one-way')).toMatchObject({
      ...{ preview: proposal.id, settings: { world: 3 } },
    });
    tools.drop();
    expect(tools.read()).toEqual(before);
    expect(force.sheets.world).not.toHaveProperty(['lanes.primary.one-way']);
    // What the table says already changes no street, and taking away what is not set neither.
    for (const value of [2, null])
      expect(tools.preview(accepted(tools, rule('lanes.primary.one-way', value)))).toMatchObject({
        objects: 0,
      });
  });

  it('is compared: a street that was not meant is found', () => {
    const { tools } = page();
    const compare = (select?: object) =>
      tools.compare(
        accepted(tools, { ...rule('lanes.primary.one-way', 3), ...(select && { select }) }),
      );
    expect(compare()).toMatchObject({
      ok: true,
      canFail: false,
      selected: 2,
      inside: { objects: 2 },
    });
    expect((compare() as { note: string }).note).toMatch(/ok says nothing.*near details alone/s);
    expect(compare({ classes: ['street:primary'] })).toMatchObject({
      ok: true,
      canFail: true,
      note,
    });
    // The class of a street is not that of a house by it.
    for (const select of [{ refs: ['osm:way/7000'] }, { classes: ['primary', 'house'] }])
      expect(compare(select)).toMatchObject({ ok: false, canFail: true });
    expect(compare({ refs: ['osm:way/7000'] })).toMatchObject({
      outside: { objects: 1, sample: [{ ref: 'osm:way/7001', changed: ['lanes'] }] },
    });
  });
});

describe('a region that is called like the world sheet', () => {
  it('is told from it, and is edited by the name that is read', () => {
    const region = { ...oldTown({ 'height.default': 7 }), name: 'world' };
    const { tools, force } = pageOf({ world: worldSheet, region });
    const { name } = tools.read().sheets.region!;
    expect(name).not.toBe('world');
    const where = tools.where('height.default');
    expect(where.settings).toEqual({ world: 10, region: { name, value: 7 } });
    const scopes = where.tiles.map(({ scopes }) => scopes);
    expect(scopes.some((of) => of.world && of[name])).toBe(true);
    tools.preview(accepted(tools, { ...rule('height.default', 9), scope: name }));
    expect(force.sheets).toMatchObject({
      world: { 'height.default': 10 },
      region: { sheet: { 'height.default': 9 } },
    });
  });
});

describe('what near details lack', () => {
  type Near = NonNullable<HeldTile['near']>;
  const built = (...errors: string[]): Near => ({ state: 'built', errors });
  /** Tools over two tiles whose near details stand as they are set to. */
  const page = (...near: (Near | undefined)[]) => {
    const { held, force } = pageOf();
    const tiles = [here, beside].map(tileKey);
    const tools = agentTools({
      inForce: () => ({ ...force }),
      held: () =>
        held().map((one) => {
          const at = near[tiles.indexOf(tileKey(one.tile))];
          return { ...one, ...(at && { near: at }) };
        }),
      put: (sheets, patches) => void Object.assign(force, { sheets, patches }),
    });
    return { tools, near };
  };

  it('is told by tile, with the layers and the first line of what went wrong', () => {
    const { tools } = page(
      built(
        'import: car parks left out after import_failed: TypeError: no such lane     at f (a.ts:1)',
        'streets: kerbs: x',
        'streets: parking: y',
      ),
      { state: 'failed', errors: ['no answer for 60 s'] },
    );
    const { nearDetail } = tools.where('height.default');
    expect(nearDetail).toEqual({
      ...{ built: 1, awaited: 0 },
      lacking: [
        {
          ...{ tile: tileKey(here), layers: ['car parks', 'streets'] },
          error: 'import: car parks left out after import_failed: TypeError: no such lane',
        },
        { tile: tileKey(beside), layers: ['all'], error: 'no answer for 60 s' },
      ],
    });
    isPlain(nearDetail);
  });

  it('is not known of a proposal before it is previewed: each is awaited, once', () => {
    const { tools } = page(built('trees: x'), { state: 'failed', errors: ['no answer'] });
    const compared = tools.compare(accepted(tools, rule('height.default', 17)));
    expect(compared).toMatchObject({
      nearDetail: { built: 0, awaited: 2, lacking: [], lost: [] },
    });
  });

  it('is held against a proposal only of what was there before', () => {
    const { tools, near } = page(built('trees: x'), undefined);
    const proposal = accepted(tools, rule('height.default', 17));
    tools.preview(proposal);
    // The second one comes into view while the preview is on.
    Object.assign(near, [built('trees: x', 'rail: y'), built('water: z')]);
    const compared = tools.compare(proposal);
    expect(compared).toMatchObject({
      ok: false,
      nearDetail: {
        lacking: [{ layers: ['trees', 'rail'] }, { layers: ['water'] }],
        lost: [{ tile: tileKey(here), layers: ['rail'], error: 'rail: y' }],
        note: expect.stringMatching(/^Of 1 of those/) as string,
      },
    });
    isPlain(compared);
    // Another preview in its place is held against the same.
    const other = accepted(tools, rule('height.default', 18));
    tools.preview(other);
    expect(tools.compare(other)).toMatchObject({ ok: false, nearDetail: { lost: [{}] } });
    near[0] = built('trees: x');
    expect(tools.compare(other)).toMatchObject({ ok: true, canFail: true });
  });
});

describe('what is proposed', () => {
  it('is patches or rules, and refused if it is both', () => {
    const { tools } = pageOf();
    const both = { ...patchFile(0, { height: 14 }), ...rule('height.default', 12) };
    expect(refused(tools, both)).toMatchObject([{ path: 'rules' }]);
    expect(refused(tools, { ...patchFile(0, { height: 14 }), scope: 'world' })).toMatchObject([
      { path: 'scope' },
    ]);
    // What `read` gives of a file can be proposed as it is.
    tools.preview(accepted(tools, { ...patchFile(0, { height: 14 }), count: 1 }));
  });

  it('is no longer than a patch file that is dropped may be', () => {
    const { tools } = pageOf();
    const file = patchFile(0, { height: 14 });
    const [patch] = file.patches;
    const long = { ...file, patches: [{ ...patch, evidence: 'x'.repeat(4e6) }] };
    expect(refused(tools, long)).toMatchObject([{ message: expect.stringMatching(/4 MB/) }]);
    // In bytes, as a file is measured.
    const wide = { ...file, patches: [{ ...patch, evidence: '\u00e4'.repeat(2.1e6) }] };
    expect(refused(tools, wide)).toMatchObject([{ message: expect.stringMatching(/4 MB/) }]);
    accepted(tools, { ...file, patches: [{ ...patch, evidence: 'x'.repeat(3e6) }] });
  });
});

describe('the panel', () => {
  it('shows the values of a rule sheet as text, whoever wrote it', () => {
    const text = '"/><img src=x onerror=alert(1)>' as never;
    const sheet = { 'roof.shape': { flat: text }, 'height.default': text, 'storey.height': text };
    for (const sheets of [
      { world: { ...worldSheet, ...sheet } },
      { world: worldSheet, region: { ...oldTown(sheet), name: text } },
    ]) {
      const state = { editing: 'region', mode: 'view', sheets };
      const html = rulesSection({ state } as unknown as PanelApp).html(undefined as never);
      expect(html).not.toContain('<img');
      expect(html.split('&lt;img').length - 1).toBeGreaterThanOrEqual(3);
    }
  });

  it('says of an edit of lanes what is built for it, and gives no time that leaves that out', () => {
    const line = (tiles: number, streets: number) => {
      const lastChange = {
        ...{ buildings: 3 * tiles, tiles, inPlace: 0, layers: 0, kept: 5, ms: 1200 },
        nearWhole: { streets },
      };
      const app = { state: { mode: 'view' }, view: { split: 0.5 } } as PanelApp;
      return changeSection(app).html({ lastChange } as never);
    };
    expect(line(0, 1)).toMatch(/left alone\. The near detail of 1 tile is built anew, for other/);
    expect(line(2, 2)).toMatch(/Redrawn in 1\.20 s\. The near detail of 2 tiles is/);
    expect(line(2, 0)).toMatch(/Redrawn in 1\.20 s\.<\/p>/);
  });

  it('says in a line that a preview is on, until it is dropped or an edit ends it', () => {
    const { tools, force } = pageOf();
    const line = () => previewSection(() => tools.previewed()).html(undefined as never);
    expect(line()).toBe('');
    const proposal = accepted(tools, rule('height.default', 12));
    tools.preview(proposal);
    expect(line()).toMatch(new RegExp(`^<p.*preview.*${proposal.id}.*</p>$`));
    tools.drop();
    expect(line()).toBe('');
    tools.preview(proposal);
    force.sheets = { world: { ...worldSheet, 'height.default': 9 } };
    expect(line()).toBe('');
  });
});
