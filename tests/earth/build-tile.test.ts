import { describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { answer } from '../../src/earth/build/queue';
import {
  changedBetween,
  frameOf,
  type BuildReply,
  type TileBuilt,
  type TileFeatures,
} from '../../src/earth/contract';
import { current, currentFull, currentLight } from '../../src/earth/rules';
import { buildContext } from '../../src/render3d/context';
import { guessedRoofs } from '../../src/render3d/guessed-roofs';
import type { ContextAreaFeature, ContextFeature } from '../../src/schema/city';
import { MeshBasicMaterial, type Mesh } from 'three';

const ring = (x: number, y: number, w: number, d: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + d },
  { x, y: y + d },
  { x, y },
];
const building = (
  ref: string,
  x: number,
  y: number,
  w: number,
  d: number,
  more: Partial<ContextAreaFeature> = {},
): ContextAreaFeature => ({
  kind: 'area',
  class: 'building',
  ref,
  rings: [ring(x, y, w, d)],
  ...more,
});

const street = [
  building('a', 0, 0, 12, 10),
  building('b', 12, 0, 11, 10, { heightM: 14, levels: 4 }),
  building('c', 40, 0, 14, 9, { roof: { shape: 'hipped', heightM: 4 }, heightM: 12 }),
  building('d', 70, 0, 40, 30, {
    rings: [ring(70, 0, 40, 30), ring(80, 10, 20, 10)],
    levels: 5,
    sub: 'office',
  }),
  building('e', 0, 60, 60, 40, { sub: 'retail' }),
  building('f', 120, 0, 20, 20, {
    parts: [
      { rings: [ring(120, 0, 20, 10)], heightM: 9 },
      { rings: [ring(120, 10, 20, 10)], heightM: 24, roof: { shape: 'pyramidal', heightM: 6 } },
    ],
  }),
  building('g', -900, -900, 13, 11, { levels: 2 }),
  building('h', 0, 200, 16, 40, { sub: 'church', heightM: 15 }),
  building('i', 100, 200, 30, 14, { sub: 'apartments', levels: 6 }),
];
const tile = (features: ContextFeature[]): TileFeatures => {
  const id = { z: 14, x: 8549, y: 5695 } as const;
  return {
    ...{ tile: id, frame: frameOf(id), features, country: 'DE' },
    ...{ source: 'overture', release: 'made-up' },
  };
};
const mesh = (built: TileBuilt, material: string) =>
  built.meshes.find((m) => m.material === material)!;

