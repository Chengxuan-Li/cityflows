import { describe, expect, it } from 'vitest';
import { firstVisual, sceneLight, type VisualSettings } from '../../src/render/lighting';
import { EASE_MS, createLightEase, mixLight, sunCastsShadow } from '../../src/tiled/light-ease';

// TASK-577: the tiled view's light between presets and through the Clock's day (look.ts drives
// `createLightEase` once a frame toward `sceneLight`'s target, and keeps `castShadow` on).

const frankfurt = { lon: 8.68, lat: 50.11 };
const as = (mode: VisualSettings['mode']): VisualSettings => ({ ...firstVisual, mode });
const light = (mode: VisualSettings['mode'], timeS = 12 * 3600) =>
  sceneLight(as(mode), timeS, undefined, frankfurt);

/** 60 frames a second from `fromMs` for `ms`: the light drawn each frame. */
function frames(
  ease: ReturnType<typeof createLightEase>,
  target: (ms: number) => ReturnType<typeof light>,
  fromMs: number,
  ms: number,
) {
  const out: { light: ReturnType<typeof light>; shadow: number }[] = [];
  for (let t = fromMs; t <= fromMs + ms; t += 1000 / 60)
    out.push({ light: ease.at(target(t), t), shadow: ease.shadow });
  return out;
}

describe('TASK-577 the light eased', () => {
  it('T577-light-ease a preset eases over EASE_MS, monotone, and ends on the target', () => {
    const ease = createLightEase();
    const day = light('day'),
      night = light('night');
    expect(ease.at(day, 0)).toBe(day);
    ease.jump(1000);
    const seen = frames(ease, () => night, 1000, EASE_MS + 100);
    const k = seen.findIndex((f) => f.light === night);
    // The whole ease, not one frame: it reaches Night only after EASE_MS.
    expect(k * (1000 / 60)).toBeGreaterThanOrEqual(EASE_MS - 20);
    for (let i = 1; i < k; i++) {
      expect(seen[i]!.light.sunIntensity).toBeLessThanOrEqual(seen[i - 1]!.light.sunIntensity);
      expect(seen[i]!.light.artificial).toBeGreaterThanOrEqual(seen[i - 1]!.light.artificial);
      // No step larger than a smooth ease's steepest over 1.6 s at 60 frames a second.
      expect(Math.abs(seen[i]!.light.ambient[1] - seen[i - 1]!.light.ambient[1])).toBeLessThan(
        0.02,
      );
      expect(Math.abs(seen[i]!.shadow - seen[i - 1]!.shadow)).toBeLessThan(0.02);
    }
    expect(ease.easing).toBe(false);
    // Under the moon the shadow is faded out, not switched off.
    expect(ease.shadow).toBe(0);
    expect(night.shadows).toBe(false);
  });

  it('T577-light-ease a change halfway eases on from where the light is', () => {
    const ease = createLightEase();
    const day = light('day'),
      evening = light('evening'),
      night = light('night');
    ease.at(day, 0);
    ease.jump(0);
    const half = ease.at(night, EASE_MS / 2);
    ease.jump(EASE_MS / 2);
    const next = ease.at(evening, EASE_MS / 2 + 16);
    expect(Math.abs(next.sunIntensity - half.sunIntensity)).toBeLessThan(0.02);
    expect(ease.at(evening, EASE_MS * 2)).toBe(evening);
  });

  it('T577-light-ease the Clock moves the light every frame, through dusk without a jump', () => {
    const ease = createLightEase();
    // x20: a second of the day every 50 ms of wall time, from 18:20 to 18:55 (sunset on the
    // equinox at Frankfurt is about 18:45 local).
    const clock = (ms: number) => light('clock', 18 * 3600 + 20 * 60 + (ms / 1000) * 20);
    const seen = frames(ease, clock, 0, 105_000);
    let moved = 0;
    for (let i = 1; i < seen.length; i++) {
      const [l, was] = [seen[i]!.light, seen[i - 1]!.light];
      if (l.sun.some((v, j) => v !== was.sun[j]) || l.ambient[1] !== was.ambient[1]) moved++;
      // The light a flat surface gets changes by little a frame, even as the sun sets.
      expect(Math.abs(seen[i]!.light.ambient[1] - seen[i - 1]!.light.ambient[1])).toBeLessThan(
        0.01,
      );
    }
    expect(moved).toBeGreaterThan(seen.length * 0.95);
    expect(seen[0]!.light.shadows).toBe(true);
    expect(seen.at(-1)!.light.shadows).toBe(false);
  });

  it('T577-light-ease castShadow is the Shadows setting alone, never the light', () => {
    // The old rule (`light.shadows && sunIntensity > 0`) flipped at dusk, dawn and Night; the
    // look's stays on through a whole day of the Clock and every preset.
    const states = new Set<boolean>();
    for (let s = 0; s < 86_400; s += 600) {
      const l = light('clock', s);
      expect(l.shadows === true || l.shadows === false).toBe(true);
      states.add(sunCastsShadow(as('clock')));
    }
    for (const mode of ['day', 'evening', 'night', 'clock', 'fixed'] as const)
      states.add(sunCastsShadow(as(mode)));
    expect([...states]).toEqual([true]);
    expect(sunCastsShadow({ ...firstVisual, shadows: false })).toBe(false);
    // ... while the light's own shadows do go off at night: the strength fades instead.
    expect(light('clock', 2 * 3600).shadows).toBe(false);
    expect(light('clock', 13 * 3600).shadows).toBe(true);
  });

  it('T577-light-ease mixLight keeps the sun a unit vector and its ends exact', () => {
    const a = light('day'),
      b = light('night');
    expect(mixLight(a, b, 0)).toBe(a);
    expect(mixLight(a, b, 1)).toBe(b);
    const m = mixLight(a, b, 0.5);
    expect(Math.hypot(...m.sun)).toBeCloseTo(1, 10);
    expect(m.sunIntensity).toBeCloseTo((a.sunIntensity + b.sunIntensity) / 2, 10);
  });
});
