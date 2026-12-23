import { expect, test } from 'vitest';
import { createRandom } from '../geo/random';
import { exactChooser, weightedChoice } from './selection';

interface Item {
  id: string;
  w: number;
}

/** The scan over the list less the excluded items and the chooser, on one stream each. */
function compare(items: Item[], excludedSets: string[][], draws: number) {
  const choose = exactChooser(
    items,
    (item) => item.w,
    (item) => item.id,
  );
  const a = createRandom(7);
  const b = createRandom(7);
  for (let k = 0; k < draws; k++) {
    const excluded = excludedSets[k % excludedSets.length]!;
    const scanned = weightedChoice(
      items.filter((item) => !excluded.includes(item.id)),
      (item) => item.w,
      a,
    );
    expect(choose(b, excluded)).toBe(scanned);
    // The streams stay in step: a draw is taken exactly when the scan takes one.
    expect(a.next()).toBe(b.next());
  }
}

test('the chooser draws as the scan over integer weights, items excluded', () => {
  const random = createRandom(3);
  const items = Array.from({ length: 500 }, (_, i) => ({
    id: `p${i}`,
    w: random.next() < 0.2 ? 0 : Math.floor(random.next() * 1000),
  }));
  compare(items, [[], ['p0'], ['p499', 'p3'], ['p250', 'p250'], ['nowhere', 'p17']], 20000);
});

test('the chooser draws as the scan over fractional weights (the scan itself)', () => {
  const random = createRandom(5);
  const items = Array.from({ length: 200 }, (_, i) => ({ id: `p${i}`, w: random.next() * 3 }));
  compare(items, [[], ['p10', 'p11']], 2000);
});

test('nothing is drawn, and no draw taken, when the weights left sum to zero', () => {
  const items = [
    { id: 'a', w: 2 },
    { id: 'b', w: 0 },
    { id: 'c', w: 3 },
  ];
  compare(items, [['a', 'c'], ['a'], []], 30);
  const choose = exactChooser(
    [] as Item[],
    (item) => item.w,
    (item) => item.id,
  );
  expect(choose(createRandom(1), [])).toBeUndefined();
});
