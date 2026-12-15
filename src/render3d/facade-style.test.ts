import { describe, expect, it } from 'vitest';
import { builtShare, groundOf, type Outline } from './facade-style';

const outline = (over: Partial<Outline>): Outline => ({
  sub: 'yes',
  heightM: 15,
  areaM2: 400,
  commercialLand: false,
  built: 0.2,
  seed: 1234,
  ...over,
});

describe('facade style (TASK-543)', () => {
  it('puts shops in retail buildings and mixed blocks of the centre, a base under homes', () => {
    expect(groundOf(outline({ sub: 'retail' }))).toBe('shop');
    expect(groundOf(outline({ sub: 'apartments' }))).toBe('base');
    expect(groundOf(outline({ sub: 'house', heightM: 7 }))).toBe('base');
    expect(groundOf(outline({ sub: 'garage' }))).toBe('none');
    expect(groundOf(outline({ sub: 'industrial' }))).toBe('none');
    // Mixed blocks: most on commercial land, about half in a dense centre, none in a suburb.
    const share = (over: Partial<Outline>) => {
      let shops = 0;
      for (let seed = 0; seed < 400; seed++)
        if (groundOf(outline({ ...over, seed: seed * 7919 })) === 'shop') shops++;
      return shops / 400;
    };
    expect(share({ commercialLand: true })).toBeGreaterThan(0.75);
    expect(share({ built: 0.5 })).toBeGreaterThan(0.4);
    expect(share({ built: 0.5 })).toBeLessThan(0.7);
    expect(share({ built: 0.2 })).toBe(0);
    expect(share({ built: 0.5, heightM: 6 })).toBe(0);
  });

  it('reads the built share round a point', () => {
    const share = builtShare([
      { centre: { x: 10, y: 10 }, areaM2: 4608 },
      { centre: { x: 500, y: 500 }, areaM2: 100 },
    ]);
    expect(share({ x: 40, y: 40 })).toBeCloseTo(0.5);
    expect(share({ x: 300, y: 300 })).toBe(0);
  });
});
