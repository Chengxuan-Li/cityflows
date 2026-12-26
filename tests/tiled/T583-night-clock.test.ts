import type { Mesh, ShaderMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import {
  clockByDefault,
  firstVisual,
  nightDepth,
  parseVisual,
  sceneLight,
  type VisualSettings,
} from '../../src/render/lighting';
import { mapPalettes } from '../../src/render/style';
import { Labels3D, NIGHT_BAND, nightLabel } from '../../src/render3d/labels';
import { EASE_MS, createLightEase } from '../../src/tiled/light-ease';

// TASK-583: a tiled region lights its view by the day clock until the viewer picks a time of day,
// and its labels take night inks as the light drawn goes into night.

const frankfurt = { lon: 8.68, lat: 50.11 };
const at = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 3600 + m! * 60;
};
/** The light a tiled region draws for `visual` at `hhmm` on the settings' date (21 March). */
const regionLight = (visual: VisualSettings, hhmm: string) =>
  sceneLight(clockByDefault(visual), at(hhmm), undefined, frankfurt);

describe('TASK-583 the light follows the day clock by default', () => {
  it('T583-clock-default a new viewer follows the Clock; a time of day they pick wins', () => {
    expect(firstVisual.modeChosen).toBe(false);
    expect(firstVisual.mode).toBe('day');
    expect(clockByDefault(firstVisual).mode).toBe('clock');
    for (const mode of ['day', 'evening', 'night', 'fixed', 'clock'] as const) {
      const chosen = { ...firstVisual, mode, modeChosen: true };
      expect(clockByDefault(chosen)).toBe(chosen);
    }
    // The pick is stored and read back.
    const stored = parseVisual(
      JSON.parse(JSON.stringify({ ...firstVisual, mode: 'day', modeChosen: true })),
    );
    expect(clockByDefault(stored).mode).toBe('day');
  });

  it('T583-clock-default settings stored before read any mode but the default Day as chosen', () => {
    const old = (mode: string) => {
      const raw: Record<string, unknown> = { ...firstVisual, mode };
      delete raw.modeChosen;
      return parseVisual(raw);
    };
    expect(old('day').modeChosen).toBe(false);
    for (const mode of ['evening', 'night', 'clock', 'fixed'])
      expect(old(mode).modeChosen).toBe(true);
    expect(clockByDefault(old('night')).mode).toBe('night');
    expect(clockByDefault(old('day')).mode).toBe('clock');
  });

  it("T583-clock-default Frankfurt's sun on 21 March: dawn, day, dusk and night", () => {
    const depth = (hhmm: string) => nightDepth(regionLight(firstVisual, hhmm));
    const day = regionLight(firstVisual, '12:00');
    expect(day.artificial).toBe(0);
    expect(day.shadows).toBe(true);
    expect(depth('12:00')).toBe(0);
    // The sun about a degree up: the lamps coming on, the sky still the evening's, the labels
    // still the day's; they turn as the sky darkens past the evening's.
    expect(depth('19:15')).toBeGreaterThan(0.2);
    expect(depth('19:15')).toBeLessThan(0.8);
    expect(depth('05:45')).toBeGreaterThan(0.2);
    expect(depth('05:45')).toBeLessThan(0.8);
    for (const hhmm of ['06:30', '18:30']) {
      const light = regionLight(firstVisual, hhmm);
      expect(light.artificial).toBeGreaterThan(0.5);
      expect(light.sun[1]).toBeLessThan(0.1);
      expect(depth(hhmm)).toBe(0);
    }
    expect(depth('22:30')).toBe(1);
    expect(regionLight(firstVisual, '22:30').shadows).toBe(false);
    // An explicit Day stays day at 22:30.
    expect(nightDepth(regionLight({ ...firstVisual, modeChosen: true }, '22:30'))).toBe(0);
  });
});

