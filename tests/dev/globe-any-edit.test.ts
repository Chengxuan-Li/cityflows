// Prototype (not for main): any edit of the rules and patches on any buildings, by chance: those that are
// not said to change (dev/globe/rebuild.ts, near-rebuild.ts) are drawn as a build of the whole tile by the
// new rules draws them, to the byte, at every level that has buildings of its own.
import { describe, expect, it, vi } from 'vitest';
import './globe-town';
import { assembleBuildings, type TileBuildings } from '../../dev/globe/assemble';
import { buildDetail } from '../../dev/globe/detail';
import { terrainGrid } from '../../dev/globe/ground';
import { rangesOf } from '../../dev/globe/ids';
import { buildingMesh, type Packed } from '../../dev/globe/job-build';
import { nearEdit, nearUses } from '../../dev/globe/near-rebuild';
import { EXTENT, tileFrame, unitToLonLat, type Props, type Unit } from '../../dev/globe/overture';
import { repaint } from '../../dev/globe/palette';
import { patchSet, readPatchFile, type PatchValues } from '../../dev/globe/patches';
import { changedBy, drawnBy, reachOf, usesOf } from '../../dev/globe/rebuild';
import {
  paintKey,
  worldSheet,
  type Region,
  type Ruling,
  type Sheet,
  type Sheets,
} from '../../dev/globe/sheets';
import { createTerrain } from '../../src/render3d/terrain';
import { slope } from './globe-street';

const here = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(here);
const heightAt = slope(here);
const terrain = createTerrain(terrainGrid(frame, heightAt), []);
const at = (x: number, y: number): Unit => [here.x * EXTENT + x, here.y * EXTENT + y];

/** Numbers by chance, the same at each run. */
function chance(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const one = <T>(of: readonly T[]) => of[Math.floor(next() * of.length)]!;
  /** Some of the values that a thing can have. */
  const some = <T extends object>(can: { [K in keyof T]-?: [number, readonly T[K][]] }) =>
    Object.fromEntries(
      Object.entries<[number, readonly unknown[]]>(can).flatMap(([key, [share, values]]) =>
        next() < share ? [[key, one(values)]] : [],
      ),
    ) as Partial<T>;
  return { next, one, some };
}
type Chance = ReturnType<typeof chance>;

const saidBy = ({ some }: Chance) =>
  some<Record<string, string | number>>({
    class: [0.6, ['house', 'garage', 'shed', 'apartments', 'roof', 'church', 'industrial']],
    height: [0.4, [2.5, 3, 4, 9, 20]],
    num_floors: [0.4, [1, 2, 5]],
    roof_shape: [0.4, ['flat', 'gabled', 'dome', 'skillion', 'pyramidal']],
    roof_height: [0.35, [0.3, 2, 2.04, 4]],
    roof_material: [0.35, ['roof_tiles', 'metal', 'slate', 'concrete']],
    roof_color: [0.1, ['#aa3322']],
    facade_color: [0.2, ['#ff0000']],
    facade_material: [0.2, ['brick', 'glass']],
    min_height: [0.1, [2]],
  }) as Props;
const patchBy = ({ some }: Chance): PatchValues => {
  const set = some<Required<PatchValues>>({
    height: [0.3, [3, 5, 9, 9.04, 14]],
    levels: [0.3, [1, 2, 3]],
    roofShape: [0.35, ['flat', 'gabled', 'hipped', 'pyramidal']],
    roofHeight: [0.3, [0.3, 2, 2.04, 3]],
    roofColour: [0.1, ['#aa3322']],
    wallColour: [0.15, ['#ff0000', '#123456']],
    wallMaterial: [0.1, ['brick', 'glass']],
  });
  return Object.keys(set).length ? set : { roofShape: 'flat' };
};
const rulesBy = ({ some }: Chance): Partial<Sheet> =>
  some<Sheet>({
    'height.default': [0.25, [3, 8, 12]],
    'height.outbuilding': [0.25, [2, 4]],
    'storey.height': [0.25, [3, 3.5]],
    'roof.shape': [0.25, [{ flat: 1 }, { gabled: 1 }, { flat: 0.3, gabled: 0.7 }]],
    'roof.flat-above-m2': [0.25, [50, 120, 600]],
    'wall.colour': [0.2, [{ '#00ff00': 1 }]],
  } as never);

/** Buildings: a place and a size in units, and what is said of them. Of the near detail's, two rows
 * touch; of a tile's own view, none (tests/dev/globe-replace.test.ts has those). */
