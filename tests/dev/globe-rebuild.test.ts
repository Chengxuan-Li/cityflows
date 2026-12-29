// Prototype (not for main): what an edit of the rules or of the patches rebuilds: which tiles it can
// reach by their records, which of their buildings are drawn otherwise, and how those are put in place.
import { describe, expect, it } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import { heldBoxes, townOf, townUses } from '../../dev/globe/coarse';
import { tileFrame, tileKey, type TileId } from '../../dev/globe/overture';
import type { PatchValues } from '../../dev/globe/patches';
import {
  changeOf,
  changedBy,
  drawnBy,
  joinUses,
  reachOf,
  tilesReached,
  usesOf,
} from '../../dev/globe/rebuild';
import {
  worldSheet,
  type Property,
  type Region,
  type Ruling,
  type Sheet,
  type Sheets,
} from '../../dev/globe/sheets';
import { patched, placeOf, street } from './globe-street';

const here = { z: 14, x: 8549, y: 5695 },
  far = { z: 14, x: 8203, y: 5450 };
const frame = tileFrame(here);
const world: Sheets = { world: worldSheet };
const withRule = <K extends Property>(rule: K, value: Sheet[K]): Sheets => ({
  world: { ...worldSheet, [rule]: value },
});
/** A square round the building of a number. */
const regionAt = (i: number, sheet: Partial<Sheet>, reach = 0.0004): Region => {
  const [lon, lat] = placeOf(here, i);
  return {
    name: 'old town',
    polygon: [
      [lon - reach, lat - reach],
      [lon + reach, lat - reach],
      [lon + reach, lat + reach],
      [lon - reach, lat + reach],
    ],
    sheet,
  };
};
const patchesOf = (sets: Record<number, PatchValues>, tile: TileId = here) =>
  patched(here, sets).at(tile).patches;

const assembled = ({ sheets, patches }: Ruling, own = street(here)) =>
  assembleBuildings(frame, own, [], sheets, patches);
const madeBy = (ruling: Ruling, own = street(here)) => {
  const { picks } = assembled(ruling, own);
  return { picks, uses: usesOf(frame, picks, ruling, { view: '1' }) };
};
const ruleOf = (uses: ReturnType<typeof usesOf>, rule: Property, scope = 'world') =>
  uses.rules.find((own) => own.rule === rule && own.scope === scope);

describe('the record of what a tile used', () => {
  it('names the scopes, the classes, and each rule with its version and how often it won', () => {
    const region = regionAt(0, { 'height.default': 7 });
    const { uses } = madeBy({ sheets: { ...world, region } });
    expect(uses.scopes).toEqual({ 'old town': 1, world: 47 });
    expect(uses.classes).toEqual({ apartments: 6, garage: 6, house: 24, shed: 6, residential: 6 });
    // One of the houses without a height stands in the region; six flats and no others have a colour.
    expect(ruleOf(uses, 'height.default')).toMatchObject({ won: 11, read: 11 });
    expect(ruleOf(uses, 'height.default', 'old town')).toMatchObject({ won: 1, read: 1 });
    expect(ruleOf(uses, 'storey.height')).toMatchObject({ won: 12, read: 12 });
    expect(ruleOf(uses, 'height.outbuilding')).toMatchObject({ won: 6, read: 6 });
    expect(ruleOf(uses, 'wall.colour')).toMatchObject({ won: 0, read: 42 });
    expect(uses.generators).toEqual({ view: '1' });
  });

  it('gives a rule another version by its value and by nothing else', () => {
    const version = (sheets: Sheets, rule: Property) =>
      ruleOf(madeBy({ sheets }).uses, rule)!.version;
    const taller = withRule('height.default', 12);
    expect(version(taller, 'height.default')).not.toBe(version(world, 'height.default'));
    expect(version(taller, 'storey.height')).toBe(version(world, 'storey.height'));
  });

  it('counts a rule that a patch wins over as read, and not as won', () => {
    const { uses } = madeBy({ sheets: world, patches: patchesOf({ 0: { height: 14 } }) });
    expect(ruleOf(uses, 'height.default')).toMatchObject({ won: 11, read: 12 });
  });

  it('counts the parts that a rule gives their height', () => {
    // Flats with a height, one part of which has floors alone: the building asks no rule for a height.
    const own = street(here, { count: 6 });
    own.buildings = own.buildings.slice(5);
    own.buildings[0]!.props.height = 20;
    const { uses, picks } = madeBy({ sheets: world }, own);
    expect(picks[0]).toMatchObject({ parts: 2, partFloors: 1 });
    expect(ruleOf(uses, 'storey.height')).toMatchObject({ won: 0, read: 1 });
  });
});

