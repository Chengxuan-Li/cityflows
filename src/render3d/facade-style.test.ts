import { describe, expect, it } from 'vitest';
import { ageOf, builtShare, groundOf, hasShutters, wallFinish, type Outline } from './facade-style';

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
    // A chimney's or cooling tower's building, in use or idle: bare walls.
    for (const sub of ['structure_chimney_idle', 'structure_cooling_tower_idle'])
      expect(groundOf(outline({ sub })), sub).toBe('none');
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

  it('faces walls by region, the mapped material and colour first', () => {
    const shares = (region: 'tile' | 'slate' | 'shingle' | 'neutral', sub = 'yes') => {
      const count: Record<string, number> = {};
      for (let seed = 0; seed < 600; seed++) {
        const { material } = wallFinish(outline({ sub, seed: seed * 104729 }), {}, region);
        count[material] = (count[material] ?? 0) + 1 / 600;
      }
      return count;
    };
    expect(shares('tile').render).toBeGreaterThan(0.6);
    expect(shares('slate').brick).toBeGreaterThan(0.6);
    expect(shares('shingle').brick).toBeGreaterThan(0.5);
    expect(shares('shingle', 'house').siding).toBeGreaterThan(0.5);
    expect(wallFinish(outline({}), { material: 'brick' }, 'tile').material).toBe('brick');
    expect(wallFinish(outline({}), { material: 'sandstone' }, 'slate').material).toBe('stone');
    // A mapped colour keeps its hue, muted: a pure red reads as a brick red.
    const { colour } = wallFinish(outline({}), { colour: '#ff0000' }, 'tile');
    expect(colour >> 16).toBeGreaterThan((colour >> 8) & 0xff);
    expect(colour >> 16).toBeLessThan(0xe0);
  });

  it('guesses an age from the roof, the density, the size and the height', () => {
    const share = (over: Partial<Outline>, age: string) => {
      let n = 0;
      for (let seed = 0; seed < 600; seed++)
        if (ageOf(outline({ ...over, seed: seed * 15485863 }), {}) === age) n++;
      return n / 600;
    };
    expect(share({ pitched: true, built: 0.5 }, 'old')).toBeGreaterThan(0.7);
    expect(share({ pitched: true, heightM: 40, areaM2: 200 }, 'modern')).toBeLessThan(0.06);
    expect(share({ pitched: false, heightM: 40, areaM2: 3000 }, 'modern')).toBeGreaterThan(0.35);
    expect(share({ sub: 'garage' }, 'none')).toBe(1);
    expect(ageOf(outline({}), { material: 'glass' })).toBe('modern');
    expect(ageOf(outline({}), { material: 'concrete' })).toBe('postwar');
  });

  it('puts shutters on central European homes and some older blocks only', () => {
    const share = (region: 'tile' | 'slate', sub: string, age: 'old' | 'postwar') => {
      let n = 0;
      for (let seed = 0; seed < 600; seed++)
        if (hasShutters(outline({ sub, seed: seed * 7727 }), age, region)) n++;
      return n / 600;
    };
    expect(share('tile', 'house', 'old')).toBeGreaterThan(0.5);
    expect(share('tile', 'apartments', 'old')).toBeGreaterThan(0.25);
    expect(share('tile', 'apartments', 'postwar')).toBe(0);
    expect(share('slate', 'house', 'old')).toBe(0);
  });
});
