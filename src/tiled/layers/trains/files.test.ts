import { expect, test } from 'vitest';
import { builtVariant, type TrainVariantId } from '../../../render3d/train-variants';
import { categoryRuns } from './files';

test('TASK-740 every timetable category draws a built product with its own livery', () => {
  const products = {
    ICE: 'ice',
    IC: 'intercity',
    EC: 'intercity',
    NJ: 'nightjet',
    FLX: 'flixtrain',
    RE: 'doubledeck',
    RB: 'doubledeck',
    S: 'sbahn',
    U: 'vgf',
    Tram: 'vgf',
  };
  for (const [category, run] of Object.entries(categoryRuns)) {
    const variant = builtVariant(run.variant as TrainVariantId);
    expect(variant.id, category).toBe(run.variant);
    expect(variant.product, category).toBe(products[category as keyof typeof products]);
  }
  const bodies = ['IC', 'NJ', 'FLX'].map(
    (c) =>
      builtVariant(categoryRuns[c as keyof typeof categoryRuns].variant as TrainVariantId).carTypes
        .coach!.livery.body,
  );
  expect(new Set(bodies).size).toBe(3);
});
