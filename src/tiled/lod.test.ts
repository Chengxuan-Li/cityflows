import { describe, expect, test } from 'vitest';
import {
  distanceTo,
  focalPx,
  LEVEL_ERROR_M,
  LOD_TAU_PX,
  LodBudget,
  LodState,
  screenErrorPx,
  UNREFINE,
  type LodCamera,
} from './lod';

const square = (x: number, z: number, side: number) => ({
  minX: x,
  minZ: z,
  maxX: x + side,
  maxZ: z + side,
});

describe('levels of detail by screen-space error', () => {
  test("a square's error on screen falls with the camera's distance, so zooming out coarsens", () => {
    const f = focalPx(900, 50);
    expect(f).toBeCloseTo(900 / (2 * Math.tan((25 * Math.PI) / 180)), 6);
    const near: LodCamera = { x: 0, y: 500, z: 0, focalPx: f, groundY: 0 };
    const far: LodCamera = { ...near, y: 20_000 };
    const s = square(1000, 0, 1569);
    expect(distanceTo(near, s)).toBeCloseTo(Math.hypot(1000, 500), 6);
    expect(distanceTo({ ...near, x: 1200 }, s)).toBe(500);
    const e = LEVEL_ERROR_M[14]!;
    expect(screenErrorPx(near, s, e)).toBeGreaterThan(LOD_TAU_PX);
    expect(screenErrorPx(far, s, e)).toBeLessThan(LOD_TAU_PX);
    // The coarse levels' errors double with each zoom out, as their tiles do.
    for (let z = 9; z <= 14; z++)
      expect(LEVEL_ERROR_M[z - 1]! / LEVEL_ERROR_M[z]!).toBeCloseTo(2, 0);
  });

  test('a refined tile stays refined until its error falls well under the threshold', () => {
    const lod = new LodState();
    const tau = 2;
    expect(lod.refine('a', 2.5, tau)).toBe(true);
    lod.commit();
    // Between the merge and split thresholds it keeps its state either way.
    expect(lod.refine('a', 1.8, tau)).toBe(true);
    expect(lod.refine('b', 1.8, tau)).toBe(false);
    lod.commit();
    expect(lod.size).toBe(1);
    expect(lod.refine('a', tau * UNREFINE - 0.01, tau)).toBe(false);
    lod.commit();
    expect(lod.size).toBe(0);
    // A tile not asked about in a frame (out of view) is no longer refined.
    lod.refine('c', 5, tau);
    lod.commit();
    lod.commit();
    expect(lod.refine('c', 1.8, tau)).toBe(false);
  });

  test('over its budget the view coarsens everywhere, and comes back as the load falls', () => {
    const budget = new LodBudget();
    expect(budget.tauPx).toBe(LOD_TAU_PX);
    for (let k = 0; k < 5; k++) budget.update(1.5, 1);
    expect(budget.tauPx).toBeGreaterThan(LOD_TAU_PX * 1.9);
    // Within the budget but over three quarters of it: it holds.
    const held = budget.tauPx;
    expect(budget.update(0.9, 1)).toBe(false);
    expect(budget.tauPx).toBe(held);
    for (let k = 0; k < 100; k++) budget.update(0.2, 1);
    expect(budget.tauPx).toBe(LOD_TAU_PX);
    for (let k = 0; k < 100; k++) budget.update(100, 1);
    expect(budget.scale).toBe(8);
  });
});
