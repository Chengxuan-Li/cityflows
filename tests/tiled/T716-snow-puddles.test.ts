import {
  BufferGeometry,
  Matrix4,
  PerspectiveCamera,
  Scene,
  ShaderLib,
  Vector3,
  type InstancedBufferGeometry,
  type Mesh,
} from 'three';
import { describe, expect, it } from 'vitest';
import { firstVisual, litBy, sceneLight } from '../../src/render/lighting';
import type { CompiledCity } from '../../src/network';
import type { cityHeights } from '../../src/render3d/heights';
import { buildCurbs } from '../../src/render3d/street';
import type { StylePass } from '../../src/render3d/style-pass';
import type { TiledClouds } from '../../src/tiled/clouds';
import type { PlainMesh } from '../../src/tiled/geometry3d';
import {
  BANKS_EVENING,
  bankAmount,
  bankShape,
  bankShader,
  bankUniforms,
  createKerbBanks,
  kerbLines,
  kerbPiles,
  PILE_STRIDE,
  thinBanks,
} from '../../src/tiled/snow-banks';
import { createStreetReflections, streetUniforms } from '../../src/tiled/street-reflections';
import {
  coverGlslOf,
  coverUniforms,
  createTiledWeather,
  surfaceCoverCode,
} from '../../src/tiled/weather';
import { standardCoverShader } from '../../src/tiled/weather-standard';
import { createLampMap } from '../../src/tiled/wet-lamps';

// A city and heights under which every road is level at 0 (the street layer's own stand-ins).
const noCity = { roads: [{}], nodes: [], walk: { links: [] } } as unknown as CompiledCity;
const noHeights = { roads: [{ lengthM: 1 }] } as unknown as ReturnType<typeof cityHeights>;

/** Kerbs as the street layer builds them (`buildStreet`'s strips: stations every metre), as the
 * tile carries them. */
function kerbMesh(curbs: { x: number; y: number }[][]): PlainMesh {
  const g = buildCurbs(
    curbs.map((points) => ({ road: 0, points })),
    noCity,
    noHeights,
  ) as BufferGeometry;
  const p = g.getAttribute('position');
  return {
    attributes: {
      position: { array: p.array as Float32Array, itemSize: 3, normalized: false },
    },
    index: g.index!.array as Uint32Array,
  };
}
const line = (x0: number, x1: number, z = 0) =>
  Array.from({ length: Math.round(x1 - x0) + 1 }, (_, i) => ({ x: x0 + i, y: z }));
const piles = (mesh: PlainMesh) => {
  const p = kerbPiles(kerbLines(mesh.attributes.position!.array, mesh.index));
  return Array.from({ length: p.length / PILE_STRIDE }, (_, k) =>
    Array.from(p.subarray(k * PILE_STRIDE, (k + 1) * PILE_STRIDE)),
  );
};

