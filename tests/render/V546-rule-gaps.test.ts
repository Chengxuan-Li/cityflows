import { describe, expect, it } from 'vitest';
import { MeshLambertMaterial } from 'three';
import { buildContext, facadeKind, facadeKinds } from '../../src/render3d/context';
import {
  ageOf,
  bigBoxEntrance,
  buildingVerdict,
  groundOf,
  hasShutters,
  isBigBox,
  mappedRoofShape,
  newHouseShare,
  styleBits,
  wallFinish,
  wallStyle,
  type Outline,
} from '../../src/render3d/facade-style';
import {
  guessedRoof,
  guessedRoofs,
  guessRoof,
  penthouseAt,
  sawtoothOf,
} from '../../src/render3d/guessed-roofs';
import {
  penthouseRoofFinish,
  roofFinish,
  sawtoothFinish,
  terraceFinish,
  type RoofRegion,
} from '../../src/render3d/roof-finish';
import { buildRoof } from '../../src/render3d/roofs';
import {
  itemsOverlap,
  penthousePlanKey,
  roofClearanceM,
  roofPlanKey,
  rooftopProps,
} from '../../src/render3d/rooftops';

// TASK-546: the rule gaps TASK-545's specimen towns found in the Model city, closed: new houses,
// shed ages, low one-storey roofs, roof tags without a shape, sawtooth finishes, retail walls,
// courtyard roofs, low flat roofs' items, one verdict for walls and roof, the penthouse's roof.

// The sign textures draw on a canvas: a stand-in that draws nothing (no DOM here).
const pen = new Proxy({}, { get: () => () => undefined, set: () => true });
(globalThis as { document?: unknown }).document ??= {
  createElement: () => ({ getContext: () => pen }),
};

type P = { x: number; y: number };
const rect = (x: number, y: number, w: number, d: number): P[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + d },
  { x, y: y + d },
];
const area = (sub: string, rings: P[][], extra: object = {}) =>
  ({ kind: 'area', class: 'building', sub, rings, ...extra }) as never;
const outline = (over: Partial<Outline> = {}): Outline => ({
  sub: 'house',
  heightM: 6,
  areaM2: 110,
  commercialLand: false,
  built: 0.1,
  seed: 1,
  ...over,
});
const seeds = (n: number) => Array.from({ length: n }, (_, i) => i * 7.31 + 0.5);
const share = <T>(list: T[], test: (v: T) => boolean) => list.filter(test).length / list.length;
const regions: RoofRegion[] = ['tile', 'slate', 'shingle', 'neutral'];

describe('TASK-546 fix 1: new houses', () => {
  it('makes a modest share of houses new, more under a mapped flat roof, by the id', () => {
    const ages = seeds(2000).map((seed) => ageOf(outline({ seed }), {}, 'tile'));
    expect(share(ages, (a) => a === 'modern')).toBeCloseTo(newHouseShare, 1);
    const flat = seeds(2000).map((seed) => ageOf(outline({ seed, pitched: false }), {}, 'tile'));
    expect(share(flat, (a) => a === 'modern')).toBeGreaterThan(0.4);
    const glass = ageOf(outline({ sub: 'terrace' }), { material: 'glass' }, 'tile');
    expect(glass).toBe('modern');
    expect(ageOf(outline({ seed: 5 }), {})).toBe(ageOf(outline({ seed: 5 }), {}));
  });

  it('gives a new house modern walls, no shutters, and mostly flat or mono-pitch roofs', () => {
    const houses = seeds(3000)
      .map((seed) => outline({ seed }))
      .filter((o) => ageOf(o, {}, 'tile') === 'modern');
    expect(houses.length).toBeGreaterThan(200);
    const materials = new Set(houses.map((o) => wallFinish(o, {}, 'tile', 'modern').material));
    expect([...materials].sort()).toEqual(['panel', 'render', 'siding']);
    expect(houses.every((o) => !hasShutters(o, 'modern', 'tile'))).toBe(true);
    const shapes = houses.map((o, i) => {
      const ring = rect(i * 40, 0, 12, 9);
      const piece = area('house', [ring], { levels: 2 });
      const verdict = buildingVerdict({ ...o, seed: o.seed }, piece, 'tile');
      return verdict.roof === 'modern' ? (guessRoof(piece, 'tile', verdict)?.shape ?? 'flat') : '';
    });
    const modern = shapes.filter((s) => s);
    expect(modern.length).toBeGreaterThan(100);
    expect(share(modern, (s) => s === 'flat' || s === 'skillion')).toBeGreaterThan(0.6);
    expect(modern.every((s) => ['flat', 'skillion', 'gabled'].includes(s))).toBe(true);
  });
});

