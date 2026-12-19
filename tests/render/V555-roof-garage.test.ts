import { describe, expect, it } from 'vitest';
import { buildContext } from '../../src/render3d/context';
import {
  garageBayM,
  garageDepthM,
  garageDoorPlan,
  garageDoorRadiusM,
  garageDoors,
  unlabelledGarages,
  withUnlabelledGarages,
  type GarageDoor,
} from '../../src/render3d/garage-doors';
import { asMapped } from '../../src/render3d/mapped-source';
import { penthouseRoofFinish, type RoofRegion } from '../../src/render3d/roof-finish';
import type { ContextFeature } from '../../src/schema';

// TASK-555: the penthouse roof dark and cool, and TASK-552's garage-door gaps: unlabelled garages,
// low gabled garages, L-shaped rows, doors beyond 400 m.

type P = { x: number; y: number };
const rect = (x: number, y: number, w: number, d: number): P[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + d },
  { x, y: y + d },
];
const lum = (c: number) => 0.2126 * (c >> 16) + 0.7152 * ((c >> 8) & 255) + 0.0722 * (c & 255);
const building = (rings: P[], extra: Record<string, unknown> = {}) =>
  ({ kind: 'area', class: 'building', rings: [rings], ...extra }) as ContextFeature;
/** A road along y = `y`, from x = -100 to 200. */
const road = (y: number) => [
  { x: -100, y },
  { x: 200, y },
];
const found = (features: ContextFeature[], roads = [road(20)], region: RoofRegion = 'tile') => [
  ...unlabelledGarages(features, roads, region).values(),
];
const doorAt = (d: GarageDoor) => {
  const l = Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y);
  const along = { x: (d.b.x - d.a.x) / l, y: (d.b.y - d.a.y) / l };
  return { x: d.a.x + along.x * d.u, y: d.a.y + along.y * d.u, out: { x: along.y, y: -along.x } };
};

describe('TASK-555: the penthouse roof reads dark and cool', () => {
  it('draws every bare penthouse roof dark grey to near black, bluer than red', () => {
    for (const region of ['tile', 'slate', 'shingle', 'neutral'] as const)
      for (let i = 0; i < 300; i++) {
        const top = penthouseRoofFinish(region, i * 7.31 + 0.5, 300);
        if (top.finish === 'green') continue;
        const c = top.colour;
        // The sun on a flat roof and the warm grade lift these about a tenth and warm them: in
        // sunshine they read 34 to 66 (TASK-555's probe), the tiled and flat roofs round them 95 to 190.
        expect(lum(c)).toBeLessThan(0x44);
        expect(lum(c)).toBeGreaterThan(0x24);
        expect((c & 255) - (c >> 16)).toBeGreaterThanOrEqual(0x18);
        if (top.finish === 'bitumen') expect(lum(c)).toBeLessThan(0x34);
      }
  });
});

