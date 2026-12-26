import { hexToLinear, linearToHex, type SceneLight, type VisualSettings } from '../render/lighting';

/**
 * TASK-577: the tiled view's light eased between what it was and what it is to be: a preset
 * picked (Day, Evening, Night), a setting changed or the clock set elsewhere moves the light over
 * `EASE_MS`, not in one frame. While it eases toward the Clock's light the target keeps moving,
 * and the ease follows it. The shadow's strength eases with it (0 under the moon, 1 under the
 * sun), so the sun's shadow is never switched off (look.ts keeps `castShadow` constant).
 */

export const EASE_MS = 1600;

/** Whether the sun casts its shadow: the Shadows setting alone, never the light (the sun going
 * down, Night), whose change would recompile every program in one frame. */
export const sunCastsShadow = (visual: Pick<VisualSettings, 'shadows'>) => visual.shadows;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mixHex = (a: number, b: number, t: number) => {
  if (a === b) return a;
  const x = hexToLinear(a),
    y = hexToLinear(b);
  return linearToHex([mix(x[0], y[0], t), mix(x[1], y[1], t), mix(x[2], y[2], t)]);
};

/** Between two lights: colours in linear light, the sun's direction normalised, `shadows` the
 * nearer one's. */
export function mixLight(a: SceneLight, b: SceneLight, t: number): SceneLight {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const sun = [0, 1, 2].map((i) => mix(a.sun[i]!, b.sun[i]!, t));
  const length = Math.hypot(sun[0]!, sun[1]!, sun[2]!) || 1;
  return {
    sun: [sun[0]! / length, sun[1]! / length, sun[2]! / length],
    sunColor: mixHex(a.sunColor, b.sunColor, t),
    sunIntensity: mix(a.sunIntensity, b.sunIntensity, t),
    shadows: t < 0.5 ? a.shadows : b.shadows,
    sky: mixHex(a.sky, b.sky, t),
    ground: mixHex(a.ground, b.ground, t),
    skyIntensity: mix(a.skyIntensity, b.skyIntensity, t),
    skyFromSun: mix(a.skyFromSun ?? 0, b.skyFromSun ?? 0, t),
    background: mixHex(a.background, b.background, t),
    ambient: [
      mix(a.ambient[0], b.ambient[0], t),
      mix(a.ambient[1], b.ambient[1], t),
      mix(a.ambient[2], b.ambient[2], t),
    ],
    artificial: mix(a.artificial, b.artificial, t),
    windows: mix(a.windows, b.windows, t),
    lamps: mix(a.lamps, b.lamps, t),
    windowGlow: mix(a.windowGlow, b.windowGlow, t),
    vehicleLights: mix(a.vehicleLights, b.vehicleLights, t),
    airfieldLights: mix(a.airfieldLights, b.airfieldLights, t),
    railLights: mix(a.railLights, b.railLights, t),
  };
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** The light drawn, eased toward the target the page asks for. */
export function createLightEase() {
  let shown: SceneLight | null = null;
  let shadow = 1;
  let from: { light: SceneLight; shadow: number; startMs: number } | null = null;
  return {
    /** The target jumped (a preset, a setting, the clock set elsewhere): ease from what is shown. */
    jump(nowMs: number) {
      if (shown) from = { light: shown, shadow, startMs: nowMs };
    },
    /** The light to draw at `nowMs` toward `target`. */
    at(target: SceneLight, nowMs: number) {
      const to = target.shadows ? 1 : 0;
      const k = from ? (nowMs - from.startMs) / EASE_MS : 1;
      if (!from || k >= 1) {
        from = null;
        shadow = to;
        return (shown = target);
      }
      const t = smooth(Math.max(0, k));
      shadow = mix(from.shadow, to, t);
      return (shown = mixLight(from.light, target, t));
    },
    /** The shadow's strength drawn, 0 to 1. */
    get shadow() {
      return shadow;
    },
    /** Easing now: the light moves each frame. */
    get easing() {
      return from !== null;
    },
  };
}
