// Prototype (not for main): what a near detail's job (dev/globe/job-detail.ts) still holds when its worker
// is swept, seen with node's own collector in the place of the sweep.
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { DetailJob } from '../../dev/globe/job-detail';
import type { TileId } from '../../dev/globe/overture';

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;

/** The decoded tiles, and how many of them were left at each sweep, and as the generators began. */
const seen = vi.hoisted(() => ({
  decoded: [] as WeakRef<object>[],
  left: [] as (number | 'begun')[],
}));

vi.mock('../../dev/globe/sweep', () => ({
  sweep: () => {
    collect();
    seen.left.push(seen.decoded.filter((tile) => tile.deref()).length);
  },
}));
vi.mock('../../dev/globe/worker-data', async (original) => {
  const load = async (_: number, tile: TileId) => {
    // Not in the turn it is made in: a `WeakRef` keeps its object to the end of that.
    await new Promise((resolve) => setTimeout(resolve));
    const features = new Array<number>(1000).fill(tile.x);
    // What the tile holds: the job copies the tile itself.
    seen.decoded.push(new WeakRef(features));
    return { features };
  };
  return {
    ...(await original<object>()),
    ...{ loadBuildings: load, loadBase: load, loadStreets: load },
    ...{ loadHeights: async () => {}, request: async () => {}, post: () => {} },
  };
});
vi.mock('../../dev/globe/seams', () => ({
  factsRound: () => ({}),
  regionOf: () => ({ read: [0, 0, 1, 1] }),
  buildingsBeside: () => ({ features: [], picks: [] }),
}));
vi.mock('../../dev/globe/assemble', () => ({
  assembleBuildings: () => ({ features: [], picks: [] }),
}));
vi.mock('../../dev/globe/detail', () => ({
  // eslint-disable-next-line require-yield
  *detailParts() {
    seen.left.push('begun');
    return { ok: true, errors: [] };
  },
}));

it('has let go of every decoded tile before the generators begin', async () => {
  const { detail } = await import('../../dev/globe/job-detail');
  await detail({
    ...{ type: 'detail', id: 1, tile: { z: 14, x: 8549, y: 5695 }, sheets: { world: {} } },
    ...{ release: '', useCache: false, layers: [], cells: 160, landCover: false, crowns: 'model' },
  } as unknown as DetailJob);
  expect(seen.decoded.length).toBeGreaterThan(18);
  expect(seen.left).toEqual([0, 'begun']);
});
