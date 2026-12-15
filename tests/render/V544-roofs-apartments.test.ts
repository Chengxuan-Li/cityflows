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
import { greenRoofOf, roofFinish, solarShare } from '../../src/render3d/roof-finish';
import { largePlantOf } from '../../src/render3d/rooftops';
import { balconies, balconyPlan, balconyStyleOf } from '../../src/render3d/balconies';
import { ageOfStyle, facadeHash as hash } from '../../src/render3d/facade-style';
import { buildingSeed } from '../../src/render/lighting';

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

describe('TASK-544 PV by region', () => {
  it('puts more panels on central-European roofs than British or North American ones', () => {
    const pitched = { pitched: true, areaM2: 40, facing: 0.95 };
    expect(solarShare('tile', pitched)).toBeGreaterThan(solarShare('slate', pitched) * 2);
    expect(solarShare('tile', pitched)).toBeGreaterThan(solarShare('shingle', pitched) * 2);
    // South-facing beats south-east; a north-facing roof gets none.
    expect(solarShare('tile', pitched)).toBeGreaterThan(
      solarShare('tile', { ...pitched, facing: 0.6 }),
    );
    expect(solarShare('tile', { ...pitched, facing: 0.2 })).toBe(0);
    // Sheds and barns most.
    expect(solarShare('tile', { ...pitched, sub: 'barn' })).toBeGreaterThan(
      solarShare('tile', pitched),
    );
    const flat = { pitched: false, areaM2: 3000 };
    expect(solarShare('tile', { ...flat, sub: 'industrial' })).toBeGreaterThan(
      solarShare('tile', { ...flat, sub: 'apartments' }),
    );
    expect(solarShare('tile', { ...flat, areaM2: 100 })).toBe(0);
  });

  it('lets mapped roofs win', () => {
    for (const finish of ['glass', 'green', 'solar'] as const)
      expect(solarShare('tile', { pitched: false, areaM2: 3000, finish })).toBe(0);
    expect(solarShare('tile', { pitched: true, areaM2: 40, facing: 1, sub: 'church' })).toBe(0);
  });
});

describe('TASK-544 green roofs', () => {
  const count = (age: 'modern' | 'postwar' | 'old', region: 'tile' | 'slate') => {
    let n = 0;
    for (let seed = 0; seed < 2000; seed++)
      if (greenRoofOf({ sub: 'apartments' }, 400, age, region, seed * 7.31)) n++;
    return n / 2000;
  };
  it('greens newer flat roofs most, and central Europe more than Britain', () => {
    expect(count('modern', 'tile')).toBeGreaterThan(0.25);
    expect(count('modern', 'tile')).toBeGreaterThan(count('postwar', 'tile') * 3);
    expect(count('postwar', 'tile')).toBeGreaterThan(count('old', 'tile'));
    expect(count('modern', 'tile')).toBeGreaterThan(count('modern', 'slate') * 1.5);
  });

  it('follows a mapped roof material', () => {
    expect(
      greenRoofOf({ roof: { shape: 'flat', material: 'grass' } }, 400, 'old', 'slate', 1),
    ).toBeDefined();
    expect(
      greenRoofOf({ roof: { shape: 'flat', material: 'gravel' } }, 400, 'modern', 'tile', 1),
    ).toBeUndefined();
    const ring = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 20 },
      { x: 0, y: 20 },
    ];
    expect(
      roofFinish(
        { roof: { shape: 'flat', material: 'plants' }, rings: [ring] },
        'flat',
        'tile',
        3,
        'old',
      ).finish,
    ).toBe('green');
  });
});

describe('TASK-544 large rooftop plant', () => {
  it('puts big plant on large roofs of offices, shops and sheds, sized to them', () => {
    expect(largePlantOf('apartments', 8000, 20)).toBeUndefined();
    expect(largePlantOf('office', 800, 20)).toBeUndefined();
    expect(largePlantOf('yes', 2000, 20)).toBeUndefined();
    const office = largePlantOf('office', 3000, 25)!;
    expect(office.plantRoom).toBe(true);
    expect(office.towers).toBeGreaterThan(0);
    expect(largePlantOf('office', 9000, 25)!.handlers).toBeGreaterThan(office.handlers);
    expect(largePlantOf('industrial', 1500, 8)!.plantRoom).toBe(false);
    expect(largePlantOf('industrial', 1500, 8)!.towers).toBe(0);
  });
});

