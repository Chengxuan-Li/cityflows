import { ShaderLib, type Mesh } from 'three';
import { describe, expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import {
  currentPreset,
  defaultVisual,
  parseVisual,
  qualityPresets,
  type VisualSettings,
} from '../../src/render/lighting';
import { mapPalettes } from '../../src/render/style';
import type { ContextFeature } from '../../src/schema';
import { skyUniforms } from '../../src/render3d/effects';
import {
  buildWater,
  nearestLevel,
  setReflective,
  shoreDistance,
  waterLevelAt,
} from '../../src/render3d/water';
import { fragmentTail, looks } from '../../src/render3d/style-looks';
import {
  fetchLimitedWaves,
  lightBreeze,
  setWaterWind,
  waterMaterial,
  waterUniforms,
  waterWindOf,
} from '../../src/render3d/water-shader';
import { weatherOf } from '../../src/render3d/weather';

// TASK-512: reflective water in 3D, a Visual quality setting in the TASK-341 pattern.

const rectangle = (x: number, y: number, width: number, depth: number): Vec2[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + depth },
  { x, y: y + depth },
  { x, y },
];
const water = (ring: Vec2[], sub?: string): ContextFeature => ({
  kind: 'area',
  class: 'water',
  rings: [ring],
  ...(sub && { sub }),
});
const waterway = (line: Vec2[], sub: string): ContextFeature => ({
  kind: 'line',
  class: 'waterway',
  line,
  sub,
});
const look = (v: VisualSettings) => ({ water: v.water, waterScene: v.waterScene });

describe('V512 water settings', () => {
  test('Low keeps the flat water; Balanced and up are reflective, with the reflected scene', () => {
    expect(look({ ...defaultVisual, ...qualityPresets.low })).toEqual({
      water: 'flat',
      waterScene: false,
    });
    // The reflected scene costs 12.1% at London City while the camera moves; it is on from Balanced
    // all the same (owner 2026-12-14, TASK-538; it was off in every preset since 2026-12-11).
    for (const name of ['balanced', 'high', 'ultra', 'cinematic'] as const)
      expect(look({ ...defaultVisual, ...qualityPresets[name] })).toEqual({
        water: 'reflective',
        waterScene: true,
      });
    expect(currentPreset(defaultVisual)).toBe('balanced');
    expect(look(defaultVisual)).toEqual(look({ ...defaultVisual, ...qualityPresets.balanced }));
    expect(currentPreset({ ...defaultVisual, water: 'flat' })).toBe('custom');
    expect(currentPreset({ ...defaultVisual, waterScene: !defaultVisual.waterScene })).toBe(
      'custom',
    );
  });

  test('settings stored before TASK-512 take their preset’s water, so Low stays flat', () => {
    const stored = (v: VisualSettings) => {
      const { water, waterScene, ...rest } = v;
      void [water, waterScene];
      return rest;
    };
    const low = parseVisual(stored({ ...defaultVisual, ...qualityPresets.low }));
    expect(currentPreset(low)).toBe('low');
    expect(look(low)).toEqual({ water: 'flat', waterScene: false });
    for (const name of ['balanced', 'high'] as const) {
      const parsed = parseVisual(stored({ ...defaultVisual, ...qualityPresets[name] }));
      expect(currentPreset(parsed)).toBe(name);
      expect(look(parsed)).toEqual(look({ ...defaultVisual, ...qualityPresets[name] }));
    }
    // Each malformed field falls back on its own.
    const parsed = parseVisual({ ...stored(low), water: 'glass', waterScene: true });
    expect(look(parsed)).toEqual({ water: 'flat', waterScene: true });
  });
});

