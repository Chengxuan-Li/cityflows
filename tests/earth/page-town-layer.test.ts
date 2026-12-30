import { expect, it, vi } from 'vitest';
import type { Mesh } from 'three';
import {
  frameOf,
  tileKey,
  type TileBuilt,
  type TileId,
  type TileMesh,
} from '../../src/earth/contract';
import { reachOfAll, TownLayer } from '../../src/earth/page/town-layer';

const tile: TileId = { z: 14, x: 8549, y: 5695 };
const mesh = (material: string): TileMesh => ({
  material,
  positions: new Float32Array(9),
  normals: new Float32Array(9),
  colours: new Uint8Array(9),
  index: new Uint32Array([0, 1, 2]),
});
const built: TileBuilt = {
  ...{ tile, frame: frameOf(tile), rules: 'a', detail: 'town', bytes: 1 },
  ...{ meshes: [mesh('roofs'), mesh('trees')], ids: [], drawn: new Uint32Array(), transfer: [] },
};

it('grows trees after the buildings, once those stand everywhere, and no taller tile by a rebuild', () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const town = new TownLayer();
  const frames = (n: number) => {
    let moving = false;
    for (let i = 0; i < n; i++) {
      now += 50;
      moving = town['rise']();
    }
    return moving;
  };
  const shown = () => town['tiles'].get(tileKey(tile))!;
  const trees = () => shown().group.children[1] as Mesh;
  town.woods = false;
  town.add(built);
  expect(frames(20)).toBe(false);
  expect([town.hasRisen(tile), trees().visible]).toEqual([true, false]);
  town.woods = true;
  expect(frames(3)).toBe(true);
  expect(trees().visible).toBe(true);
  expect(trees().scale.y).toBeLessThan(1);
  expect(shown().group.scale.y).toBe(shown().group.scale.x);
  expect(frames(20)).toBe(false);
  expect(trees().scale.y).toBe(1);
  town.add(built);
  frames(1);
  expect(trees().scale.y).toBe(1);
  // On the way out the trees go before the buildings do.
  town.woods = false;
  frames(20);
  expect([town.hasRisen(tile), trees().visible]).toEqual([true, false]);
  vi.restoreAllMocks();
});

it('knows how far a tile reaches from its middle, so that none of it is left out at the picture’s edge', () => {
  expect(reachOfAll(new Float32Array([1, 0, 0, -30, 40, 0, 0, 3, 4]))).toBe(50);
  expect(reachOfAll(new Float32Array())).toBe(0);
});