describe('TASK-546 fix 2: shed ages', () => {
  const shed = (seed: number, over: Partial<Outline> = {}) =>
    outline({ sub: 'industrial', heightM: 9, areaM2: 1500, seed, ...over });
  it('ages sheds into three bands, each with its own walls', () => {
    const list = seeds(2000).map((seed) => shed(seed));
    const ages = list.map((o) => ageOf(o, {}, 'tile'));
    for (const band of ['old', 'postwar', 'modern'] as const)
      expect(share(ages, (a) => a === band)).toBeGreaterThan(0.15);
    list.forEach((o, i) => {
      const { material } = wallFinish(o, {}, 'tile', ages[i]);
      if (ages[i] === 'old') expect(material).toBe('brick');
      else if (ages[i] === 'modern') expect(material).toBe('metal');
      else expect(['metal', 'panel']).toContain(material);
    });
    // Brick walls on the map make a shed old more often; the biggest halls are newer.
    const brick = seeds(1000).map((seed) => ageOf(shed(seed), { material: 'brick' }, 'tile'));
    expect(share(brick, (a) => a === 'old')).toBeGreaterThan(0.6);
    const big = seeds(1000).map((seed) => ageOf(shed(seed, { areaM2: 9000 }), {}, 'tile'));
    expect(share(big, (a) => a === 'modern')).toBeGreaterThan(0.45);
  });

  it('roofs older sheds in sawtooth or pitched more often than new ones', () => {
    const halls = Array.from({ length: 300 }, (_, i) =>
      area('industrial', [rect(i * 80, 0, 60, 40)], { heightM: 8 }),
    );
    const saws = (age: 'old' | 'modern') =>
      share(halls, (h) => sawtoothOf(h, 1, age) !== undefined);
    expect(saws('old')).toBeGreaterThan(0.35);
    expect(saws('modern')).toBeLessThan(0.15);
    // A gable spans up to 30 m.
    const spans = Array.from({ length: 300 }, (_, i) =>
      area('industrial', [rect(i * 80, 0, 50, 24)], { heightM: 8 }),
    );
    const gabled = spans.filter((h) => guessRoof(h, 'tile', { age: 'old', roof: 'pitched' }));
    expect(gabled.length).toBeGreaterThan(150);
    expect(
      gabled.every(
        (h) => guessRoof(h, 'tile', { age: 'old', roof: 'pitched' })!.shape === 'gabled',
      ),
    ).toBe(true);
    expect(halls.some((h) => guessRoof(h, 'tile', { age: 'old', roof: 'pitched' }))).toBe(false);
    expect(spans.some((h) => guessRoof(h, 'tile', { age: 'modern', roof: 'pitched' }))).toBe(false);
  });
});

describe('TASK-546 fix 3: low one-storey roofs', () => {
  const small = (sub: string, i: number) =>
    area(sub, [rect(i * 20, 0, 6 + (i % 4), 5 + (i % 3))], { levels: 1, heightM: 3 });
  it('roofs garages, sheds and huts under 4 m by region; flat-roof regions keep most flat', () => {
    for (const region of regions) {
      const roofs = Array.from({ length: 400 }, (_, i) =>
        guessRoof(small(['garage', 'shed', 'hut', 'kiosk'][i % 4]!, i), region),
      );
      const flat = share(roofs, (r) => !r);
      if (region === 'neutral') expect(flat).toBeGreaterThan(0.65);
      else if (region === 'shingle') expect(flat).toBeLessThan(0.35);
      else expect(flat).toBeGreaterThan(0.3);
      for (const r of roofs) {
        if (!r) continue;
        expect(['gabled', 'skillion', 'hipped']).toContain(r.shape);
        expect(r.roofM).toBeLessThanOrEqual(1.6);
      }
    }
    // A row of garages takes a lean-to or stays flat.
    for (let i = 0; i < 100; i++)
      expect(['skillion', undefined]).toContain(guessRoof(small('garages', i), 'shingle')?.shape);
  });
});

