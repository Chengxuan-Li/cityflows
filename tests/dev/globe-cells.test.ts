// Prototype (not for main): a coarse tile drawn without some of its cells (dev/globe/cells.ts).
import { describe, expect, it } from 'vitest';
import { cutBoxes, cutGround } from '../../dev/globe/cells';
import { boxMesh, type Box } from '../../dev/globe/coarse';
import { groundMesh } from '../../dev/globe/ground';
import { lightGround } from '../../dev/globe/layout';
import { tileFrame } from '../../dev/globe/overture';

const frame = tileFrame({ z: 12, x: 2137, y: 1423 });
const height = (x: number, y: number) => 300 + 40 * Math.sin(x / 900) + 25 * Math.cos(y / 700);
const DEPTH = 40;
const cellM = frame.sideM / 4;

interface Triangle {
  corners: number[][];
  normal: number[];
}
function trianglesOf(positions: Float32Array, indices: ArrayLike<number>, count: number) {
  const out: Triangle[] = [];
  for (let i = 0; i < count; i += 3) {
    const corners = [0, 1, 2].map((k) => [
      ...positions.subarray(indices[i + k]! * 3, indices[i + k]! * 3 + 3),
    ]);
    const [a, b, c] = corners as [number[], number[], number[]];
    const u = b.map((v, k) => v - a[k]!),
      v = c.map((w, k) => w - a[k]!);
    out.push({
      corners,
      normal: [
        u[1]! * v[2]! - u[2]! * v[1]!,
        u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!,
      ],
    });
  }
  return out;
}
const cut = (mask: number) => {
  const ground = cutGround(lightGround(groundMesh(frame, height)), DEPTH);
  const count = ground.cut.write(mask);
  return trianglesOf(ground.positions, ground.cut.indices as Uint16Array, count);
};
const middle = ({ corners }: Triangle, axis: number) =>
  corners.reduce((sum, corner) => sum + corner[axis]!, 0) / 3;
const cellOf = (triangle: Triangle) => {
  const at = (axis: number) => Math.floor((middle(triangle, axis) + frame.sideM / 2) / cellM);
  return 4 * at(2) + at(0);
};
const flat = (triangle: Triangle) => triangle.normal[1]! > 1e-6;

