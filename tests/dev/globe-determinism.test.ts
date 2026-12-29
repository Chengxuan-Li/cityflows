// Prototype (not for main): two builds of the same tile give the same bytes, whatever the same
// worker built in between. The painted ground's texture needs a canvas and is not compared here.
import { describe, expect, it } from 'vitest';
import { assembleBuildings } from '../../dev/globe/assemble';
import { detailLayers, detailParts, type DetailPart } from '../../dev/globe/detail';
import { groundMesh, plantTrees, terrainGrid } from '../../dev/globe/ground';
import { buildingMesh } from '../../dev/globe/job-build';
import { tileFrame, type TileId } from '../../dev/globe/overture';
import { worldSheet } from '../../dev/globe/sheets';
import { createTerrain } from '../../src/render3d/terrain';
import { town } from './globe-town';

const here = { z: 14, x: 8549, y: 5695 },
  elsewhere = { z: 14, x: 8203, y: 5450 };

/** Sent as a worker sends it, so that a buffer the first build handed over is gone for the next. */
const sent = <T>(message: T, transfer: readonly unknown[]): T =>
  structuredClone(message, {
    transfer: transfer.filter((item) => item instanceof ArrayBuffer),
  });

/** Every buffer in a message by its path, as bytes, and the rest of it as text. */
function contents(message: unknown) {
  const buffers = new Map<string, Uint8Array>();
  const plain: Record<string, unknown> = {};
  const walk = (value: unknown, path: string) => {
    if (value instanceof ArrayBuffer) buffers.set(path, new Uint8Array(value));
    else if (ArrayBuffer.isView(value))
      buffers.set(
        `${path}:${value.constructor.name}`,
        new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
      );
    else if (value && typeof value === 'object')
      for (const [key, item] of Object.entries(value)) walk(item, `${path}/${key}`);
    else plain[path] = value;
  };
  walk(message, '');
  return { buffers, plain };
}

function expectSame(a: unknown, b: unknown) {
  const one = contents(a),
    two = contents(b);
  expect([...two.buffers.keys()]).toEqual([...one.buffers.keys()]);
  const different = [...one.buffers].filter(
    ([path, bytes]) => Buffer.compare(bytes, two.buffers.get(path)!) !== 0,
  );
  expect(different.map(([path]) => path)).toEqual([]);
  expect(two.plain).toEqual(one.plain);
  return one;
}

describe('two builds of a tile', () => {
  const ownView = (tile: TileId, detail: 'near' | 'far') => {
    const { own, facts, heightAt } = town(tile);
    const frame = tileFrame(tile);
    const assembled = assembleBuildings(frame, own, [], { world: worldSheet });
    const { picks } = assembled;
    const terrain = createTerrain(terrainGrid(frame, heightAt), []);
    const { packed } = buildingMesh(frame, assembled, terrain, detail, '');
    const mask = new Uint8ClampedArray(64 * 64 * 4).fill(255, 0, 64 * 64);
    const { trees } = plantTrees(frame, mask, 64, facts.land, terrain.groundAt, 44, 9000);
    const ground = groundMesh(frame, terrain.groundAt);
    const buffers = [...Object.values(packed.attributes).map((a) => a.array), trees];
    return sent(
      { buildings: packed, ground, trees, picks },
      buffers.map((array) => array.buffer),
    );
  };
  for (const detail of ['near', 'far'] as const)
    it(`give the same bytes for its own view (${detail})`, () => {
      const first = ownView(here, detail);
      ownView(elsewhere, detail);
      const { buffers } = expectSame(first, ownView(here, detail));
      expect(first.trees.length).toBeGreaterThan(100);
      expect([...buffers.keys()].some((path) => path.includes('/buildings/ids/'))).toBe(true);
    });

  const nearDetail = (tile: TileId, quarters?: readonly number[]) => {
    const { own, facts, heightAt } = town(tile);
    const frame = tileFrame(tile);
    const { features } = assembleBuildings(frame, own, [], { world: worldSheet });
    // Each part is handed over before the next is built, as the job does it.
    const steps = detailParts(frame, facts, features, heightAt, {
      layers: detailLayers,
      cells: 164,
      landCover: true,
      crowns: 'model',
      quarters,
    });
    const parts: Omit<DetailPart, 'transfer'>[] = [];
    let step = steps.next();
    for (; !step.done; step = steps.next())
      if (step.value) {
        const { transfer, ...part } = step.value;
        parts.push(sent(part, transfer));
      }
    const stats = step.value;
    expect(stats.errors).toEqual([]);
    expect(stats.ok).toBe(true);
    const { counts, sizes } = stats;
    return { parts, counts, sizes };
  };
  it('give the same bytes for its near detail', () => {
    const first = nearDetail(here);
    // The town has something in every layer but the bridges and the airport.
    const drawn = new Set(first.parts.filter(({ bytes }) => bytes > 0).map(({ name }) => name));
    for (const name of ['streets', 'ground', 'buildings', 'trees', 'greenery', 'water', 'rail'])
      expect(drawn).toContain(name);
    expect(drawn).toContain('decor');
    for (const size of Object.values(first.sizes)) expect(size.skipped).toBe(0);
    nearDetail(elsewhere);
    expectSame(first, nearDetail(here));
  });

  it('give the same bytes for a quarter, whatever the order they are built in', () => {
    const byBlock = (order: readonly number[]) => {
      const { parts } = nearDetail(here, order);
      expect(parts.map(({ block }) => block)).toEqual(
        // The streets, the bridges and the decor come in two parts.
        order.flatMap((block) => ['streets', 'bridges', 'decor', ...detailLayers].map(() => block)),
      );
      return [0, 1, 2, 3].map((block) => parts.filter((part) => part.block === block));
    };
    const first = byBlock([0, 1, 2, 3]);
    expect(first.every((parts) => parts.some(({ bytes }) => bytes > 0))).toBe(true);
    expectSame(first, byBlock([3, 1, 0, 2]));
    expectSame(first, byBlock([2, 3, 1, 0]));
  });
});
