import { MeshBasicMaterial, MeshLambertMaterial, ShaderLib } from 'three';
import { describe, expect, test } from 'vitest';
import {
  currentPreset,
  defaultVisual,
  parseVisual,
  qualityPresets,
  type VisualSettings,
} from '../../src/render/lighting';
import { buildingMaterial, groundMaterial } from '../../src/render3d/context';
import { fairWeather } from '../../src/render3d/effects';
import { buildPools } from '../../src/render3d/lights';
import { fragmentTail } from '../../src/render3d/style-looks';
import { weatherOf } from '../../src/render3d/weather';
import {
  drySurfaces,
  puddleLevel,
  relief,
  stepSurfaces,
  surfaceKinds,
  surfaceTarget,
  surfaceTimes,
  surfaceUniforms,
  weatherMaterial,
  type SurfaceState,
} from '../../src/render3d/wet-snow';

// TASK-516: wet and snowy surfaces while rain or snow falls.

/** The surfaces after `seconds` of `weather` from `from`, in steps of a frame at 30 Hz. */
const after = (from: SurfaceState, weather: keyof typeof weatherOf, seconds: number) => {
  let s = from;
  for (let t = 0; t < seconds; t += 1 / 30) s = stepSurfaces(s, weatherOf[weather], 1 / 30);
  return s;
};

/** `source` as the GLSL preprocessor leaves it with CF_WEATHER undefined: the conditionals on
 * CF_WEATHER and CF_DRAWN resolved, every other line as it is, without its indentation. */
function withoutWeather(source: string) {
  const out: string[] = [];
  // Per open conditional: whether it is ours, and whether its lines are kept.
  const stack: { ours: boolean; keep: boolean }[] = [];
  const kept = () => stack.every((s) => s.keep);
  for (const line of source.split('\n')) {
    const t = line.trim();
    const ours = /CF_WEATHER|CF_DRAWN/.test(t);
    if (/^#if/.test(t)) {
      if (ours) {
        // Only CF_WEATHER's own conditionals decide: undefined, they keep their #ifndef side.
        const keep = t.startsWith('#ifndef') && t.includes('CF_WEATHER');
        stack.push({ ours: true, keep: t.includes('CF_WEATHER') ? keep : true });
      } else {
        stack.push({ ours: false, keep: true });
        if (kept()) out.push(line);
      }
    } else if (/^#else/.test(t)) {
      const top = stack.at(-1)!;
      if (top.ours) top.keep = !top.keep;
      else if (kept()) out.push(line);
    } else if (/^#endif/.test(t)) {
      const top = stack.pop()!;
      if (!top.ours && kept()) out.push(line);
    } else if (kept()) out.push(line);
  }
  return out.map((l) => l.trim()).join('\n');
}

const lambertShader = () => ({
  uniforms: {} as Record<string, { value: unknown }>,
  vertexShader: ShaderLib.lambert.vertexShader,
  fragmentShader: ShaderLib.lambert.fragmentShader,
  defines: {},
});

describe('V516 build-up and fade', () => {
  test('clear weather leaves everything dry, exactly', () => {
    const s = after(drySurfaces, 'clear', 120);
    expect(s).toEqual(drySurfaces);
    for (const w of ['clear', 'partlyCloudy', 'overcast', 'fog'] as const)
      expect(surfaceTarget(weatherOf[w])).toEqual(drySurfaces);
  });

  test('rain wets the paving first, then fills the puddles; both fade after, the puddles last', () => {
    const wetS = surfaceTimes.wetS;
    const early = after(drySurfaces, 'rain', wetS / 2);
    expect(early.wet).toBeCloseTo(0.5, 1);
    expect(early.puddles).toBeLessThan(early.wet);
    const wet = after(drySurfaces, 'rain', wetS + 0.1);
    expect(wet.wet).toBe(1);
    expect(wet.puddles).toBeLessThan(1);
    const full = after(drySurfaces, 'rain', surfaceTimes.puddlesS + 0.1);
    expect(full).toEqual({ wet: 1, puddles: 1, snow: 0 });
    // The sky clears: the paving dries before the puddles drain.
    const drying = after(full, 'clear', surfaceTimes.dryS + 0.1);
    expect(drying.wet).toBe(0);
    expect(drying.puddles).toBeGreaterThan(0);
    expect(after(full, 'clear', surfaceTimes.drainS + 0.1)).toEqual(drySurfaces);
  });

  test('snow lies by the weather’s snowCover, melts slower than it falls, and rain melts it', () => {
    expect(weatherOf.snow.snowCover).toBe(1);
    expect(surfaceTarget(weatherOf.snow)).toEqual({ wet: 0, puddles: 0, snow: 1 });
    expect(surfaceTarget({ ...fairWeather, snowCover: 0.4 }).snow).toBe(0.4);
    const lying = after(drySurfaces, 'snow', surfaceTimes.snowS + 0.1);
    expect(lying.snow).toBe(1);
    const thawing = after(lying, 'clear', surfaceTimes.snowS);
    expect(thawing.snow).toBeGreaterThan(0.4);
    const raining = after(lying, 'rain', surfaceTimes.snowS);
    expect(raining.snow).toBe(0);
    expect(raining.wet).toBe(1);
  });

  test('a jump of any length settles on the weather’s surfaces', () => {
    expect(stepSurfaces(drySurfaces, weatherOf.rain, Infinity)).toEqual(
      surfaceTarget(weatherOf.rain),
    );
  });
});