describe('V512 the surface', () => {
  test('the flat look draws the body whole, as TASK-488 did; the reflective look swaps its surface', () => {
    const built = buildWater({}, [water(rectangle(0, 0, 200, 40))], mapPalettes.light);
    const body = built.body.geometry;
    const vertices = body.getAttribute('position').count;
    // Low: the body as before, the reflective surface not drawn.
    setReflective(built, false);
    expect(body.drawRange.count).toBe(Infinity);
    expect(built.surface.visible).toBe(false);
    setReflective(built, true);
    expect(body.drawRange.count).toBe(built.wallVertices);
    expect(built.surface.visible).toBe(true);
    // The reflective surface is the body's own, triangle for triangle, at the same level.
    const surface = built.surface.geometry.getAttribute('position');
    expect(built.wallVertices + surface.count).toBe(vertices);
    const position = body.getAttribute('position');
    for (let i = 0; i < surface.count; i++)
      for (const axis of ['getX', 'getY', 'getZ'] as const)
        expect(surface[axis](i)).toBe(position[axis](built.wallVertices + i));
    setReflective(built, false);
    expect(body.drawRange.count).toBe(Infinity);
    expect(built.surface.visible).toBe(false);
  });

  test('a river flows along its waterway at its class’s speed; a harbour on the same line is still', () => {
    const line = [
      { x: 5, y: 20 },
      { x: 195, y: 20 },
    ];
    const flowOf = (features: ContextFeature[]) => {
      const flow = buildWater({}, features, mapPalettes.light).surface.geometry.getAttribute(
        'flow',
      );
      return Array.from({ length: flow.count }, (_, i) => [
        flow.getX(i),
        flow.getY(i),
        flow.getZ(i),
      ]);
    };
    const river = flowOf([water(rectangle(0, 0, 200, 40), 'river'), waterway(line, 'river')]);
    for (const [x, z, boil] of river) {
      expect(x).toBeCloseTo(0.8);
      expect(z).toBeCloseTo(0);
      // Boils about the flow's depth across: a tenth of the mean width, 2 × area / perimeter.
      expect(boil).toBeCloseTo((2 * 200 * 40) / 480 / 10);
    }
    // OSM draws a waterway downstream: drawn the other way, it flows the other way.
    for (const [x] of flowOf([
      water(rectangle(0, 0, 200, 40)),
      waterway([...line].reverse(), 'river'),
    ]))
      expect(x).toBeCloseTo(-0.8);
    for (const [x] of flowOf([water(rectangle(0, 0, 200, 40)), waterway(line, 'canal')]))
      expect(x).toBeCloseTo(0.1);
    for (const flow of flowOf([
      water(rectangle(0, 0, 200, 40), 'harbour'),
      waterway(line, 'river'),
    ]))
      expect(flow).toEqual([0, 0, 0]);
  });

  test('the waves grow with the fetch, a canal calm and a lake in wind waves', () => {
    const g = 9.81;
    // A 15 m canal (fetch 30 m) in a light breeze: ripples a few centimetres long and high.
    const canal = fetchLimitedWaves(2.5, 30);
    expect(canal.lengthM).toBeLessThan(0.15);
    expect(canal.heightM).toBeLessThan(0.01);
    // A kilometre of fetch: waves about a metre long and 4 cm high.
    const lake = fetchLimitedWaves(2.5, 1000);
    expect(lake.lengthM).toBeGreaterThan(0.9);
    expect(lake.lengthM).toBeLessThan(1.4);
    expect(lake.heightM).toBeCloseTo(0.04, 2);
    // A fully developed sea: Hs = 0.2433 U² / g, whatever the fetch beyond.
    expect(fetchLimitedWaves(2.5, 1e7).heightM).toBeCloseTo((0.2433 * 6.25) / g, 6);
    // The surface takes them per vertex, from twice its water's mean width.
    const built = buildWater({}, [water(rectangle(0, 0, 200, 40))], mapPalettes.light);
    setWaterWind(built.surface.geometry, lightBreeze);
    const wave = built.surface.geometry.getAttribute('wave');
    const expected = fetchLimitedWaves(3, 2 * ((2 * 200 * 40) / 480));
    expect(wave.getX(0)).toBeCloseTo(expected.heightM, 6);
    expect(wave.getY(0)).toBeCloseTo(expected.lengthM, 6);
  });

  test("TASK-511's weather sets the wind and rain: clear is the breeze, rain roughens", () => {
    expect(waterWindOf(weatherOf.clear)).toEqual(lightBreeze);
    expect(lightBreeze.speedMS).toBe(3);
    // From the west-south-west (250 degrees), so toward the east-north-east: east, a little north.
    expect(lightBreeze.toward.x).toBeCloseTo(Math.sin((70 * Math.PI) / 180), 6);
    expect(lightBreeze.toward.z).toBeCloseTo(-Math.cos((70 * Math.PI) / 180), 6);
    const rain = waterWindOf(weatherOf.rain);
    expect(rain).toMatchObject({ speedMS: 8, rainMmH: 5 });
    expect(waterWindOf(weatherOf.snow).rainMmH).toBe(0);
    const built = buildWater({}, [water(rectangle(0, 0, 200, 40))], mapPalettes.light);
    const wave = built.surface.geometry.getAttribute('wave');
    setWaterWind(built.surface.geometry, lightBreeze);
    const calm = { height: wave.getX(0), length: wave.getY(0) };
    expect(waterUniforms.waterRain.value).toBe(0);
    setWaterWind(built.surface.geometry, rain);
    expect(wave.getX(0)).toBeGreaterThan(2 * calm.height);
    expect(wave.getY(0)).toBeGreaterThan(calm.length);
    expect(waterUniforms.waterRain.value).toBe(0.5);
    setWaterWind(built.surface.geometry, lightBreeze);
  });

  test('the mirror plane is the level of the water nearest the orbit target', () => {
    const box = (minX: number, minY: number, maxX: number, maxY: number, y: number) => ({
      minX,
      minY,
      maxX,
      maxY,
      y,
      ring: [
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY },
      ],
    });
    const levels = [box(0, 0, 100, 30, -2), box(500, 0, 510, 200, -0.5)];
    expect(nearestLevel(levels, 50, 10)).toBe(-2);
    expect(nearestLevel(levels, 480, 50)).toBe(-0.5);
    // A bridge pier in the water reaches down to its level; on land it does not.
    expect(waterLevelAt(levels, 505, 100)).toBe(-0.5);
    expect(waterLevelAt(levels, 300, 10)).toBeUndefined();
  });

  test('a quay wall gets a wet line at the waterline, shown only with the reflective surface', () => {
    const built = buildWater({}, [water(rectangle(0, 0, 200, 40), 'harbour')], mapPalettes.light);
    const wet = built.surface.getObjectByName('water contact line') as Mesh;
    const y = wet.geometry.getAttribute('position');
    const level = built.levels[0]!.y;
    let low = Infinity,
      high = -Infinity;
    for (let i = 0; i < y.count; i++) {
      low = Math.min(low, y.getY(i));
      high = Math.max(high, y.getY(i));
    }
    expect([low, high]).toEqual([level, expect.closeTo(level + 0.1, 6)]);
    setReflective(built, false);
    expect(built.surface.visible).toBe(false);
  });
});

