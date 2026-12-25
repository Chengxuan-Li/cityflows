import { describe, expect, it } from 'vitest';
import {
  CELLS,
  coarseContent,
  coarseErrorM,
  coarseLevels,
  coarseTile,
  keepsBox,
  mergeCoarse,
  simplify3,
  splitCoarse,
  thinCoarse,
  type CoarseTile,
} from './coarse';
import { GROUND_TEX, paintGround, shrinkGround } from './coarse-ground';
import { decodeLayerTile, encodeLayerTile } from './layers/format';

// Large regions, Stage 1: the coarse levels, z8 to z13. A tile made from its children (four by four
// or two by two) takes their raster and pictures down and keeps the buildings its level keeps; a
// z13 tile is a quarter of its z12 tile; each level keeps a box only as large as its error; a
// coarse tile goes through the layer tile format unchanged.

/** A z12 tile's side (as A2's: 6.3 km), its error 24.5 m. */
const SIZE = 6400;

/** An L2 tile (z12) under L3 tile (z10) 5/7: its ground at height `x + y` of its corners, its
 * cells coloured by its place, one small and one tall building, a motorway and a secondary road. */
function child(i: number, j: number, ground = true, z = 12, x0 = 20, y0 = 28): CoarseTile {
  const n = CELLS + 1;
  const heights = new Float32Array(n * n);
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) heights[r * n + c] = i * CELLS + c + (j * CELLS + r) * 1000;
  const colours = new Uint8Array(CELLS * CELLS * 4);
  for (let k = 0; k < CELLS * CELLS; k++)
    colours.set(ground ? [10 * i, 10 * j, (k % 4) * 20, 255] : [0, 0, 0, 0], 4 * k);
  return {
    z,
    x: x0 + i,
    y: y0 + j,
    corner: { x: i * SIZE, z: j * SIZE },
    size: SIZE,
    heights,
    colours,
    buildings: {
      // A house, a hall and a tower block's: 10, 60 and 150 m long.
      at: Float32Array.from([10, 10, 50, 50, 4000, 4000]),
      sides: Float32Array.from([10, 5, 60, 50, 150, 40]),
      turn: Float32Array.from([0, 0.5, 1]),
      rise: Float32Array.from([0, 8, 0, 12, 0, 30]),
      colour: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      area: Float32Array.from([50, 3000, 6000]),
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
    // Only the tower block (z10's error 100 m: 150 m long), from its child's corner; only the
    // motorway, simplified to its ends.
    expect(tile.buildings.turn.length).toBe(16);
    expect([...tile.buildings.at.subarray(0, 2)]).toEqual([4000, 4000]);
    expect([...tile.buildings.at.subarray(2, 4)]).toEqual([SIZE + 4000, 4000]);
    expect(tile.roads.cls.every((c) => c === 0)).toBe(true);
    expect(tile.roads.first.length).toBe(16);
    expect(tile.roads.points.length).toBe(16 * 2 * 3);
  });

  it('makes a z11 tile from its two by two z12 tiles', () => {
    const children = [child(0, 0), child(1, 0), child(0, 1, false)].map((c) => ({
      ...c,
      ground: new Uint8Array(GROUND_TEX * GROUND_TEX * 4).fill(c.x === 20 ? 0 : 252),
    }));
    const tile = mergeCoarse(11, 10, 14, { x: 0, z: 0 }, 2 * SIZE, children)!;
    const n = CELLS + 1;
    // Every second corner of the children's.
    for (const [c, r] of [
      [0, 0],
      [5, 3],
      [32, 32],
      [64, 0],
      [33, 20],
    ] as const)
      expect(tile.heights[r * n + c]).toBe(2 * c + 2 * r * 1000);
    // A cell the mean of its four (blue 0, 20, 0, 20: 10); none under the child without ground.
    expect([...tile.colours.subarray(0, 4)]).toEqual([0, 0, 10, 255]);
    expect(tile.colours[4 * (40 * CELLS + 10) + 3]).toBe(0);
    // The hall and the tower block (z11: 50 m) of each child; the motorway and the secondary road.
    expect(coarseErrorM(2 * SIZE)).toBe(50);
    expect(tile.buildings.turn.length).toBe(6);
    expect([...tile.buildings.sides.filter((_, k) => k % 2 === 0)].sort((a, b) => a - b)).toEqual([
      60, 60, 60, 150, 150, 150,
    ]);
    expect(tile.roads.cls.length).toBe(6);
    // The pictures taken down two times: black, white, and the missing one's cell (no ground: 0).
    const at = (x: number, z: number) => tile.ground![4 * (z * GROUND_TEX + x)];
    expect([at(10, 10), at(200, 10), at(10, 200), at(200, 200)]).toEqual([0, 252, 0, 0]);
    expect(() => mergeCoarse(11, 10, 14, { x: 0, z: 0 }, 2 * SIZE, [child(2, 0)])).toThrow(
      /not a child/,
    );
  });

  it('splits a z12 tile into its z13 quarters', () => {
    const parent = child(1, 2);
    const ground = new Uint8Array(GROUND_TEX * GROUND_TEX * 4).fill(5);
    const q = splitCoarse(parent, 1, 0, null, ground);
    expect([q.z, q.x, q.y, q.size]).toEqual([13, 43, 60, SIZE / 2]);
    expect(q.corner).toEqual({ x: SIZE + SIZE / 2, z: 2 * SIZE });
    expect(q.ground).toBe(ground);
    const n = CELLS + 1;
    // Its corners on the parent's mesh: every second one the parent's, those between halfway.
    expect(q.heights[0]).toBe(parent.heights[32]);
    expect(q.heights[2 * n + 2]).toBe(parent.heights[n + 33]);
    expect(q.heights[n + 1]).toBe((parent.heights[32]! + parent.heights[n + 33]!) / 2);
    expect(q.heights[64 * n + 64]).toBe(parent.heights[32 * n + 64]);
    // Each cell of the parent's two by two.
    for (const [c, r] of [
      [0, 0],
      [1, 1],
      [63, 63],
      [10, 7],
    ] as const) {
      const k = 4 * ((r >> 1) * CELLS + 32 + (c >> 1));
      expect([...q.colours.subarray(4 * (r * CELLS + c), 4 * (r * CELLS + c) + 4)]).toEqual([
        ...parent.colours.subarray(k, k + 4),
      ]);
    }
    // The tower block's middle (4000, 4000) is in quarter (1, 1); none of the others is in (1, 0).
    expect(q.buildings.turn.length).toBe(0);
    const tower = splitCoarse(parent, 1, 1, null, null);
    expect([...tower.buildings.at]).toEqual([4000 - SIZE / 2, 4000 - SIZE / 2]);
    expect(tower.ground).toBeUndefined();
    // The hall in quarter (0, 0) (z13 keeps 12.5 m and up: not the house); the roads whose middle
    // point is in it, from its corner, as they were.
    const first = splitCoarse(parent, 0, 0, null, null);
    expect([...first.buildings.sides.filter((_, k) => k % 2 === 0)]).toEqual([60]);
    expect(first.roads.cls.length).toBe(2);
    expect([...first.roads.points]).toEqual([...parent.roads.points]);
    // Heights given (the pack's terrain) are taken as they are.
    const heights = new Float32Array(n * n).fill(3);
    expect(splitCoarse(parent, 0, 0, heights, null).heights).toBe(heights);
  });

  it("keeps a box as large as its level's error, by its long side or its height", () => {
    // At 2 px of error a level shows from errorM * f / 2; a box of side s there spans 2 s / errorM
    // px: kept from 2 px, so from the error.
    expect(keepsBox(24.5, 10, 24.5)).toBe(true);
    expect(keepsBox(24, 10, 24.5)).toBe(false);
    expect(keepsBox(12, 30, 24.5)).toBe(true);
    const thin = thinCoarse(child(0, 0));
    expect([...thin.buildings.sides]).toEqual([60, 50, 150, 40]);
    expect([...thin.buildings.colour]).toEqual([4, 5, 6, 7, 8, 9]);
    expect([...thin.buildings.at]).toEqual([50, 50, 4000, 4000]);
  });

  it("gives each level's error, every zoom from z8 to z13 half the one before", () => {
    const levels = coarseLevels({ tileM: 392.162109375, origin: { x: 0, y: 0 } });
    expect(Object.keys(levels)).toEqual(['8', '9', '10', '11', '12', '13']);
    expect(levels['13']).toEqual({ errorM: 12.26 });
    expect(levels['12']).toEqual({ errorM: 24.51 });
    expect(levels['8']).toEqual({ errorM: 392.16 });
    for (let z = 8; z < 13; z++)
      expect(levels[String(z)]!.errorM / levels[String(z + 1)]!.errorM).toBeCloseTo(2, 2);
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
