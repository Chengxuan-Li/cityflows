import { beforeEach, describe, expect, it } from 'vitest';
import { lightOf, readAddress, writeAddress } from '../../src/earth/page/address';
import {
  clockS,
  lightWithin,
  sharedLight,
  takeLight,
  type SceneLimits,
} from '../../src/earth/scene/light';
import { firstVisual } from '../../src/render/lighting';
import { useVisual } from '../../src/ui/lighting-store';

const FREIBURG = { lon: 7.852, lat: 47.996 };
const view = { ...FREIBURG, zoom: 16, bearing: 0, pitch: 60 };
const free: SceneLimits = {
  visual: () => useVisual.getState().visual,
  shadowPx: 4096,
  shadows: () => true,
  fine: true,
};
const set = useVisual.getState().setVisual;

describe('the light over a town in the app’s scene', () => {
  beforeEach(() => useVisual.setState({ visual: firstVisual }));

  it('is the settings of the app, untouched where the device has room', () => {
    expect(lightWithin(free)()).toEqual(firstVisual);
    set({ weather: 'rain', mode: 'evening', renderScale: 1.5 });
    expect(lightWithin(free)()).toEqual(useVisual.getState().visual);
  });

  it('stays the same object until a setting or a limit changes', () => {
    let shadows = true;
    const light = lightWithin({ ...free, shadows: () => shadows });
    const first = light();
    expect(light()).toBe(first);
    shadows = false;
    expect(light()).toMatchObject({ shadows: false, style: 'model' });
    set({ weather: 'fog' });
    expect(light()).toMatchObject({ shadows: false, weather: 'fog' });
  });

  it('draws no larger than a small device can hold', () => {
    set({ shadowResolution: 8192, renderScale: 2 });
    const light = lightWithin({ ...free, shadowPx: 2048, fine: false });
    expect(light()).toMatchObject({ shadowResolution: 2048, renderScale: 1 });
    set({ shadowResolution: 1024 });
    expect(light().shadowResolution).toBe(1024);
  });

  it('follows the clock of the place', () => {
    const noon = Date.UTC(2026, 0, 15, 12, 0, 30);
    const clock = { ...firstVisual, mode: 'clock' } as const;
    expect(clockS(clock, FREIBURG, noon)).toBe(13 * 3600);
    expect(clockS(clock, { lon: 139.7, lat: 35.7 }, noon)).toBe(21 * 3600);
    expect(clockS(firstVisual, FREIBURG, noon)).toBe(0);
  });

  it('is in a link only where it is not a new visitor’s, and comes out of it again', () => {
    const link = () => writeAddress({ view, scene: 'app', light: sharedLight() });
    expect(link()).not.toMatch(/time|weather/);
    set({ mode: 'fixed', time: '17:30', weather: 'partlyCloudy' });
    const hash = link();
    expect(readAddress(hash)?.view).toEqual(view);
    useVisual.setState({ visual: { ...firstVisual, exposure: 1.5 } });
    takeLight(lightOf(hash)!);
    expect(useVisual.getState().visual).toMatchObject({
      ...{ mode: 'fixed', time: '17:30', weather: 'partlyCloudy' },
      exposure: 1.5,
    });
    set({ mode: 'night', weather: 'clear' });
    expect(link()).toContain('&time=night');
    expect(link()).not.toContain('weather');
  });

  it('takes nothing from a link that it does not know', () => {
    expect(lightOf('#at=1,2,3,4,5&weather=<b>')).toBeUndefined();
    takeLight(lightOf('#time=morgen&weather=hail')!);
    expect(useVisual.getState().visual).toMatchObject({ mode: 'day', weather: 'clear' });
  });
});
