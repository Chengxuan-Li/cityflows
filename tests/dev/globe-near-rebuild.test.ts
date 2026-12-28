// Prototype (not for main): what an edit rebuilds of a near detail (dev/globe/near-rebuild.ts): the
// blocks and the layers it says, and nothing else of the tile is drawn otherwise.
import { describe, expect, it } from 'vitest';
import { town } from './globe-town';
import { assembleBuildings } from '../../dev/globe/assemble';
import { buildDetail, detailLayers, type DetailPart } from '../../dev/globe/detail';
import { nearEdit, nearUses } from '../../dev/globe/near-rebuild';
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
function place(tops: boolean) {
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
  return made;
}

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
) {
  const { own, facts, heightAt } = place(tops);
  const { features, picks } = assembleBuildings(frame, own, [], ruling.sheets, ruling.patches);
  const { parts, stats } = buildDetail(frame, facts, features, heightAt, {
    layers: only?.layers ?? detailLayers,
    ...{ cells: 80, landCover: false, crowns: 'kit' as const },
    quarters: only?.blocks ?? [0, 1, 2, 3],
  });
  expect(stats.errors).toEqual([]);
  return { parts, picks, stats, uses: nearUses(frame, picks, [], ruling, true) };
}
const nameOf = ({ name, block, rest }: DetailPart) => `${name} ${block}${rest ? ' rest' : ''}`;
/** The first part of a block has its built density (job-detail.ts sends none with an edit). */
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
    expect(moved.sort()).toEqual(['bridges 1', 'buildings 1', 'decor 1']);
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