describe('TASK-716: snow banks along the kerbs, puddles that mirror the street', () => {
  it('lays one row of mounds along a kerb, broken where the kerb is, none without one', () => {
    const straight = piles(kerbMesh([line(0, 30)]));
    // About one every 1.1 m along 30 m (the strip's two sides give one row).
    expect(straight.length).toBeGreaterThan(22);
    expect(straight.length).toBeLessThan(32);
    for (const [x, y, z, angle, along, across, h] of straight) {
      expect(x).toBeGreaterThanOrEqual(-0.1);
      expect(x).toBeLessThanOrEqual(30.1);
      // On the kerb's line, its foot a little under the road.
      expect(Math.abs(z!)).toBeLessThan(0.25);
      expect(y).toBeCloseTo(-bankShape.sinkM, 3);
      // Along the kerb, either way round, a little turned.
      expect(Math.abs(Math.sin(angle!))).toBeLessThan(0.15);
      expect(along).toBeGreaterThanOrEqual(bankShape.alongM[0]);
      expect(across).toBeLessThanOrEqual(bankShape.acrossM[1]);
      expect(h).toBeGreaterThanOrEqual(bankShape.heightM[0]);
      expect(h).toBeLessThanOrEqual(bankShape.heightM[1]);
    }
    // The same mounds every time.
    expect(piles(kerbMesh([line(0, 30)]))).toEqual(straight);
    // A crossing: two kerbs with 6 m between them; no mound in the gap.
    const broken = piles(kerbMesh([line(0, 12), line(18, 30)]));
    expect(broken.some(([x]) => x! > 12.6 && x! < 17.4)).toBe(false);
    expect(broken.filter(([x]) => x! < 12.6).length).toBeGreaterThan(8);
    // A kerb along z: turned a quarter.
    const across = piles(kerbMesh([line(0, 20).map(({ x }) => ({ x: 5, y: x }))]));
    for (const [x, , , angle] of across) {
      expect(x).toBeCloseTo(5, 0);
      expect(Math.abs(Math.cos(angle!))).toBeLessThan(0.15);
    }
    // Only a strip's top faces give lines: its sides and caps alone give none.
    const sides: PlainMesh = {
      attributes: {
        position: {
          array: new Float32Array([0, 0, 0, 5, 0, 0, 5, 0.12, 0, 0, 0.12, 0]),
          itemSize: 3,
          normalized: false,
        },
      },
      index: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    expect(kerbLines(sides.attributes.position!.array, sides.index)).toHaveLength(0);
  });

  it('banks the snow lying, thinning over the day after snow; none with the surfaces off', () => {
    expect(bankAmount(0, false, 9 * 3600)).toBe(0);
    expect(bankAmount(0.5, false, 9 * 3600)).toBeCloseTo(0.6);
    expect(bankAmount(1, false, 16 * 3600)).toBe(1);
    expect(bankAmount(1, true, 9 * 3600, false)).toBe(0);
    // After snow: as the morning left them, less by the afternoon, settled by the evening.
    const morning = bankAmount(1, true, 8.5 * 3600),
      afternoon = bankAmount(1, true, 15.5 * 3600);
    expect(morning).toBeGreaterThan(0.9);
    expect(afternoon).toBeLessThan(morning - 0.25);
    expect(thinBanks(6 * 3600)).toBe(1);
    expect(thinBanks(17 * 3600)).toBeCloseTo(BANKS_EVENING);
    expect(thinBanks(22 * 3600)).toBeCloseTo(BANKS_EVENING);
  });

  it('builds a tile’s banks near the target only, within the budget, and lets them go', () => {
    const banks = createKerbBanks();
    const curbs = kerbMesh([line(0, 40), line(0, 40, 12)]);
    const root = banks.add(curbs, { x: 1000, z: 2000 })!;
    expect(root.userData.styleRole).toBe('other');
    const mesh = root.children[0] as Mesh<InstancedBufferGeometry>;
    // Made empty and hidden (its program compiles with its tile's).
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.instanceCount).toBe(0);
    expect(banks.add(undefined, { x: 0, z: 0 })).toBeNull();
    const near = { x: 1020, z: 2005 },
      far = { x: 1020 + bankShape.rangeM + 200, z: 2005 };
    // No snow: nothing built.
    bankUniforms.cfxBank.value = 0;
    banks.frame(near);
    expect(banks.stats().built).toBe(0);
    // Snow lying, but no time this frame: nothing yet.
    bankUniforms.cfxBank.value = 1;
    banks.frame(near, 0);
    expect(banks.stats().built).toBe(0);
    banks.frame(far);
    expect(banks.stats().built).toBe(0);
    banks.frame(near);
    expect(banks.stats()).toMatchObject({ tiles: 1, built: 1, shown: 1 });
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.instanceCount).toBe(banks.stats().piles);
    expect(mesh.geometry.instanceCount).toBeGreaterThan(50);
    expect(mesh.geometry.boundingSphere!.center.x).toBeCloseTo(20, 0);
    // Out of range it hides; the snow gone, it hides.
    banks.frame(far);
    expect(mesh.visible).toBe(false);
    banks.frame(near);
    bankUniforms.cfxBank.value = 0;
    banks.frame(near);
    expect(mesh.visible).toBe(false);
    // Let go with its tile.
    mesh.geometry.dispose();
    expect(banks.stats()).toMatchObject({ tiles: 0, piles: 0 });
    banks.dispose();
  });

  it('places, turns and raises each mound in the vertex shader by the amount', () => {
    const shader = {
      uniforms: {} as Record<string, unknown>,
      vertexShader: ShaderLib.lambert.vertexShader,
      fragmentShader: ShaderLib.lambert.fragmentShader,
    } as never as Parameters<typeof bankShader>[0];
    bankShader(shader);
    expect(shader.uniforms.cfxBank).toBe(bankUniforms.cfxBank);
    expect(shader.vertexShader).toContain('attribute vec4 bankAt;');
    expect(shader.vertexShader).toContain('bankSize.z * cfxBankK');
    expect(shader.vertexShader).not.toContain('#include <begin_vertex>');
  });

  it('clears the ploughed roads to wet asphalt after snow; mirrors the street where wet', () => {
    const glsl = coverGlslOf(true);
    expect(glsl).toContain('slushy * 0.3 * cfxSlush');
    expect(glsl).toContain('vec4 cfxStreet(vec3 p, vec3 r, float rough)');
    // The mirror takes the street where the last frame shows it, sharp in a puddle.
    expect(glsl).toContain('vec4 street = cfxStreet(p, r, clouds ? 0.0 : 0.05);');
    for (const e of ['road', 'walk', 'building', 'marking', 'deck'] as const)
      expect(surfaceCoverCode(e)!.after).toContain('cfxStreetGlow');
    expect(surfaceCoverCode('water')).toBeNull();
    expect(surfaceCoverCode('vehicle')).toBeNull();
    // Standard compiles the same code, its uniforms with it (no history: none drawn).
    const shader = {
      uniforms: {},
      vertexShader: ShaderLib.lambert.vertexShader,
      fragmentShader: ShaderLib.lambert.fragmentShader,
    } as never as Parameters<typeof standardCoverShader>[0];
    standardCoverShader(shader, 'road');
    expect(Object.keys(shader.uniforms)).toEqual(
      expect.arrayContaining(['cfxHist', 'cfxHistViewProj', 'cfxHistOn', 'cfxSlush']),
    );
    expect(shader.fragmentShader).toContain('cfxStreetGlow');
  });

  it('copies the last frame only while wanted, reprojected through the camera that drew it', () => {
    const street = createStreetReflections();
    const renders: unknown[] = [];
    let target: unknown = null;
    const renderer = {
      autoClear: false,
      getRenderTarget: () => target,
      setRenderTarget: (t: unknown) => (target = t),
      render: (s: unknown) => renders.push(s),
      getDrawingBufferSize: (v: { set: (x: number, y: number) => void }) => v.set(1600, 900),
    };
    const camera = new PerspectiveCamera(45, 16 / 9, 1, 10000);
    camera.position.set(0, 20, 100);
    camera.lookAt(0, 0, 0);
    const last = { colour: {}, depth: {}, width: 1600, height: 900 } as never;
    // Not wanted: none.
    expect(street.capture(renderer as never, last, camera, false)).toBe(false);
    expect(streetUniforms.cfxHistOn.value.x).toBe(0);
    // Wanted: the first frame has no camera of its own yet.
    expect(street.capture(renderer as never, last, camera, true)).toBe(false);
    camera.updateMatrixWorld();
    const first = new Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    // The camera turns; the next frame copies the last and projects through the first camera.
    camera.position.set(30, 20, 100);
    camera.lookAt(0, 0, 0);
    expect(street.capture(renderer as never, last, camera, true)).toBe(true);
    expect(renders).toHaveLength(1);
    expect(target).toBeNull();
    expect(streetUniforms.cfxHistOn.value.x).toBe(1);
    expect(streetUniforms.cfxHistViewProj.value.equals(first)).toBe(true);
    expect(streetUniforms.cfxHist.value).not.toBeNull();
    // A frame of another size (a resize) is not used; nor is a Standard frame (none).
    expect(
      street.capture(renderer as never, { ...(last as object), width: 800 } as never, camera, true),
    ).toBe(false);
    expect(street.capture(renderer as never, null, camera, true)).toBe(false);
    expect(streetUniforms.cfxHistOn.value.x).toBe(0);
    street.dispose();
  });

  it('drives the banks, the slush and the street from the weather, uniforms only', () => {
    const styles = {
      fog: { visibilityM: 8000, heightM: 600, cover: 0, wet: false },
      surfaceCover: null,
      fogNear: null,
    } as unknown as StylePass;
    const field = {
      uniforms: {},
      glsl: 'float cloudCoverAt(vec2 xz, float lod) { return 1.0; }',
      layer: null,
      wind: [0, 0],
    };
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    camera.position.set(0, 120, 0);
    camera.updateMatrixWorld();
    const renderer = {
      getDrawingBufferSize: (v: { set: (x: number, y: number) => void }) => v.set(1600, 900),
    };
    const lamps = createLampMap(64, 1.5);
    const wx = createTiledWeather(
      scene,
      camera,
      styles,
      { field } as unknown as TiledClouds,
      lamps,
    );
    wx.lit(sceneLight(litBy(firstVisual), 12 * 3600, 0xffffff));
    const target = new Vector3();
    let now = 0;
    const at = (
      weather: (typeof firstVisual)['weather'],
      timeS: number,
      more: Partial<typeof firstVisual> = {},
    ) => {
      for (let k = 0; k < 2; k++) {
        now += 4000;
        wx.setVisual({ ...firstVisual, ...more, weather }, now);
        wx.time(timeS);
        wx.frame(renderer as never, target, now);
      }
      return wx.stats();
    };
    const children = scene.children.length;
    expect(at('clear', 9 * 3600).banks.amount).toBe(0);
    expect(coverUniforms.cfxSlush.value).toBe(1);
    at('afterSnow', 8.5 * 3600);
    expect(coverUniforms.cfxSlush.value).toBeCloseTo(0.15);
    const morning = bankUniforms.cfxBank.value;
    expect(morning).toBeGreaterThan(0.9);
    at('afterSnow', 15.5 * 3600);
    expect(bankUniforms.cfxBank.value).toBeLessThan(morning - 0.25);
    // While snow falls the slush shows as before; the banks stand full.
    at('snow', 10 * 3600);
    expect(coverUniforms.cfxSlush.value).toBe(1);
    expect(bankUniforms.cfxBank.value).toBe(1);
    // Off with the surfaces.
    at('snow', 10 * 3600, { surfaceWeather: false });
    expect(bankUniforms.cfxBank.value).toBe(0);
    // The street's reflection wanted while wet with the reflected scene on, not without.
    const fakeLast = { colour: {}, depth: {}, width: 1600, height: 900 } as never;
    const drawn = {
      autoClear: false,
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      render: () => {},
      getDrawingBufferSize: renderer.getDrawingBufferSize,
    } as never;
    at('afterRain', 12 * 3600);
    wx.beforeDraw(drawn, fakeLast);
    expect(wx.beforeDraw(drawn, fakeLast)).toBe(true);
    at('afterRain', 12 * 3600, { waterScene: false });
    expect(wx.beforeDraw(drawn, fakeLast)).toBe(false);
    at('clear', 12 * 3600);
    // Nothing joined the scene: the weather changes uniforms only.
    expect(scene.children.length).toBe(children);
    wx.dispose();
    lamps.dispose();
  });
});
