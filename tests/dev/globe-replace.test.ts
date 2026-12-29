// Prototype (not for main): some buildings of a tile made anew and put in the place of what they were
// (dev/globe/replace.ts): what is drawn then is what a build of the whole tile would draw, to the byte.
import { describe, expect, it } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import { terrainGrid } from '../../dev/globe/ground';
import { rangeOf } from '../../dev/globe/ids';
import { buildingMesh, copyOf } from '../../dev/globe/job-build';
import { tileFrame } from '../../dev/globe/overture';
import type { PatchValues } from '../../dev/globe/patches';
import { changedBy, drawnBy } from '../../dev/globe/rebuild';
import {
  putInPlace,
  replacementOf,
  roomsOf,
  tableFor,
  type Replacement,
} from '../../dev/globe/replace';
import { paintKey, worldSheet, type Ruling } from '../../dev/globe/sheets';
import type { Packed } from '../../dev/globe/job-build';
import { createTerrain } from '../../src/render3d/terrain';
import { patched, ROW, slope, street } from './globe-street';

const here = { z: 14, x: 8549, y: 5695 };
const frame = tileFrame(here);
const terrain = createTerrain(terrainGrid(frame, slope(here)), []);
/** 48 that stand apart, and a row of nine that touch (48 and on). */
const own = street(here, { row: 9 });
const world: Ruling = { sheets: { world: worldSheet } };
const patchedBy = (sets: Record<number, PatchValues>): Ruling => ({
  ...world,
  patches: patched(here, sets).at(here).patches,
});
type Detail = 'near' | 'far';
const assembled = ({ sheets, patches }: Ruling) =>
  assembleBuildings(frame, own, [], sheets, patches);
const whole = (ruling: Ruling, detail: Detail) => {
  const made = assembled(ruling);
  const key = paintKey(ruling.sheets, here, ruling.patches);
  const { packed } = buildingMesh(frame, made, terrain, detail, key);
  return { ...made, packed, key };
};

/** What a building draws, corner by corner, whatever the order of its vertices and rows. */
function drawn({ attributes, index, ids, painting, surfaces }: Packed, ref: string) {
  const list = index as Uint32Array;
  const { first } = painting!.buildings.find((building) => building.ref === ref)!;
  const rowAt = (row: number) =>
    row < 2 ? row : [row - first, ...painting!.texels.subarray(row * 4, row * 4 + 4)];
  const of = (name: string, i: number) => {
    const { array, itemSize } = attributes[name]!;
    return [...(array as Float32Array).subarray(i * itemSize, (i + 1) * itemSize)];
  };
  const corner = (i: number) => {
    const wall = of('wall', i);
    if (!surfaces) return [of('position', i), of('normal', i), rowAt(wall[0]!), wall[1]];
    const at = of('surface', i)[0]! * 8;
    return [
      of('position', i),
      of('normal', i),
      wall,
      rowAt(surfaces[at]!),
      ...surfaces.subarray(at + 1, at + 8),
    ];
  };
  const triangles: string[] = [];
  for (const { start, count } of rangeOf(ids!, ref))
    for (let i = 0; i < list.length; i += 3) {
      const three = [list[i]!, list[i + 1]!, list[i + 2]!];
      if (three[0]! < start || three[0]! >= start + count) continue;
      if (new Set(three).size === 3) triangles.push(JSON.stringify(three.map(corner)));
    }
  return triangles;
}
const buffers = ({ attributes, index, painting, surfaces }: Packed) => ({
  ...Object.fromEntries(Object.entries(attributes).map(([name, { array }]) => [name, array])),
  index,
  surfaces,
  texels: painting!.texels,
  buildings: painting!.buildings,
});

/** An edit by what is changed alone; without `replacement`, and with why, where it does not go in
 * place. */
function edited(after: Ruling, detail: Detail, before = world) {
  const old = whole(before, detail);
  const changed = changedBy(old.picks, drawnBy(frame, old.picks, after));
  const table = tableFor({ ...old.packed, rooms: roomsOf(old.packed) });
  const made = assembled(after),
    key = paintKey(after.sheets, here, after.patches);
  const found = replacementOf(frame, made, terrain, detail, key, changed, table);
  const unfit = typeof found === 'string' ? found : undefined,
    replacement = typeof found === 'string' ? undefined : found;
  const target = copyOf(old.packed);
  if (replacement) putInPlace(target, replacement);
  return { changed, replacement, unfit, target, old, now: whole(after, detail) };
}

