import {
  MeshLambertMaterial,
  PerspectiveCamera,
  Scene,
  ShaderLib,
  Vector3,
  type Mesh,
  type ShaderMaterial,
} from 'three';
import { describe, expect, it } from 'vitest';
import {
  firstVisual,
  litBy,
  parseVisual,
  sceneLight,
  weatherPresets,
  weatherVisibilityM,
} from '../../src/render/lighting';
import { element, fragmentTail, type Element } from '../../src/render3d/style-looks';
import type { StylePass } from '../../src/render3d/style-pass';
import { weatherLight, weatherOf } from '../../src/render3d/weather';
import { stepSurfaces, surfaceTarget, surfaceTimes } from '../../src/render3d/wet-snow';
import type { TiledClouds } from '../../src/tiled/clouds';
import { EASE_MS } from '../../src/tiled/light-ease';
import {
  coverTimes,
  coverUniforms,
  coverWallTimes,
  createCover,
  createTiledWeather,
  stepCover,
  surfaceCoverCode,
  tiledWeatherLight,
} from '../../src/tiled/weather';
import { standardCover, standardCoverShader } from '../../src/tiled/weather-standard';
import { createLampMap } from '../../src/tiled/wet-lamps';
import { weatherFromUrl } from '../../src/ui/lighting-store';

const dry = { wet: 0, puddles: 0, snow: 0 };

