/** What a height reaches: one from a rule, or the 10 m where there is none, reaches the eaves and the roof
 * stands on it; a mapped one has the roof in it, also where the roof's shape is guessed. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Rules, TileFeatures } from '../../src/earth/contract';
import { machineSources } from '../../src/earth/places/machine';
import { current, named, plain } from '../../src/earth/rules';
import { ruledBuildings } from '../../src/earth/rules/apply';
import { explainBuilding } from '../../src/earth/rules/explain';
import { mappedHeightM, ruleHeightM } from '../../src/render/building-height';
import { lookOf, storeysM } from '../../src/render3d/building-look';
import { buildContext, type RoofSource } from '../../src/render3d/context';
import { facadeLayout, mappedRoofShape } from '../../src/render3d/facade-style';
import { guessedRoof } from '../../src/render3d/guessed-roofs';
import { buildingPieces } from '../../src/render3d/roofs';
import type { ContextAreaFeature } from '../../src/schema/city';
import { freiburgTile } from './freiburg-tile';

/** An outline of 10 by 12 m, `at` metres east. */
const outline = (at = 0) => [
  (
    [
      [0, 0],
      [10, 0],
      [10, 12],
      [0, 12],
      [0, 0],
    ] as const
  ).map(([x, y]) => ({ x: at + x, y })),
];
const house = (values: Partial<ContextAreaFeature> = {}): ContextAreaFeature => ({
  ...{ kind: 'area', class: 'building', ref: 'house', sub: 'house', rings: outline() },
  ...values,
});
const gabled = named({ ...plain, defaultHeightM: 7, roofShapes: { gabled: 1 }, roofPitchDeg: 40 });

const drawnOf = (buildings: readonly ContextAreaFeature[], rules?: Rules): RoofSource[] => {
  const { roofs, detailedBuildings } = buildContext(
    buildings,
    ...([undefined, false, undefined, undefined, false, 'tile', false, false] as const),
    rules && lookOf(rules),
  );
  detailedBuildings.dispose();
  return roofs as RoofSource[];
};
/** Where the walls and the whole of a drawn piece end, metres over the ground. */
function heightsOf(source: RoofSource) {
  const roof = guessedRoof(source, 'tile')?.built;
  roof?.roof.computeBoundingBox();
  const topM = roof ? roof.roof.boundingBox!.max.y : source.topM;
  roof?.roof.dispose();
  roof?.infill.dispose();
  return { wallM: source.wallM!, topM, guessed: roof?.shape };
}
const drawn = (building: ContextAreaFeature, rules: Rules = gabled) =>
  drawnOf(ruledBuildings([building], rules), rules).map(heightsOf);

describe('the height a rule gives', () => {
  it('is to the eaves, whether the roof on it is mapped or guessed', () => {
    const [mapped] = drawn(house({ roof: { shape: 'gabled' } }));
    const [guessed] = drawn(house());
    expect(mapped!.wallM).toBeCloseTo(7);
    expect(guessed!.wallM).toBeCloseTo(7);
    expect(mapped!.topM).toBeGreaterThan(9);
    expect(guessed!.topM).toBeGreaterThan(9);
  });

  it('is so at 10 m too, which is what a building has without a rule', () => {
    for (const rules of [named({ ...gabled, defaultHeightM: 10 }), current]) {
      const [mapped] = drawn(house({ roof: { shape: 'gabled' } }), rules);
      expect(mapped!.wallM).toBeCloseTo(10);
      expect(mapped!.topM).toBeGreaterThan(12);
    }
  });

  it('carries a roof of the height that is mapped for the roof', () => {
    const [one] = drawn(house({ roof: { shape: 'hipped', heightM: 2.5 } }));
    expect(one!.wallM).toBeCloseTo(7);
    expect(one!.topM).toBeCloseTo(9.5);
  });

  it('is that of a mapped flat roof as before', () => {
    expect(drawn(house({ roof: { shape: 'flat' } }))[0]).toMatchObject({ wallM: 7, topM: 7 });
  });
});

describe('a mapped height', () => {
  it('has a guessed roof in it', () => {
    const [one] = drawn(house({ heightM: 9 }));
    expect(one!.guessed).toBe('gabled');
    expect(one!.topM).toBeCloseTo(9);
    expect(one!.wallM).toBeLessThan(7);
    expect(one!.wallM).toBeGreaterThanOrEqual(storeysM(1));
  });

  it('leaves a storey of wall with its windows, and a flat roof where there is no room for another', () => {
    const [low] = drawn(house({ heightM: 4.2 }));
    expect(low!.wallM).toBeCloseTo(storeysM(1));
    expect(facadeLayout(low!.wallM, undefined, false, 3, 0).storeys).toBe(1);
    expect(low!.topM).toBeCloseTo(4.2);
    const [lowest] = drawn(house({ heightM: 3.1 }));
    expect(lowest).toMatchObject({ wallM: 3.1, topM: 3.1, guessed: undefined });
  });

  it('leaves mapped levels their room, as long as half the roof stands', () => {
    const [free] = drawn(house({ heightM: 14 }));
    const roofM = free!.topM - free!.wallM;
    const [four] = drawn(house({ heightM: 14, levels: 4 }));
    expect(four!.wallM).toBeCloseTo(storeysM(4));
    expect(four!.topM).toBeCloseTo(14);
    // Five do not fit under it with a roof.
    const [five] = drawn(house({ heightM: 14, levels: 5 }));
    expect(five!.wallM).toBeCloseTo(14 - roofM / 2);
    expect(five!.topM).toBeCloseTo(14);
  });

  it('has a mapped roof in it as before', () => {
    const [one] = drawn(house({ heightM: 9, roof: { shape: 'gabled', heightM: 3 } }));
    expect(one!.wallM).toBeCloseTo(6);
    expect(one!.topM).toBeCloseTo(9);
  });
});

