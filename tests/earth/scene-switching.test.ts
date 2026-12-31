import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { switching } from '../../src/earth/scene/switching';
import { firstVisual, presetFor } from '../../src/render/lighting';
import { useVisual } from '../../src/ui/lighting-store';

const FREIBURG = { lon: 7.852, lat: 47.996 };
const set = useVisual.getState().setVisual;
let said: (string | undefined)[],
  weathers: string[],
  shown: boolean,
  look: ReturnType<typeof switching>;

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (then: () => void) => setTimeout(then, 0));
  useVisual.setState({ visual: firstVisual });
  said = [];
  weathers = [];
  shown = true;
  look = switching({
    ...{ shown: () => shown, at: () => FREIBURG, styled: () => Promise.resolve() },
    say(what) {
      said.push(what);
      weathers.push(look.visual().weather);
    },
  });
});
afterEach(() => {
  look.stop();
  vi.unstubAllGlobals();
});
const over = (times: number) => vi.waitFor(() => expect(said).toHaveLength(2 * times));

it('says what comes before the scene hears of it, and that it is there, the first time only', async () => {
  set({ weather: 'rain' });
  expect(look.visual().weather).toBe(firstVisual.weather);
  await over(1);
  expect(said).toEqual(['Rain', undefined]);
  expect(weathers).toEqual([firstVisual.weather, 'rain']);
  // Back it is another switch, whose programs are not there either.
  set({ weather: 'clear' });
  await over(2);
  expect(said).toEqual(['Rain', undefined, 'Clear', undefined]);
  set({ weather: 'rain' });
  expect(look.visual().weather).toBe('rain');
  expect(said).toHaveLength(4);
});

it('takes at once what needs no other program, and all while no town is seen', async () => {
  set({ exposure: 1.4, sunIntensity: 0.8 });
  expect(look.visual()).toBe(useVisual.getState().visual);
  shown = false;
  set({ mode: 'night' });
  expect(look.visual().mode).toBe('night');
  expect(said).toEqual([]);
});

it('takes what else was changed meanwhile, and names a quality', async () => {
  set(presetFor('model', 'high'));
  set({ exposure: 1.4 });
  await over(1);
  expect(said[0]).toBe('High quality');
  expect(look.visual()).toBe(useVisual.getState().visual);
  // The same hour by the clock face, but after dark.
  set({ mode: 'fixed', date: '2026-06-01', time: '12:00' });
  await over(2);
  set({ time: '12:30' });
  expect(said).toHaveLength(4);
  set({ time: '23:30' });
  await over(3);
  expect(said[4]).toBe('The new look');
});