describe('the tiles an edit can reach', () => {
  const { uses } = madeBy({ sheets: world });
  const reach = (sheets: Sheets, patches?: Ruling['patches'], from = uses, tile = here) =>
    reachOf(from, tile, { sheets, patches });

  it('none by the same rules', () => expect(reach(structuredClone(world))).toBe('none'));

  it('a rule reaches those alone that have its class', () => {
    const garages = withRule('height.outbuilding', 2);
    expect(reach(garages)).toBe('object');
    const own = street(here);
    own.buildings = own.buildings.filter(({ props }) => props.class !== 'garage');
    expect(reach(garages, undefined, madeBy({ sheets: world }, own).uses)).toBe('none');
  });

  it('a rule of a region reaches those alone that have something in it', () => {
    const region = regionAt(0, { 'height.default': 7 });
    const { uses: inside } = madeBy({ sheets: { ...world, region } });
    const edited = { ...world, region: { ...region, sheet: { 'height.default': 6 } } };
    expect(reach(edited, undefined, inside)).toBe('object');
    // It has nothing in it but a garage's ground: another rule there changes nothing.
    const garage = regionAt(2, { 'height.default': 7 });
    const { uses: other } = madeBy({ sheets: { ...world, region: garage } });
    const same = { ...world, region: { ...garage, sheet: { 'height.default': 6 } } };
    expect(reach(same, undefined, other)).toBe('none');
  });

  it('a rule that a region gets, or no longer has, reaches what stands in it', () => {
    const bare = { ...world, region: regionAt(0, {}) },
      ruled = { ...world, region: regionAt(0, { 'height.default': 7 }) };
    expect(reach(ruled, undefined, madeBy({ sheets: bare }).uses)).toBe('object');
    expect(reach(bare, undefined, madeBy({ sheets: ruled }).uses)).toBe('object');
  });

  it('an outline reaches the ground it is drawn on, and no tile it does not touch', () => {
    const region = regionAt(0, {});
    expect(reach({ ...world, region })).toBe('tile');
    const { uses: drawn } = madeBy({ sheets: { ...world, region } });
    expect(reach(world, undefined, drawn)).toBe('tile');
    expect(reach({ ...world, region: { ...region, name: 'other' } }, undefined, drawn)).not.toBe(
      'tile',
    );
    expect(reach({ ...world, region }, undefined, uses, far)).toBe('none');
  });

  it('what only paints is told apart', () => {
    expect(reach(withRule('wall.colour', { '#cc8844': 1 }))).toBe('paint');
    expect(reach(world, patchesOf({ 1: { wallColour: '#ffffff' } }))).toBe('paint');
    expect(reach(world, patchesOf({ 1: { height: 5 } }))).toBe('object');
    // The rule for the ground of coarse tiles is read by no building.
    expect(reach(withRule('urban.built-missing', 0.4))).toBe('none');
  });

  it('are listed by their records alone', () => {
    const tiles = [
      { name: 'a', tile: here, uses },
      { name: 'b', tile: far, uses: usesOf(tileFrame(far), [], { sheets: world }, {}) },
    ];
    const edit = { sheets: withRule('storey.height', 3.4) };
    expect(tilesReached(tiles, () => edit)).toEqual(new Map([['a', 'object']]));
  });
});

describe('the record of a coarse tile', () => {
  const over = { z: 12, x: here.x >> 2, y: here.y >> 2 };
  const at = tileFrame(over);
  const town = (sheets: Sheets) => {
    const uses = usesOf(at, [], { sheets }, {});
    return joinUses(uses, ...townUses(at, townOf(at, street(here).buildings, sheets), sheets));
  };

  it('has what its towns asked of the rules', () => {
    const uses = town(world);
    expect(uses.classes.house).toBeGreaterThan(0);
    expect(reachOf(uses, over, { sheets: withRule('height.default', 12) })).toBe('object');
    expect(reachOf(uses, over, { sheets: withRule('roof.colour', { '#112233': 1 }) })).toBe(
      'paint',
    );
    expect(reachOf(uses, over, { sheets: withRule('urban.built-missing', 0.4) })).toBe('none');
  });

  it('has its boxes too, small ones that are not drawn among them', () => {
    const own = street(here, { count: 3 });
    const held = (sheets: Sheets) =>
      heldBoxes(at, (tile) => (tileKey(tile) === tileKey(here) ? own : undefined), sheets).uses;
    const uses = joinUses(usesOf(at, [], { sheets: world }, {}), ...held(world));
    expect(uses.classes).toEqual({ house: 2, garage: 1 });
    expect(reachOf(uses, over, { sheets: withRule('height.outbuilding', 30) })).toBe('object');
  });
});