type Lot = [x: number, y: number, w: number, h: number];
function placed(lots: readonly Lot[], by: Chance): TileBuildings {
  const feature = (i: number, [x, y, w, h]: Lot, props: Props) => ({
    ...{ id: `gers-w${i}`, type: 3, crosses: false },
    geometry: [[at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)]],
    props: {
      ...props,
      sources: JSON.stringify([
        { property: '', dataset: 'OpenStreetMap', record_id: `w${100 + i}@1` },
      ]),
    },
  });
  const parts = lots.flatMap(([x, y, w, h], i) =>
    by.next() < 0.15
      ? [
          { ...feature(i, [x, y, w / 2, h], saidBy(by)), id: `gers-p${i}` },
          { ...feature(i, [x + w / 2, y, w / 2, h], saidBy(by)), id: `gers-q${i}` },
        ].map((part) => ({ ...part, props: { ...part.props, building_id: `gers-w${i}` } }))
      : [],
  );
  return { buildings: lots.map((lot, i) => feature(i, lot, saidBy(by))), parts };
}
/** Rules and patches, and others after an edit of either or of both. */
function editBy(lots: readonly Lot[], by: Chance): [Ruling, Ruling] {
  const [x, y] = by.one(lots);
  const from = unitToLonLat(...at(x - 300, y - 300)),
    to = unitToLonLat(...at(x + 300, y + 300));
  const outline: Region['polygon'] = [
    [from.lon, from.lat],
    [to.lon, from.lat],
    [to.lon, to.lat],
    [from.lon, to.lat],
  ];
  const regional = by.next() < 0.3;
  const sheets = (): Sheets => ({
    world: { ...worldSheet, ...rulesBy(by) },
    ...(regional && { region: { name: 'r', polygon: outline, sheet: rulesBy(by) } }),
  });
  const patches = () => {
    const header = { id: 'a', licence: 'CC0-1.0', credit: 'a', source: 'a', date: '2026-12-01' };
    const list = lots.flatMap(([x, y], i) => {
      if (by.next() > 0.2) return [];
      const { lon, lat } = unitToLonLat(...at(x + 5, y + 5));
      return [{ ref: `osm:way/${100 + i}`, anchor: [lon, lat], set: patchBy(by) }];
    });
    if (!list.length) return [];
    const file = readPatchFile(JSON.stringify({ header, patches: list }));
    return patchSet([file]).at(here).patches;
  };
  const was: Ruling = { sheets: sheets(), patches: patches() };
  const of = by.next();
  return [
    was,
    {
      sheets: of < 0.5 ? was.sheets : sheets(),
      patches: of < 0.5 || of > 0.8 ? patches() : was.patches,
    },
  ];
}

/** What each building of a mesh draws, by ref: its triangles, and its rows. */
function drawnIn({ attributes, index, ids, painting, surfaces }: Packed) {
  const drawn = new Map<string, number[]>();
  const names = Object.keys(attributes).sort();
  const firsts = new Map(painting!.buildings.map(({ ref, first }) => [ref, first]));
  const refAt: string[] = [];
  for (const { ref = '', start, count } of rangesOf(ids!))
    for (let i = start; i < start + count; i++) refAt[i] = ref;
  for (const corner of index as Uint32Array) {
    const ref = refAt[corner]!;
    let list = drawn.get(ref);
    if (!list) drawn.set(ref, (list = []));
    const row = (at: number) => {
      if (at < 2) return void list.push(at);
      list.push(at - firsts.get(ref)!);
      for (let k = 0; k < 4; k++) list.push(painting!.texels[at * 4 + k]!);
    };
    for (const name of names) {
      const { array, itemSize } = attributes[name]!;
      const of = [...(array as Float32Array).subarray(corner * itemSize, (corner + 1) * itemSize)];
      if (name === 'surface') {
        row(surfaces![of[0]! * 8]!);
        list.push(...surfaces!.subarray(of[0]! * 8 + 1, of[0]! * 8 + 8));
      } else if (name === 'wall' && !surfaces) {
        row(of[0]!);
        list.push(...of.slice(1));
      } else list.push(...of);
    }
  }
  return drawn;
}

const same = (a: readonly number[] = [], b: readonly number[] = []) =>
  a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