describe('the ground without some of its cells', () => {
  it('is the whole mesh, unchanged, for no mask', () => {
    const mesh = lightGround(groundMesh(frame, height));
    const { cut: list } = cutGround(mesh, DEPTH);
    const count = list.write(0);
    expect([...(list.indices as Uint16Array).subarray(0, count)]).toEqual([...mesh.indices]);
  });

  it('leaves out the cells whose bits are set, and no others', () => {
    // The north-west and south-east cells, and two in the middle.
    const mask = 1 | (1 << 15) | (1 << 5) | (1 << 6);
    const drawn = new Map<number, number>();
    for (const triangle of cut(mask).filter(flat))
      drawn.set(cellOf(triangle), (drawn.get(cellOf(triangle)) ?? 0) + 1);
    expect([...drawn.keys()].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 16 }, (_, i) => i).filter((i) => !((mask >> i) & 1)),
    );
    expect(new Set(drawn.values())).toEqual(new Set([16 * 16 * 2]));
  });

  it.each([
    ['corners', 0b1001_0000_0000_1001],
    ['the north edge', 0b0000_0000_0000_1111],
    ['the west edge', 0b0001_0001_0001_0001],
    ['all but one corner', 0b0111_1111_1111_1111],
    ['the middle', 0b0000_0110_0110_0000],
    ['all', 0xffff],
  ])('is right at the edges too: without %s', (_, mask) => {
    const out = (row: number, column: number) => Boolean((mask >> (4 * row + column)) & 1);
    const triangles = cut(mask);
    const cells = triangles.filter(flat).map(cellOf);
    for (let i = 0; i < 16; i++)
      expect(cells.filter((cell) => cell === i)).toHaveLength((mask >> i) & 1 ? 0 : 16 * 16 * 2);
    // A skirt stands wherever a cell that is drawn borders on none: one left out, or the outside.
    let borders = 0;
    for (let row = 0; row < 4; row++)
      for (let column = 0; column < 4; column++)
        for (const [r, c] of [
          [row - 1, column],
          [row + 1, column],
          [row, column - 1],
          [row, column + 1],
        ] as const)
          if (!out(row, column) && (r < 0 || c < 0 || r > 3 || c > 3 || out(r, c))) borders++;
    expect(triangles.filter((t) => !flat(t))).toHaveLength(borders * 16 * 2);
  });

  it('has a skirt on every side of a cell that is left out, facing it', () => {
    // Row 1, column 2.
    const cell = { row: 1, column: 2 };
    const walls = cut(1 << (4 * cell.row + cell.column)).filter((t) => !flat(t));
    const edge = frame.sideM / 2 - 1;
    const inside = walls.filter(
      (t) => Math.abs(middle(t, 0)) < edge && Math.abs(middle(t, 2)) < edge,
    );
    expect(inside).toHaveLength(4 * 16 * 2);
    const centre = [
      (cell.column + 0.5) * cellM - frame.sideM / 2,
      (cell.row + 0.5) * cellM - frame.sideM / 2,
    ];
    for (const wall of inside) {
      const toCentre = [centre[0]! - middle(wall, 0), centre[1]! - middle(wall, 2)];
      expect(wall.normal[0]! * toCentre[0]! + wall.normal[2]! * toCentre[1]!).toBeGreaterThan(0);
      const heights = wall.corners.map((corner) => corner[1]!);
      expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(DEPTH - 5);
    }
  });

  it('has skirts at its own edge that face out of the tile', () => {
    const walls = cut(0).filter((t) => !flat(t));
    expect(walls).toHaveLength(4 * 64 * 2);
    for (const wall of walls)
      expect(wall.normal[0]! * middle(wall, 0) + wall.normal[2]! * middle(wall, 2)).toBeGreaterThan(
        0,
      );
  });

  it('has no skirt between two cells that are both left out', () => {
    const pair = cut((1 << 5) | (1 << 6)).filter((t) => !flat(t)).length;
    const none = cut(0).filter((t) => !flat(t)).length;
    expect(pair - none).toBe(6 * 16 * 2);
  });

  it('takes back what it left out', () => {
    const ground = cutGround(lightGround(groundMesh(frame, height)), DEPTH);
    const count = ground.cut.write(0);
    const before = (ground.cut.indices as Uint16Array).slice(0, count);
    ground.cut.write(0xfffe);
    expect(ground.cut.write(0)).toBe(count);
    expect((ground.cut.indices as Uint16Array).slice(0, count)).toEqual(before);
  });
});

describe('the boxes without some of the cells', () => {
  it('leaves out those that stand in them', () => {
    const box = (column: number, row: number): Box => ({
      x: (column + 0.5) * cellM - frame.sideM / 2,
      y: (row + 0.5) * cellM - frame.sideM / 2,
      ux: 1,
      uy: 0,
      long: 60,
      short: 20,
      bottomM: 0,
      topM: 12,
    });
    const packed = boxMesh([box(0, 0), box(2, 1), box(3, 3)], () => 0);
    const positions = packed.attributes.position!.array as Float32Array;
    const whole = packed.index as Uint16Array;
    const { indices, write } = cutBoxes(positions, whole, frame);
    expect(write(0)).toBe(90);
    expect([...(indices as Uint16Array)]).toEqual([...whole]);
    expect(write(1 << 6)).toBe(60);
    const left = trianglesOf(positions, indices as Uint16Array, 60).map(cellOf);
    expect(new Set(left)).toEqual(new Set([0, 15]));
    expect(write(0xffff)).toBe(0);
  });
});
