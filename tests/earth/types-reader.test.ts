/** The facts that the readers of tiles give their buildings: the same in the quick answer, in the full one
 * and for a building that a tile's edge cuts. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TileFeatures } from '../../src/earth/contract';
import { createTiles } from '../../src/earth/tiles';
import { pack, unpack } from '../../src/earth/tiles/packed';
import type { TypedBuilding } from '../../src/earth/types';
import { box, HOME, serve, type Made, type Trouble, type World } from './tiles-served';

afterEach(() => vi.unstubAllGlobals());

function open(world: World, trouble?: Trouble) {
  const { fetch } = serve(world, trouble);
  vi.stubGlobal('fetch', fetch);
  return createTiles({ pausesMs: [1, 1, 1], answerMs: 200, woods: false });
}
const gone: Trouble = (url) =>
  url.includes('overturemaps') ? new Response('', { status: 410 }) : undefined;
const byRef = (tile: TileFeatures) =>
  new Map((tile.features as TypedBuilding[]).map((one) => [one.ref!, one.facts!]));

// A row of three inside, a pair over the edge of which the one is cut, and one alone.
const outlines: Record<string, Made['rings']> = {
  left: [box(1000, 1000, 10, 30)],
  middle: [box(1010, 1000, 10, 30)],
  right: [box(1020, 1000, 10, 30)],
  cut: [box(3900, 2000, 300, 40)],
  beside: [box(3900, 2040, 60, 40)],
  // In the next tile, out of this one's sight.
  beyond: [box(4200, 2000, 40, 40)],
  alone: [box(3000, 3000, 20, 20)],
};
const overture: World = {
  building: Object.entries(outlines).map(([id, rings]) => ({ id, rings })),
};
const free: World = {
  free: {
    building: Object.values(outlines).map((rings, i) => ({
      rings,
      props: { render_height: 6 + i, render_min_height: 0 },
    })),
  },
};

describe.each([
  ['Overture', () => open(overture)],
  ['OpenFreeMap', () => open(free, gone)],
])('the facts from %s', (_, start) => {
  it('are on every building, and the same in the quick answer', async () => {
    const { fetchTile, fetchTileFirst } = start();
    const first = byRef(await fetchTileFirst(14, HOME.x, HOME.y)),
      full = byRef(await fetchTile(14, HOME.x, HOME.y));
    expect([first.size, full.size]).toEqual([5, 6]);
    for (const facts of full.values()) expect(facts.areaM2).toBeGreaterThan(0);
    for (const [ref, facts] of first) expect(full.get(ref)).toEqual(facts);
  });

  it('say which stand against others, over the edge of the tile too', async () => {
    const { fetchTile } = start();
    const facts = [...byRef(await fetchTile(14, HOME.x, HOME.y)).values()];
    const touches = facts.map((one) => one.touches).sort((a, b) => a - b);
    // Alone; cut (60 and 40 of 680); beside (60 of 200); the ends of the row; its middle.
    for (const [i, share] of [0, 100 / 680, 0.3, 0.375, 0.375, 0.75].entries())
      expect(Math.abs(touches[i]! - share), `${i}`).toBeLessThan(0.04);
  });

  it('come through the packing', async () => {
    const tile = await start().fetchTile(14, HOME.x, HOME.y);
    expect(byRef(unpack(pack(tile).value))).toEqual(byRef(tile));
  });
});