describe('any edit', () => {
  it.each(['near', 'far'] as const)(
    'of a tile’s own view, %s: a building that is not named is as in a build of the whole',
    (detail) => {
      const EDITS = 1500,
        by = chance(detail === 'near' ? 1 : 2);
      const missed: string[] = [];
      let changes = 0;
      for (let n = 0; n < EDITS; n++) {
        const lots = Array.from({ length: 8 }, (_, i): Lot => [300 + i * 400, 900, 40, 30]);
        const own = placed(lots, by);
        const [was, now] = editBy(lots, by);
        const build = ({ sheets, patches }: Ruling) => {
          const made = assembleBuildings(frame, own, [], sheets, patches);
          const key = paintKey(sheets, here, patches);
          return { ...made, key, ...buildingMesh(frame, made, terrain, detail, key) };
        };
        const before = build(was),
          after = build(now);
        const changed = new Set(changedBy(before.picks, drawnBy(frame, before.picks, now)));
        const { packed, picks } = before;
        const old = drawnIn(packed);
        repaint(packed.painting!, picks, now.sheets, after.key, now.patches);
        const shown = drawnIn(packed),
          fresh = drawnIn(after.packed);
        for (const [i, { ref, drawn }] of picks.entries()) {
          changes += Number(!same(old.get(ref), fresh.get(ref)));
          if (!changed.has(i) && !same(shown.get(ref), fresh.get(ref)))
            missed.push(`edit ${n}: ${drawn} to ${after.picks[i]!.drawn}`);
        }
        if (changed.size)
          expect(reachOf(usesOf(frame, picks, was, {}), here, now)).toMatch(/object|tile/);
      }
      expect(missed).toEqual([]);
      expect(changes).toBeGreaterThan(EDITS);
    },
    120_000,
  );

  it('of a near detail: a block that is not named is as in a build of the whole', () => {
    // The app's generators say so of a building without a roof of its own (`guessedRoofs`).
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const EDITS = 60,
      by = chance(3);
    const facts = {
      ...{ land: [], landUse: [], water: [], infrastructure: [], landCover: [] },
      segments: [
        {
          ...{ id: 'gers-w1', type: 2, crosses: false },
          geometry: [[at(-60, 1960), at(4150, 1960)]],
          props: {
            ...{ subtype: 'road', class: 'residential' },
            sources: JSON.stringify([
              { property: '', dataset: 'OpenStreetMap', record_id: 'w1@1' },
            ]),
            connectors: JSON.stringify([
              { connector_id: 'gers-n1', at: 0 },
              { connector_id: 'gers-n2', at: 1 },
            ]),
          },
        },
      ],
      connectors: [
        { id: 'gers-n1', type: 1, crosses: false, geometry: [[at(-60, 1960)]], props: {} },
        { id: 'gers-n2', type: 1, crosses: false, geometry: [[at(4150, 1960)]], props: {} },
      ],
    };
    const missed: string[] = [];
    let changes = 0,
      idle = 0;
    for (let n = 0; n < EDITS; n++) {
      // One in each quarter, and two garage rows that touch, over the edge of two quarters.
      const lots: Lot[] = [
        [900, 1900, 40, 30],
        [2900, 1900, 40, 30],
        [900, 2200, 40, 30],
        [2900, 2200, 40, 30],
        [2300, 2010, 16, 37],
        [2300, 2047, 16, 52],
      ];
      const own = placed(lots, by);
      for (const building of own.buildings.slice(4))
        if (by.next() < 0.7)
          building.props = { height: 3, roof_shape: 'flat', sources: building.props.sources! };
      const [was, now] = editBy(lots, by);
      const build = ({ sheets, patches }: Ruling) => {
        const made = assembleBuildings(frame, own, [], sheets, patches);
        const { features, picks } = made;
        const { parts, stats } = buildDetail(frame, facts as never, features, heightAt, {
          layers: ['buildings'],
          ...{ cells: 80, landCover: false, crowns: 'kit' },
          quarters: [0, 1, 2, 3],
        });
        expect(stats.errors).toEqual([]);
        const blocks = new Map(
          parts.map(({ block, layer, place }) => [
            block,
            JSON.stringify([
              ...[layer.objects, layer.geometries, layer.materials, layer.refs, place],
              layer.buffers.map((buffer) => Buffer.from(buffer).toString('base64')),
            ]),
          ]),
        );
        return { made, picks, counts: stats.counts, blocks };
      };
      const before = build(was),
        after = build(now);
      const uses = nearUses(frame, before.made, [], was, true);
      const edit = nearEdit(frame, { uses, counts: before.counts }, before.picks, () => was, now);
      if (!edit) idle++;
      for (const [block, bytes] of after.blocks) {
        if (before.blocks.get(block) === bytes) continue;
        changes++;
        if (!edit?.blocks.includes(block)) missed.push(`edit ${n}: block ${block}`);
      }
    }
    quiet.mockRestore();
    expect(missed).toEqual([]);
    expect(changes).toBeGreaterThan(EDITS);
    expect(idle).toBeLessThan(EDITS / 2);
  }, 120_000);
});