describe('TASK-555: garages the map leaves unlabelled', () => {
  it('takes a long, narrow, one-storey building=yes near a road for a row of garages', () => {
    expect(found([building(rect(0, 0, 18, 6))])).toEqual(['garages']);
    expect(found([building(rect(0, 0, 12, 5.5), { levels: 1 })])).toEqual(['garages']);
    expect(found([building(rect(0, 0, 18, 6), { heightM: 2.8, roof: { shape: 'flat' } })])).toEqual(
      ['garages'],
    );
  });

  it('leaves sheds, houses, taller and tagged buildings as they are', () => {
    for (const f of [
      building(rect(0, 0, 3, 6)), // a shed or a single garage: too like a shed
      building(rect(0, 0, 8, 6)), // three bays: a workshop as often
      building(rect(0, 0, 15, 8.5)), // deep: a house
      building(rect(0, 0, 18, 6), { levels: 2 }),
      building(rect(0, 0, 18, 6), { heightM: 6 }),
      building(rect(0, 0, 18, 6), { roof: { shape: 'gabled' } }),
      building(rect(0, 0, 18, 6), { sub: 'shed' }),
      building(rect(0, 0, 18, 6), { minHeightM: 2 }),
    ])
      expect(found([f])).toEqual([]);
  });

  it('needs it free-standing with a forecourt, near a road, on homes’ land', () => {
    const row = building(rect(0, 0, 18, 6));
    // Against a house.
    expect(found([row, building(rect(18, -2, 10, 10), { sub: 'house', levels: 2 })])).toEqual([]);
    // Against a garage: still a row.
    expect(found([row, building(rect(18, 0, 3, 6), { sub: 'garage' })])).toEqual(['garages']);
    // Houses 4 m off both long sides: no room to drive in.
    const hemmed = [row, building(rect(0, -14, 18, 10)), building(rect(0, 10, 18, 10))];
    expect(found(hemmed)).toEqual([]);
    // No road or car park within 60 m; a car park instead.
    expect(found([row], [road(200)])).toEqual([]);
    const lot = { kind: 'area', class: 'parking', rings: [rect(-10, 7, 40, 15)] } as ContextFeature;
    expect(found([row, lot], [road(200)])).toEqual(['garages']);
    // On industrial land, in a park, beside a railway.
    for (const around of [
      { kind: 'area', class: 'landuse', sub: 'industrial', rings: [rect(-50, -50, 100, 100)] },
      { kind: 'area', class: 'green', sub: 'park', rings: [rect(-50, -50, 100, 100)] },
      { kind: 'line', class: 'rail', line: road(-8) },
    ] as ContextFeature[])
      expect(found([row, around])).toEqual([]);
    // Residential land is where garage courts are.
    const homes = {
      kind: 'area',
      class: 'landuse',
      sub: 'residential',
      rings: [rect(-50, -50, 100, 100)],
    } as ContextFeature;
    expect(found([row, homes])).toEqual(['garages']);
  });

  it('takes three or more like bays mapped one by one for lock-ups, not two', () => {
    const bays = [0, 3, 6].map((x) => building(rect(x, 0, 3, 6)));
    expect(found(bays)).toEqual(['garage', 'garage', 'garage']);
    expect(found(bays.slice(0, 2))).toEqual([]);
    // Unlike depths do not make a run.
    expect(found([...bays.slice(0, 2), building(rect(6, 0, 3, 4))])).toEqual([]);
  });

  it('guesses none in North America, where frame houses have the same footprint', () => {
    expect(found([building(rect(0, 0, 18, 6))], [road(20)], 'shingle')).toEqual([]);
  });

  it('draws them as garages: a storey tall, doors on the forecourt side', () => {
    const city = {
      country: 'de',
      geo: null,
      roads: { 'r:1': { centerline: road(20) } },
      context: { features: [building(rect(0, 0, 18, 6))] },
    } as never as Parameters<typeof withUnlabelledGarages>[0];
    const shown = withUnlabelledGarages(city);
    expect(shown).not.toBe(city);
    expect(withUnlabelledGarages(city)).toBe(shown);
    expect(withUnlabelledGarages(shown)).toBe(shown);
    // TASK-578: what the 2D view computed by the city's own data is found again from the copy.
    expect(asMapped(shown)).toBe(city);
    expect(asMapped(city)).toBe(city);
    const feature = shown.context!.features[0] as Extract<ContextFeature, { kind: 'area' }>;
    expect(feature.sub).toBe('garages');
    // The city's own data is untouched.
    expect((city.context!.features[0] as { sub?: string }).sub).toBeUndefined();
    const context = buildContext(shown.context!.features, undefined, false);
    expect(context.roofs[0]!.wallM).toBe(3);
    const doors = garageDoors(context.roofs, [road(20)], { x: 0, y: 0 }, 400, 'tile');
    expect(doors.count).toBe(Math.floor((18 - 0.2) / garageBayM));
    doors.dispose();
    // Nothing recognised: the same object.
    const none = { ...city, context: { features: [building(rect(0, 0, 3, 6))] } };
    expect(withUnlabelledGarages(none)).toBe(none);
  });
});

