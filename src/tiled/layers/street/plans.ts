/**
 * Tiled region, phase D (street): a signal lamp's colour through its signal's cycle, as a plan the
 * page reads without the program: `[cycleS, offsetS, from0, colour0, from1, colour1, ...]`, each
 * colour (0xrrggbb) from its `from` (seconds into the cycle, as `signalStateAt` counts them:
 * `(timeS + offsetS) % cycleS`) to the next. The tiled core does not stream signal states, so the
 * page runs the plans on its own clock (D street-4).
 */
export type LightPlan = number[];

/** The plan of a light whose colour at `timeS` is `colourAt(timeS)` and changes only at
 * `boundaries` (seconds into the cycle). */
export function lightPlan(
  cycleS: number,
  offsetS: number,
  boundaries: readonly number[],
  colourAt: (timeS: number) => number,
): LightPlan {
  if (!(cycleS > 0)) return [1, 0, 0, colourAt(0)];
  const cuts = [...new Set([0, ...boundaries.filter((b) => b > 0 && b < cycleS)])].sort(
    (a, b) => a - b,
  );
  const plan: LightPlan = [cycleS, offsetS];
  for (let k = 0; k < cuts.length; k++) {
    const from = cuts[k]!,
      to = cuts[k + 1] ?? cycleS;
    // The colour in the middle of the span, at the time whose elapsed it is.
    const colour = colourAt((from + to) / 2 - offsetS);
    if (plan.length > 2 && plan[plan.length - 1] === colour) continue;
    plan.push(from, colour);
  }
  return plan;
}

/** The colour of `plan` at `timeS`. */
export function planColour(plan: LightPlan, timeS: number): number {
  const cycle = plan[0]!;
  let elapsed = (timeS + plan[1]!) % cycle;
  if (elapsed < 0) elapsed += cycle;
  let colour = plan[3]!;
  for (let k = 4; k < plan.length; k += 2) {
    if (plan[k]! > elapsed) break;
    colour = plan[k + 1]!;
  }
  return colour;
}

/** Plans kept once each, by their values (a tile's `extra.plans`). */
export class Plans {
  readonly list: LightPlan[] = [];
  private readonly index = new Map<string, number>();
  add(plan: LightPlan) {
    const key = plan.join(',');
    let at = this.index.get(key);
    if (at === undefined) {
      at = this.list.length;
      this.list.push(plan);
      this.index.set(key, at);
    }
    return at;
  }
}