describe('a height that a machine estimated', () => {
  const estimated = { heightM: { source: 'Microsoft ML Buildings' } };
  const osm = { rings: { source: 'osm:way/1' } };

  it('is not taken for the ridge: a guessed roof stands on it as before', () => {
    for (const sources of [{ ...osm, ...estimated }, { rings: estimated.heightM }]) {
      const [one] = drawn(house({ heightM: 5.5, sources }));
      expect(one!.wallM).toBeCloseTo(5.5);
      expect(one!.topM).toBeGreaterThan(7.5);
    }
    expect(drawn(house({ heightM: 9, sources: osm }))[0]!.topM).toBeCloseTo(9);
  });

  it('is none of a part either that has it from the whole building', () => {
    const [one] = drawn(
      house({
        ...{ heightM: 5.5, sources: { ...osm, ...estimated } },
        parts: [{ ref: 'a', rings: outline(), sources: osm }] as ContextAreaFeature['parts'],
      }),
    );
    expect(one!.wallM).toBeCloseTo(5.5);
    expect(one!.topM).toBeGreaterThan(7.5);
  });
});

it('leaves mapped levels as they were: the roof stands on them', () => {
  for (const roof of [undefined, { shape: 'gabled' } as const]) {
    const [one] = drawn(house({ levels: 2, ...(roof && { roof }) }));
    expect(one!.wallM).toBeCloseTo(6);
    expect(one!.topM).toBeGreaterThan(8);
  }
});

it('holds for each part of a building, and draws nothing beside the parts', () => {
  const parts = drawn(
    house({
      rings: [outline()[0]!.map(({ x, y }) => ({ x: x * 2, y }))],
      parts: [
        { ref: 'a', rings: outline(), heightM: 9 },
        { ref: 'b', rings: outline(10), roof: { shape: 'gabled' } },
      ] as ContextAreaFeature['parts'],
    }),
    // The 10 m of a building without a rule.
    named({ ...gabled, defaultHeightM: 10, apartmentHeightM: 10 }),
  );
  expect(parts).toHaveLength(2);
  expect(parts[0]!.topM).toBeCloseTo(9);
  expect(parts[1]!.wallM).toBeCloseTo(10);
  expect(parts[1]!.topM).toBeGreaterThan(12);
});

it('leaves the cities of the app as they are, which come without rules', () => {
  const mapped = heightsOf(drawnOf([house({ roof: { shape: 'gabled' } })])[0]!);
  expect(mapped.topM).toBeCloseTo(10);
  // The guess follows the seed there: some of these have a roof, and it stands on the 9 m.
  const some = Array.from({ length: 20 }, (_, i) => house({ ref: `house/${i}`, heightM: 9 }));
  const roofed = drawnOf(some)
    .map(heightsOf)
    .filter(({ guessed }) => guessed);
  expect(roofed.length).toBeGreaterThan(5);
  for (const { wallM, topM } of roofed) {
    expect(wallM).toBeCloseTo(9);
    expect(topM).toBeGreaterThan(10);
  }
});

it('is told to the visitor as the rule says it', () => {
  const tile = { country: 'DE', frame: { lon: 7.85, lat: 48, sideM: 1000 } } as TileFeatures;
  const said = explainBuilding(house({ roof: { shape: 'gabled' } }), gabled, tile);
  expect(said.heightM).toMatchObject({ value: 7, from: 'rule' });
  expect(said.roofPitchDeg.from).toBe('generator');
  expect(explainBuilding(house({ heightM: 9 }), gabled, tile)).toMatchObject({
    heightM: { value: 9, from: 'mapped' },
    roofShape: { value: 'gabled', from: 'rule' },
  });
});

describe('every building of a tile of Freiburg', () => {
  let tile: TileFeatures, buildings: ContextAreaFeature[];
  beforeAll(async () => {
    tile = await freiburgTile();
    buildings = tile.features.filter(
      (f): f is ContextAreaFeature => f.kind === 'area' && f.class === 'building',
    );
  });

  it.each([
    ['the plain rules', plain],
    ['no rules', current],
  ])('ends at its mapped height, or has its eaves at the rule (%s)', (_, rules) => {
    const given = new Map(
      buildings.flatMap((b) => (b.parts?.length ? [] : [[b.ref!, b] as const])),
    );
    let mapped = 0,
      ruled = 0;
    for (const source of drawnOf(ruledBuildings(buildings, rules), rules)) {
      const was = given.get(source.outline.ref!);
      if (!was) continue;
      const { wallM, topM } = heightsOf(source);
      if (was.heightM !== undefined) {
        if (machineSources.has((was.sources?.heightM ?? was.sources?.rings)?.source ?? ''))
          continue;
        mapped++;
        expect(topM, was.ref).toBeLessThanOrEqual(Math.max(3, was.heightM) + 0.01);
      } else if (ruleHeightM(was, rules) !== undefined && mappedRoofShape(was.roof)) {
        ruled++;
        expect(mappedHeightM(was)).toBeUndefined();
        if (ruleHeightM(was, rules)! >= 5.9)
          expect(wallM, was.ref).toBeCloseTo(ruleHeightM(was, rules)!);
      }
    }
    expect(mapped).toBeGreaterThan(5);
    expect(ruled).toBeGreaterThan(20);
  });

  it('is drawn in as many pieces as before', () => {
    const before = buildings.reduce((sum, b) => sum + buildingPieces(b).length, 0);
    const after = ruledBuildings(buildings, plain).reduce(
      (sum, b) => sum + buildingPieces(b).length,
      0,
    );
    expect(after).toBe(before);
  });
});
