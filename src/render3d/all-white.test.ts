import { describe, expect, it } from 'vitest';
import { defaultVisual, drawnStyle, litBy, mapStyles, sceneLight } from '../render/lighting';
import { fragmentTail } from './style-looks';

describe('all white', () => {
  it('is a switch over the styles: Standard draws the white model, the others their own', () => {
    expect(mapStyles).not.toContain('white');
    expect(drawnStyle({ style: 'standard', allWhite: true })).toBe('white');
    expect(drawnStyle({ style: 'standard', allWhite: false })).toBe('standard');
    expect(drawnStyle({ style: 'cartoon', allWhite: true })).toBe('cartoon');
  });

  it("takes each element's colour to white in a drawn style, and leaves the vehicles theirs", () => {
    const part = (e: 'building' | 'vehicle' | 'water', overlay = false) =>
      ({ e, lambert: true, coloured: false, windowed: false, overlay }) as const;
    const toWhite = /base = mix\(base, vec3\([^)]*\), styleWhite\);/;
    expect(fragmentTail('cartoon', part('building'))).toMatch(toWhite);
    expect(fragmentTail('cartoon', part('water'))).toContain('styleWhite');
    expect(fragmentTail('cartoon', part('vehicle'))).not.toMatch(toWhite);
    // An overlay keeps its own colour, which the style then shades as a building.
    const overlay = fragmentTail('cartoon', part('building', true));
    expect(overlay).not.toMatch(toWhite);
    expect(overlay).toContain('base = diffuseColor.rgb;');
    // ... with the style's plain code: the model city's buildings read their facades, which an
    // overlay does not carry.
    for (const style of ['model', 'diorama', 'lowpoly', 'line'] as const)
      expect(fragmentTail(style, part('building', true))).not.toMatch(
        /vFacade|vWindowInfo|vDioramaSeed/,
      );
  });

  it('lights every drawn style evenly while it is on, the white model always', () => {
    const building = { e: 'building', lambert: true, coloured: false, windowed: false } as const;
    expect(fragmentTail('cartoon', building)).toContain('col = mix(col, whiteCol, styleWhite);');
    expect(fragmentTail('white', building)).toContain('col = whiteCol;');
  });
});

describe('the white light', () => {
  it('is the Day light with its fixed sun in every style, whatever the time of day', () => {
    const day = sceneLight({ ...defaultVisual, mode: 'day' }, 0);
    for (const style of mapStyles)
      for (const mode of ['night', 'evening', 'clock', 'fixed'] as const)
        for (const timeS of [0, 6 * 3600, 21 * 3600]) {
          const v = { ...defaultVisual, style, mode, allWhite: true };
          expect(litBy(v).mode).toBe('day');
          expect(sceneLight(litBy(v), timeS)).toEqual(day);
        }
    // Without it the chosen time stands.
    const night = { ...defaultVisual, mode: 'night' as const };
    expect(litBy(night)).toBe(night);
  });
});

describe('building use', () => {
  const tail = (e: 'building' | 'other' | 'vehicle', extra: { tinted?: boolean } = {}) =>
    fragmentTail('model', { e, lambert: true, coloured: false, windowed: false, ...extra });
  const tint = 'base = styleUses[use];';

  it("colours the style's own buildings, and the parts it marks as theirs", () => {
    // Before the style shades them, so the roofs, towers and facades keep their own shape and light.
    const building = tail('building');
    expect(building).toContain(tint);
    expect(building.indexOf(tint)).toBeLessThan(building.indexOf('col = mix(col, whiteCol'));
    // Rooftop props, balconies and doors are other parts the overlay colours with their building.
    expect(tail('other', { tinted: true })).toContain(tint);
    expect(tail('other')).not.toContain(tint);
    expect(tail('vehicle')).not.toContain(tint);
  });
});
