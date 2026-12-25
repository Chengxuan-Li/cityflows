import { describe, expect, test } from 'vitest';
import {
  buildingSeed,
  defaultVisual,
  nightDepth,
  sceneLight,
  sunAt,
  windowLit,
  type VisualSettings,
} from '../../src/render/lighting';
import { style } from '../../src/render/style';
import { buildContext } from '../../src/render3d/context';
import type { ContextFeature } from '../../src/schema';

const ring = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
  { x, y },
];
const at = (mode: VisualSettings['mode'], hour = 12, exposure = 1, date = defaultVisual.date) =>
  sceneLight({ ...defaultVisual, mode, exposure, date }, hour * 3600);

describe('V163 lighting model', () => {
  test('Day reproduces the TASK-162 lights exactly', () => {
    const day = at('day');
    const length = Math.hypot(1, 1.5, 1);
    expect(day.sun).toEqual([-1 / length, 1.5 / length, -1 / length]);
    expect(day).toMatchObject({
      sunColor: 0xffffff,
      sunIntensity: 0.95,
      shadows: true,
      sky: 0xffffff,
      ground: 0xd9dad6,
      skyIntensity: 2,
      background: style.background,
      ambient: [1, 1, 1],
      artificial: 0,
      windows: 0,
    });
  });

  test('Evening and Night darken the scene and turn the artificial light on', () => {
    const evening = at('evening'),
      night = at('night');
    for (const light of [evening, night]) {
      expect(light.artificial).toBe(1);
      expect(light.windows).toBeGreaterThan(0.1);
      expect(Math.max(...light.ambient)).toBeLessThan(0.8);
    }
    for (let i = 0; i < 3; i++) expect(night.ambient[i]!).toBeLessThan(evening.ambient[i]!);
    // A low sun casts long shadows; the moon casts none.
    expect(evening.shadows).toBe(true);
    expect(evening.sun[1]).toBeLessThan(Math.sin((12 * Math.PI) / 180));
    expect(night.shadows).toBe(false);
  });

  test('exposure scales the light, not the colours', () => {
    const half = at('evening', 12, 0.5),
      full = at('evening');
    expect(half.sunIntensity).toBeCloseTo(full.sunIntensity / 2);
    expect(half.skyIntensity).toBeCloseTo(full.skyIntensity / 2);
    half.ambient.forEach((c, i) => expect(c).toBeCloseTo(full.ambient[i]! / 2));
    expect(half.sky).toBe(full.sky);
    expect(half.sunColor).toBe(full.sunColor);
  });

  test('following the clock: morning sun in the east, noon in the south, lamps at night', () => {
    const morning = at('clock', 8),
      noon = at('clock', 13),
      late = at('clock', 21);
    expect(morning.artificial).toBe(0);
    expect(morning.shadows).toBe(true);
    expect(morning.sun[0]).toBeGreaterThan(0.5);
    expect(noon.sun[2]).toBeGreaterThan(0);
    expect(noon.ambient.every((c) => c > 0.95)).toBe(true);
    expect(late.artificial).toBe(1);
    expect(late.shadows).toBe(false);
    // No jumps in the light through a whole day, minute by minute.
    let previous = at('clock', 0);
    for (let minute = 1; minute <= 24 * 60; minute++) {
      const light = sceneLight({ ...defaultVisual, mode: 'clock' }, minute * 60);
      for (let i = 0; i < 3; i++)
        expect(Math.abs(light.ambient[i]! - previous.ambient[i]!)).toBeLessThan(0.05);
      expect(Math.abs(light.artificial - previous.artificial)).toBeLessThan(0.05);
      previous = light;
    }
  });

  test('night deepens only after dusk: none by day or under Evening, all under Night', () => {
    expect(nightDepth(at('day'))).toBe(0);
    expect(nightDepth(at('evening'))).toBe(0);
    expect(nightDepth(at('night'))).toBe(1);
    expect(nightDepth(at('clock', 13))).toBe(0);
    // Through a whole day by the clock it never jumps, and is 0 whenever the sun is up.
    let previous = 1;
    for (let minute = 0; minute <= 24 * 60; minute += 2) {
      const light = sceneLight({ ...defaultVisual, mode: 'clock' }, minute * 60);
      const depth = nightDepth(light);
      if (light.shadows) expect(depth).toBe(0);
      expect(Math.abs(depth - previous)).toBeLessThan(0.05);
      previous = depth;
    }
  });
});