describe('TASK-555: low gabled garages, L-shaped rows, doors far off', () => {
  it('gives a low gabled garage a door: a storey of wall under its roof (TASK-554)', () => {
    for (const tags of [
      { heightM: 3, roof: { shape: 'gabled' } },
      { heightM: 2.2, roof: { shape: 'gabled' } },
      { roof: { shape: 'gabled' } },
      { levels: 1, roof: { shape: 'hipped' } },
    ]) {
      const context = buildContext(
        [building(rect(0, 0, 3, 6), { sub: 'garage', ...tags })],
        undefined,
        false,
      );
      const wallM = context.roofs[0]!.wallM!;
      expect(wallM).toBeGreaterThanOrEqual(3);
      const doors = garageDoorPlan(rect(0, 0, 3, 6), 'garage', wallM, 'tile', 4, (p) =>
        Math.abs(p.y - 20),
      );
      expect(doors).toHaveLength(1);
      expect(doors[0]!.heightM + 0.4).toBeLessThanOrEqual(wallM);
    }
  });

  // An L, wings 6 m deep: along the north (y 0 to 6, x 0 to 18) and down the west (x 0 to 6).
  const ell: P[] = [
    { x: 0, y: 0 },
    { x: 18, y: 0 },
    { x: 18, y: 6 },
    { x: 6, y: 6 },
    { x: 6, y: 15 },
    { x: 0, y: 15 },
  ];

  it('puts an L-shaped row’s doors along every wall run facing the access, one per bay', () => {
    // The road south: the north wing's inner wall and the west wing's end face it.
    const south = garageDoorPlan(ell, 'garages', 3, 'tile', 3, (p) => Math.abs(p.y - 25));
    const inner = south.filter((d) => Math.abs(doorAt(d).y - 6) < 0.01);
    const end = south.filter((d) => Math.abs(doorAt(d).y - 15) < 0.01);
    expect(inner).toHaveLength(Math.floor((12 - 0.2) / garageBayM));
    expect(end).toHaveLength(Math.floor((6 - 0.2) / garageBayM));
    expect(inner.length + end.length).toBe(south.length);
    for (const d of south) expect(doorAt(d).out.y).toBeCloseTo(1);
    // A court road inside the L, running north-east: both inner walls face it.
    const court = (p: P) => Math.abs(p.x - p.y) / Math.SQRT2 + (p.x > 6 && p.y > 6 ? 0 : 12);
    const inside = garageDoorPlan(ell, 'garages', 3, 'tile', 3, court);
    const walls = new Set(inside.map((d) => `${doorAt(d).out.x.toFixed(2)},${doorAt(d).out.y}`));
    expect([...walls].sort()).toEqual(['0.00,1', '1.00,0']);
    // Every door with a car's length of garage behind it.
    for (const d of [...south, ...inside]) {
      const at = doorAt(d);
      const back = { x: at.x - at.out.x * garageDepthM, y: at.y - at.out.y * garageDepthM };
      expect(back.x).toBeGreaterThan(-0.01);
      expect(back.y).toBeGreaterThan(-0.01);
      expect(back.x <= 6.01 || back.y <= 6.01).toBe(true);
    }
  });

  it('never gives a thin irregular row doors on both sides, nor into its end bays', () => {
    // 14 by 5.5 m with a 0.6 m step in its south wall, a road on each side.
    const jog: P[] = [
      { x: 0, y: 0 },
      { x: 14, y: 0 },
      { x: 14, y: 5.5 },
      { x: 5, y: 5.5 },
      { x: 5, y: 4.9 },
      { x: 0, y: 4.9 },
    ];
    const both = (p: P) => Math.min(Math.abs(p.y + 8), Math.abs(p.y - 14), Math.abs(p.x - 30));
    const doors = garageDoorPlan(jog, 'garages', 3, 'tile', 5, both);
    expect(doors.length).toBeGreaterThanOrEqual(4);
    const sides = new Set(doors.map((d) => Math.round(doorAt(d).out.y)));
    expect(sides.size).toBe(1);
    expect(doors.every((d) => Math.abs(doorAt(d).out.x) < 0.01)).toBe(true);
  });

  it('keeps a rectangular row to its one wall (and back to back), as TASK-552 did', () => {
    const doors = garageDoorPlan(rect(0, 0, 18, 6), 'garages', 3, 'tile', 3, (p) =>
      Math.abs(p.y + 10),
    );
    expect(new Set(doors.map((d) => doorAt(d).out.y))).toEqual(new Set([-1]));
  });

  it('builds the doors as far as the guessed roofs, not 400 m', () => {
    expect(garageDoorRadiusM).toBe(1500);
    const context = buildContext(
      [building(rect(1000, 0, 3, 6), { sub: 'garage', heightM: 2.7 })],
      undefined,
      false,
    );
    const roads = [
      [
        { x: 900, y: 20 },
        { x: 1100, y: 20 },
      ],
    ];
    const near = garageDoors(context.roofs, roads, { x: 0, y: 0 }, garageDoorRadiusM, 'tile');
    expect(near.count).toBe(1);
    near.dispose();
  });
});
