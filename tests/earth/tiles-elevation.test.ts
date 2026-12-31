import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Elevation,
  heightOf,
  heightsOf,
  pictureOf,
  quarterOf,
} from '../../src/earth/tiles/elevation';

describe('the heights in a picture', () => {
  it('are metres above the sea in red, green and blue', () => {
    expect(heightOf(128, 0, 0)).toBe(0);
    expect(heightOf(129, 22, 128)).toBe(278.5);
    expect(heightOf(127, 255, 0)).toBe(-1);
  });
  it('come back from a picture as they went into it, to 1/256 m', () => {
    const heights = Float32Array.of(-431.25, -0.5, 0, 278.125, 3399.61, 8848.9);
    heightsOf(pictureOf(heights)).forEach((height, i) =>
      expect(Math.abs(height - heights[i]!)).toBeLessThanOrEqual(1 / 512),
    );
  });
});

describe('a quarter of a tile as a tile of the next zoom', () => {
  // A slope: 10 m a point to the east, 1 m a point to the south.
  const side = 4;
  const slope = Float32Array.from({ length: 16 }, (_, i) => (i % side) * 10 + Math.floor(i / side));
  it('keeps the points of the coarse tile and has the ground between them in the middle', () => {
    expect([...quarterOf(slope, side, 0, 0).slice(0, 4)]).toEqual([0, 5, 10, 15]);
    expect([...quarterOf(slope, side, 0, 0)].filter((_, i) => i % side === 0)).toEqual([
      0, 0.5, 1, 1.5,
    ]);
  });
  it('goes on where its neighbour ends, and is level past the edge of the coarse tile', () => {
    expect([...quarterOf(slope, side, 1, 0).slice(0, 4)]).toEqual([20, 25, 30, 30]);
    expect(quarterOf(slope, side, 0, 1)[0]).toBe(2);
  });
});

describe('the tiles of the ground', () => {
  afterEach(() => vi.unstubAllGlobals());
  const net = { pausesMs: [0], answerMs: 500, bodyMs: 500, atOnce: 6 };
  /** A server with tiles to zoom 12, and finer ones where `finer` says so. */
  const served = (finer: (z: number) => boolean = () => false) => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      const [z, x, y] = /(\d+)\/(\d+)\/(\d+)\.webp$/.exec(url)!.slice(1).map(Number) as number[];
      asked.push(`${z}/${x}/${y}`);
      const there = z! <= 12 || finer(z!);
      return Promise.resolve(
        new Response(there ? Uint8Array.of(z!) : null, { status: there ? 200 : 404 }),
      );
    });
    const decode = vi.fn((picture: ArrayBuffer) =>
      Promise.resolve({ heights: new Float32Array(4).fill(new Uint8Array(picture)[0]!), side: 2 }),
    );
    return { asked, decode, elevation: new Elevation(net, decode) };
  };

  it('are handed on as they are served', async () => {
    const { elevation, decode } = served((z) => z === 14);
    const read = await elevation.read({ z: 14, x: 8549, y: 5695 });
    expect([...new Uint8Array(read as ArrayBuffer)]).toEqual([14]);
    expect(decode).not.toHaveBeenCalled();
  });
  it('are made of the coarser one where no survey is as fine, and that is asked for once', async () => {
    const { elevation, asked, decode } = served();
    const read = await elevation.read({ z: 14, x: 4916, y: 8812 });
    expect(read).toEqual({ heights: new Float32Array(4).fill(12), side: 2 });
    expect(asked).toEqual(['14/4916/8812', '13/2458/4406', '12/1229/2203']);
    // Its neighbours lie in the same tile that is not there.
    await elevation.read({ z: 14, x: 4917, y: 8812 });
    await elevation.read({ z: 13, x: 2458, y: 4406 });
    expect(asked).toHaveLength(3);
    expect(decode).toHaveBeenCalledTimes(1);
  });
  it('fail where the server does, rather than make up level ground', async () => {
    const { elevation } = served();
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status: 500 })));
    await expect(elevation.read({ z: 14, x: 1, y: 1 })).rejects.toThrow();
    await expect(elevation.read({ z: 9, x: 1, y: 1 })).rejects.toThrow();
  });
});