describe('V512 shader hook', () => {
  test('the water reflects TASK-510’s sky by Schlick’s Fresnel and keeps the haze and the tone curve', () => {
    const material = waterMaterial(mapPalettes.light.context.water);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: ShaderLib.lambert.vertexShader,
      fragmentShader: ShaderLib.lambert.fragmentShader,
    };
    material.onBeforeCompile(shader as never, undefined as never);
    // n = 1.33: F0 = ((n − 1) / (n + 1))² = 0.0201.
    expect(((1.33 - 1) / (1.33 + 1)) ** 2).toBeCloseTo(0.0201, 4);
    expect(shader.fragmentShader).toContain('0.0201 + 0.9799 * pow( 1.0 - waterCos, 5.0 )');
    expect(shader.fragmentShader).toContain('skyColour( normalize( waterRay ) )');
    expect(shader.fragmentShader).toContain('#define RE_Direct RE_Direct_Water');
    // TASK-510's haze rides in the tone mapping chunk; both stay, after the reflection.
    const reflection = shader.fragmentShader.indexOf('vec3 outgoingLight');
    expect(reflection).toBeGreaterThan(0);
    for (const chunk of ['#include <tonemapping_fragment>', '#include <fog_fragment>'])
      expect(shader.fragmentShader.indexOf(chunk)).toBeGreaterThan(reflection);
    expect(material.fog).toBe(true);
    expect(shader.vertexShader).toContain('vReflectUv = reflectTextureMatrix * waterWorld;');
    // The sky and the reflection are shared, so the scene's light and the reflection reach it.
    expect(shader.uniforms.skyHorizon).toBe(skyUniforms.skyHorizon);
    expect(shader.uniforms.reflectMap).toBe(waterUniforms.reflectMap);
  });
});

describe('V512 the drawn styles’ water', () => {
  test('the distance to the bank grows to the middle of a channel and leaves an island out', () => {
    const island = rectangle(90, 15, 20, 10);
    const grid = shoreDistance([rectangle(0, 0, 200, 40), island])!;
    // 2 m cells: the channel's middle lies 20 m from both banks, the island's middle on land.
    expect(grid.at(40, 20)).toBeGreaterThan(18);
    expect(grid.at(40, 20)).toBeLessThan(22);
    expect(grid.at(40, 2)).toBeLessThanOrEqual(4);
    expect(grid.at(100, 20)).toBe(0);
    expect(grid.at(100, 12)).toBeLessThanOrEqual(4);
    expect(grid.at(-10, 20)).toBe(0);
    expect(shoreDistance([])).toBeUndefined();
  });

  test('every drawn style but the line colours the water its own way; the line keeps it flat', () => {
    const part = { e: 'water', lambert: true, coloured: false, windowed: false } as const;
    for (const style of ['diorama', 'lowpoly', 'cartoon', 'model'] as const) {
      expect(looks[style].water).toBeDefined();
      expect(fragmentTail(style, part)).toMatch(/waterScene\(|waterStreaks\(/);
    }
    expect(looks.line.water).toBeUndefined();
  });
});
