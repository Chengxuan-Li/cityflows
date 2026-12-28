import { describe, expect, it } from 'vitest';
import { CELLS, GROUND_TEX } from './coarse';
import { paintGround } from './coarse-ground';

// Large regions, Stage 1: the coarse tiles' picture of the ground, painted by the join from the
// detailed levels' tiles (Frankfurt's build side; its taking down, `shrinkGround`, is the core's:
// coarse.test.ts).

describe('tiled region: the coarse ground picture', () => {
  it("paints the ground's picture: classes, then triangles over them; holes from neighbours", () => {
    // A 64 m tile: its left half class 1 (grey, plain ground), its right half class 2 (land cover,
    // its gain), a hole in the middle row of the left half; water over the top left quarter.
    const n = 64;
    const classes = new Uint8Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) classes[j * n + i] = i < 32 ? 1 : 2;
    for (let i = 0; i < 32; i++) classes[32 * n + i] = 0;
    const table = [200, 200, 200, 0, 0, 0, 100, 100, 100, 16, 0, 0];
    const cells = new Uint8Array(CELLS * CELLS * 4);
    const picture = paintGround(
      { x: 0, z: 0 },
      64,
      cells,
      [{ origin: { x: 0, z: 0 }, sizeM: 64, n, classes, table, stride: 6 }],
      [
        [
          {
            origin: { x: 0, z: 0 },
            positions: [0, 0, 0, 32, 0, 0, 0, 0, 32, 32, 0, 32],
            index: [0, 2, 1, 1, 2, 3],
            colours: [0, 0, 1],
            water: true,
          },
        ],
      ],
    );
    const at = (x: number, z: number) => {
      const t =
        4 * (Math.floor((z / 64) * GROUND_TEX) * GROUND_TEX + Math.floor((x / 64) * GROUND_TEX));
      return [...picture.subarray(t, t + 4)];
    };
    // The water's texels, its share in alpha.
    expect(at(10, 10)).toEqual([0, 0, 252, 255]);
    const plain = at(10, 50),
      cover = at(50, 50);
    expect(plain[3]).toBe(0);
    // Plain ground lighter than the land cover, both grey turned by their gains (less blue).
    expect(plain[0]).toBeGreaterThan(cover[0]!);
    expect(cover[2]).toBeLessThan(cover[0]!);
    // The hole's row (a metre: four texels) takes the ground beside it, its edge the water's.
    expect(at(10, 32.9)).toEqual(plain);
    expect(at(10, 32.1)).toEqual([0, 0, 252, 255]);
  });
});