describe('V516 puddles', () => {
  test('full puddles cover about their share of flat paving, filling the relief’s hollows', () => {
    const samples: number[] = [];
    for (let i = 0; i < 300; i++)
      for (let j = 0; j < 300; j++) samples.push(relief(i * 0.37 - 40, j * 0.41 + 25));
    for (const share of [0.06, 0.08, 0.12]) {
      const level = puddleLevel(share);
      const covered = samples.filter((r) => r < level).length / samples.length;
      expect(covered).toBeGreaterThan(share - 0.03);
      expect(covered).toBeLessThan(share + 0.03);
    }
    expect(puddleLevel(0)).toBe(0);
    expect(puddleLevel(0.06)).toBeLessThan(puddleLevel(0.12));
  });
});

describe('V516 settings', () => {
  const surfaceWeather = (v: VisualSettings) => v.surfaceWeather;
  test('on from Balanced, off at Low; a quality switch, not the weather', () => {
    expect(surfaceWeather({ ...defaultVisual, ...qualityPresets.low })).toBe(false);
    for (const name of ['balanced', 'high', 'ultra', 'cinematic'] as const)
      expect(surfaceWeather({ ...defaultVisual, ...qualityPresets[name] })).toBe(true);
    expect(currentPreset(defaultVisual)).toBe('balanced');
    expect(currentPreset({ ...defaultVisual, surfaceWeather: false })).toBe('custom');
  });

  test('settings stored before TASK-516 take their preset’s, so Low stays Low', () => {
    const stored = (v: VisualSettings): Partial<VisualSettings> => {
      const rest: Partial<VisualSettings> = { ...v };
      delete rest.surfaceWeather;
      return rest;
    };
    const low = parseVisual(stored({ ...defaultVisual, ...qualityPresets.low }));
    expect(currentPreset(low)).toBe('low');
    expect(low.surfaceWeather).toBe(false);
    const balanced = parseVisual(stored(defaultVisual));
    expect(currentPreset(balanced)).toBe('balanced');
    expect(balanced.surfaceWeather).toBe(true);
  });
});

describe('V516 shaders', () => {
  test('a weathered material draws its old program while CF_WEATHER is off', () => {
    for (const make of [
      () => new MeshLambertMaterial({ color: 0xacb0b3 }),
      () => buildingMaterial(),
      () => groundMaterial(),
    ]) {
      const plain = lambertShader();
      make().onBeforeCompile(plain as never, undefined as never);
      for (const kind of surfaceKinds) {
        const material = make();
        expect(weatherMaterial(material, kind, true)).toBe(true);
        expect(material.defines).toEqual({ CF_WEATHER: '' });
        const shader = lambertShader();
        material.onBeforeCompile(shader as never, undefined as never);
        expect(shader.fragmentShader).not.toBe(plain.fragmentShader);
        expect(shader.fragmentShader).toContain('#define RE_Direct RE_Direct_Wet');
        expect(withoutWeather(shader.fragmentShader)).toBe(withoutWeather(plain.fragmentShader));
        expect(shader.uniforms.surfWet).toBe(surfaceUniforms.surfWet);
        expect(weatherMaterial(material, kind, false)).toBe(true);
        expect(material.defines).toEqual({});
        expect(weatherMaterial(material, kind, false)).toBe(false);
      }
    }
  });

  test('a clear sky leaves a material as it was, so nothing recompiles', () => {
    const material = new MeshLambertMaterial();
    const [hook, key, version] = [
      material.onBeforeCompile,
      material.customProgramCacheKey(),
      material.version,
    ];
    expect(weatherMaterial(material, 'road', false)).toBe(false);
    expect(material.onBeforeCompile).toBe(hook);
    expect(material.customProgramCacheKey()).toBe(key);
    expect(material.version).toBe(version);
    expect(material.userData.surfaceKind).toBeUndefined();
  });

  test('each kind compiles its own program', () => {
    const keys = surfaceKinds.map((kind) => {
      const material = new MeshLambertMaterial();
      weatherMaterial(material, kind, true);
      return material.customProgramCacheKey();
    });
    expect(new Set(keys).size).toBe(surfaceKinds.length);
    expect(keys).not.toContain(new MeshLambertMaterial().customProgramCacheKey());
  });

  test('the lamp pools draw their reflections only while CF_WEATHER is on', () => {
    const pools = buildPools([{ x: 0, y: 0, z: 0, radiusM: 8, color: 0xffcc88 }]);
    const material = pools.material as MeshBasicMaterial;
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: ShaderLib.basic.vertexShader,
      fragmentShader: ShaderLib.basic.fragmentShader,
    };
    material.onBeforeCompile(shader as never, undefined as never);
    expect(shader.fragmentShader).toContain('cfwSpecular(n, l, v, cfwRoughness())');
    expect(withoutWeather(shader.fragmentShader)).toBe(
      withoutWeather(ShaderLib.basic.fragmentShader),
    );
    expect(shader.uniforms.poolReach).toBe(surfaceUniforms.poolReach);
  });

  test('the drawn styles colour it their own way, but the line style and the water', () => {
    const part = { lambert: true, coloured: false, windowed: false };
    for (const style of ['model', 'diorama', 'lowpoly', 'cartoon'] as const) {
      expect(fragmentTail(style, { ...part, e: 'road' })).toContain('#ifdef CF_WEATHER');
      expect(fragmentTail(style, { ...part, e: 'water' })).not.toContain('CF_WEATHER');
      expect(fragmentTail(style, { ...part, e: 'rail' })).not.toContain('CF_WEATHER');
    }
    expect(fragmentTail('line', { ...part, e: 'road' })).not.toContain('CF_WEATHER');
  });
});
