import type { Random } from '../geo/random';

/** Zero total weight means no eligible destination, not a uniform fallback. */
export function weightedChoice<T>(
  choices: readonly T[],
  weight: (item: T) => number,
  random: Random,
): T | undefined {
  const total = choices.reduce((sum, item) => sum + weight(item), 0);
  if (total === 0) return undefined;
  let draw = random.uniform(0, total);
  return choices.find((item) => (draw -= weight(item)) < 0);
}

/**
 * `weightedChoice(choices.filter((item) => !excluded.includes(key(item))), weight, random)`
 * without the filter and the scan, for many draws over one list (TASK-523: every person's
 * school, shop and leisure place was drawn by filtering and summing all the places of a kind, so
 * the schedule took persons times places). When every weight is a non-negative integer and their
 * sum is below 2^53, the scan's sums and subtractions are exact, so the first item whose sum of
 * weights exceeds the draw is the one the scan finds, by bisection over the list's running sums;
 * otherwise the draw is `weightedChoice` itself.
 */
export function exactChooser<T>(
  choices: readonly T[],
  weight: (item: T) => number,
  key: (item: T) => string,
) {
  const weights = Float64Array.from(choices, weight);
  const sums = new Float64Array(choices.length);
  let total = 0;
  let exact = true;
  weights.forEach((w, i) => {
    if (!(Number.isInteger(w) && w >= 0)) exact = false;
    sums[i] = total += w;
  });
  exact &&= total < 2 ** 53;
  const at = new Map(choices.map((item, i) => [key(item), i]));
  return (random: Random, excluded: readonly string[]): T | undefined => {
    if (!exact)
      return weightedChoice(
        choices.filter((item) => !excluded.includes(key(item))),
        weight,
        random,
      );
    const out = [...new Set(excluded.map((k) => at.get(k)).filter((i) => i !== undefined))].sort(
      (a, b) => a - b,
    );
    let left = total;
    for (const i of out) left -= weights[i]!;
    if (left === 0) return undefined;
    const draw = random.uniform(0, left);
    // The running sum without the excluded items at item i: non-decreasing in i, and equal to
    // the one before at an excluded item, so the first above the draw is never excluded.
    const sumAt = (i: number) => {
      let s = sums[i]!;
      for (const e of out) if (e <= i) s -= weights[e]!;
      return s;
    };
    let low = 0;
    let high = choices.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (sumAt(mid) > draw) high = mid;
      else low = mid + 1;
    }
    return choices[low];
  };
}
