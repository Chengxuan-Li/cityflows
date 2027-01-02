/** Which type a building gets (docs/building-types.md, "How a type is chosen"). */
import { describe, expect, it } from 'vitest';
import type { BuildingFacts, TypedBuilding } from '../../src/earth/types';
import {
  choose,
  fitting,
  floorsFrom,
  knownOf,
  picked,
  placeAt,
  type LonLat,
  type PlaceType,
  type PlaceTypes,
} from '../../src/earth/types/choose';
import { buildingSeed } from '../../src/render/lighting';

const square = (lon: number, lat: number, half: number): LonLat[] => [
  ...([
    [lon - half, lat - half],
    [lon + half, lat - half],
  ] as LonLat[]),
  ...([
    [lon + half, lat + half],
    [lon - half, lat + half],
  ] as LonLat[]),
];
const placeOf = (types: PlaceType[], more: Partial<PlaceTypes> = {}): PlaceTypes => ({
  ...{ name: 'here', at: { outline: square(0, 0, 90) }, types },
  ...more,
});
const facts: BuildingFacts = {
  ...{ areaM2: 100, widthM: 8, lengthM: 12.5, fills: 1, touches: 0.5, built: 0.5, lon: 1, lat: 1 },
};
const building = (values: Partial<TypedBuilding> = {}): TypedBuilding => ({
  ...{ kind: 'area', class: 'building', ref: 'a', rings: [], facts },
  ...values,
});
const chosenOf = (one: TypedBuilding, ...types: PlaceType[]) =>
  choose(one, [placeOf(types)])?.chosen.type;

describe('the three worked examples', () => {
  const at = (id: string, values: Partial<BuildingFacts>, more: Partial<TypedBuilding> = {}) =>
    building({ ref: `overture:building/${id}`, facts: { ...facts, ...values }, ...more });

  it('Paris, nothing known: a Haussmann block of 5 floors', () => {
    const one = at('29a2e566-77cc-4f4c-99b7-85c1dabe9f78', {
      ...{ areaM2: 207.5, widthM: 12.49, lengthM: 26.47, touches: 0.645, built: 0.605 },
    });
    const types: PlaceType[] = [
      {
        ...{ type: 'paris-haussmann', share: 5 },
        where: { areaM2: [120, 1500], touches: [0.25, null], floors: [5, 8] },
      },
      {
        ...{ type: 'paris-faubourg', share: 4 },
        where: { areaM2: [40, 600], touches: [0.2, null], floors: [2, 6] },
      },
      { type: 'paris-infill', share: 1, where: { areaM2: [80, null], floors: [4, 10] } },
      { type: 'paris-court', share: 2, where: { areaM2: [null, 120], floors: [null, 3] } },
      {
        ...{ type: 'paris-tower', share: 1 },
        required: [{ floors: [10, null] }, { areaM2: [1500, null], touches: [null, 0.1] }],
      },
      { type: 'paris-small-house', share: 1 },
    ];
    expect(buildingSeed(one)).toBe(10126196);
    const fit = fitting(placeOf(types), knownOf(one, one.facts!)).map(({ type }) => type);
    expect(fit).toEqual(['paris-haussmann', 'paris-faubourg', 'paris-infill']);
    expect(chosenOf(one, ...types)).toBe('paris-haussmann');
    expect(
      floorsFrom(
        [
          [5, 1],
          [6, 4],
          [7, 3],
        ],
        10126196,
      ),
    ).toBe(5);
    expect(chosenOf({ ...one, levels: 3 }, ...types)).toBe('paris-faubourg');
  });

  it('New York, height surveyed: a brownstone', () => {
    const one = at(
      'eb28adfe-2b54-4a7b-9dfb-4c3d26bc5020',
      { areaM2: 75.9, widthM: 6.03, lengthM: 13.19, touches: 0.685 },
      { heightM: 10.1 },
    );
    const types: PlaceType[] = [
      {
        ...{ type: 'nyc-brownstone', share: 5 },
        where: { widthM: [4.5, 8], touches: [0.4, null], heightM: [8, 16] },
      },
      {
        ...{ type: 'nyc-outer-row-house', share: 3 },
        where: { widthM: [4.5, 9], touches: [0.2, null], heightM: [5, 11] },
      },
      { type: 'nyc-tenement', share: 4, where: { widthM: [6, 16], heightM: [14, 25] } },
      {
        ...{ type: 'nyc-glass-tower', share: 2, where: { heightM: [60, null] } },
        required: [{ heightM: [60, null] }],
      },
    ];
    expect(buildingSeed(one)).toBe(5760753);
    const known = knownOf(one, one.facts!);
    expect(known.floors).toBe(3);
    expect(fitting(placeOf(types), known)).toHaveLength(2);
    expect(chosenOf(one, ...types)).toBe('nyc-brownstone');
  });

  it('Kanazawa, nothing known: a house with siding', () => {
    const one = at('7177ecb8-991c-4aa7-9c23-f793d1f327fc', {
      ...{ areaM2: 74.4, widthM: 4.32, lengthM: 18.7, touches: 0.504 },
    });
    const types: PlaceType[] = [
      {
        ...{ type: 'kanazawa-machiya', share: 5 },
        where: { widthM: [3.5, 8], touches: [0.25, null], floors: [null, 3] },
      },
      {
        ...{ type: 'kanazawa-siding-house', share: 3 },
        where: { areaM2: [40, 200], floors: [null, 3] },
      },
      {
        ...{ type: 'kanazawa-narrow-block', share: 1, where: { widthM: [null, 10] } },
        required: [{ floors: [4, null] }],
      },
    ];
    expect(buildingSeed(one)).toBe(10727103);
    expect(fitting(placeOf(types), knownOf(one, one.facts!))).toHaveLength(2);
    expect(chosenOf(one, ...types)).toBe('kanazawa-siding-house');
  });
});

