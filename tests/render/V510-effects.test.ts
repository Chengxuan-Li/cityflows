import { describe, expect, test } from 'vitest';
import {
  currentPreset,
  defaultVisual,
  parseVisual,
  qualityPresets,
  type VisualSettings,
} from '../../src/render/lighting';
import { ShaderChunk } from 'three';
import { clearSky, horizonMean, toneMappings } from '../../src/render3d/effects';
import { loadVisual, saveVisual, visualKey, visualVersion } from '../../src/ui/lighting-store';

// TASK-510: the 3D view's effects are visual settings in the TASK-341 pattern.
const effects = (v: VisualSettings) => ({
  toneMapping: v.toneMapping,
  sky: v.sky,
  haze: v.haze,
  focalBlur: v.focalBlur,
});
/** What a viewer stored before TASK-510: the settings without the effects. */
const stored = (v: VisualSettings) => {
  const { toneMapping, sky, haze, focalBlur, blurStrength, ...rest } = v;
  void [toneMapping, sky, haze, focalBlur, blurStrength];
  return rest;
};

describe('V510 effect settings', () => {
  test('Low has no effect; the default is Balanced with the effects that met the frame bar', () => {
    expect(effects({ ...defaultVisual, ...qualityPresets.low })).toEqual({
      toneMapping: 'off',
      sky: false,
      haze: false,
      focalBlur: false,
    });
    // Tone mapping, the sky and the haze cost at most 6% at both places; the focal blur 86%.
    expect(effects({ ...defaultVisual, ...qualityPresets.balanced })).toEqual({
      toneMapping: 'highlights',
      sky: true,
      haze: true,
      focalBlur: false,
    });
    for (const name of ['high', 'ultra', 'cinematic'] as const)
      expect(effects({ ...defaultVisual, ...qualityPresets[name] })).toEqual(
        effects({ ...defaultVisual, ...qualityPresets.balanced }),
      );
    expect(currentPreset(defaultVisual)).toBe('balanced');
    expect(effects(defaultVisual)).toEqual(
      effects({ ...defaultVisual, ...qualityPresets.balanced }),
    );
    expect(defaultVisual.blurStrength).toBe(1);
    // An effect changed by hand makes the preset Custom.
    expect(currentPreset({ ...defaultVisual, sky: !defaultVisual.sky })).toBe('custom');
    expect(currentPreset({ ...defaultVisual, ...qualityPresets.low, toneMapping: 'agx' })).toBe(
      'custom',
    );
  });

  test('settings stored before TASK-510 take their preset’s effects, so Low stays as it was', () => {
    const low = parseVisual(stored({ ...defaultVisual, ...qualityPresets.low, mode: 'night' }));
    expect(currentPreset(low)).toBe('low');
    expect(effects(low)).toEqual(effects({ ...defaultVisual, ...qualityPresets.low }));
    expect(low.mode).toBe('night');
    for (const name of ['balanced', 'high', 'cinematic'] as const) {
      const parsed = parseVisual(stored({ ...defaultVisual, ...qualityPresets[name] }));
      expect(currentPreset(parsed)).toBe(name);
    }
    // Custom quality takes Balanced's effects.
    const custom = parseVisual(stored({ ...defaultVisual, shadowSoft: true }));
    expect(effects(custom)).toEqual(effects(defaultVisual));
  });

  test('the effects round-trip through storage', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    const changed: VisualSettings = {
      ...defaultVisual,
      ...qualityPresets.low,
      toneMapping: 'agx',
      haze: true,
      focalBlur: true,
      blurStrength: 2.5,
    };
    saveVisual(storage, changed);
    expect(JSON.parse(values.get(visualKey)!)).toEqual({ ...changed, version: visualVersion });
    expect(loadVisual(storage)).toEqual(changed);
  });

  test('each malformed effect falls back on its own', () => {
    const parsed = parseVisual({
      ...stored({ ...defaultVisual, ...qualityPresets.low }),
      toneMapping: 'filmic',
      sky: 'yes',
      haze: true,
      blurStrength: 99,
    });
    expect(parsed.toneMapping).toBe('off');
    expect(parsed.sky).toBe(false);
    expect(parsed.haze).toBe(true);
    expect(parsed.blurStrength).toBe(3);
    expect(parseVisual({ blurStrength: Number.NaN }).blurStrength).toBe(1);
  });
});

describe('V510 sky', () => {
  test('the clear sky glows round the sun: its horizon mean is 1 under a zenith sun, more under a low one', () => {
    // A zenith sun is 90 degrees from every point of the horizon, where the indicatrix is 1.
    expect(horizonMean(clearSky, [0, 1, 0])).toBeCloseTo(1, 12);
    const low = horizonMean(clearSky, [Math.cos(0.1), Math.sin(0.1), 0]);
    expect(low).toBeGreaterThan(1.1);
  });
});

describe('V510 shader hooks', () => {
  test('the highlights curve and the haze are in three’s shader chunks', () => {
    // Highlights only: three's custom tone mapping, replaced by Khronos Neutral's shoulder.
    expect(ShaderChunk.tonemapping_pars_fragment).toContain('float newPeak');
    expect(toneMappings.highlights).not.toBe(toneMappings.neutral);
    // The haze rides on linear fog, before the tone curve; exponential fog is three's own.
    expect(ShaderChunk.tonemapping_fragment).toMatch(/USE_FOG[\s\S]*-3\.912[\s\S]*toneMapping\(/);
    expect(ShaderChunk.fog_fragment).toContain('FOG_EXP2');
    expect(ShaderChunk.fog_fragment).not.toContain('smoothstep');
  });
});
