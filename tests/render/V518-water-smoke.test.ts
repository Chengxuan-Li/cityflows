import { describe, expect, test } from 'vitest';
import { weatherOf } from '../../src/render3d/weather';
import {
  lightBreeze,
  smoke,
  smokeAt,
  smokeDrift,
  waterWindOf,
} from '../../src/render3d/water-shader';

// TASK-518: the water's smoke field of cat's-paws and slicks (water-shader.ts).

const grid = (t: number, wind = lightBreeze, dx = 0, dz = 0) => {
  const values: number[] = [];
  for (let x = 0; x < 1200; x += 9) for (let z = 0; z < 1200; z += 9) values.push(smokeAt(x + dx, z + dz, t, wind));
  return values;
};
const meanAbs = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;

describe('V518 the smoke field', () => {
  test('lies in 0 to 1 with both slicks and cat’s-paws, and repeats exactly', () => {
    const values = grid(0);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(1);
    const share = (test: (v: number) => boolean) => values.filter(test).length / values.length;
    // Patches of each: neither a uniform grey nor a hard two-tone mask.
    expect(share((v) => v < 0.2)).toBeGreaterThan(0.1);
    expect(share((v) => v > 0.8)).toBeGreaterThan(0.1);
    expect(share((v) => v > 0.2 && v < 0.8)).toBeGreaterThan(0.3);
    expect(grid(0)).toEqual(values);
  });

  test('is soft: patches tens of metres across, longer along the wind', () => {
    // Neighbours 3 m apart differ little; points 3 patch sizes apart are unrelated.
    const near = meanAbs(grid(0), grid(0, lightBreeze, 3, 0));
    const far = meanAbs(grid(0), grid(0, lightBreeze, 3 * smoke.scaleM, 0));
    expect(near).toBeLessThan(0.08);
    expect(far).toBeGreaterThan(3 * near);
    // Along the wind (toward the east-north-east) the field changes more slowly than across it.
    const along = { x: lightBreeze.toward.x * 8, z: lightBreeze.toward.z * 8 };
    const across = { x: -lightBreeze.toward.z * 8, z: lightBreeze.toward.x * 8 };
    expect(meanAbs(grid(0), grid(0, lightBreeze, along.x, along.z))).toBeLessThan(
      meanAbs(grid(0), grid(0, lightBreeze, across.x, across.z)),
    );
  });

  test('drifts downwind with the gusts, faster in a stronger wind', () => {
    const t = 20;
    const drift = smokeDrift(lightBreeze);
    expect(Math.hypot(drift.x, drift.z)).toBeCloseTo(lightBreeze.speedMS * smoke.driftShare, 9);
    // After t seconds the pattern stands drift × t downwind, changed only by its slow evolution.
    const start = grid(0);
    const moved = grid(t, lightBreeze, drift.x * t, drift.z * t);
    const stayed = grid(t);
    expect(meanAbs(start, moved)).toBeLessThan(0.05);
    expect(meanAbs(start, stayed)).toBeGreaterThan(2 * meanAbs(start, moved));
    const rain = waterWindOf(weatherOf.rain);
    expect(Math.hypot(smokeDrift(rain).x, smokeDrift(rain).z)).toBeGreaterThan(
      Math.hypot(drift.x, drift.z),
    );
  });
});
