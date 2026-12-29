// Prototype (not for main): what an edit rebuilds of a near detail (dev/globe/near-rebuild.ts): the
// blocks and the layers it says, and nothing else of the tile is drawn otherwise.
import { describe, expect, it } from 'vitest';
import { town } from './globe-town';
import { assembleBuildings } from '../../dev/globe/assemble';
import { buildDetail, detailLayers, type DetailPart } from '../../dev/globe/detail';
import { isOf, makes, nearEdit, nearUses, secondsOf } from '../../dev/globe/near-rebuild';
import {
  EXTENT,
  tileFrame,
  unitToLonLat,
  type RawFeature,
  type Unit,
} from '../../dev/globe/overture';
import { patchSet, readPatchFile, type PatchValues } from '../../dev/globe/patches';
import {
  worldSheet,
  type Property,
  type Ruling,
  type Sheet,
  type Sheets,
} from '../../dev/globe/sheets';

const here = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(here);
const at = (x: number, y: number): Unit => [here.x * EXTENT + x, here.y * EXTENT + y];
const world: Sheets = { world: worldSheet };
const withRule = <K extends Property>(rule: K, value: Sheet[K]): Sheets => ({
  world: { ...worldSheet, [rule]: value },
});
const osm = (record: string) =>
  JSON.stringify([{ property: '', dataset: 'OpenStreetMap', record_id: `${record}@1` }]);

/** The town, whose flats (`w200` and on, in the east) say nothing of their height; with a mast on a
 * roof and a covered footbridge through one if `tops`. */
function place(tops: boolean, rows: readonly RawFeature[] = []) {
  const made = town(here);
  for (const { id, props } of made.own.buildings)
    if (/^gers-w2/.test(id)) {
      delete props.height;
      delete props.num_floors;
    }
  if (tops) {
    const mast: RawFeature = {
      ...{ id: 'gers-n900', type: 1, crosses: false, geometry: [[at(2250, 1716)]] },
      props: {
        sources: osm('n900'),
        source_tags: JSON.stringify({ man_made: 'mast', height: '6' }),
      },
    };
    made.facts.infrastructure.push(mast);
    const ends = [at(2100, 1716), at(2340, 1716)];
    made.facts.segments.push({
      ...{ id: 'gers-w910', type: 2, crosses: false, geometry: [ends] },
      props: {
        ...{ sources: osm('w910'), subtype: 'road', class: 'footway' },
        road_flags: JSON.stringify([{ values: ['is_bridge', 'is_covered'] }]),
        level_rules: JSON.stringify([{ value: 1 }]),
        connectors: JSON.stringify(ends.map((_, i) => ({ connector_id: `gers-n91${i}`, at: i }))),
      },
    });
    ends.forEach((end, i) =>
      made.facts.connectors.push({
        ...{ id: `gers-n91${i}`, type: 1, crosses: false, geometry: [[end]] },
        props: { sources: osm(`n91${i}`) },
      }),
    );
  }
  for (const more of rows)
    (more.props.source_tags ? made.facts.infrastructure : made.own.buildings).push(more);
  return made;
}
/** A row of garages that the map does not call so, 6 m deep, from north to south. */
const row = (record: string, y0: number, y1: number, x = 2300): RawFeature => ({
  ...{ id: `gers-${record}`, type: 3, crosses: false },
  geometry: [[at(x, y0), at(x + 16, y0), at(x + 16, y1), at(x, y1)]],
  props: { height: 3, roof_shape: 'flat', sources: osm(record) },
});

const patchesOf = (record: number, x: number, y: number, set: PatchValues) => {
  const { lon, lat } = unitToLonLat(...at(x, y));
  const header = { id: 'a', licence: 'CC0-1.0', credit: 'a', source: 'a', date: '2026-12-01' };
  const patches = [{ ref: `osm:way/${record}`, anchor: [lon, lat], set }];
  return patchSet([readPatchFile(JSON.stringify({ header, patches }))]).round(here).patches;
};

