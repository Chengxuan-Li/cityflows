import { describe, expect, test } from 'vitest';
import { fragmentTail } from '../../src/render3d/style-looks';
import { waterUniforms } from '../../src/render3d/water-shader';
import { rippleAt, rippleBytes, rippleWaves, waterRipples } from '../../src/render3d/water-ripples';

// The model city's ripple texture (water-ripples.ts; owner 2026-12-19: the reflection is right, its
// texture and the waves' are not).

describe('the ripple spectrum', () => {
  const waves = rippleWaves();

  test('is the same on every load, and its waves are distinct and in the band', () => {
    expect(rippleWaves()).toEqual(waves);
    expect(waves).toHaveLength(waterRipples.waves);
    expect(new Set(waves.map(({ m, n }) => `${m},${n}`)).size).toBe(waves.length);
    for (const { m, n, amplitude } of waves) {
      const k = Math.hypot(m, n);
      expect(k).toBeGreaterThanOrEqual(waterRipples.cycles[0] - 1);
      expect(k).toBeLessThanOrEqual(waterRipples.cycles[1] + 1);
      expect(amplitude).toBeGreaterThan(0);
    }
  });

  test('tiles without a seam', () => {
    for (const [u, v] of [
      [0.13, 0.71],
      [0.5, 0.02],
      [0.97, 0.4],
    ] as const) {
      const at = rippleAt(waves, u, v);
      for (const [du, dv] of [
        [1, 0],
        [0, 1],
        [-2, 3],
      ] as const) {
        const there = rippleAt(waves, u + du, v + dv);
        expect(there.height).toBeCloseTo(at.height, 6);
        expect(there.du).toBeCloseTo(at.du, 4);
        expect(there.dv).toBeCloseTo(at.dv, 4);
      }
    }
  });

  test('runs mostly with the wind: the slope along it is the larger', () => {
    let along = 0,
      across = 0;
    for (let i = 0; i < 64; i++)
      for (let j = 0; j < 64; j++) {
        const { du, dv } = rippleAt(waves, i / 64, j / 64);
        along += du * du;
        across += dv * dv;
      }
    expect(along / across).toBeGreaterThan(1.5);
  });

  test('bakes its slopes in units of their rms: centred, and rarely clipped', () => {
    const bytes = rippleBytes();
    const { texels, slope } = waterRipples;
    expect(bytes).toHaveLength(texels * texels * 4);
    let sum = 0,
      sum2 = 0,
      clipped = 0;
    for (let k = 0; k < texels * texels; k++) {
      const s = ((bytes[4 * k]! / 255) * 2 - 1) * slope;
      sum += s;
      sum2 += s * s;
      if (bytes[4 * k] === 0 || bytes[4 * k] === 255) clipped++;
    }
    const n = texels * texels;
    expect(Math.abs(sum / n)).toBeLessThan(0.05);
    // The slope along u holds the larger share of the unit rms of both together.
    expect(Math.sqrt(sum2 / n)).toBeGreaterThan(0.6);
    expect(Math.sqrt(sum2 / n)).toBeLessThan(1);
    expect(clipped / n).toBeLessThan(0.002);
  });
});

describe('the model city water', () => {
  test('reads the ripple texture, which every water surface shares', () => {
    const part = { e: 'water', lambert: true, coloured: false, windowed: false } as const;
    const tail = fragmentTail('model', part);
    expect(tail).toContain('waterRippleAt(');
    expect(waterUniforms.waterRippleMap.value).toBeTruthy();
  });
});
