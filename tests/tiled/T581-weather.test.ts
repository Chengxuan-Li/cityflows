import { PerspectiveCamera, Scene, Vector3, type Mesh, type ShaderMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import {
  firstVisual,
  litBy,
  sceneLight,
  weatherPresets,
  type WeatherPreset,
} from '../../src/render/lighting';
import { element, fragmentTail, type Element } from '../../src/render3d/style-looks';
import type { StylePass } from '../../src/render3d/style-pass';
import { weatherOf } from '../../src/render3d/weather';
import type { TiledClouds } from '../../src/tiled/clouds';
import { EASE_MS } from '../../src/tiled/light-ease';
import { seasonGround, seasonUniforms, weightsOf } from '../../src/tiled/season';
import { Color, LinearSRGBColorSpace } from 'three';
import {
  airOf,
  clockStep,
  cloudFade,
  coverTimes,
  coverUniforms,
  createAirEase,
  createCover,
  createTiledWeather,
  fallCounts,
  nearFall,
  stepCover,
  surfaceCoverCode,
  tiledFalls,
} from '../../src/tiled/weather';

const MIN = 60;

describe('TASK-581: the tiled view weather', () => {
  it('wets in minutes of rain and dries in an hour, on the day clock', () => {
    const rain = weatherOf.rain,
      clear = weatherOf.clear;
    let c = { wet: 0, puddles: 0, snow: 0 };
    c = stepCover(c, rain, coverTimes.wetS / 2);
    expect(c.wet).toBeCloseTo(0.5);
    c = stepCover(c, rain, coverTimes.wetS);
    expect(c.wet).toBe(1);
    c = stepCover(c, clear, coverTimes.dryS / 4);
    expect(c.wet).toBeCloseTo(0.75);
    c = stepCover(c, clear, coverTimes.dryS);
    expect(c).toEqual({ wet: 0, puddles: 0, snow: 0 });
  });

  it('builds snow up over an hour and a half and melts it over hours, faster under rain', () => {
    let c = { wet: 0, puddles: 0, snow: 0 };
    c = stepCover(c, weatherOf.snow, 40 * MIN);
    expect(c.snow).toBeCloseTo(40 / 90);
    c = stepCover(c, weatherOf.snow, 200 * MIN);
    expect(c.snow).toBe(1);
    expect(c.wet).toBe(0);
    const dry = stepCover(c, weatherOf.overcast, 3600);
    const rained = stepCover(c, weatherOf.rain, 3600);
    expect(dry.snow).toBeCloseTo(1 - 3600 / coverTimes.meltS);
    expect(rained.snow).toBeCloseTo(1 - 3600 / coverTimes.rainMeltS);
    expect(rained.snow).toBeLessThan(dry.snow);
  });

  it('moves the surfaces with the day clock only, settled at the first weather', () => {
    const cover = createCover(0.3);
    // A page that opens in snow shows it lying.
    expect(cover.at(weatherOf.snow, 8 * 3600, 0)).toEqual({ wet: 0, puddles: 0, snow: 1 });
    // The wall's time alone moves nothing; an hour of the clock melts a little.
    expect(cover.at(weatherOf.clear, 8 * 3600, 60_000).snow).toBe(1);
    const melted = cover.at(weatherOf.clear, 9 * 3600, 120_000).snow;
    expect(melted).toBeCloseTo(1 - 3600 / coverTimes.meltS, 3);
    // The clock set back moves nothing; over midnight it counts the minutes past it.
    expect(cover.at(weatherOf.clear, 7 * 3600, 180_000).snow).toBeCloseTo(melted, 6);
    expect(clockStep(86_340, 60)).toBe(120);
    expect(clockStep(100, 50)).toBe(0);
    expect(clockStep(0, 40 * 3600)).toBe(12 * 3600);
  });

  it('shows a clock set forward over a short lag of wall time, not in one frame', () => {
    const cover = createCover(0.3);
    cover.at(weatherOf.clear, 8 * 3600, 0);
    const first = cover.at(weatherOf.snow, 12 * 3600, 16);
    expect(first.snow).toBeGreaterThan(0);
    expect(first.snow).toBeLessThan(0.1);
    expect(cover.at(weatherOf.snow, 12 * 3600, 3000).snow).toBeCloseTo(1, 3);
  });

  it('eases the air from where it stands over the light ease', () => {
    const ease = createAirEase();
    const clear = airOf('clear', firstVisual),
      fog = airOf('fog', firstVisual);
    expect(ease.at(clear, 0)).toBe(clear);
    ease.jump(1000);
    const mid = ease.at(fog, 1000 + EASE_MS / 2);
    // Visibility and height mix in their logarithms: half way is the geometric mean.
    expect(mid.visibilityM).toBeCloseTo(Math.sqrt(clear.visibilityM * fog.visibilityM));
    expect(mid.heightM).toBeCloseTo(Math.sqrt(clear.heightM * fog.heightM));
    expect(ease.easing).toBe(true);
    // A change mid-way starts from the air shown.
    ease.jump(1000 + EASE_MS / 2);
    expect(ease.at(clear, 1000 + EASE_MS / 2).visibilityM).toBeCloseTo(mid.visibilityM);
    expect(ease.at(clear, 1000 + EASE_MS * 1.5)).toBe(clear);
    expect(ease.easing).toBe(false);
    expect(fog.heightM).toBe(120);
    expect(airOf('fog', { ...firstVisual, fogHeight: 1200 }).heightM).toBe(240);
  });

  it('fades the cloud layer out and the new one in, a deck to a deck only part way', () => {
    expect(cloudFade(0, false)).toEqual({ next: false, opacity: 1 });
    expect(cloudFade(0.49, false).opacity).toBeLessThan(0.01);
    expect(cloudFade(0.5, false)).toEqual({ next: true, opacity: 0 });
    expect(cloudFade(0.5, true).opacity).toBeCloseTo(0.3);
    expect(cloudFade(1, true)).toEqual({ next: true, opacity: 1 });
  });

  it('brings rain or snow by preset, and gives way to the shafts high over the cloud base', () => {
    const counts = Object.fromEntries(weatherPresets.map((p) => [p, fallCounts(p)]));
    expect(counts.rain).toEqual({ rain: tiledFalls.rain.count, snow: 0 });
    expect(counts.snow).toEqual({ rain: 0, snow: tiledFalls.snow.count });
    for (const p of ['clear', 'partlyCloudy', 'overcast', 'fog'] as const)
      expect(counts[p]).toEqual({ rain: 0, snow: 0 });
    expect(nearFall(150, 100, 600)).toBe(1);
    expect(nearFall(100 + 1.5 * 500, 100, 600)).toBe(1);
    expect(nearFall(100 + 3 * 500, 100, 600)).toBe(0);
    expect(nearFall(100 + 2.25 * 500, 100, 600)).toBeCloseTo(0.5);
  });

  it('keeps water open, half a wood and some of a town grey under snow, from far', () => {
    const winter = weightsOf('winter');
    const linear = (r: number, g: number, b: number) =>
      new Color().setRGB(r, g, b, LinearSRGBColorSpace);
    const snowy = (c: Color, woods = false) => seasonGround(c, winter, 1, 1, 0, woods);
    const grass = linear(0.1, 0.22, 0.05),
      water = linear(0.1, 0.19, 0.25),
      town = linear(0.2, 0.2, 0.21),
      // A coarse wood as the seasons read it (TASK-580: luminance under 0.21).
      wood = linear(0.06, 0.12, 0.03);
    expect(snowy(grass).b).toBeCloseTo(0.86, 2);
    expect(snowy(water).toArray()).toEqual(seasonGround(water, winter).toArray());
    expect(snowy(town).g).toBeCloseTo(0.2 + (0.82 - 0.2) * 0.7, 2);
    expect(snowy(wood, true).b).toBeLessThan(0.5);
    expect(snowy(wood, true).b).toBeGreaterThan(0.4);
  });

  it('changes uniforms only between weathers: the same programs in every weather', () => {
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
    const renderer = {
      getDrawingBufferSize: (v: { set: (x: number, y: number) => void }) => v.set(1600, 900),
    };
    const wx = createTiledWeather(scene, camera, styles, clouds);
    wx.lit(sceneLight(litBy(firstVisual), 12 * 3600, 0xffffff));
    expect(styles.fogNear).toBe(0);
    const materials = () =>
      scene.children.map((o) => {
        const m = (o as Mesh).material as ShaderMaterial;
        return [m.customProgramCacheKey(), m.vertexShader, m.fragmentShader, { ...m.defines }];
      });
    // Every lit element's tail, as the drawn style compiles it.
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
    const target = new Vector3(0, 100, 0);
    const at = (preset: WeatherPreset, timeS: number, nowMs: number) => {
      wx.setVisual({ ...firstVisual, weather: preset }, nowMs);
      wx.time(timeS);
      wx.frame(renderer as never, target, nowMs);
    };
    at('clear', 8 * 3600, 0);
    const clear = { materials: materials(), tails: tails() };
    expect(clear.tails.some((t) => t.includes('cfxCover('))).toBe(true);
    // Each directive on a line of its own.
    for (const t of clear.tails) expect(t).not.toMatch(/[^\s][ \t]*#(ifndef|endif)\b/);
    let now = 0;
    for (const preset of ['rain', 'snow', 'fog', 'overcast', 'clear'] as const) {
      now += 10_000;
      at(preset, 8 * 3600 + now, now);
      at(preset, 8 * 3600 + now + 3600, now + 5000);
      expect({ materials: materials(), tails: tails() }).toEqual(clear);
      if (preset === 'snow') {
        expect(coverUniforms.cfxSnow.value).toBeGreaterThan(0.5);
        expect(seasonUniforms.cfSnow.value).toBe(coverUniforms.cfxSnow.value);
        expect(wx.stats().flakes).toBe(tiledFalls.snow.count);
        expect(styles.fog.heightM).toBe(220);
      }
      if (preset === 'rain') {
        expect(coverUniforms.cfxWet.value).toBe(1);
        expect(wx.stats().rain).toBe(tiledFalls.rain.count);
      }
    }
    // Water, vehicles and trees take no cover; the seasons' ground draws its own.
    for (const e of ['water', 'vehicle', 'tree', 'aircraft'] as const)
      expect(surfaceCoverCode(e)).toBeNull();
    expect(surfaceCoverCode('building')!.before).toContain('#ifndef CF_SEASON');
    wx.dispose();
    seasonUniforms.cfSnow.value = seasonUniforms.cfWet.value = 0;
  });
});
