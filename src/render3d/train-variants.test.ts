import { expect, test } from 'vitest';
import type { RailGraph } from '../network/rail';
import type { TrainRoute } from '../network/trains';
import type { RailKind } from '../schema/rail';
import {
  builtVariant,
  regionalVariant,
  trainVariantFor,
  trainVariants,
  trainAppearance,
  frankfurtBrands,
} from './train-variants';
import { vgfTram } from './train-variants';

/** A route over tracks of the given kinds and lengths. */
function route(kind: TrainRoute['kind'], tracks: [RailKind, number][]) {
  const rail = {
    tracks: tracks.map(([k, lengthM]) => ({ kind: k, lengthM })),
  } as unknown as RailGraph;
  const r = { kind, sections: tracks.map((_, track) => ({ track })) } as unknown as TrainRoute;
  return [r, rail] as const;
}

test('TASK-332 the variant rule gives each of the seven variants', () => {
  const cases: [TrainRoute['kind'], [RailKind, number][], 'left' | 'right', string][] = [
    ['tram', [['tram', 900]], 'right', 'tram'],
    [
      'sbahn',
      [
        ['light_rail', 700],
        ['rail', 300],
      ],
      'left',
      'dlr',
    ],
    [
      'sbahn',
      [
        ['subway', 700],
        ['rail', 600],
      ],
      'left',
      'tube',
    ],
    [
      'sbahn',
      [
        ['subway', 700],
        ['rail', 600],
      ],
      'right',
      'nyc',
    ],
    [
      'sbahn',
      [
        ['rail', 700],
        ['subway', 600],
      ],
      'left',
      'elizabeth',
    ],
    [
      'sbahn',
      [
        ['rail', 700],
        ['narrow_gauge', 10],
      ],
      'right',
      'sbahn',
    ],
    ['mainline', [['rail', 700]], 'left', 'elizabeth'],
    ['mainline', [['rail', 700]], 'right', 'intercity'],
    // The kind covering most of the length decides, not the most sections.
    [
      'mainline',
      [
        ['rail', 100],
        ['rail', 100],
        ['subway', 300],
      ],
      'right',
      'nyc',
    ],
  ];
  for (const [kind, tracks, side, expected] of cases) {
    const [r, rail] = route(kind, tracks);
    expect(trainVariantFor(r, rail, side), `${kind} ${JSON.stringify(tracks)} ${side}`).toBe(
      expected,
    );
  }
  expect(builtVariant('tram').id).toBe('tram');
  for (const id of ['dlr', 'elizabeth', 'intercity', 'sbahn', 'tube', 'nyc'] as const)
    expect(builtVariant(id).id).toBe(id);
});

test('TASK-740 only named regional assignments replace the DB set', () => {
  for (const [line, operator] of [
    ['RB37', 'hlb'],
    ['RB40', 'hlb'],
    ['RB41', 'hlb'],
    ['RB49', 'hlb'],
    ['RE98', 'hlb'],
    ['RE 99', 'hlb'],
    ['RB 10', 'vias'],
    ['RE19', 'vias'],
    ['RE50', 'doubledeck'],
    ['RB100', 'doubledeck'],
    [null, 'doubledeck'],
  ] as const) {
    const variant = builtVariant(regionalVariant(line));
    expect(variant.product).toBe(operator);
    if (operator !== 'doubledeck') {
      expect(variant.carTypes.cab!.windows).toBe(true);
      expect(variant.formation.last).toBe('cab');
    }
  }
});

test('TASK-740 operator marks require a local brand and generic trams retain their red and white paint', () => {
  for (const variant of Object.values(trainVariants)) {
    expect(trainAppearance(variant).product, variant.id).toBeUndefined();
    expect(trainAppearance(variant, frankfurtBrands).product, variant.id).toBe(variant.product);
  }
  const tram = builtVariant('tram');
  expect(trainAppearance(tram).livery).toMatchObject({
    body: 0xf3f2ee,
    band: 0xc4161c,
    door: 0xc4161c,
    front: 0xc4161c,
    roof: 0xdedfdc,
  });
  expect(trainAppearance(tram, { rail: 'db' }).product).toBeUndefined();
  expect(trainAppearance(builtVariant('stadtbahn'), { tram: 'vgf' }).product).toBeUndefined();
  expect(trainAppearance(builtVariant('sbahn'), { rail: 'db' }).product).toBe('sbahn');
  expect(trainAppearance(builtVariant('intercity'), { rail: 'vgf' }).product).toBeUndefined();
});

test('TASK-740 only Frankfurt tram lines wear the VGF livery', () => {
  for (const line of ['T11', 'T17', '21']) expect(vgfTram(line)).toBe(true);
  // Darmstadt, Mainz, an unnamed line and an underground line.
  for (const line of ['T9', '3', 'T50', '59', 'U1', null]) expect(vgfTram(line)).toBe(false);
});
