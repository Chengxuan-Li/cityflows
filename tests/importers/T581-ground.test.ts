import { describe, expect, test } from 'vitest';
import { classify, Class, type Cloud } from '../../src/importers/lidar/classify';
import {
  averageTo,
  fitTo,
  groundGrid,
  nodeSurfaceAt,
  groundSettings,
  type NodeGrid,
} from '../../src/importers/lidar/ground';
import { createRandom } from '../../src/geo/random';
import { createTerrain } from '../../src/render3d/terrain';
import type { City } from '../../src/schema';
import type { Vec2 } from '../../src/geo/vec2';

// TASK-581: the LiDAR ground grid on synthetic scenes.

const rectangle = (x: number, y: number, w: number, h = w): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
  { x, y },
];
const gauss = (random: () => number, sd: number) =>
  sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
/** A slope: 10% east and 5% south. */
const plane = (p: Vec2) => 100 + 0.1 * p.x + 0.05 * p.y;

describe('TASK-581 ground grid', () => {
  test('a slope under a house, a bridge deck and a pond is ground everywhere, filled under them', () => {
    const random = createRandom(581).next;
    // The scene runs 30 m past the grid on every side, as the fetch's margin does.
    const house = rectangle(50, 50, 12);
    const inHouse = (p: Vec2) => p.x >= 50 && p.x <= 62 && p.y >= 50 && p.y <= 62;
    // A deck 6 m above the slope along y = 90, and a pond whose water lies 1 m below it.
    const onDeck = (p: Vec2) => Math.abs(p.y - 90) <= 3 && p.x >= 40 && p.x <= 100;
    const pond = rectangle(80, 45, 15, 12);
    const inPond = (p: Vec2) => p.x >= 80 && p.x <= 95 && p.y >= 45 && p.y <= 57;
    const points: { x: number; y: number; z: number }[] = [];
    for (let x = 0; x < 140; x += 0.5)
      for (let y = 0; y < 140; y += 0.5) {
        const p = { x: x + random() * 0.5, y: y + random() * 0.5 };
        const z = inHouse(p)
          ? plane(p) + 6
          : onDeck(p)
            ? plane(p) + 6
            : inPond(p)
              ? plane({ x: 80, y: 45 }) - 1
              : plane(p) + gauss(random, 0.03);
        points.push({ ...p, z });
      }
    const cloud: Cloud = {
      count: points.length,
      x: Float64Array.from(points, (p) => p.x),
      y: Float64Array.from(points, (p) => p.y),
      z: Float64Array.from(points, (p) => p.z),
      numberOfReturns: new Uint8Array(points.length).fill(1),
      survey: new Uint8Array(points.length).fill(Class.unresolved),
    };
    const { classes } = classify(cloud, {
      footprints: [house],
      bridges: [
        {
          line: [
            { x: 40, y: 90 },
            { x: 100, y: 90 },
          ],
          widthM: 6,
        },
      ],
      water: [[pond]],
      power: [],
    });
    // With a plane at each node whose points lie to one side, every node is within 0.1 m. With
    // the median (the default), two nodes whose ground lies to one side sit 0.10 to 0.13 m
    // downhill: at the deck's end, where the bridge mask's round end takes half the ground, and on
    // the pond's east shore, where the water mask's 1 m cells do.
    for (const [planeFit, bound] of [
      [true, 0.1],
      [false, 0.15],
    ] as const) {
      const grid = groundGrid(cloud, (j) => classes[j] === Class.ground, [30, 30, 110, 110], {
        ...groundSettings,
        planeFit,
      });
      expect(grid.cellM).toBe(2);
      const node = (x: number, y: number) =>
        ((y - grid.y0) / grid.cellM) * grid.cols + (x - grid.x0) / grid.cellM;
      // Under the house, the deck and the pond nothing is measured; around them all is.
      expect(grid.measured[node(56, 56)]).toBe(0);
      expect(grid.measured[node(70, 90)]).toBe(0);
      expect(grid.measured[node(88, 50)]).toBe(0);
      for (let k = 0; k < grid.z.length; k++) {
        const p = { x: grid.x0 + (k % grid.cols) * 2, y: grid.y0 + Math.floor(k / grid.cols) * 2 };
        const under =
          (p.x >= 48 && p.x <= 64 && p.y >= 48 && p.y <= 64) ||
          (p.y >= 86 && p.y <= 94 && p.x >= 38 && p.x <= 102) ||
          (p.x >= 78 && p.x <= 97 && p.y >= 43 && p.y <= 59);
        if (!under) expect(grid.measured[k], `${p.x}, ${p.y}`).toBe(1);
        expect(Math.abs(grid.z[k]! - plane(p)), `${p.x}, ${p.y}`).toBeLessThan(bound);
      }
      // Drawn between the nodes it stays on the slope too.
      expect(nodeSurfaceAt(grid, 56.3, 55.1)).toBeCloseTo(plane({ x: 56.3, y: 55.1 }), 1);
    }
  });

  test('averaging to a coarser grid keeps the mean height of each cell', () => {
    const fine: NodeGrid = {
      x0: 0,
      y0: 0,
      cellM: 2,
      cols: 51,
      rows: 51,
      z: Float64Array.from(
        { length: 51 * 51 },
        (_, k) => Math.sin(k % 51) + Math.cos(Math.floor(k / 51)),
      ),
    };
    const coarse = { x0: 0, y0: 0, cellM: 10, cols: 11, rows: 11 };
    const z = averageTo(fine, coarse);
    // The node at (50, 50) averages the fine nodes from 46 to 54 m (5 by 5).
    let sum = 0;
    for (let r = 23; r <= 27; r++) for (let c = 23; c <= 27; c++) sum += fine.z[r * 51 + c]!;
    expect(z[5 * 11 + 5]).toBeCloseTo(sum / 25, 12);
    // Off the fine grid: NaN.
    expect(averageTo(fine, { ...coarse, x0: 200 })[0]).toBeNaN();
  });

  test('the fit brings a coarse grid to a plane exactly and is closer than the average elsewhere', () => {
    const at = (cellM: number, n: number, f: (p: Vec2) => number): NodeGrid => ({
      x0: 0,
      y0: 0,
      cellM,
      cols: n,
      rows: n,
      z: Float64Array.from({ length: n * n }, (_, k) =>
        f({ x: (k % n) * cellM, y: Math.floor(k / n) * cellM }),
      ),
    });
    const coarse = { x0: 0, y0: 0, cellM: 10, cols: 11, rows: 11 };
    const flatFine = at(2, 51, plane);
    const flat = fitTo(flatFine, coarse, averageTo(flatFine, coarse));
    for (let k = 0; k < flat.length; k++)
      expect(flat[k]).toBeCloseTo(plane({ x: (k % 11) * 10, y: Math.floor(k / 11) * 10 }), 2);
    const hill = (p: Vec2) => 100 + 4 * Math.exp(-((p.x - 47) ** 2 + (p.y - 53) ** 2) / 120);
    const fine = at(2, 51, hill);
    const averaged = averageTo(fine, coarse);
    const fitted = fitTo(fine, coarse, averaged);
    const error = (z: Float64Array) => {
      let sum = 0;
      for (let k = 0; k < fine.z.length; k++) {
        const x = (k % 51) * 2,
          y = Math.floor(k / 51) * 2;
        sum += (nodeSurfaceAt({ ...coarse, z }, x, y) - fine.z[k]!) ** 2;
      }
      return sum;
    };
    expect(error(fitted)).toBeLessThan(error(averaged));
  });

  test("the node surface is the app's terrain surface", () => {
    const random = createRandom(5811).next;
    const cols = 7,
      rows = 6;
    const z = Float64Array.from({ length: cols * rows }, () => Math.round(random() * 100) / 10);
    const heights = new Int16Array(z.map((v) => Math.round(v * 10)));
    const terrain: NonNullable<City['terrain']> = {
      source: 'test',
      originM: { x: -30, y: 20 },
      cellM: 10,
      cols,
      rows,
      baseM: 200,
      heights: btoa(String.fromCharCode(...new Uint8Array(heights.buffer))),
    };
    const app = createTerrain(terrain);
    const grid: NodeGrid = { x0: -30, y0: 20, cellM: 10, cols, rows, z: z.map((v) => 200 + v) };
    for (let k = 0; k < 50; k++) {
      const x = -30 + random() * 60,
        y = 20 + random() * 50;
      expect(nodeSurfaceAt(grid, x, y)).toBeCloseTo(app.surfaceAt(x, y), 9);
    }
  });
});