describe('the objects an edit changes', () => {
  /** Whatever of a building makes its geometry, as the generators get it. */
  const shapes = (ruling: Ruling) =>
    assembled(ruling).features.map((feature) =>
      JSON.stringify({
        ...feature,
        ...{ colour: undefined, material: undefined },
        roof: { ...feature.roof, colour: undefined },
      }),
    );
  const edits: Record<string, Ruling> = {
    'a taller default': { sheets: withRule('height.default', 13) },
    'taller storeys': { sheets: withRule('storey.height', 3.3) },
    'lower outbuildings': { sheets: withRule('height.outbuilding', 2) },
    'other roofs': { sheets: withRule('roof.shape', { hipped: 1 }) },
    'flat from a smaller size up': { sheets: withRule('roof.flat-above-m2', 150) },
    'a region': { sheets: { ...world, region: regionAt(13, { 'storey.height': 4 }, 0.002) } },
    'a patched roof': { sheets: world, patches: patchesOf({ 3: { roofShape: 'pyramidal' } }) },
    'patched floors': { sheets: world, patches: patchesOf({ 0: { levels: 3 } }) },
    colours: { sheets: withRule('wall.colour', { '#cc8844': 1 }) },
    'a height as the rule has it': { sheets: world, patches: patchesOf({ 0: { height: 10 } }) },
  };
  const before: Ruling = { sheets: world };
  for (const [name, after] of Object.entries(edits))
    it(`${name}: exactly those whose geometry is another`, () => {
      const { picks } = madeBy(before);
      const was = shapes(before);
      const truly = shapes(after).flatMap((shape, i) => (shape === was[i] ? [] : [picks[i]!.ref]));
      const found = changedBy(picks, drawnBy(frame, picks, after));
      expect(found.map((i) => picks[i]!.ref)).toEqual(truly);
      // And no tile with such a building is passed over by its record.
      if (truly.length)
        expect(reachOf(usesOf(frame, picks, before, {}), here, after)).toBe(
          name === 'a region' ? 'tile' : 'object',
        );
    });

  it("a rule of a region that is called like the world sheet is not the world's", () => {
    const named = (sheet: Partial<Sheet>): Ruling => ({
      sheets: { ...world, region: { ...regionAt(13, sheet, 0.002), name: 'world' } },
    });
    const before = named({ 'height.default': 12 });
    const { picks } = madeBy(before);
    const uses = usesOf(frame, picks, before, {});
    expect(reachOf(uses, here, before)).toBe('none');
    expect(reachOf(uses, here, named({ 'height.default': 14 }))).toBe('object');
    // Its own rule taken away: the world's holds, which is another value.
    expect(reachOf(uses, here, named({}))).toBe('object');
  });

  it('an edit that changes no resolved style changes no object', () => {
    const { picks, uses } = madeBy(before);
    const same = edits['a height as the rule has it']!;
    expect(reachOf(uses, here, same)).toBe('object');
    expect(changedBy(picks, drawnBy(frame, picks, same))).toEqual([]);
  });

  it('decides what a held tile is given: nothing, those buildings, or all', () => {
    const { picks, uses } = madeBy(before);
    const change = (after: Ruling, held: Parameters<typeof changeOf>[1] = { uses, picks }) =>
      changeOf(frame, held, after);
    expect(change(before)).toBe('none');
    expect(change(edits.colours!)).toBe('none');
    expect(change(edits['a height as the rule has it']!)).toBe('none');
    expect(change(edits['patched floors']!)).toEqual([0]);
    expect(change(edits['a region']!)).toBe('tile');
    // A coarse tile does not tell its buildings, and one without a record tells nothing.
    expect(change(edits['patched floors']!, { uses })).toBe('tile');
    expect(change(before, { picks })).toBe('tile');
    // Nothing stands in a tile without buildings, whatever is patched near it.
    const none = madeBy(before, { buildings: [], parts: [] });
    expect(change(edits['patched floors']!, none)).toBe('none');
  });

  it('says why again, as the tile would be told by the worker', () => {
    const { picks } = madeBy(before);
    const after = edits['a taller default']!;
    const now = drawnBy(frame, picks, after);
    const made = madeBy(after).picks;
    expect(now.map(({ drawn, why }) => ({ drawn, why }))).toEqual(
      made.map(({ drawn, why }) => ({ drawn, why })),
    );
  });

  it('a building whose colours alone change counts where its colours are in its mesh', () => {
    const { picks } = madeBy(before);
    const now = drawnBy(frame, picks, edits.colours!);
    expect(changedBy(picks, now)).toEqual([]);
    expect(changedBy(picks, now, true).length).toBe(42);
  });
});
