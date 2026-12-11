import { ShaderLib } from 'three';
import { describe, expect, test } from 'vitest';
import { mapPalettes } from '../../src/render/style';
import { fragmentTail, looks } from '../../src/render3d/style-looks';
import { weatherOf } from '../../src/render3d/weather';
import {
  lightBreeze,
  setWaterWind,
  smoke,
  smokeAt,
  smokeDrift,
  waterMaterial,
  waterNoise,
  waterUniforms,
  waterWindOf,
} from '../../src/render3d/water-shader';
import { buildWater } from '../../src/render3d/water';

// TASK-522: the water's smoke field of cat's-paws and slicks (water-shader.ts).

const grid = (t: number, wind = lightBreeze, dx = 0, dz = 0) => {
  const values: number[] = [];
  for (let x = 0; x < 1200; x += 9)
    for (let z = 0; z < 1200; z += 9) values.push(smokeAt(x + dx, z + dz, t, wind));
  return values;
};
const meanAbs = (a: number[], b: number[]) =>
  a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;

describe('V522 the smoke field', () => {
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
    // Neighbours a tenth of a patch apart differ little; points 3 patch sizes apart are unrelated.
    const near = meanAbs(grid(0), grid(0, lightBreeze, smoke.scaleM / 10, 0));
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
    // After t seconds the pattern stands drift × t downwind.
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

  test('is baked to tile seamlessly, a period of hundreds of metres', () => {
    // One period along and across the wind lands on the same value (no seam), and the period is
    // far wider than a canal or a river.
    const w = lightBreeze.toward;
    const along = waterNoise.period * smoke.stretch * smoke.scaleM,
      across = waterNoise.period * smoke.scaleM;
    expect(across).toBeGreaterThan(200);
    for (let i = 0; i < 50; i++) {
      const x = i * 13.7,
        z = i * -7.1;
      const here = smokeAt(x, z, 0, lightBreeze);
      expect(smokeAt(x + w.x * along, z + w.z * along, 0, lightBreeze)).toBeCloseTo(here, 6);
      expect(smokeAt(x - w.z * across, z + w.x * across, 0, lightBreeze)).toBeCloseTo(here, 6);
    }
  });
});

describe('V522 the shaders', () => {
  test('Standard’s water takes the smoke and the streaks, with or without the reflected scene', () => {
    const material = waterMaterial(mapPalettes.light.context.water);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: ShaderLib.lambert.vertexShader,
      fragmentShader: ShaderLib.lambert.fragmentShader,
    };
    material.onBeforeCompile(shader as never, undefined as never);
    const fragment = shader.fragmentShader;
    // The smoke and the ripples are set with the surface, before the light and the reflection.
    expect(fragment.indexOf('waterSmokeM = ')).toBeGreaterThan(0);
    expect(fragment.indexOf('waterSmokeM = ')).toBeLessThan(fragment.indexOf('vec3 outgoingLight'));
    // The sky's reflectance and direction follow the smoke whether or not the scene is reflected.
    const reflection = fragment.slice(fragment.indexOf('vec3 diffuseLight'));
    expect(reflection.indexOf('waterSmokeM')).toBeLessThan(
      reflection.indexOf('reflectScene > 0.5'),
    );
    expect(reflection).toContain('waterStreaks( waterN, waterSigma2 )');
    expect(fragment).toContain(`SMOKE_SCALE = ${smoke.scaleM.toFixed(4)}`);
    expect(shader.uniforms.waterWindMs).toBe(waterUniforms.waterWindMs);
    // The smoke and the ripples read the baked noise, not a hash per pixel.
    const smokeCode = fragment.slice(fragment.indexOf('float waterSmokeAt('));
    expect(smokeCode.slice(0, smokeCode.indexOf('}'))).toContain('waterNoiseAt(');
    expect(shader.uniforms.waterNoise).toBe(waterUniforms.waterNoise);
  });

  test('the wind’s speed reaches the shader with the weather', () => {
    const built = buildWater(
      {},
      [
        {
          kind: 'area',
          class: 'water',
          rings: [
            [
              { x: 0, y: 0 },
              { x: 100, y: 0 },
              { x: 100, y: 30 },
              { x: 0, y: 30 },
              { x: 0, y: 0 },
            ],
          ],
        },
      ],
      mapPalettes.light,
    );
    setWaterWind(built.surface.geometry, waterWindOf(weatherOf.rain));
    expect(waterUniforms.waterWindMs.value).toBe(8);
    setWaterWind(built.surface.geometry, lightBreeze);
    expect(waterUniforms.waterWindMs.value).toBe(3);
  });

  test('every drawn style with reflective water colours the smoke its own way; the line has none', () => {
    const part = { e: 'water', lambert: true, coloured: false, windowed: false } as const;
    for (const style of ['diorama', 'lowpoly', 'cartoon', 'model'] as const)
      expect(fragmentTail(style, part)).toMatch(/wSmoke|facetSmoke/);
    // Low poly takes it once per facet, at the facet's centre.
    expect(fragmentTail('lowpoly', part)).toContain('waterSmokeHere(');
    expect(looks.line.water).toBeUndefined();
  });
});
