import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { TileSource } from '../../release';
import { encodeLayerTile, type LayerManifest } from '../format';
import { blockHeightAt, TERRAIN_HEIGHTS, type HeightsExtra } from './heights';
import { createGround } from './view';

/** A source of two heights tiles (0-0 and 1-0, 1 km), each a 3 by 3 block at its own slope. */
function source(withTerrain: boolean) {
  const block = (c: number): HeightsExtra & { h: Int16Array } => ({
    originM: { x: c * 1000, y: 0 },
    cellM: 500,
    cols: 3,
    rows: 3,
    baseM: 100,
    h: Int16Array.from({ length: 9 }, (_, k) => (c + 1) * (k % 3) * 10),
  });
  const files = new Map<string, Uint8Array>();
  for (const c of [0, 1]) {
    const { h, ...extra } = block(c);
    const tile = encodeLayerTile(
      TERRAIN_HEIGHTS,
      `${c}-0`,
      { x: c * 1000, z: 0 },
      {
        instances: { heights: { h: { array: h, itemSize: 1 } } },
        extra,
      },
    )!;
    files.set(`layers/${TERRAIN_HEIGHTS}/${c}-0.bin.gz`, new Uint8Array(gzipSync(tile.bytes)));
  }
  const manifest: LayerManifest = {
    layer: TERRAIN_HEIGHTS,
    grid: 'ground',
    origin: { x: 0, z: 0 },
    tileM: 1000,
    complete: true,
    tiles: Object.fromEntries(
      [0, 1].map((c) => [`${c}-0`, { bytes: 1, raw: 1, ms: 0, triangles: 0, instances: 9 }]),
    ),
  };
  const read: string[] = [];
  const tiles = {
    json: async (path: string) =>
      withTerrain && path === `layers/${TERRAIN_HEIGHTS}/manifest.json` ? manifest : null,
    bytes: async (path: string) => {
      read.push(path);
      return files.get(path)!;
    },
    onChange: () => {},
    lazy: false,
  } as unknown as TileSource;
  return { tiles, read, block };
}

describe('tiled region: the ground from heights tiles', () => {
  it('streams the tiles round the target and gives their heights, a stand-in until then', async () => {
    const { tiles, read, block } = source(true);
    const ground = createGround(Promise.resolve(tiles), () => 42);
    // The tiles a drawn square waits for.
    await ground.ready({ minX: 100, minZ: 100, maxX: 200, maxZ: 200 });
    expect(ground.terrain).toBe(true);
    expect(read).toEqual([`layers/${TERRAIN_HEIGHTS}/0-0.bin.gz`]);
    expect(ground.sample(250, 300)).toEqual({ h: blockHeightAt(block(0), 250, 300), exact: true });
    // The other tile's point: from the nearest held until its own comes.
    expect(ground.sample(1500, 300).exact).toBe(false);
    ground.want(1500, 300, 600);
    await ground.ready({ minX: 1400, minZ: 100, maxX: 1600, maxZ: 200 });
    expect(ground.sample(1500, 300)).toEqual({
      h: blockHeightAt(block(1), 1500, 300),
      exact: true,
    });
    expect(ground.version).toBe(2);
    expect(ground.error()).toBeNull();
  });

  it('a place without the layer is flat', async () => {
    const { tiles } = source(false);
    const ground = createGround(Promise.resolve(tiles), () => 42);
    await ground.ready({ minX: 0, minZ: 0, maxX: 10, maxZ: 10 });
    expect(ground.terrain).toBe(false);
    expect(ground.sample(5, 5)).toEqual({ h: 0, exact: true });
  });
});