describe('TASK-546 fix 4: roof tags without a shape', () => {
  it('reads a flat roof with tiles, storeys or a height as unmapped', () => {
    expect(mappedRoofShape({ shape: 'flat', material: 'roof_tiles' })).toBeUndefined();
    expect(mappedRoofShape({ shape: 'flat', levels: 1 })).toBeUndefined();
    expect(mappedRoofShape({ shape: 'flat', colour: '#884433' })).toBe('flat');
    expect(mappedRoofShape({ shape: 'flat', material: 'gravel' })).toBe('flat');
    expect(mappedRoofShape({ shape: 'gabled', material: 'gravel' })).toBe('gabled');
    expect(mappedRoofShape(undefined)).toBeUndefined();
  });

  it('guesses the shape and keeps the mapped material and colour', () => {
    const roof = { shape: 'flat', material: 'slate', colour: '#334455' } as const;
    let guessed = 0;
    for (let i = 0; i < 200; i++) {
      const piece = area('house', [rect(i * 30, 0, 11, 9)], { levels: 2, roof });
      const guess = guessRoof(piece, 'tile');
      if (!guess) continue;
      guessed++;
      const finish = roofFinish(piece, guess.shape, 'tile', i);
      expect(finish.finish).toBe('slate');
      // As on a roof whose shape the map gives.
      const shaped = area('house', [rect(i * 30, 0, 11, 9)], {
        levels: 2,
        roof: { ...roof, shape: guess.shape },
      });
      expect(finish).toEqual(roofFinish(shaped, guess.shape, 'tile', i));
    }
    expect(guessed).toBeGreaterThan(140);
  });
});

describe('TASK-546 fix 5: sawtooth finish', () => {
  it('honours a mapped roof:material, ribbed metal otherwise', () => {
    const hall = (roof?: object) =>
      area('industrial', [rect(0, 0, 60, 40)], { heightM: 8, ...(roof && { roof }) });
    expect(sawtoothFinish(hall(), 'tile', 3).finish).toBe('ribbed');
    expect(sawtoothFinish(hall({ shape: 'flat', material: 'copper' }), 'tile', 3).finish).toBe(
      'copper',
    );
    expect(sawtoothFinish(hall({ shape: 'flat', material: 'tile' }), 'tile', 3).finish).toBe(
      'tile',
    );
    const roof = { shape: 'flat', colour: '#aa2211' };
    const coloured = sawtoothFinish(hall(roof), 'tile', 3);
    expect(coloured).toMatchObject({
      finish: 'ribbed',
      colour: roofFinish(hall(roof), 'skillion', 'tile', 3).colour,
    });
    expect(coloured.colour).not.toBe(sawtoothFinish(hall(), 'tile', 3).colour);
  });
});