describe('TASK-595: after rain and after snow', () => {
  it('adds the two states after rain and snow, a clearing sky over wet or snowy ground', () => {
    expect(weatherPresets).toEqual([
      'clear',
      'partlyCloudy',
      'overcast',
      'rain',
      'afterRain',
      'snow',
      'afterSnow',
      'fog',
    ]);
    const after = weatherOf.afterRain,
      snowy = weatherOf.afterSnow;
    expect([after.precipitation, after.wetCover, after.snowCover]).toEqual([null, 1, 0]);
    expect([snowy.precipitation, snowy.wetCover ?? 0, snowy.snowCover]).toEqual([null, 0, 1]);
    // Broken cumulus and a few cumulus: the sun is out and casts shadows by day.
    expect(after.clouds?.genus).toBe('cumulus');
    expect(snowy.clouds?.genus).toBe('cumulus');
    const noon = sceneLight(litBy(firstVisual), 12 * 3600, 0xffffff);
    expect(weatherLight(noon, after).shadows).toBe(true);
    expect(weatherLight(noon, snowy).shadows).toBe(true);
    // Washed air after rain sees further than any other weather.
    expect(weatherVisibilityM.afterRain).toBeGreaterThan(
      Math.max(
        ...weatherPresets.filter((w) => w !== 'afterRain').map((w) => weatherVisibilityM[w]),
      ),
    );
    expect(parseVisual({ ...firstVisual, weather: 'afterSnow' }).weather).toBe('afterSnow');
  });

  it('names the weather in the address, in any case and with hyphens', () => {
    expect(weatherFromUrl('?city=a2&tiled&weather=afterRain')).toBe('afterRain');
    expect(weatherFromUrl('?weather=after-snow')).toBe('afterSnow');
    expect(weatherFromUrl('?weather=SNOW')).toBe('snow');
    expect(weatherFromUrl('?weather=hail')).toBeNull();
    expect(weatherFromUrl('?city=a2')).toBeNull();
  });

  it('draws them in the city mode: wet paving and puddles without rings, snow lying', () => {
    expect(surfaceTarget(weatherOf.afterRain)).toEqual({ wet: 1, puddles: 1, snow: 0 });
    expect(surfaceTarget(weatherOf.afterSnow)).toEqual({ wet: 0, puddles: 0, snow: 1 });
    // Snow melts after rain at the dry rate: only falling rain melts it faster.
    const snowy = { wet: 0, puddles: 0, snow: 1 };
    expect(stepSurfaces(snowy, weatherOf.afterRain, 10).snow).toBeCloseTo(
      1 - 10 / surfaceTimes.meltS,
    );
    expect(stepSurfaces(snowy, weatherOf.rain, 10).snow).toBeCloseTo(
      1 - (3 * 10) / surfaceTimes.meltS,
    );
  });

  it('wets and snows in seconds of wall time whatever the clock, and dries on the clock', () => {
    // Rain at x1: the wall's 10 s and the clock's 10 s; the wall's rate wins.
    let c = stepCover(dry, weatherOf.rain, 10, 10);
    expect(c.wet).toBeCloseTo(10 / coverWallTimes.wetS);
    expect(c.puddles).toBeCloseTo(10 / coverWallTimes.puddlesS);
    c = stepCover(c, weatherOf.rain, 0, coverWallTimes.puddlesS);
    expect(c).toEqual({ wet: 1, puddles: 1, snow: 0 });
    // Paused, the wall's time alone does not dry it; the clock's hour does.
    expect(stepCover(c, weatherOf.clear, 0, 600)).toEqual(c);
    const hour = stepCover(c, weatherOf.clear, 3600, 3600);
    expect(hour.wet).toBe(0);
    expect(hour.puddles).toBeCloseTo(1 - 3600 / coverTimes.drainS);
    // Snow lies in a minute; a fast clock still lays it at the clock's rate.
    expect(stepCover(dry, weatherOf.snow, 0, coverWallTimes.snowS / 2).snow).toBeCloseTo(0.5);
    expect(stepCover(dry, weatherOf.snow, coverTimes.snowS, 1).snow).toBe(1);
  });

  it('settles an after state over the light ease', () => {
    const half = EASE_MS / 2000;
    expect(stepCover(dry, weatherOf.afterRain, 0, half)).toEqual({
      wet: 0.5,
      puddles: 0.5,
      snow: 0,
    });
    expect(stepCover(dry, weatherOf.afterSnow, 0, 2 * half).snow).toBe(1);
    // Held as long as it is picked: nothing dries under after rain.
    const wet = { wet: 1, puddles: 1, snow: 0 };
    expect(stepCover(wet, weatherOf.afterRain, 6 * 3600, 6 * 3600)).toEqual(wet);
  });

  it('keeps the ground wet a while after a switch from rain to clear at x1', () => {
    const cover = createCover(0.3);
    const at = (w: keyof typeof weatherOf, s: number) =>
      cover.at(weatherOf[w], 8 * 3600 + s, s * 1000);
    at('clear', 0);
    at('rain', 1);
    expect(at('rain', 30).wet).toBeCloseTo(1, 3);
    // A minute of clear sky later it is all but as wet; an hour of the clock dries it.
    expect(at('clear', 90).wet).toBeGreaterThan(0.97);
    expect(at('clear', 30 + 3700).wet).toBe(0);
  });

  it('draws the street lamps round the target into a map, again when they change', () => {
    const map = createLampMap(64, 1.5);
    const half = (64 * 1.5) / 2;
    // A tile at (100, 200) with a lamp 10 m east and 20 m south of its corner.
    const off = map.add(new Float32Array([10, 0, 20, 8]), 100, 200);
    expect(map.update(110, 220, 0)).toBe(true);
    const [x0, z0, k, size] = map.rect;
    expect([x0, z0, size]).toEqual([110 - half, 220 - half, 64]);
    expect(k).toBeCloseTo(1 / 96);
    const data = map.texture.image.data as Uint8Array;
    const i = Math.round((110 - x0) / 1.5 - 0.5),
      j = Math.round((220 - z0) / 1.5 - 0.5);
    expect(data[j * 64 + i]).toBe(255);
    expect(data[j * 64 + i + 1]).toBe(Math.round(255 * Math.exp(-0.5)));
    // Not again within a second, nor while nothing changed and the target stays near.
    off();
    expect(map.update(110, 220, 500)).toBe(false);
    expect(map.update(110, 220, 1500)).toBe(true);
    expect(data.some((v) => v > 0)).toBe(false);
    expect(map.update(130, 220, 3000)).toBe(false);
    expect(map.update(500, 220, 4500)).toBe(true);
    map.dispose();
  });

  it('puddles on paving and roofs, not on grass; the same code in Standard, kept out of drawn variants', () => {
    expect(surfaceCoverCode('road')!.before).toMatch(/cfxCover\([^;]*0\.60, 1\.00, cfxWetK/);
    expect(surfaceCoverCode('building')!.before).toContain('0.66, 0.40, cfxWetK');
    expect(surfaceCoverCode('ground')!.before).toContain('0.00, 1.00, cfxWetK');
    expect(surfaceCoverCode('road')!.after).toContain('cfxLampsAlong(wp, cfxR, 0.012)');
    const shader = {
      uniforms: {},
      vertexShader: ShaderLib.lambert.vertexShader,
      fragmentShader: ShaderLib.lambert.fragmentShader,
    } as never as Parameters<typeof standardCoverShader>[0];
    standardCoverShader(shader, 'road');
    const f = shader.fragmentShader;
    expect(f).toContain('diffuseColor.rgb = cfxCover(diffuseColor.rgb, cfxSw, cfxWp');
    expect(f).toContain('outgoingLight = mix(outgoingLight, cfxMirror(cfxWp');
    expect(f.match(/#if !defined\(CF_DRAWN\) && !defined\(CF_SEASON\)/g)).toHaveLength(3);
    expect(Object.keys(shader.uniforms)).toContain('cfxLamps');
    // Water takes none; a material is patched once, its key marked.
    const water = { uniforms: {}, fragmentShader: 'x' } as never as typeof shader;
    standardCoverShader(water, 'water');
    expect(water.fragmentShader).toBe('x');
    const m = new MeshLambertMaterial();
    const key = m.customProgramCacheKey();
    expect(standardCover(m, 'walk')).toBe(true);
    expect(standardCover(m, 'road')).toBe(false);
    expect(m.customProgramCacheKey()).toBe(`${key}-cfx-walk`);
  });

  it('hides the moon behind a cloud at night, leaves the day as the city lights it', () => {
    const night = sceneLight(litBy({ ...firstVisual, mode: 'night' }), 0, 0x000000);
    const noon = sceneLight(litBy(firstVisual), 12 * 3600, 0xffffff);
    for (const w of ['overcast', 'rain', 'afterRain'] as const) {
      const city = weatherLight(night, weatherOf[w]);
      const tiled = tiledWeatherLight(night, weatherOf[w]);
      expect(tiled.skyIntensity).toBeLessThan(city.skyIntensity);
      expect(tiled.skyFromSun).toBeCloseTo(0, 10);
      expect(tiledWeatherLight(noon, weatherOf[w])).toEqual(weatherLight(noon, weatherOf[w]));
    }
    expect(tiledWeatherLight(night, weatherOf.clear)).toBe(night);
  });

  it('changes uniforms only between the weathers, after states too; mirrors lamps when wet after dark', () => {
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
    const clouds = { field } as unknown as TiledClouds;
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    camera.position.set(0, 120, 0);
    camera.updateMatrixWorld();
    const renderer = {
      getDrawingBufferSize: (v: { set: (x: number, y: number) => void }) => v.set(1600, 900),
    };
    const lamps = createLampMap(64, 1.5);
    lamps.add(new Float32Array([0, 0, 0, 8]), 0, 0);
    const wx = createTiledWeather(scene, camera, styles, clouds, lamps);
    const tails = () =>
      (Object.keys(element) as Element[]).map((e) => {
        const code = styles.surfaceCover!.code(e);
        return fragmentTail('model', {
          e,
          lambert: true,
          coloured: false,
          windowed: false,
          ...(code && { surfaceCover: code }),
        });
      });
    const materials = () =>
      scene.children.map((o) => (o as Mesh<never, ShaderMaterial>).material.fragmentShader);
    const target = new Vector3(0, 0, 0);
    const day = sceneLight(litBy(firstVisual), 12 * 3600, 0xffffff);
    const night = sceneLight(litBy({ ...firstVisual, mode: 'night' }), 0, 0x000000);
    let now = 0;
    const at = (preset: (typeof weatherPresets)[number], timeS: number) => {
      now += 4000;
      wx.setVisual({ ...firstVisual, weather: preset }, now);
      wx.time(timeS);
      wx.frame(renderer as never, target, now);
    };
    wx.lit(day);
    at('clear', 8 * 3600);
    const before = { tails: tails(), materials: materials() };
    for (const preset of weatherPresets) {
      at(preset, 8 * 3600);
      at(preset, 8 * 3600);
      expect({ tails: tails(), materials: materials() }).toEqual(before);
    }
    at('afterRain', 8 * 3600);
    at('afterRain', 8 * 3600);
    expect(coverUniforms.cfxWet.value).toBe(1);
    expect(coverUniforms.cfxPuddle.value).toBe(1);
    expect(coverUniforms.cfxRain.value).toBe(0);
    // By day no lamps; after dark the map is drawn and the lamps shine in the wet.
    expect(coverUniforms.cfxLampLight.value.x).toBe(0);
    wx.lit(night);
    at('afterRain', 8 * 3600);
    expect(coverUniforms.cfxLampLight.value.x).toBeGreaterThan(0);
    expect(coverUniforms.cfxLampsRect.value.z).toBeCloseTo(1 / 96);
    expect(wx.stats().lampsMirrored).toBe(1);
    // Rain rings the puddles while it falls.
    at('rain', 8 * 3600);
    expect(coverUniforms.cfxRain.value).toBe(1);
    wx.dispose();
    lamps.dispose();
  });
});
