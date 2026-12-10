import type { ContextFeature } from '../schema';

/**
 * TASK-509: the headroom a bridge leaves over a waterway. UNECE's classification of European inland
 * waterways (ECMT Resolution 92/2, AGN annex III) gives the minimum height under bridges per class:
 * 4.0 m for classes I to III, 5.25 m for IV to Vb (two layers of containers), 7.0 m for VIa and
 * VIb, 9.1 m for VIc and VII. The lower value of each class's range is used, as the class's minimum.
 *
 * TASK-518: the headroom is measured from the water's surface, as AGN measures it (from the highest
 * navigable water level), not from the bank: the 3D view draws the water 0.3 to 2 m below its bank
 * (TASK-488), and that drop is headroom the bridge already has. A waterway with no class or height
 * limit: a small-craft clearance (below class I, a motorboat's 3 m) on a river or canal tagged open to
 * boats, and on an untagged canal (canals are built for boats); TASK-509's flood freeboard on one
 * closed to boats (`boat=no`, 2 m) and on a stream (1 m); and on an untagged river `freeboardM`. The
 * network has no water level, so the rail (`compileRail`) still measures from the bank, which errs
 * high by the drop (and no rail deck changes: a bridge's 5 m deck is above any of these but a class).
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
/**
 * TASK-518: an untagged river (most small rivers carry no `boat` or class tag) was given a small
 * craft's 3 m (TASK-509); it now has a flood freeboard: the soffit stands 0.6 m over the design water
 * level so floating debris passes, the 600 mm Devon County Council's land drainage consent guidance
 * for bridges asks above the design flood level (a common UK value). The drawn water surface is the
 * only level the 3D view knows, so it stands for the design level.
 */
export const freeboardM = 0.6;

type Waterway = Pick<
  Extract<ContextFeature, { kind: 'line' }>,
  'sub' | 'cemt' | 'maxheightM' | 'boat'
>;

/** The clearance a bridge leaves over `waterway`'s surface: a tagged vessel height limit first, then
 * its class, then the default for its kind. */
export function navigationClearanceM(waterway: Waterway): number {
  if (waterway.maxheightM !== undefined) return waterway.maxheightM;
  if (waterway.cemt !== undefined) return cemtClearanceM[waterway.cemt]!;
  if (waterway.sub === 'stream') return streamClearanceM;
  if (waterway.boat === false) return closedClearanceM;
  if (waterway.boat === true || waterway.sub === 'canal') return smallCraftClearanceM;
  return freeboardM;
}

/**
 * TASK-518: the height above the bank a bridge's soffit needs over water lying `levelM` (negative)
 * below it, with `clearanceM` of headroom: the water level plus the clearance, and never below the
 * bank, so a deck does not dam the channel (Devon County Council's bridge guidance asks a soffit above
 * bank level even where it relaxes the freeboard on small watercourses).
 */
export const soffitM = (levelM: number, clearanceM: number) => Math.max(0, levelM + clearanceM);
