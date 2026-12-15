import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildContext } from '../../src/render3d/context';
import {
  apartmentStyleOf,
  bayGrid,
  boxCorners,
  facadeLayout,
  penthouseOf,
  type Outline,
} from '../../src/render3d/facade-style';

// TASK-544: the Model city's new apartment blocks, their penthouses, PV, green roofs, plant and
// balconies, checked as rules on real cities.

type Features = Parameters<typeof buildContext>[0];
const load = (city: string) =>
  JSON.parse(readFileSync(`fixtures/projects/${city}.cityflows.json`, 'utf8')).city.context
    .features as Features[number][];

const block = (over: Partial<Outline> = {}): Outline => ({
  sub: 'apartments',
  heightM: 15,
  areaM2: 600,
  pitched: false,
  commercialLand: false,
  built: 0.3,
  seed: 1,
  ...over,
});

describe('TASK-544 modern apartments', () => {
  it('styles only new, flat-roofed residential blocks of 9 m or more', () => {
    let styled = 0;
    for (let seed = 1; seed < 400; seed++) {
      const b = block({ seed });
      expect(apartmentStyleOf({ ...b, pitched: true }, 'modern')).toBeUndefined();
      expect(apartmentStyleOf({ ...b, heightM: 6 }, 'modern')).toBeUndefined();
      expect(apartmentStyleOf(b, 'postwar')).toBeUndefined();
      expect(apartmentStyleOf({ ...b, sub: 'office' }, 'modern')).toBeUndefined();
      const style = apartmentStyleOf(b, 'modern');
      expect(style).toEqual(apartmentStyleOf(b, 'modern'));
      if (style) styled++;
    }
    expect(styled).toBe(399);
  });

  it('lays storeys and bays the shader draws', () => {
    const plain = facadeLayout(15, undefined, false, 1, 0);
    expect(plain.streetH).toBe(0);
    expect(plain.storeys).toBe(Math.floor(14.7 / 3 + 0.5));
    const shop = facadeLayout(15, undefined, true, 1, 2);
    expect(shop.streetH).toBeCloseTo(4.7);
    expect(facadeLayout(15, 5, false, 1, 0).storeys).toBe(5);
    const bays = bayGrid(18, 'modern', true);
    expect(bays.count).toBe(5);
    expect(bays.width * bays.count).toBeCloseTo(18);
  });

  it('sets penthouses back from every wall, inside the outline', () => {
    let found = 0;
    for (const city of ['freiburg', 'munich']) {
      const context = buildContext(
        load(city),
        undefined,
        false,
        undefined,
        undefined,
        false,
        'tile',
      );
      for (const source of context.roofs) {
        if (source.piece !== source.outline) continue;
        const box = penthouseOf(source.piece.rings, source.topM, source.flats);
        if (!box) continue;
        found++;
        expect(source.flats?.penthouse).toBe(true);
        expect(box.w).toBeGreaterThanOrEqual(5);
        expect(box.d).toBeGreaterThanOrEqual(4.5);
        const ring = source.piece.rings[0]!;
        for (const c of boxCorners(box)) {
          let inside = false;
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i]!,
              b = ring[j]!;
            if (a.y > c.y !== b.y > c.y && c.x < ((b.x - a.x) * (c.y - a.y)) / (b.y - a.y) + a.x)
              inside = !inside;
          }
          expect(inside).toBe(true);
        }
      }
    }
    expect(found).toBeGreaterThan(10);
  });
});