function build(
  tops: boolean,
  ruling: Ruling,
  only?: { layers: DetailPart['name'][]; blocks: number[] },
  rows: readonly RawFeature[] = [],
  outside: readonly RawFeature[] = [],
) {
  const { own, facts, heightAt } = place(tops, rows);
  const { sheets, patches } = ruling;
  const made = assembleBuildings(frame, own, [], sheets, patches);
  const below = { ...here, y: here.y + 1 };
  const beside = assembleBuildings(
    { ...frame, tile: below },
    { buildings: [...outside], parts: [] },
    [],
    sheets,
    patches,
  );
  const { parts, stats } = buildDetail(
    frame,
    facts,
    made.features,
    heightAt,
    {
      layers: only?.layers ?? detailLayers,
      ...(only && { seconds: secondsOf(only) }),
      ...{ cells: 80, landCover: false, crowns: 'kit' as const },
      quarters: only?.blocks ?? [0, 1, 2, 3],
    },
    beside.features,
  );
  expect(stats.errors).toEqual([]);
  const uses = nearUses(frame, made, beside.picks, ruling, true);
  return { parts, picks: made.picks, stats, uses };
}
const nameOf = ({ name, block, rest }: DetailPart) => `${name} ${block}${rest ? ' rest' : ''}`;
/** A block's buildings have its built density with them (job-detail.ts sends none with an edit). */
const densities = (parts: readonly DetailPart[]) => parts.flatMap(({ density }) => density ?? []);
/** What a part draws, as text. */
const bytesOf = ({ layer, place: spot }: DetailPart) =>
  JSON.stringify([
    layer.objects,
    layer.geometries,
    layer.materials,
    layer.refs,
    spot,
    layer.buffers.map((buffer) => Buffer.from(buffer).toString('base64')),
  ]);

describe('of a layer in two parts', () => {
  const edit = {
    layers: ['buildings', 'bridges', 'decor'] as DetailPart['name'][],
    blocks: [0, 2],
  };

  it('an edit makes the one that reads the buildings', () => {
    expect(secondsOf(edit)).toEqual(['bridges', 'decor']);
    expect(makes(edit, { name: 'buildings', block: 2 })).toBe(true);
    expect(makes(edit, { name: 'buildings', block: 1 })).toBe(false);
    expect(makes(edit, { name: 'decor', block: 0 })).toBe(false);
    expect(makes(edit, { name: 'decor', block: 0, rest: true })).toBe(true);
    expect(makes(edit, { name: 'streets', block: 0, rest: true })).toBe(false);
  });

  it('what failed of the other stands after it', () => {
    const errors = [
      'buildings: balconies: no',
      'bridges: footbridges: no',
      'decor: power lines: no',
      'decor: lamps and signs, meshes: no',
      'streets: kerbs: no',
    ];
    expect(errors.filter((error) => !isOf(edit, error))).toEqual(errors.slice(3));
  });
});

describe.each([
  ['a town', false],
  ['a town with a mast on a roof and a footbridge', true],
])('an edit of %s', (_, tops) => {
  const before = build(tops, { sheets: world });
  const was = new Map(before.parts.map((part) => [nameOf(part), bytesOf(part)]));
  const cases: [string, Ruling, { layers: string[]; blocks: number[] } | undefined][] = [
    [
      'taller where nothing is said',
      { sheets: withRule('height.default', 22) },
      tops
        ? { layers: ['buildings', 'bridges', 'decor'], blocks: [0, 1, 2, 3] }
        : { layers: ['buildings'], blocks: [1] },
    ],
    [
      'a roof by a patch',
      { sheets: world, patches: patchesOf(120, 310, 1830, { roofShape: 'pyramidal' }) },
      tops
        ? { layers: ['buildings', 'bridges', 'decor'], blocks: [0, 1, 2, 3] }
        : { layers: ['buildings'], blocks: [0] },
    ],
    [
      'a colour by a patch',
      { sheets: world, patches: patchesOf(200, 2250, 1716, { wallColour: '#2255cc' }) },
      { layers: ['buildings'], blocks: [1] },
    ],
    [
      'lower garages, which has none without a height',
      { sheets: withRule('height.outbuilding', 2) },
      undefined,
    ],
  ];
  it.each(cases)('%s: is what it says, to the byte', (_, now, expected) => {
    const { uses, stats, picks } = before;
    const edit = nearEdit(
      frame,
      { uses, counts: stats.counts },
      picks,
      () => ({ sheets: world }),
      now,
    );
    expect(edit && { ...edit, blocks: [...edit.blocks].sort() }).toEqual(expected);
    const { parts } = build(tops, now);
    const whole = new Map(parts.map((part) => [nameOf(part), bytesOf(part)]));
    expect(densities(parts)).toEqual(densities(before.parts));
    const anew = edit ? build(tops, now, edit).parts : [];
    const shown = new Map([...was, ...anew.map((part) => [nameOf(part), bytesOf(part)] as const)]);
    expect([...shown.keys()].sort()).toEqual([...whole.keys()].sort());
    for (const [name, bytes] of whole) expect(shown.get(name) === bytes, name).toBe(true);
    // The edit is seen where one was found.
    expect([...whole].some(([name, bytes]) => was.get(name) !== bytes)).toBe(edit !== undefined);
  });

  it.runIf(tops)('moves the mast and the footbridge that a building is under', () => {
    const { parts } = build(tops, { sheets: withRule('height.default', 2) });
    const moved = parts.filter((part) => was.get(nameOf(part)) !== bytesOf(part)).map(nameOf);
    expect(moved.sort()).toEqual(['bridges 1 rest', 'buildings 1', 'decor 1 rest']);
  });

  it('is nothing for a block whose buildings are as they were, whatever the record says', () => {
    const { uses, stats, picks } = before;
    const same = { sheets: world, patches: patchesOf(200, 2250, 1716, { height: 10 }) };
    const edit = nearEdit(
      frame,
      { uses, counts: stats.counts },
      picks,
      () => ({ sheets: world }),
      same,
    );
    expect(edit).toBeUndefined();
  });
});