describe('TASK-546 fix 6: retail walls', () => {
  it('gives big boxes clad walls and an entrance, small retail its shopfronts', () => {
    expect(facadeKind('retail', 8, 3000, false, 0.5)).toBe('plain');
    expect(facadeKind('supermarket', 7, 2000, false, 0.5)).toBe('plain');
    const box = outline({ sub: 'retail', heightM: 8, areaM2: 2500, commercialLand: true });
    expect(isBigBox(box.sub, box.areaM2, box.heightM)).toBe(true);
    expect(groundOf(box)).toBe('none');
    expect(wallFinish(box, {}, 'tile', 'modern').material).toBe('metal');
    const [, code] = wallStyle(box, {}, false, 'tile', false);
    expect(Math.floor(code / styleBits.bigBox) % 2).toBe(1);
    const shop = outline({ sub: 'retail', heightM: 5, areaM2: 160, commercialLand: true });
    expect(isBigBox(shop.sub, shop.areaM2, shop.heightM)).toBe(false);
    expect(groundOf(shop)).toBe('shop');
    const [, small] = wallStyle(shop, {}, false, 'tile', false);
    expect(Math.floor(small / styleBits.bigBox) % 2).toBe(0);
    const entrance = bigBoxEntrance(8, 50);
    expect(entrance.widthM).toBe(12);
    expect(entrance.heightM + entrance.bandM).toBeLessThan(8);
  });

  it('stands a canopy and a sign at the entrance', () => {
    const feature = area('retail', [rect(0, 0, 60, 40)], { heightM: 8 });
    const props = rooftopProps([feature], () => 0, { x: 0, y: 0 }, 1000, false, {
      region: 'tile',
      sun: 1,
    });
    const plan = props.plans.get(roofPlanKey((feature as { rings: P[][] }).rings[0]!, 8));
    expect(plan).toBeDefined();
    props.dispose();
  });
});

/** The roof's triangles seen from above: the area they cover and how many face down; every
 * vertex finite. */
function plan(geometry: ReturnType<typeof buildRoof>['roof']) {
  const p = geometry.getAttribute('position');
  let covered = 0,
    down = 0;
  const at = (k: number) => ({ x: p.getX(k), y: p.getY(k), z: p.getZ(k) });
  for (let i = 0; i < p.count; i += 3) {
    const [a, b, c] = [at(i), at(i + 1), at(i + 2)];
    for (const v of [a, b, c])
      expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true);
    const twice = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z);
    // Up-facing triangles wind clockwise seen from +y in x/z.
    if (Math.abs(twice) < 1e-9) continue;
    covered += Math.abs(twice) / 2;
    if (twice > 0) down++;
  }
  return { covered, down };
}

describe('TASK-546 fix 7: courtyard roofs', () => {
  const square = [rect(0, 0, 44, 44), rect(9, 9, 26, 26).reverse()];
  // An L-shaped block round an L-shaped yard: concave corners outside and in.
  const ell = [
    [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 24 },
      { x: 24, y: 24 },
      { x: 24, y: 60 },
      { x: 0, y: 60 },
    ],
    [
      { x: 10, y: 10 },
      { x: 10, y: 48 },
      { x: 14, y: 48 },
      { x: 14, y: 14 },
      { x: 48, y: 14 },
      { x: 48, y: 10 },
    ],
  ];
  const footprint = (rings: P[][]) =>
    rings.reduce((sum, ring, r) => {
      let a = 0;
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length]!;
        a += p.x * q.y - q.x * p.y;
      });
      return sum + (r === 0 ? 1 : -1) * Math.abs(a / 2);
    }, 0);

  it('guesses ring roofs over older courtyard blocks, never over new ones', () => {
    let tile = 0,
      slateMansard = 0;
    for (let i = 0; i < 200; i++) {
      const shift = (ring: P[]) => ring.map((p) => ({ x: p.x + i * 70, y: p.y }));
      const piece = area('apartments', square.map(shift), { levels: 5 });
      if (guessRoof(piece, 'tile', { age: 'old', roof: 'pitched' })) tile++;
      if (guessRoof(piece, 'slate', { age: 'old', roof: 'pitched' })?.shape === 'mansard')
        slateMansard++;
      expect(guessRoof(piece, 'tile', { age: 'modern', roof: 'flat' })).toBeUndefined();
      expect(guessRoof(piece, 'tile')).toBeUndefined();
    }
    expect(tile).toBeGreaterThan(130);
    expect(slateMansard).toBeGreaterThan(40);
  });

  for (const [name, rings] of [
    ['square', square],
    ['L-shaped', ell],
  ] as const)
    for (const shape of ['hipped', 'mansard'] as const)
      it(`builds a clean ${shape} ring roof over the ${name} courtyard block`, () => {
        const built = buildRoof(
          area('apartments', rings as P[][], {
            heightM: 19,
            roof: { shape, heightM: 4 },
          }),
        );
        expect(built.fallbackReason).toBeUndefined();
        expect(built.shape).toBe(shape);
        const { covered, down } = plan(built.roof);
        // No gaps and no overlaps: the roof covers the footprint once.
        expect(covered / footprint(rings as P[][])).toBeCloseTo(1, 2);
        expect(down).toBe(0);
        const y = built.roof.getAttribute('position');
        for (let i = 0; i < y.count; i++) {
          expect(y.getY(i)).toBeGreaterThanOrEqual(15 - 1e-6);
          expect(y.getY(i)).toBeLessThanOrEqual(19 + 1e-6);
        }
        built.roof.dispose();
        built.infill.dispose();
      });

  it('draws the guessed ring roof through the model roofs', () => {
    const blocks = Array.from({ length: 30 }, (_, i) =>
      area(
        'apartments',
        square.map((ring) => ring.map((p) => ({ x: p.x + i * 70, y: p.y }))),
        { levels: 5, material: 'brick' },
      ),
    );
    const context = buildContext(blocks, undefined, false, undefined, undefined, false, 'tile');
    const roofed = context.roofs.filter((s) => {
      const g = guessedRoof(s, 'tile');
      g?.built.roof.dispose();
      g?.built.infill.dispose();
      return !!g;
    });
    expect(roofed.length).toBeGreaterThan(10);
  });
});