describe('buildTile', () => {
  it('gives the same bytes twice, and in whatever order the buildings come', () => {
    const built = buildTile(tile(street), current);
    expect(buildTile(tile(street), current)).toEqual(built);
    expect(buildTile(tile([...street].reverse()), current)).toEqual(built);
    expect(built.ids).toEqual(street.map(({ ref }) => ref));
    expect(new Set(built.drawn).size).toBe(street.length);
  });

  it('gives sound meshes, each triangle with its building', () => {
    for (const rules of [current, currentLight, currentFull]) {
      const built = buildTile(tile(street), rules);
      expect(built.meshes.map((m) => m.material)).toEqual(['walls', 'roofs', 'glass']);
      const seen = new Set<number>();
      for (const { positions, normals, colours, index, owner } of built.meshes) {
        expect(positions.every(Number.isFinite) && normals.every(Number.isFinite)).toBe(true);
        expect(normals.length).toBe(positions.length);
        expect(colours!.length).toBe(positions.length);
        expect(owner!.length).toBe(index.length / 3);
        for (const [t, i] of owner!.entries()) {
          seen.add(i);
          // On its own building, give or take eaves and balconies.
          const [{ x: minX, y: minY }, , { x: maxX, y: maxY }] = street[i]!.rings[0] as [
            { x: number; y: number },
            unknown,
            { x: number; y: number },
          ];
          const v = index[t * 3]! * 3;
          expect(positions[v]).toBeGreaterThan(minX - 3);
          expect(positions[v]).toBeLessThan(maxX + 3);
          expect(positions[v + 2]).toBeGreaterThan(minY - 3);
          expect(positions[v + 2]).toBeLessThan(maxY + 3);
        }
      }
      expect(seen.size).toBe(street.length);
      const arrays = built.meshes.flatMap((m) => [
        ...[m.positions, m.normals, m.colours!, m.index, m.owner!],
      ]);
      expect(built.transfer).toEqual([built.drawn, ...arrays].map((a) => a.buffer));
      expect(built.bytes).toBe(built.transfer.reduce((n, b) => n + b.byteLength, 0));
      // Each array fills its buffer.
      for (const a of arrays) expect(a.byteLength).toBe(a.buffer.byteLength);
    }
  });

  it('draws the walls and roofs that the app draws', () => {
    const built = buildTile(tile(street), currentFull);
    const context = buildContext(street, undefined, undefined, undefined, undefined, false, 'tile');
    const roofs = guessedRoofs(
      ...([
        context.roofs,
        street,
        { x: 0, y: 0 },
        3000,
        new MeshBasicMaterial(),
        'tile',
        1,
      ] as const),
      Infinity,
    );
    const key = (p: ArrayLike<number>, i: number) =>
      [0, 1, 2].map((k) => Math.fround(p[i * 3 + k]!)).join();
    const ours = new Set<string>();
    for (const { positions } of built.meshes)
      for (let i = 0; i < positions.length / 3; i++) ours.add(key(positions, i));
    const geometries = [
      context.detailedBuildings,
      ...roofs.group.children.map((m) => (m as Mesh).geometry),
    ];
    for (const geometry of geometries) {
      const { array, count } = geometry.getAttribute('position');
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i++) expect(ours.has(key(array, i))).toBe(true);
    }
  });

  it('shows the mapped roof, the parts and the courtyard', () => {
    const top = (id: string, rules = current) => {
      const built = buildTile(tile(street), rules);
      const { positions, index, owner } = mesh(built, 'roofs');
      const at = built.ids.indexOf(id);
      let max = 0;
      owner!.forEach((o, t) => {
        if (o === at)
          for (let k = 0; k < 3; k++) max = Math.max(max, positions[index[t * 3 + k]! * 3 + 1]!);
      });
      return max;
    };
    expect(top('c', currentLight)).toBeCloseTo(12, 1);
    expect(top('f', currentLight)).toBeCloseTo(24, 1);
    // No roof over the courtyard of `d`, apart from what may lean over its edge.
    const built = buildTile(tile(street), currentLight);
    const { positions } = mesh(built, 'roofs');
    for (let i = 0; i < positions.length; i += 3)
      expect(
        positions[i]! > 81 &&
          positions[i]! < 99 &&
          positions[i + 2]! > 11 &&
          positions[i + 2]! < 19,
      ).toBe(false);
  });

  it('gives an empty tile without meshes', () => {
    const built = buildTile(tile([]), current);
    expect(built.meshes).toEqual([]);
    expect(built.ids).toEqual([]);
    expect(built.bytes).toBe(0);
  });

  it('leaves the other buildings as they were when one far off comes', () => {
    const before = buildTile(tile(street), current);
    const after = buildTile(tile([...street, building('z', 700, 700, 12, 12)]), current);
    expect(changedBetween(before, after)).toBe(1);
  });
});

describe('the build worker', () => {
  it('builds in order, drops what is cancelled and says what failed', async () => {
    const replies: { message: BuildReply; transfer: ArrayBuffer[] }[] = [];
    const post = answer((message, transfer) => replies.push({ message, transfer }));
    const build = (job: number, features: TileFeatures) =>
      post({ data: { type: 'build', job, features, rules: current } });
    build(1, tile(street));
    build(2, tile(street));
    build(3, null as unknown as TileFeatures);
    build(4, tile([]));
    post({ data: { type: 'cancel', job: 2 } });
    await expect.poll(() => replies.length, { timeout: 5000 }).toBe(3);
    expect(replies.map(({ message }) => [message.type, message.job])).toEqual([
      ['built', 1],
      ['failed', 3],
      ['built', 4],
    ]);
    const first = replies[0]!;
    if (first.message.type !== 'built') throw new Error('not built');
    const { built } = first.message;
    expect(built).toEqual(buildTile(tile(street), current));
    expect(first.transfer).toBe(built.transfer);
  });
});
