import { describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { shadeOf } from '../../src/earth/build/colour';
import { answer } from '../../src/earth/build/queue';
import {
  changedBetween,
  type BuildReply,
  type TileBuilt,
  type TileFeatures,
} from '../../src/earth/contract';
import { current } from '../../src/earth/rules';
import { ruledBuildings } from '../../src/earth/rules/apply';
import { buildContext } from '../../src/render3d/context';
import { guessedRoofs } from '../../src/render3d/guessed-roofs';
import { MeshBasicMaterial, type Mesh } from 'three';
import { building, street, tile } from './made-up';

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
    for (const detail of ['light', 'town', 'full'] as const) {
      const built = buildTile(tile(street), current, { detail });
      expect(built.detail).toBe(detail);
      expect(built.meshes.map((m) => m.material)).toEqual(
        detail === 'light' ? ['walls', 'roofs', 'glass'] : ['facades', 'roofs'],
      );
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
        ...Object.values(m.attributes ?? {}).map(({ array }) => array),
      ]);
      expect(built.transfer).toEqual([built.drawn, ...arrays].map((a) => a.buffer));
      expect(built.bytes).toBe(built.transfer.reduce((n, b) => n + b.byteLength, 0));
      // Each array fills its buffer.
      for (const a of arrays) expect(a.byteLength).toBe(a.buffer.byteLength);
    }
  });

  it('draws the walls and roofs that the app draws', () => {
    const built = buildTile(tile(street), current, { detail: 'full' });
    // With what their heights reach, which the app's own cities do not say (rules-heights.test.ts).
    const buildings = ruledBuildings(street, current);
    const context = buildContext(
      buildings,
      ...([undefined, undefined, undefined, undefined, false, 'tile'] as const),
    );
    const roofs = guessedRoofs(
      ...([
        context.roofs,
        buildings,
        { x: 0, y: 0 },
        3000,
        new MeshBasicMaterial(),
        'tile',
        1,
      ] as const),
      Infinity,
    );
    // Each vertex by its place and every number that the app's building shader reads there.
    const names = ['windowInfo', 'windowSeed', 'facade', 'uv'];
    const key = (arrays: ArrayLike<number>[], i: number) =>
      [3, 3, 1, 4, 2]
        .flatMap((n, a) => Array.from({ length: n }, (_, k) => Math.fround(arrays[a]![i * n + k]!)))
        .join();
    const facades = mesh(built, 'facades');
    const arrays = [
      facades.positions,
      ...names.map((n) => facades.attributes![n === 'uv' ? 'wallStyle' : n]!.array),
    ];
    const ours = new Set(
      Array.from({ length: facades.positions.length / 3 }, (_, i) => key(arrays, i)),
    );
    let triangles = 0;
    for (const geometry of [
      context.detailedBuildings,
      ...roofs.group.children.map((m) => (m as Mesh).geometry),
    ]) {
      const theirs = ['position', ...names].map((n) => geometry.getAttribute(n).array);
      const { count } = geometry.getAttribute('position');
      expect(count).toBeGreaterThan(0);
      triangles += count / 3;
      for (let i = 0; i < count; i++) expect(ours.has(key(theirs, i))).toBe(true);
    }
    expect(facades.index.length / 3).toBe(triangles);
  });

  it('shows the mapped roof, the parts and the courtyard', () => {
    const light = buildTile(tile(street), current, { detail: 'light' });
    const top = (id: string) => {
      const { positions, index, owner } = mesh(light, 'roofs');
      const at = light.ids.indexOf(id);
      let max = 0;
      owner!.forEach((o, t) => {
        if (o === at)
          for (let k = 0; k < 3; k++) max = Math.max(max, positions[index[t * 3 + k]! * 3 + 1]!);
      });
      return max;
    };
    expect(top('c')).toBeCloseTo(12, 1);
    expect(top('f')).toBeCloseTo(24, 1);
    // No roof over the courtyard of `d`, apart from what may lean over its edge.
    const { positions } = mesh(light, 'roofs');
    for (let i = 0; i < positions.length; i += 3)
      expect(
        positions[i]! > 81 &&
          positions[i]! < 99 &&
          positions[i + 2]! > 11 &&
          positions[i + 2]! < 19,
      ).toBe(false);
  });

  it('gives a wall at `light` its storeys and whole bays', () => {
    const { attributes, positions } = mesh(
      buildTile(tile([building('b', 0, 0, 12, 10, { heightM: 14, levels: 4 })]), current, {
        detail: 'light',
      }),
      'walls',
    );
    const { windowAt, windowRows } = attributes!;
    expect(windowAt!.array.every(Number.isFinite)).toBe(true);
    const windowed = [...Array(positions.length / 3).keys()].filter(
      (v) => windowRows!.array[v * 4 + 2]! > 0,
    );
    expect(windowed.length).toBeGreaterThan(0);
    for (const v of windowed) {
      expect(windowRows!.array[v * 4 + 2]).toBe(4);
      // A wall's corner is at the start or the end of its bays.
      expect(windowAt!.array[v * 2]! % 1).toBeCloseTo(0, 3);
    }
  });

  it('never draws a small building all of glass by chance, and a large one sometimes', () => {
    const row = (side: number, heightM: number) =>
      tile(
        Array.from({ length: 200 }, (_, i) =>
          building(`p${i}`, (i % 20) * 40 - 400, Math.floor(i / 20) * 40, side, side, { heightM }),
        ),
      );
    const glassy = (features: TileFeatures) => {
      const { attributes, index, owner } = mesh(buildTile(features, current), 'facades');
      const shades = new Map<number, number>();
      for (const [t, i] of owner!.entries())
        shades.set(i, shadeOf(attributes!.windowSeed!.array[index[t * 3]!]!));
      expect(shades.size).toBe(200);
      return [...shades.values()].filter((shade) => shade >= 9.55).length;
    };
    expect(glassy(row(10, 15))).toBe(0);
    expect(glassy(row(25, 8))).toBe(0);
    expect(glassy(row(25, 15))).toBeGreaterThan(0);
  });

  it('gives a small office no curtain wall, unless its map entry says glass', () => {
    const kinds = (side: number, material?: string) => {
      const offices = Array.from({ length: 60 }, (_, i) =>
        building(`o${i}`, (i % 10) * 60 - 300, Math.floor(i / 10) * 60, side, side, {
          ...{ sub: 'office', heightM: 14, ...(material && { material }) },
        }),
      );
      const { facade, windowInfo } = mesh(buildTile(tile(offices), current), 'facades').attributes!;
      // Of the walls with windows.
      const walls = [...Array(facade!.array.length / 4).keys()].filter(
        (v) => windowInfo!.array[v * 3 + 2]! > 0,
      );
      return new Set(walls.map((v) => Math.floor(facade!.array[v * 4]! + 0.01)));
    };
    const curtain = 2;
    expect(kinds(15).has(curtain)).toBe(false);
    expect(kinds(30).has(curtain)).toBe(true);
    expect(kinds(15, 'glass').has(curtain)).toBe(true);
  });

  it('gives window numbers at `light` only to walls that have something to draw', () => {
    // Too low for a storey's windows, and a storey higher.
    const at = (heightM: number) =>
      buildTile(tile([building('a', 0, 0, 12, 10, { heightM, sub: 'house' })]), current, {
        detail: 'light',
      }).meshes.map(({ material }) => material);
    expect(at(2.9)).not.toContain('walls');
    expect(at(6.5)).toContain('walls');
  });

  it('leaves the thin things on roofs to `full`', () => {
    const low = tile([building('low', 0, 0, 12, 10, { heightM: 4, roof: { shape: 'flat' } })]);
    const count = (detail: 'town' | 'full') =>
      buildTile(low, current, { detail }).meshes.reduce((n, m) => n + m.index.length / 3, 0);
    // The edging of its four sides, five faces each.
    expect(count('full') - count('town')).toBeGreaterThanOrEqual(4 * 10);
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
