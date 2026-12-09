import type { ContextFeature } from '../schema';

/**
 * TASK-509: the headroom a bridge leaves over a waterway, metres above its bank. UNECE's
 * classification of European inland waterways (ECMT Resolution 92/2, AGN annex III) gives the
 * minimum height under bridges per class: 4.0 m for classes I to III, 5.25 m for IV to Vb (two
 * layers of containers), 7.0 m for VIa and VIb, 9.1 m for VIc and VII. The lower value of each
 * class's range is used, as the class's minimum. A waterway without a class: a small-craft clearance
 * on a river or canal open to boats or with no `boat` tag (below class I, a motorboat's 3 m), a flood
 * freeboard on a river or canal closed to boats (`boat=no`), and less on a stream. The water
 * surface lies 0.3 to 2 m below the bank (TASK-488), so the clearance over the water is larger.
 */
export const cemtClearanceM: Readonly<Record<string, number>> = {
  '0': 3,
  I: 4,
  II: 4,
  III: 4,
  IV: 5.25,
  Va: 5.25,
  Vb: 5.25,
  VIa: 7,
  VIb: 7,
  VIc: 9.1,
  VII: 9.1,
};
export const smallCraftClearanceM = 3;
export const closedClearanceM = 2;
export const streamClearanceM = 1;

type Waterway = Pick<
  Extract<ContextFeature, { kind: 'line' }>,
  'sub' | 'cemt' | 'maxheightM' | 'boat'
>;

/** The clearance a bridge leaves over `waterway`: a tagged vessel height limit first, then its
 * class, then the default for its kind. */
export function navigationClearanceM(waterway: Waterway): number {
  if (waterway.maxheightM !== undefined) return waterway.maxheightM;
  if (waterway.cemt !== undefined) return cemtClearanceM[waterway.cemt]!;
  if (waterway.sub === 'stream') return streamClearanceM;
  return waterway.boat === false ? closedClearanceM : smallCraftClearanceM;
}