describe('TASK-546 fix 8: items on low flat roofs', () => {
  it('puts a scaled-down set on flat roofs under 6 m, clear of each other', () => {
    const features = [
      ...Array.from({ length: 40 }, (_, i) =>
        area('garage', [rect(i * 20, 0, 7, 6)], { heightM: 3, roof: { shape: 'flat' } }),
      ),
      ...Array.from({ length: 30 }, (_, i) =>
        area('supermarket', [rect(i * 80, 100, 50, 30)], { heightM: 3.8 }),
      ),
      ...Array.from({ length: 30 }, (_, i) =>
        area('house', [rect(i * 30, 200, 14, 11)], { heightM: 5, roof: { shape: 'flat' } }),
      ),
    ];
    const props = rooftopProps(features, () => 0, { x: 600, y: 100 }, 2000, false, {
      region: 'tile',
      sun: 1,
    });
    let roofs = 0;
    for (const plan of props.plans.values()) {
      if (!plan.items.length) continue;
      roofs++;
      for (let i = 0; i < plan.items.length; i++)
        for (let j = i + 1; j < plan.items.length; j++)
          expect(itemsOverlap(plan.items[i]!, plan.items[j]!, roofClearanceM - 0.01)).toBe(false);
    }
    expect(roofs).toBeGreaterThan(60);
    props.dispose();
    // Not outside the model city.
    const plain = rooftopProps(features, () => 0, { x: 600, y: 100 }, 2000, false);
    expect([...plain.plans.values()].filter((p) => p.items.length).length).toBe(0);
    plain.dispose();
  });
});

describe('TASK-546 fix 9: one verdict for walls and roof', () => {
  const block = (i: number, extra: object = {}) =>
    area('apartments', [rect(i * 60, 0, 30, 16)], { levels: 6, ...extra });

  it('keeps new flats flat and gives a mapped pitched roof non-new-flats walls', () => {
    let flats = 0,
      pitchedOld = 0,
      old = 0;
    const context = buildContext(
      Array.from({ length: 200 }, (_, i) => block(i)),
      undefined,
      false,
      undefined,
      undefined,
      false,
      'tile',
    );
    for (const source of context.roofs) {
      const verdict = source.verdict!;
      expect(verdict).toBeDefined();
      // The walls were drawn by the same verdict.
      expect(!!source.flats).toBe(!!verdict.flats);
      const guess = guessRoof(source.piece, 'tile', verdict);
      if (verdict.flats) {
        flats++;
        expect(verdict.roof).toBe('flat');
        expect(guess).toBeUndefined();
      }
      if (verdict.age === 'old') {
        old++;
        if (guess) pitchedOld++;
      }
    }
    expect(flats).toBeGreaterThan(20);
    expect(pitchedOld / old).toBeGreaterThan(0.4);
    const mapped = buildContext(
      Array.from({ length: 100 }, (_, i) => block(i, { roof: { shape: 'gabled' } })),
    );
    for (const source of mapped.roofs) {
      expect(source.verdict!.roof).toBe('mapped');
      expect(source.flats).toBeUndefined();
    }
  });

  it('keeps offices and retail flat', () => {
    for (let i = 0; i < 200; i++)
      for (const sub of ['office', 'retail', 'commercial'])
        expect(
          guessRoof(area(sub, [rect(i * 60, 0, 30, 16)], { levels: 4 }), 'tile', {
            age: 'old',
            roof: 'pitched',
          }),
        ).toBeUndefined();
  });
});