const gabled = 4,
  shed = 6;
describe.each<Detail>(['near', 'far'])('a building in its place, %s', (detail) => {
  const same: [string, Ruling, number][] = [
    ['another height', patchedBy({ 3: { height: 11 } }), 1],
    ['two at once', patchedBy({ 3: { height: 11 }, [shed]: { height: 3 } }), 2],
    [
      'lower sheds and garages',
      { sheets: { world: { ...worldSheet, 'height.outbuilding': 2.4 } } },
      6,
    ],
  ];
  it.each(same)('%s: is what a build of the whole gives, to the byte', (_, after, count) => {
    const { changed, replacement, target, now } = edited(after, detail);
    expect(changed).toHaveLength(count);
    expect(replacement).toBeDefined();
    expect(buffers(target)).toEqual(buffers(now.packed));
  });

  it('one patched roof rebuilds one building', () => {
    const { changed, replacement, target, old, now } = edited(
      patchedBy({ [gabled]: { roofShape: 'flat' } }),
      detail,
    );
    expect(changed).toEqual([gabled]);
    expect(replacement!.buildings.map(({ at }) => at)).toEqual([gabled]);
    // It has fewer corners now: the rest of its room draws nothing.
    for (const { ref } of now.picks)
      expect(drawn(target, ref), ref).toEqual(drawn(now.packed, ref));
    expect(drawn(target, old.picks[gabled]!.ref)).not.toEqual(
      drawn(old.packed, old.picks[gabled]!.ref),
    );
    const sizes = ({ attributes, index }: Packed) => [
      attributes.position!.array.byteLength,
      index!.byteLength,
    ];
    expect(sizes(target)).toEqual(sizes(old.packed));
  });

  it('whatever is asked of any building, it is as in the whole', () => {
    const sets: PatchValues[] = [
      { roofShape: 'flat' },
      { roofShape: 'pyramidal' },
      { height: 6.5 },
      { levels: 3 },
      { height: 14, wallColour: '#336699', roofShape: 'gabled' },
    ];
    let inPlace = 0;
    for (const i of [0, 1, 2, 3, 4, 5, 7, 13, ROW, ROW + 1, ROW + 4, ROW + 8])
      for (const set of sets) {
        const { replacement, target, now } = edited(patchedBy({ [i]: set }), detail);
        if (!replacement) continue;
        inPlace++;
        for (const { ref } of now.picks)
          expect(drawn(target, ref), `${i} ${ref}`).toEqual(drawn(now.packed, ref));
      }
    expect(inPlace).toBeGreaterThan(30);
  });

  it('goes back to what it was, in the room it had', () => {
    const flat = edited(patchedBy({ [gabled]: { roofShape: 'flat' } }), detail);
    const table = tableFor({ ...flat.old.packed, rooms: roomsOf(flat.old.packed) });
    const back = replacementOf(
      ...([frame, assembled(world), terrain, detail, flat.old.key, [gabled], table] as const),
    ) as Replacement;
    putInPlace(flat.target, back);
    expect(buffers(flat.target)).toEqual(buffers(flat.old.packed));
  });

  it('one in a row takes those that touch it with it: they share a corner', () => {
    const row = own.buildings.length - 9;
    const at = (n: number) => row + n;
    const after: Ruling = { ...world };
    const old = whole(world, detail);
    const table = tableFor({ ...old.packed, rooms: roomsOf(old.packed) });
    const replacement = replacementOf(
      frame,
      assembled(after),
      terrain,
      detail,
      old.key,
      [at(4)],
      table,
    ) as Replacement;
    expect(replacement.buildings.map(({ at }) => at)).toEqual([at(3), at(4), at(5)]);
    const target = copyOf(old.packed);
    putInPlace(target, replacement);
    expect(buffers(target)).toEqual(buffers(old.packed));
  });

  it('is not put in place where it needs more room, or where many change', () => {
    const higher = edited(patchedBy({ 3: { roofShape: 'mansard' } }), detail);
    expect(higher.changed).toEqual([3]);
    // A plain block has no roof but its top.
    expect(higher.unfit).toBe(detail === 'near' ? 'room' : undefined);
    const most = edited(
      { sheets: { world: { ...worldSheet, 'storey.height': 3.4, 'height.default': 12 } } },
      detail,
    );
    expect(most.changed.length).toBeGreaterThan(20);
    expect(most.unfit).toBe('many');
  });
});