// TASK-184 gave Clock three seasons; TASK-341 replaced them with a date. Without a project
// location the sun is Munich's, as before.
describe('V184 dates', () => {
  const clock = (hour: number, date: string) => at('clock', hour, 1, date);
  /** Sunrise and sunset in clock hours, from the first and last minute the sun is up. */
  const riseAndSet = (date: string) => {
    const settings = { ...defaultVisual, mode: 'clock' as const, date };
    let rise = 0,
      set = 0;
    for (let minute = 1; minute < 24 * 60; minute++) {
      const before = sunAt(settings, (minute - 1) * 60).elevation,
        now = sunAt(settings, minute * 60).elevation;
      if (before < 0 && now >= 0) rise = minute / 60;
      if (before >= 0 && now < 0) set = minute / 60;
    }
    return { rise, set };
  };

  test("sunrise and sunset follow Munich's year", () => {
    // Published for 21 December 2026 (timeanddate.com): 08:01 and 16:22.
    expect(riseAndSet('2026-12-21').rise).toBeCloseTo(8 + 1 / 60, 1);
    expect(riseAndSet('2026-12-21').set).toBeCloseTo(16 + 22 / 60, 1);
    // About 12 hours at the equinox, more than 16 at midsummer, on summer time.
    const length = (date: string) => riseAndSet(date).set - riseAndSet(date).rise;
    expect(length('2026-03-21')).toBeCloseTo(12.2, 0);
    expect(length('2026-06-21')).toBeGreaterThan(16);
    expect(riseAndSet('2026-06-21').set).toBeGreaterThan(21);
  });

  test('Winter reaches dusk and the evening look before a run ends at 18:00', () => {
    const winter = '2026-12-21';
    const afternoon = clock(15, winter),
      dusk = clock(16.5, winter),
      evening = clock(17.75, winter);
    expect(afternoon.artificial).toBe(0);
    expect(afternoon.shadows).toBe(true);
    for (const light of [dusk, evening]) {
      expect(light.artificial).toBe(1);
      expect(light.windows).toBeGreaterThan(0.1);
      expect(Math.max(...light.ambient)).toBeLessThan(0.8);
      expect(light.shadows).toBe(false);
    }
    // Midsummer is still day-lit then, with the lamps off.
    expect(clock(17.75, '2026-06-21').artificial).toBe(0);
    // A bundled run's start, 06:00, is before the Winter sunrise.
    expect(clock(6, winter).artificial).toBe(1);
  });

  test('the Day, Evening and Night presets ignore the date and time', () => {
    for (const mode of ['day', 'evening', 'night'] as const)
      expect(at(mode, 12, 1, '2026-12-21')).toEqual(at(mode, 5, 1, '2026-06-21'));
  });
});

describe('V163 lit windows', () => {
  const seeds = Array.from({ length: 400 }, (_, i) =>
    buildingSeed({ rings: [ring(i * 37, i * 11, 20, 14)] }),
  );

  test('the pattern is a pure function of the building seed, level and column', () => {
    expect(buildingSeed({ rings: [ring(5, 5, 20, 14)] })).toBe(
      buildingSeed({ rings: [ring(5, 5, 20, 14)] }),
    );
    expect(new Set(seeds).size).toBe(seeds.length);
    for (const seed of seeds.slice(0, 20))
      for (let level = 0; level < 6; level++)
        for (let column = 0; column < 8; column++)
          expect(windowLit(seed, level, column, 0.4)).toBe(windowLit(seed, level, column, 0.4));
    // Seeds fit a float32 attribute exactly.
    for (const seed of seeds) expect(Math.fround(seed)).toBe(seed);
  });

  test('a sensible share is lit, and more windows light up as the share grows', () => {
    for (const share of [0.22, 0.45]) {
      let lit = 0,
        total = 0;
      for (const seed of seeds)
        for (let level = 0; level < 5; level++)
          for (let column = 0; column < 10; column++) {
            total++;
            if (windowLit(seed, level, column, share)) {
              lit++;
              expect(windowLit(seed, level, column, share + 0.1)).toBe(true);
            }
          }
      expect(lit / total).toBeCloseTo(share, 1);
    }
    // Two buildings do not share one pattern.
    const pattern = (seed: number) =>
      Array.from({ length: 40 }, (_, i) => windowLit(seed, i >> 3, i & 7, 0.45)).join();
    expect(pattern(seeds[0]!)).not.toBe(pattern(seeds[1]!));
  });

  test("facades carry their building's seed; roofs and plain blocks carry none", () => {
    const building: ContextFeature = {
      kind: 'area',
      class: 'building',
      levels: 4,
      rings: [ring(3, 4, 18, 12)],
    };
    const context = buildContext([building]);
    const seed = context.detailedBuildings.getAttribute('windowSeed');
    const info = context.detailedBuildings.getAttribute('windowInfo');
    const facade = new Set<number>(),
      other = new Set<number>();
    for (let i = 0; i < seed.count; i++) (info.getZ(i) > 0 ? facade : other).add(seed.getX(i));
    expect([...facade]).toEqual([buildingSeed(building)]);
    expect([...other]).toEqual([0]);
    expect(new Set(context.buildings.getAttribute('windowSeed').array)).toEqual(new Set([0]));
    for (const part of [context.buildings, context.detailedBuildings, context.ground])
      part.dispose();
  });
});