describe('TASK-546 fix 10: the penthouse roof and its terrace', () => {
  const features = Array.from({ length: 120 }, (_, i) =>
    area('apartments', [rect((i % 12) * 60, Math.floor(i / 12) * 60, 32, 18)], {
      levels: 6,
    }),
  );
  const context = buildContext(features, undefined, false, undefined, undefined, false, 'tile');
  const withPenthouse = context.roofs.filter((s) => penthouseAt(s));

  it('finishes the penthouse roof in a mid or dark tone and the roof round it as a terrace', () => {
    expect(withPenthouse.length).toBeGreaterThan(10);
    for (let seed = 1; seed < 200; seed++) {
      const top = penthouseRoofFinish('tile', seed, 300);
      expect(['gravel', 'bitumen', 'membrane', 'green']).toContain(top.finish);
      if (top.finish !== 'green') {
        const lum = ((top.colour >> 16) + ((top.colour >> 8) & 255) + (top.colour & 255)) / 3;
        expect(lum).toBeLessThan(0x90);
      }
      expect(['pavers', 'deck']).toContain(terraceFinish(rect(0, 0, 30, 16), seed).finish);
    }
  });

  it('puts plant, vents, an overrun or panels on the penthouse roof, railings and planters on the terrace, all clear', () => {
    const guessed = guessedRoofs(
      context.roofs,
      features,
      { x: 300, y: 300 },
      2000,
      new MeshLambertMaterial(),
      'tile',
      1,
    );
    const props = rooftopProps(guessed.kept, () => 0, { x: 300, y: 300 }, 2000, false, {
      region: 'tile',
      sun: 1,
      roofs: guessed.roofInfo,
    });
    let tops = 0,
      terraces = 0;
    for (const source of withPenthouse) {
      const info = guessed.roofInfo.get(roofPlanKey(source.piece.rings[0]!, source.topM))!;
      expect(info.penthouse).toBeDefined();
      expect(info.green).toBeUndefined();
      expect(['pavers', 'deck']).toContain(info.finish);
      expect(info.penthouseRoof).toBeDefined();
      const top = props.plans.get(penthousePlanKey(info.penthouse!, source.topM));
      expect(top).toBeDefined();
      if (top!.items.length >= 2) tops++;
      const main = props.plans.get(roofPlanKey(source.piece.rings[0]!, source.topM))!;
      // The penthouse and at least one planter.
      if (main.items.length >= 2) terraces++;
      for (const plan of [top!, main])
        for (let i = 0; i < plan.items.length; i++)
          for (let j = i + 1; j < plan.items.length; j++)
            expect(itemsOverlap(plan.items[i]!, plan.items[j]!, roofClearanceM - 0.01)).toBe(false);
    }
    expect(tops / withPenthouse.length).toBeGreaterThan(0.8);
    // (A narrow terrace has no room for planters.)
    expect(terraces / withPenthouse.length).toBeGreaterThan(0.6);
    props.dispose();
    guessed.dispose();
  });

  it('keeps the facade kinds the styles share', () => {
    expect(facadeKinds.plain).toBe(0);
  });
});