describe('a fact that is missing', () => {
  const tower: PlaceType = {
    ...{ type: 'tower', share: 100, where: { heightM: [60, null] } },
    required: [{ heightM: [60, null] }, { areaM2: [2500, null] }],
  };
  const house: PlaceType = { type: 'house', share: 1 };

  it('makes no building unusual', () => {
    for (let i = 0; i < 50; i++)
      expect(chosenOf(building({ ref: `${i}` }), tower, house)).toBe('house');
    expect(chosenOf(building({ heightM: 80 }), tower, house)).toBe('tower');
    expect(chosenOf(building({ levels: 30 }), tower, house)).toBe('tower');
  });

  it('is made up for by a large outline, but not against a known height', () => {
    const large = { ...facts, areaM2: 3000 };
    expect(chosenOf(building({ facts: large }), tower, house)).toBe('tower');
    expect(chosenOf(building({ facts: large, heightM: 12 }), tower, house)).toBe('house');
  });

  it('rules nothing out, and a known one does', () => {
    const shop: PlaceType = { type: 'shop', share: 1, where: { use: ['retail'] } };
    expect(chosenOf(building(), shop, house)).toBe('shop');
    expect(chosenOf(building({ sub: 'yes' }), shop, house)).toBe('shop');
    expect(chosenOf(building({ sub: 'apartments' }), shop, house)).toBe('house');
  });

  it('is the height of the tallest part where a building has parts only', () => {
    const parts = [
      { rings: [], heightM: 20 },
      { rings: [], heightM: 90 },
    ];
    expect(chosenOf(building({ parts } as never), tower, house)).toBe('tower');
  });
});

describe('the pick', () => {
  const types: PlaceType[] = [
    { type: 'a', share: 6, where: {} },
    { type: 'b', share: 3, where: {} },
  ];
  const seeds = Array.from({ length: 20_000 }, (_, i) => i * 7919 + 13);

  it('goes by the shares', () => {
    const share = seeds.filter((seed) => picked(types, seed)?.type === 'a').length / seeds.length;
    expect(share).toBeCloseTo(2 / 3, 1);
  });

  it('does not go by the order, and a type that is added changes no other building', () => {
    const more = [{ type: 'c', share: 1, where: {} }, ...[...types].reverse()];
    let taken = 0;
    for (const seed of seeds) {
      const [before, after] = [picked(types, seed)!.type, picked(more, seed)!.type];
      if (after === 'c') taken++;
      else expect(after).toBe(before);
    }
    expect(taken / seeds.length).toBeCloseTo(0.1, 1);
  });

  it('takes floors by their shares', () => {
    const two = seeds.filter(
      (seed) =>
        floorsFrom(
          [
            [2, 3],
            [3, 1],
          ],
          seed,
        ) === 2,
    );
    expect(two.length / seeds.length).toBeCloseTo(0.75, 1);
  });
});

describe('the place', () => {
  const wide = placeOf([], { name: 'wide' }),
    small = placeOf([], { name: 'small', at: { outline: square(0, 0, 5) } });

  it('is the smallest that the building stands in', () => {
    for (const places of [
      [wide, small],
      [small, wide],
    ])
      expect(placeAt({ lon: 1, lat: 1 }, places)?.name).toBe('small');
    expect(placeAt({ lon: 20, lat: 1 }, [wide, small])?.name).toBe('wide');
    expect(placeAt({ lon: 120, lat: 1 }, [wide, small])).toBeUndefined();
  });

  it('gives a type of an area only within it', () => {
    const areas = { old: { outline: square(1, 1, 0.1), source: 'a map' } };
    const types: PlaceType[] = [
      { type: 'old', share: 1, where: { inside: ['old'] } },
      { type: 'new', share: 1 },
    ];
    const at = (lon: number) =>
      choose(building({ facts: { ...facts, lon } }), [placeOf(types, { areas })])?.chosen.type;
    expect([at(1), at(2)]).toEqual(['old', 'new']);
  });

  it('gives no type to a church, a shed, or a building that was not measured', () => {
    const any: PlaceType = { type: 'any', share: 1 };
    for (const sub of ['church', 'shed', 'garage', 'school', 'warehouse', 'roof'])
      expect(chosenOf(building({ sub }), any), sub).toBeUndefined();
    for (const sub of [undefined, 'yes', 'house', 'apartments', 'office', 'hotel'])
      expect(chosenOf(building({ sub }), any), sub).toBe('any');
    expect(chosenOf(building({ facts: undefined }), any)).toBeUndefined();
  });
});