describe('a building that others are drawn by', () => {
  /** What an edit says, what a build of the whole draws otherwise, and what of that is not said. */
  function compare(
    set: PatchValues,
    [record, x, y]: [number, number, number],
    rows: RawFeature[],
    outside: RawFeature[] = [],
  ) {
    const now = { sheets: world, patches: patchesOf(record, x, y, set) };
    const before = build(false, { sheets: world }, undefined, rows, outside);
    const { uses, picks } = before;
    const edit = nearEdit(
      frame,
      { uses, counts: before.stats.counts },
      picks,
      () => ({ sheets: world }),
      now,
    );
    const was = new Map(before.parts.map((part) => [nameOf(part), bytesOf(part)]));
    const otherwise = build(false, now, undefined, rows, outside)
      .parts.filter((part) => was.get(nameOf(part)) !== bytesOf(part))
      .map(({ name, block }) => ({ name, block }));
    const missed = otherwise.filter(
      ({ name, block }) => !edit?.layers.includes(name) || !edit.blocks.includes(block),
    );
    return { edit, otherwise, missed };
  }
  /** An airport: its terminal, a building of 9 m, has panes and a stand before it. */
  const terminal = [at(2600, 2600), at(2900, 2600), at(2900, 2700), at(2600, 2700)];
  const airside = (record: string, geometry: Unit[], tags: Record<string, string>): RawFeature => ({
    ...{ id: `gers-${record}`, type: geometry.length > 2 ? 3 : 2, crosses: false },
    geometry: [geometry],
    props: { sources: osm(record), source_tags: JSON.stringify(tags) },
  });
  const airport: RawFeature[] = [
    {
      ...{ id: 'gers-w970', type: 3, crosses: false, geometry: [terminal] },
      props: { height: 9, sources: osm('w970') },
    },
    airside('w971', [at(200, 3600), at(3900, 3600)], { aeroway: 'runway', ref: '09/27' }),
    airside('w972', [at(200, 3300), at(3900, 3300)], { aeroway: 'taxiway', ref: 'A' }),
    airside('w973', [at(2500, 2750), at(3100, 2750), at(3100, 3200), at(2500, 3200)], {
      aeroway: 'apron',
    }),
    airside('w974', terminal, { aeroway: 'terminal' }),
    airside('w975', [at(2750, 3300), at(2750, 2760)], { aeroway: 'parking_position', ref: '1' }),
  ];
  it('changes the panes of an airport’s terminal by its height, and not by its colour', () => {
    const taller = compare({ height: 21 }, [970, 2750, 2650], airport);
    expect(taller.otherwise.map(({ name }) => name).sort()).toEqual(['airport', 'buildings']);
    expect(taller.missed).toEqual([]);
    const painted = compare({ wallColour: '#2255cc' }, [970, 2750, 2650], airport);
    expect(painted.missed).toEqual([]);
    expect(painted.edit).toEqual({ layers: ['buildings'], blocks: [3] });
  });

  const rows = [row('w950', 2010, 2047), row('w951', 2047, 2099)];
  it.each<[string, PatchValues]>([
    ['a height', { height: 9 }],
    ['a roof', { roofShape: 'gabled' }],
    ['floors', { levels: 2 }],
  ])('changes a garage that it touches in another block: %s', (_, set) => {
    const { otherwise, missed } = compare(set, [951, 2308, 2073], rows);
    expect(otherwise.map(({ block }) => block).sort()).toEqual([1, 3]);
    expect(missed).toEqual([]);
  });

  it('changes nothing there by its colour, or while it stays one that may be', () => {
    for (const set of [{ wallColour: '#2255cc' }, { height: 3.5 }]) {
      const { edit, missed } = compare(set, [951, 2308, 2073], rows);
      expect(missed).toEqual([]);
      expect(edit).toEqual({ layers: ['buildings'], blocks: [3] });
    }
  });

  it('is known for one beside the tile, whose own buildings no edit touches', () => {
    const edge = [row('w960', 4060, 4096, 2060)],
      outside = [row('w961', 4096, 4140, 2060)];
    const taller = compare({ height: 9 }, [961, 2068, 4120], edge, outside);
    expect(taller.otherwise).toEqual([{ name: 'buildings', block: 3 }]);
    expect(taller.missed).toEqual([]);
    // Any other edit there changes nothing in the tile, which has nothing that reads it.
    expect(compare({ height: 3.5 }, [961, 2068, 4120], edge, outside).edit).toBeUndefined();
  });
});
