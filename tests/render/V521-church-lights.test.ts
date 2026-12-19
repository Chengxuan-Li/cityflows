import { ShaderLib } from 'three';
import { describe, expect, test } from 'vitest';
import {
  currentPreset,
  defaultVisual,
  parseVisual,
  qualityPresets,
  type VisualSettings,
} from '../../src/render/lighting';
import { floodColour, floodFalloff, floodLevel } from '../../src/render3d/church-lights';
import { buildContext, buildingMaterial, setBuildingLights } from '../../src/render3d/context';

const rectangle = (x: number, y: number, w: number, d: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + d },
  { x, y: y + d },
  { x, y },
];

describe('V521 floodlight', () => {
  test('strongest at the foot, fading up the wall; the tower lit softly to the top', () => {
    let previous = Infinity;
    for (let h = 0; h <= 120; h += 2) {
      const e = floodFalloff(h, 0, 0);
      expect(e).toBeLessThanOrEqual(previous + 1e-9);
      previous = e;
    }
    expect(floodFalloff(0, 0, 0)).toBeCloseTo(1);
    expect(floodFalloff(20, 0, 0)).toBeLessThan(0.6);
    // A tower's top keeps the beams' share; a spire's more, from the galleries' beams.
    expect(floodFalloff(100, 0, 0)).toBeGreaterThan(0.3);
    expect(floodFalloff(100, 0.1)).toBeGreaterThan(floodFalloff(100, 0, 0));
    // Between two projectors a wall's foot is darker than in front of one.
    expect(floodFalloff(1, 0, 3)).toBeLessThan(floodFalloff(1, 0, 0));
    // Roofs catch little.
    expect(floodFalloff(20, 0.8)).toBeLessThan(0.25 * floodFalloff(20, 0.1));
  });

  test('cathedrals and landmark churches fully, parish churches less, chapels dimmer', () => {
    expect(floodLevel('cathedral', 30, 900)).toBe(1);
    expect(floodLevel('church', 116, 3000)).toBe(1);
    const parish = floodLevel('church', 20, 600);
    const chapel = floodLevel('chapel', 8, 400);
    expect(parish).toBeLessThan(1);
    expect(chapel).toBeGreaterThan(0);
    expect(chapel).toBeLessThan(parish);
    expect(floodLevel('church', 8, 120)).toBe(chapel);
    for (const sub of ['house', 'office', 'yes', undefined])
      expect(floodLevel(sub, 50, 4000)).toBe(0);
  });

  test('warm white: red over green over blue, no channel off', () => {
    const c = floodColour();
    expect(c.r).toBeGreaterThan(c.g);
    expect(c.g).toBeGreaterThan(c.b);
    expect(c.b).toBeGreaterThan(0.1);
  });

  test('church pieces carry their ground and level in floodInfo, not uv; other buildings none', () => {
    const context = buildContext([
      {
        kind: 'area',
        class: 'building',
        sub: 'church',
        rings: [rectangle(0, 0, 50, 30)],
        heightM: 45,
      },
      {
        kind: 'area',
        class: 'building',
        sub: 'chapel',
        rings: [rectangle(100, 0, 15, 10)],
        heightM: 8,
      },
      {
        kind: 'area',
        class: 'building',
        sub: 'house',
        rings: [rectangle(200, 0, 10, 10)],
        heightM: 9,
      },
    ]);
    const info = context.detailedBuildings.getAttribute('floodInfo');
    const facade = context.detailedBuildings.getAttribute('facade');
    const position = context.detailedBuildings.getAttribute('position');
    const levels = new Map<string, Set<number>>();
    expect(info.count).toBe(position.count);
    for (let i = 0; i < info.count; i++) {
      const x = position.getX(i);
      const name = x <= 50 ? 'church' : x <= 115 ? 'chapel' : 'house';
      if (name !== 'house') {
        expect(Math.floor(facade.getX(i) + 0.01)).toBeGreaterThanOrEqual(4);
        expect(info.getX(i)).toBe(0);
      }
      (levels.get(name) ?? levels.set(name, new Set()).get(name)!).add(info.getY(i));
    }
    expect(levels.get('church')).toEqual(new Set([1]));
    expect([...levels.get('chapel')!]).toEqual([Math.fround(floodLevel('chapel', 8, 150))]);
    expect(levels.get('house')).toEqual(new Set([0]));
    context.buildings.dispose();
    context.detailedBuildings.dispose();
    context.ground.dispose();
  });
});

