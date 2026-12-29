// Prototype (not for main): what an agent asks of the rules and proposes to them (dev/globe/tools.ts), on
// made-up tiles, without a page. What a preview does to a page is tested in globe-edit.test.ts.
import { describe, expect, it } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import { tileFrame, tileKey, type TileId } from '../../dev/globe/overture';
import type { PatchSet } from '../../dev/globe/patches';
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
function pageOf(sheets: Sheets = { world: worldSheet }, patches?: PatchSet) {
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
    const uses = usesOf(frame, picks, ruling, {});
    return { tile, level: 'L1', drawn, rebuilding: false, uses, picks };
  };
  const held = (): HeldTile[] => {
    const [first, second] = [zoom14(here, 48, true), zoom14(beside, 8, false)];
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
  it('is counted and sampled by tile, from the records', () => {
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
      ...{ objects: 1, tiles: 1, notHere: ['osm:way/9'] },
      sample: [{ ref: 'osm:way/100', after: { height: 14, roofShape: 'flat' } }],
    });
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
      ...{ ok: false, selection: 'select', selected: 2 },
      ...{ inside: { objects: 1 }, outside: { objects: 13 } },
    });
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
      ...{ ok: false, selection: 'refs', selected: 1, inside: { objects: 1 } },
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
