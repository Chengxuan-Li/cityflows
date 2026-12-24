import { describe, expect, it } from 'vitest';
import {
  CELLS,
  coarseContent,
  coarseTile,
  mergeCoarse,
  simplify3,
  type CoarseTile,
} from './coarse';
import { GROUND_TEX, paintGround, shrinkGround } from './coarse-ground';
import { decodeLayerTile, encodeLayerTile } from './layers/format';

// Large regions, Stage 1: the coarse levels. An L3 tile made from its sixteen L2 tiles takes their
// raster down four times and keeps the buildings and roads its level keeps; a coarse tile goes
// through the layer tile format unchanged.

const SIZE = 100;

/** An L2 tile (z12) under L3 tile (z10) 5/7: its ground at height `x + y` of its corners, its
 * cells coloured by its place, one small and one tall building, a motorway and a secondary road. */
function child(i: number, j: number, ground = true): CoarseTile {
  const n = CELLS + 1;
  const heights = new Float32Array(n * n);
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) heights[r * n + c] = i * CELLS + c + (j * CELLS + r) * 1000;
  const colours = new Uint8Array(CELLS * CELLS * 4);
  for (let k = 0; k < CELLS * CELLS; k++)
    colours.set(ground ? [10 * i, 10 * j, (k % 4) * 20, 255] : [0, 0, 0, 0], 4 * k);
  return {
    z: 12,
    x: 20 + i,
    y: 28 + j,
    corner: { x: i * SIZE, z: j * SIZE },
    size: SIZE,
    heights,
    colours,
    buildings: {
      at: Float32Array.from([10, 10, 50, 50]),
      sides: Float32Array.from([10, 5, 60, 50]),
      turn: Float32Array.from([0, 0.5]),
      rise: Float32Array.from([0, 8, 0, 12]),
      colour: Uint8Array.from([1, 2, 3, 4, 5, 6]),
      area: Float32Array.from([50, 3000]),
    },
    roads: {
      first: Uint32Array.from([0, 3]),
      cls: Uint8Array.from([0, 3]),
      points: Float32Array.from([0, 1, 0, 50, 1, 0.5, 100, 1, 0, 0, 1, 10, 100, 1, 10]),
    },
  };
}

describe('tiled region: coarse levels', () => {
  it('makes an L3 tile from its L2 tiles', () => {
    const children = [];
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) children.push(child(i, j, i !== 3));
    const tile = mergeCoarse(10, 5, 7, { x: 0, z: 0 }, 4 * SIZE, children)!;
    const n = CELLS + 1;
    // Every fourth corner of the children's: (c, r) is the children's (4c, 4r).
    for (const [c, r] of [
      [0, 0],
      [5, 3],
      [16, 16],
      [64, 64],
      [33, 47],
    ] as const)
      expect(tile.heights[r * n + c]).toBe(4 * c + 4 * r * 1000);
    // A cell's colour: the mean of its sixteen (blue 0, 20, 40, 60 four times: 30).
    expect([...tile.colours.subarray(0, 4)]).toEqual([0, 0, 30, 255]);
    const k = 4 * (20 * CELLS + 40);
    expect([...tile.colours.subarray(k, k + 4)]).toEqual([20, 10, 30, 255]);
    // No ground under the fourth column of children.
    expect(tile.colours[4 * (5 * CELLS + 60) + 3]).toBe(0);
    // Only the large building, from its child's corner; only the motorway, simplified to its ends.
    expect(tile.buildings.turn.length).toBe(16);
    expect([...tile.buildings.at.subarray(0, 2)]).toEqual([50, 50]);
    expect([...tile.buildings.at.subarray(2, 4)]).toEqual([150, 50]);
    expect(tile.roads.cls.every((c) => c === 0)).toBe(true);
    expect(tile.roads.first.length).toBe(16);
    expect(tile.roads.points.length).toBe(16 * 2 * 3);
  });

  it('goes through the layer tile format unchanged', () => {
    const tile = { ...child(1, 2), ground: new Uint8Array(GROUND_TEX * GROUND_TEX * 4).fill(7) };
    const encoded = encodeLayerTile('coarse', '21-30', tile.corner, coarseContent(tile))!;
    expect(coarseTile(decodeLayerTile(encoded.bytes))).toEqual(tile);
  });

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
    // Four texels taken down to one, in linear light: black and white make 188, not 128.
    const black = new Uint8Array(GROUND_TEX * GROUND_TEX * 4);
    for (let t = 0; t < GROUND_TEX * GROUND_TEX; t += 2) black.fill(255, 4 * t, 4 * t + 4);
    const small = shrinkGround([{ i: 0, j: 0, ground: black }], cells.fill(9));
    expect(small[0]).toBe(188);
    expect(small[3]).toBe(128);
    // Where no child is, the cell's colour.
    expect(small[4 * (GROUND_TEX * GROUND_TEX - 1)]).toBe(9);
  });

  it('simplifies lines on x and z', () => {
    expect(simplify3([0, 0, 0, 5, 9, 0.1, 10, 0, 0], 1)).toEqual([0, 0, 0, 10, 0, 0]);
    expect(simplify3([0, 0, 0, 5, 9, 3, 10, 0, 0], 1)).toEqual([0, 0, 0, 5, 9, 3, 10, 0, 0]);
  });
});