describe('TASK-544 balconies', () => {
  it('picks kinds by age and region, more in central Europe', () => {
    const share = (age: 'old' | 'postwar' | 'modern', region: 'tile' | 'slate') => {
      let n = 0;
      for (let seed = 0; seed < 1000; seed++)
        if (balconyStyleOf({ sub: 'apartments', heightM: 15, seed: seed * 3.7 }, age, region)) n++;
      return n / 1000;
    };
    expect(share('old', 'tile')).toBeGreaterThan(share('old', 'slate') * 2);
    expect(share('modern', 'tile')).toBeGreaterThan(share('old', 'tile'));
    const kinds = (age: 'old' | 'postwar' | 'modern') =>
      new Set(
        Array.from({ length: 200 }, (_, s) =>
          balconyStyleOf({ sub: 'apartments', heightM: 15, seed: s }, age, 'tile'),
        ).flatMap((b) => (b ? [b.kind] : [])),
      );
    expect([...kinds('old')]).toEqual(['small']);
    expect(kinds('postwar')).toEqual(new Set(['band', 'loggia']));
    expect([...kinds('modern')]).toEqual(['deep']);
    expect(
      balconyStyleOf({ sub: 'house', heightM: 15, seed: 1 }, 'modern', 'tile'),
    ).toBeUndefined();
    expect(
      balconyStyleOf({ sub: 'office', heightM: 15, seed: 1 }, 'modern', 'tile'),
    ).toBeUndefined();
    expect(
      balconyStyleOf({ sub: 'apartments', heightM: 15, seed: 1 }, 'modern', 'tile', {
        office: true,
      }),
    ).toBeUndefined();
  });

  it('stands on whole bays inside one wall, above the street storey, in real cities', () => {
    let placed = 0;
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
        if (!source.style || source.wallM === undefined) continue;
        const seed = buildingSeed(source.outline.rings[0]!);
        const style = balconyStyleOf(
          { sub: source.outline.sub, heightM: source.topM, seed },
          ageOfStyle(source.style[1]),
          'tile',
          { office: source.office },
        );
        if (!style) continue;
        const low = source.piece.minHeightM ?? 0;
        const plan = balconyPlan(
          source.piece.rings,
          source.wallM - low,
          source.piece.levels,
          source.style,
          style,
          seed,
          1,
        );
        const shop = Math.floor(source.style[1] / 64) % 4 === 1;
        for (const b of plan) {
          placed++;
          const length = Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y);
          expect(b.u0).toBeGreaterThanOrEqual(0.3 - 1e-6);
          expect(b.u1).toBeLessThanOrEqual(length - 0.3 + 1e-6);
          expect(b.u1 - b.u0).toBeGreaterThan(1);
          expect(b.y).toBeGreaterThanOrEqual(shop ? 3.9 : 2.4);
          expect(b.y).toBeLessThan(source.wallM - low);
        }
      }
    }
    expect(placed).toBeGreaterThan(500);
    expect(hash(1, 2)).toBe(hash(1, 2));
  });

  it('builds them as instanced boxes casting shadows near the camera', () => {
    const context = buildContext(
      load('munich'),
      undefined,
      false,
      undefined,
      undefined,
      false,
      'tile',
    );
    const built = balconies(context.roofs, { x: 300, y: -600 }, 800, 'tile', 1);
    expect(built.count).toBeGreaterThan(50);
    const mesh = built.group.children[0] as import('three').InstancedMesh;
    expect(mesh.castShadow).toBe(true);
    expect(mesh.count).toBeGreaterThan(built.count * 3);
    built.dispose();
  });
});
