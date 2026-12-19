import { describe, expect, it } from 'vitest';
import { drawnStyle, mapStyles } from '../render/lighting';
import { fragmentTail } from './style-looks';

describe('all white', () => {
  it('is a switch over the styles: Standard draws the white model, the others their own', () => {
    expect(mapStyles).not.toContain('white');
    expect(drawnStyle({ style: 'standard', allWhite: true })).toBe('white');
    expect(drawnStyle({ style: 'standard', allWhite: false })).toBe('standard');
    expect(drawnStyle({ style: 'cartoon', allWhite: true })).toBe('cartoon');
  });

  it("takes each element's colour to white in a drawn style, and leaves the vehicles theirs", () => {
    const part = (e: 'building' | 'vehicle' | 'water') =>
      ({ e, lambert: true, coloured: false, windowed: false }) as const;
    expect(fragmentTail('cartoon', part('building'))).toContain('styleWhite');
    expect(fragmentTail('cartoon', part('water'))).toContain('styleWhite');
    expect(fragmentTail('cartoon', part('vehicle'))).not.toContain('styleWhite');
  });
});
