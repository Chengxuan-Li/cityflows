import type { InstancedMesh } from 'three';
import { Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { current } from '../../src/earth/rules';
import { pack, unpack } from '../../src/earth/tiles/packed';
import type { StreetedTile } from '../../src/earth/tiles/openfreemap';
import { allTypes } from '../../src/earth/types';
import { buildContext, type RoofSource } from '../../src/render3d/context';
import { addLooks, lookNamed, type Look, type LookPart } from '../../src/render3d/themes';
import { themeExtras, townParts, type ExtrasOptions } from '../../src/render3d/themes/extras';
import { partKinds, type PartKind, type PartName } from '../../src/render3d/themes/parts';
import { building, tile } from './made-up';

const names = Object.keys(partKinds) as PartName[];
const kinds: Record<string, PartKind> = partKinds;
/** A street along y = -12, before the houses of a row that stands on y = 0. */
const streets = [
  [
    { x: -300, y: -12 },
    { x: 600, y: -12 },
  ],
];
/** A row of houses, wall to wall, of one type. */
const row = (type: string | undefined, houses = 40, levels = 4) =>
  Array.from({ length: houses }, (_, i) => ({
    ...building(`h${i}`, i * 8, 0, 8, 16, { levels }),
    type,
  }));
let made = 0;
/** A type of its own with these parts, and the facade and the roof of another. */
function withParts(parts: LookPart[], like = 'nyc-brownstone') {
  const id = `test-parts-${made++}`;
  addLooks([{ ...(lookNamed(like) as Look), ...{ id, parts } }]);
  return id;
}

interface Piece {
  ref: string;
  /** The corners of its box. */
  low: Vector3;
  high: Vector3;
  size: number[];
}
/** What a row has on it, piece by piece. */
function drawn(
  type: string | undefined,
  options: ExtrasOptions = {},
  houses = row(type),
  on = streets,
) {
  const roofs = buildContext(
    houses,
    ...([undefined, false, undefined, undefined, false, 'neutral', true, false] as const),
  ).roofs as RoofSource[];
  const { group } = themeExtras(roofs, on, { x: 0, y: 0 }, Infinity, {
    ...{ detailM: Infinity, ...options },
  });
  return (group.children as InstancedMesh[]).flatMap((mesh) => {
    const sources = mesh.userData.sources as { ref?: string; start: number; count: number }[];
    return sources.flatMap(({ ref, start, count }) =>
      Array.from({ length: count }, (_, k): Piece => {
        const matrix = new Matrix4();
        mesh.getMatrixAt(start + k, matrix);
        mesh.geometry.computeBoundingBox();
        const box = mesh.geometry.boundingBox!.clone().applyMatrix4(matrix);
        const size = new Vector3().setFromMatrixScale(matrix).toArray();
        return { ref: ref!, low: box.min, high: box.max, size };
      }),
    );
  });
}
const houses = (pieces: Piece[]) => [...new Set(pieces.map(({ ref }) => ref))].sort();

describe('the kinds of parts', () => {
  it('say what they read, in limits that hold what is usual', () => {
    for (const name of names) {
      const { says, sizes } = kinds[name]!;
      expect(says).not.toBe('');
      for (const { says, least, usual, most } of Object.values(sizes)) {
        expect(says).not.toBe('');
        expect(least).toBeLessThanOrEqual(usual);
        expect(usual).toBeLessThanOrEqual(most);
      }
    }
  });
  it('are all that the types name', () => {
    for (const { id, parts = [] } of allTypes as readonly Look[])
      for (const { kind } of parts) expect(names, id).toContain(kind);
  });
});

describe('a part', () => {
  it('is on as many buildings as its share says, the same at every level and visit', () => {
    const id = withParts([{ kind: 'stoop', share: 0.5 }]);
    const near = houses(drawn(id));
    expect(near.length).toBeGreaterThan(10);
    expect(near.length).toBeLessThan(30);
    expect(houses(drawn(id))).toEqual(near);
    expect(houses(drawn(id, townParts))).toEqual(near);
    expect(houses(drawn(id, { ...townParts, seenOnly: true }))).toEqual(near);
  });
  it('is left out where there is no such kind, and the others stay', () => {
    const id = withParts([
      { kind: 'no-such-part', share: 1 },
      { kind: 'toString', share: 1 },
      { kind: 'stoop', share: 1 },
    ]);
    expect(houses(drawn(id))).toHaveLength(40);
  });
  it('shares the place before the door with the others that stand there', () => {
    const id = withParts([
      { kind: 'porch', share: 0.5 },
      { kind: 'stoop', share: 0.5 },
    ]);
    const porches = houses(drawn(withParts([{ kind: 'porch', share: 0.5 }])));
    const both = drawn(id);
    expect(houses(both)).toHaveLength(40);
    // A porch is 1.9 m deep, a stoop 3.4.
    const deep = (ref: string) =>
      -Math.min(...both.filter((piece) => piece.ref === ref).map(({ low }) => low.z));
    for (const ref of houses(both)) expect(deep(ref) < 2.5).toBe(porches.includes(ref));
  });
  it('reads its sizes and its colour', () => {
    const of = (more: Partial<LookPart>) =>
      drawn(withParts([{ kind: 'stoop', share: 1, ...more }]), townParts);
    const out = (pieces: Piece[]) => -Math.min(...pieces.map(({ low }) => low.z));
    expect(out(of({}))).toBeCloseTo(partKinds.stoop.sizes.depthM.usual, 1);
    expect(out(of({ depthM: 2 }))).toBeCloseTo(2, 1);
  });
  it('holds a size within the limits of its kind', () => {
    const of = (depthM: number) =>
      drawn(withParts([{ kind: 'stoop', share: 1, depthM }]), townParts);
    const out = (pieces: Piece[]) => -Math.min(...pieces.map(({ low }) => low.z));
    const { least, most, usual } = partKinds.stoop.sizes.depthM;
    expect(out(of(100_000))).toBeCloseTo(most, 1);
    expect(out(of(-5))).toBeCloseTo(least, 1);
    expect(out(of(Number.NaN))).toBeCloseTo(usual, 1);
  });
  it.each(names)('of the kind %s stands on the ground, out of the neighbours', (kind) => {
    const sloping = kind === 'deep-eaves' || kind === 'snow-guards';
    const id = withParts([{ kind, share: 1 }], sloping ? 'kanazawa-machiya' : undefined);
    // Here the region guesses the roofs: few are flat, for a tank, and few have eaves to the street.
    expect(houses(drawn(id)).length).toBeGreaterThan(3);
    for (const options of [{}, townParts])
      for (const { low, high } of drawn(id, options)) {
        // The editor's ground hides nothing that is under it.
        expect(low.y).toBeGreaterThan(-0.01);
        expect(low.x).toBeGreaterThan(-1.5);
        expect(high.x).toBeLessThan(40 * 8 + 1.5);
      }
  });
  it.each(['stoop', 'porch', 'fire-escape', 'lattice'])(
    'of the kind %s is before the front, and not where no street is',
    (kind) => {
      const id = withParts([{ kind, share: 1 }]);
      const pieces = drawn(id);
      expect(houses(pieces)).toHaveLength(40);
      for (const { high } of pieces) expect(high.z).toBeLessThan(0.5);
      expect(drawn(id, {}, row(id), [])).toEqual([]);
    },
  );
  it('does not stand in the carriageway', () => {
    const id = withParts([{ kind: 'stoop', share: 1 }]);
    const close = [streets[0]!.map(({ x }) => ({ x, y: -6 }))];
    expect(drawn(id, {}, row(id), close)).toEqual([]);
  });
});

describe('the parts in the tiles of the page', () => {
  const streeted = (type: string, on = streets): StreetedTile => ({
    ...tile(row(type)),
    ...(on.length && { streets: on }),
  });
  const bytes = (type: string, detail: 'full' | 'town' | 'light', on = streets) =>
    buildTile(streeted(type, on), current, { detail }).bytes;

  it('are all there in full, the large ones in the town and none in the light', () => {
    const gain = (detail: 'full' | 'town' | 'light') =>
      bytes('nyc-brownstone', detail) - bytes('nyc-brownstone', detail, []);
    expect(gain('light')).toBe(0);
    expect(gain('town')).toBeGreaterThan(0);
    expect(gain('full')).toBeGreaterThan(3 * gain('town'));
  });
  it('go by the streets, which come through the worker', () => {
    const one = streeted('nyc-brownstone');
    const there = unpack(pack(one).value);
    expect(there).toEqual(one);
    expect(buildTile(there, current)).toEqual(buildTile(one, current));
  });
  it('have nothing as thin as a rail in the town', () => {
    for (const type of ['nyc-tenement', 'paris-haussmann', 'kanazawa-machiya'])
      for (const { size } of drawn(type, townParts))
        expect(size.filter((m) => m < 0.17).length).toBeLessThan(2);
  });
});

describe('the ends of a balcony line', () => {
  it('are railings, not plates', () => {
    const houses = row(undefined, 10, 6).map((house) => ({
      ...{ ...house, architecture: 'haussmann' as const },
    }));
    for (const detailM of [Infinity, -1]) {
      const pieces = drawn(undefined, { detailM }, houses);
      expect(pieces.length).toBeGreaterThan(50);
      // As high as the railing and as deep as the balcony, a hand thick.
      const plates = pieces.filter(
        ({ size: [along, up, across] }) => along! < 0.1 && up! > 0.5 && across! > 0.3,
      );
      expect(plates).toEqual([]);
    }
  });
});