describe('V521 night shader', () => {
  const compile = (defines: Record<string, unknown>) => {
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: ShaderLib.lambert.vertexShader,
      fragmentShader: ShaderLib.lambert.fragmentShader,
      defines,
    };
    buildingMaterial().onBeforeCompile(shader as never, undefined as never);
    return shader;
  };
  /** The shader text with the CHURCH_LIGHTS blocks dropped, as the preprocessor drops them. */
  const withoutChurch = (glsl: string) => {
    const out: string[] = [];
    let depth = 0;
    for (const line of glsl.split('\n')) {
      const t = line.trim();
      if (depth) {
        if (t.startsWith('#if')) depth++;
        else if (t.startsWith('#endif')) depth--;
        continue;
      }
      if (t === '#ifdef CHURCH_LIGHTS' || t.startsWith('#if defined(CHURCH_LIGHTS)')) depth = 1;
      else out.push(line);
    }
    return out.join('\n');
  };

  test('off by day and with the switch off; on with the lamps or the lit windows', () => {
    const material = buildingMaterial();
    setBuildingLights(material, 0, 0, 0);
    expect(material.defines).toEqual({});
    setBuildingLights(material, 0.4, 1, undefined);
    expect(material.defines).toEqual({ LIT_WINDOWS: '' });
    setBuildingLights(material, 0.4, 1, 1);
    expect(material.defines).toEqual({ LIT_WINDOWS: '', CHURCH_LIGHTS: '' });
    expect((material.userData.lights as Record<string, { value: number }>).floodLevel!.value).toBe(
      1,
    );
    setBuildingLights(material, 0, 0, 0.5);
    expect(material.defines).toEqual({ CHURCH_LIGHTS: '' });
    // Another switch's define (TASK-516's weather) is left alone.
    material.defines = { ...material.defines, CF_WEATHER: '' };
    setBuildingLights(material, 0, 0, 0);
    expect(material.defines).toEqual({ CF_WEATHER: '' });
  });

  test('without the define the program is the one before, line for line', () => {
    const { vertexShader, fragmentShader } = compile({});
    expect(withoutChurch(fragmentShader)).not.toContain('CHURCH');
    expect(withoutChurch(fragmentShader)).not.toContain('cfFlood');
    expect(withoutChurch(vertexShader)).not.toContain('vFlood');
    // The office grid's test reads the same once the church clause is dropped.
    expect(withoutChurch(fragmentShader)).toContain('if (vWindowInfo.z > 0.0\n');
  });
});

describe('V521 settings', () => {
  test('on from Balanced, off at Low', () => {
    expect({ ...defaultVisual, ...qualityPresets.low }.churchLights).toBe(false);
    for (const name of ['balanced', 'high', 'ultra', 'cinematic'] as const)
      expect({ ...defaultVisual, ...qualityPresets[name] }.churchLights).toBe(true);
    expect(currentPreset({ ...defaultVisual, churchLights: false })).toBe('custom');
  });

  test('settings stored before TASK-521 take their preset’s, so Low stays Low', () => {
    const stored = (v: VisualSettings): Partial<VisualSettings> => {
      const rest: Partial<VisualSettings> = { ...v };
      delete rest.churchLights;
      return rest;
    };
    const low = parseVisual(stored({ ...defaultVisual, ...qualityPresets.low }));
    expect(currentPreset(low)).toBe('low');
    expect(low.churchLights).toBe(false);
    expect(parseVisual(stored(defaultVisual)).churchLights).toBe(true);
  });
});
