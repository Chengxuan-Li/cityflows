import {
  BufferAttribute,
  BufferGeometry,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Scene,
  Vector3,
  type Material,
  type WebGLRenderer,
} from 'three';
import { describe, expect, it } from 'vitest';
import { firstVisual } from '../../src/render/lighting';
import { buildingMaterial } from '../../src/render3d/context';
import { hasThemedWalls, styleBits } from '../../src/render3d/facade-style';
import { fragmentTail } from '../../src/render3d/style-looks';
import { StylePass, type StyleParts } from '../../src/render3d/style-pass';
import type { TiledClouds } from '../../src/tiled/clouds';
import { coverUniforms, createTiledWeather, surfaceCoverCode } from '../../src/tiled/weather';

// TASK-735: the near buildings' Model program took 11 to 15 s to compile under ANGLE's Direct3D 11
// and every lit program carried the weather's surfaces (the street's reflection among them, some
// 40 % of each). The design themes' code compiles in only where a themed wall draws, and the
// surfaces' code only once the weather lays water or snow.

const fakeRenderer = () => {
  const compiled: Material[] = [];
  const renderer = {
    getDrawingBufferSize: (v: { set: (x: number, y: number) => void }) => v.set(16, 9),
    getPixelRatio: () => 1,
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    compileAsync: (object: Mesh) => {
      object.traverse((o) => compiled.push((o as Mesh).material as Material));
      return Promise.resolve();
    },
  };
  return { renderer: renderer as unknown as WebGLRenderer, compiled };
};

describe('T735: the programs compile less', () => {
  it('compiles the themes’ code only where a themed wall draws', () => {
    const tail = fragmentTail('model', {
      e: 'building',
      lambert: true,
      coloured: true,
      windowed: true,
    });
    expect(tail).toMatch(
      /#ifdef CF_THEMES\n\s*bool themed = [^\n]*\n\s*#else\n\s*const bool themed = false;/,
    );
    expect(buildingMaterial().defines ?? {}).not.toHaveProperty('CF_THEMES');
    expect(buildingMaterial(0x2a3442, undefined, true).defines).toHaveProperty('CF_THEMES');
    // A styled wall's code in uv.y (facade-style.ts styleBits).
    const plain = styleBits.valid + styleBits.material * 2 + styleBits.bigBox;
    expect(hasThemedWalls(Float32Array.from([0, plain, 0, 0]))).toBe(false);
    expect(hasThemedWalls(Float32Array.from([0, plain, 0, plain + styleBits.themed]))).toBe(true);
    expect(hasThemedWalls(undefined)).toBe(false);
  });

  it('compiles the surfaces’ code into the drawn variants once the weather lays water', async () => {
    const { renderer, compiled } = fakeRenderer();
    const camera = new PerspectiveCamera();
    const styles = new StylePass(renderer, camera);
    styles.surfaceCover = { glsl: '', uniforms: {}, code: surfaceCoverCode };
    const scene = new Scene();
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
    const road = new Mesh(geometry, new MeshLambertMaterial());
    scene.add(road);
    const parts: StyleParts = { roots: new Map([[road, 'road']]) };
    const key = () => (compiled.at(-1) as Material).customProgramCacheKey();
    await styles.select('model', scene, parts);
    expect(key()).not.toContain('-cw');
    // The weather wants it: the variants with it compile, and draw once they are ready.
    styles.setCover(true, scene, parts);
    expect(key()).toContain('-cw');
    await Promise.resolve();
    await styles.prepare(road, scene, 'model', parts);
    expect(key()).toContain('-cw');
    // Dry again: the variants without it (compiled before) once more.
    styles.setCover(false, scene, parts);
    expect(key()).not.toContain('-cw');
  });

  it('wants the surfaces’ code while the weather lays water or snow, or some lies', () => {
    const styles = {
      fog: { visibilityM: 8000, heightM: 600, cover: 0, wet: false },
      surfaceCover: null,
      fogNear: null,
    } as unknown as StylePass;
    const clouds = {
      field: { uniforms: {}, glsl: '', layer: null, wind: [0, 0] },
    } as unknown as TiledClouds;
    const camera = new PerspectiveCamera();
    const wx = createTiledWeather(new Scene(), camera, styles, clouds);
    const renderer = {
      getDrawingBufferSize: (v: { set: (x: number, y: number) => void }) => v.set(1600, 900),
    } as never;
    const target = new Vector3();
    wx.setVisual({ ...firstVisual, weather: 'clear' }, 0);
    wx.time(12 * 3600);
    wx.frame(renderer, target, 0);
    expect(wx.wantsCover()).toBe(false);
    // Rain wants it before any water lies.
    wx.setVisual({ ...firstVisual, weather: 'rain' }, 1000);
    expect(wx.wantsCover()).toBe(true);
    wx.frame(renderer, target, 30_000);
    expect(coverUniforms.cfxWet.value).toBeGreaterThan(0);
    // Clear again: still while the paving dries, not once it is dry.
    wx.setVisual({ ...firstVisual, weather: 'clear' }, 31_000);
    wx.frame(renderer, target, 31_000);
    expect(wx.wantsCover()).toBe(true);
    wx.time(16 * 3600);
    wx.frame(renderer, target, 32_000);
    wx.frame(renderer, target, 40_000);
    expect(coverUniforms.cfxWet.value).toBeLessThan(1e-3);
    expect(wx.wantsCover()).toBe(false);
    // Without the surfaces' weather, never.
    wx.setVisual({ ...firstVisual, weather: 'rain', surfaceWeather: false }, 41_000);
    wx.frame(renderer, target, 41_000);
    expect(wx.wantsCover()).toBe(false);
  });
});