describe('TASK-583 night labels', () => {
  const materials = (labels: Labels3D) =>
    labels.group.children
      .filter((o): o is Mesh => (o as Mesh).isMesh && (o as Mesh).material instanceof Object)
      .map((m) => m.material as ShaderMaterial)
      .filter((m) => m.uniforms?.night);

  it('T583-night-labels the level is a uniform: no program changes, 0 keeps the day inks', () => {
    const labels = new Labels3D(new Promise(() => {}), { haloScreenPx: 1.25 });
    labels.setColours(mapPalettes.light.label);
    const ms = materials(labels);
    expect(ms).toHaveLength(2);
    const before = ms.map((m) => ({
      version: m.version,
      vertex: m.vertexShader,
      fragment: m.fragmentShader,
      defines: JSON.stringify(m.defines),
    }));
    for (const depth of [0.2, 1, 0]) {
      labels.setNight(depth);
      for (const [i, m] of ms.entries()) {
        expect(m.uniforms.night!.value).toBe(ms[0]!.uniforms.night!.value);
        expect({
          version: m.version,
          vertex: m.vertexShader,
          fragment: m.fragmentShader,
          defines: JSON.stringify(m.defines),
        }).toEqual(before[i]);
      }
    }
    // Exactly the day's below the band (the halo's opacity factor exactly 1), the night's above it.
    const level = (depth: number) => {
      labels.setNight(depth);
      return [ms[0]!.uniforms.night!.value as number, ms[0]!.uniforms.haloOpacity!.value as number];
    };
    for (const depth of [-1, 0, NIGHT_BAND[0]]) expect(level(depth)).toEqual([0, 1]);
    for (const depth of [NIGHT_BAND[1], 1, 2])
      expect(level(depth)).toEqual([1, nightLabel.haloAlpha]);
    // Across the band the inks turn monotonely, and the halo all but goes halfway (a dark-on-light
    // label mixed into light-on-dark is grey on grey there).
    let last = 0;
    for (let d = NIGHT_BAND[0]; d <= NIGHT_BAND[1]; d += 0.01) {
      const t = level(d)[0]!;
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
    expect(level((NIGHT_BAND[0] + NIGHT_BAND[1]) / 2)[1]).toBeLessThan(0.2);
    const hex = (v: { x: number; y: number; z: number }) =>
      (Math.round(v.x * 255) << 16) | (Math.round(v.y * 255) << 8) | Math.round(v.z * 255);
    const { uniforms } = ms[0]!;
    const inks = uniforms.inks!.value as { x: number; y: number; z: number }[];
    const night = uniforms.nightInks!.value as { x: number; y: number; z: number }[];
    expect(inks.map(hex)).toEqual([
      mapPalettes.light.label.street,
      mapPalettes.light.label.place,
      mapPalettes.light.label.station,
    ]);
    expect(hex(uniforms.halo!.value as { x: number; y: number; z: number })).toBe(
      mapPalettes.light.label.halo,
    );
    expect(night.map(hex)).toEqual([nightLabel.street, nightLabel.place, nightLabel.station]);
    labels.destroy();
  });

  it('T583-night-labels the level follows the light drawn: 0 by Day and Evening, 1 at Night, eased', () => {
    // nightDepth: the light-on-dark inks come in as the drawn sky darkens past the Evening's, which
    // in a Day to Night ease (colours mixed in linear light) is its last third.
    const as = (mode: VisualSettings['mode']) =>
      sceneLight({ ...firstVisual, mode, modeChosen: true }, at('12:00'), undefined, frankfurt);
    expect(nightDepth(as('day'))).toBe(0);
    expect(nightDepth(as('evening'))).toBe(0);
    expect(nightDepth(as('night'))).toBe(1);
    // A preset picked: the labels' level rises with the light's ease, over EASE_MS, never back.
    const ease = createLightEase();
    ease.at(as('day'), 0);
    ease.jump(0);
    let previous = 0;
    const seen: number[] = [];
    for (let t = 0; t <= EASE_MS + 50; t += 1000 / 60) {
      const level = nightDepth(ease.at(as('night'), t));
      expect(level).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = level;
      seen.push(level);
    }
    expect(seen.at(-1)).toBe(1);
    // Not in one frame: over several hundred ms, no frame's step above a tenth.
    const rising = seen.filter((level) => level > 0 && level < 1).length;
    expect(rising * (1000 / 60)).toBeGreaterThan(300);
    for (let i = 1; i < seen.length; i++) expect(seen[i]! - seen[i - 1]!).toBeLessThan(0.1);
    // Through dusk on the clock, minute by minute, it rises without a step.
    let last = 0;
    for (let s = at('18:00'); s <= at('20:30'); s += 60) {
      const level = nightDepth(
        regionLight(firstVisual, `${Math.floor(s / 3600)}:${(s / 60) % 60}`),
      );
      expect(level).toBeGreaterThanOrEqual(last - 1e-9);
      expect(level - last).toBeLessThan(0.05);
      last = level;
    }
    expect(last).toBe(1);
  });
});
