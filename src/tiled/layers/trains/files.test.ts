import { expect, test } from 'vitest';
import { builtVariant, type TrainVariantId } from '../../../render3d/train-variants';
import { carState, formationOf, gearSlots, hidden, carFlags } from '../../../render3d/train-kit';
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
    const formation = formationOf(variant);
    const car = new Float32Array(4),
      gear = new Float32Array(8);
    for (let j = 0; j < run.cars; j++) {
      const turned = carState(
        formation,
        run.cars,
        j,
        run.pitchM - 0.7,
        false,
        false,
        car,
        0,
        gear,
        0,
      );
      expect(car[0]! * 2, category).toBeLessThan(run.pitchM);
      for (let i = 0; i < gearSlots.count; i++)
        if (gear[i] !== hidden)
          expect(Math.abs(gear[i]!), category).toBeLessThanOrEqual(run.pitchM / 2);
      if (j === 0) expect(car[2]! & carFlags.headFront, category).toBeTruthy();
      if (j === run.cars - 1) {
        // Each U5 is a double-ended unit. A driving trailer turns to face out.
        expect(turned, category).toBe(category !== 'U');
        expect(car[2]! & (turned ? carFlags.tailFront : carFlags.tailRear), category).toBeTruthy();
      }
    }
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
