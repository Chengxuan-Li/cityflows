// Prototype (not for main): what stands for each class of feature at each level, as data. A
// feature goes down its chain with distance: each step is simpler than the one before it.
import type { Level } from './select';

/** The levels from the finest to the coarsest. */
export const levelOrder: readonly Level[] = ['N', 'L1', 'L1-plain', 'L2', 'L3', 'L4', 'L5'];

/** The levels at which something holds, both ends included: `from` the finest, `to` the coarsest. */
export interface LevelRange {
  from: Level;
  to: Level;
}

export const inRange = (level: Level, { from, to }: LevelRange) => {
  const at = levelOrder.indexOf(level);
  return at >= levelOrder.indexOf(from) && at <= levelOrder.indexOf(to);
};

interface Step<Name extends string> {
  step: Name;
  levels: LevelRange;
}
const step = <Name extends string>(name: Name, from: Level, to: Level = from): Step<Name> => ({
  step: name,
  levels: { from, to },
});

/** The chains. Two steps may share a level: a box stands on the tint, which also carries the
 * buildings too small for a box. */
export const standIns = {
  building: [
    step('detail', 'N'),
    step('prism-with-roof', 'L1', 'L1-plain'),
    step('box', 'L2'),
    step('built-up-tint', 'L2', 'L5'),
  ],
  tree: [
    step('model-crown', 'N'),
    step('blob', 'L1', 'L1-plain'),
    // Nothing builds clumps yet: until then the canopy tint alone shows woods at L2.
    step('clump', 'L2'),
    step('canopy-tint', 'L2', 'L5'),
  ],
  street: [step('mesh', 'N'), step('ribbon', 'L1', 'L1-plain'), step('line', 'L2', 'L5')],
  water: [step('surface', 'N'), step('painted', 'L1', 'L5')],
  rail: [step('mesh', 'N'), step('ribbon', 'L1', 'L1-plain'), step('line', 'L2')],
};
export type FeatureClass = keyof typeof standIns;
export type StandIn<F extends FeatureClass> = (typeof standIns)[F][number]['step'];

/** What stands for a class of feature at a level; empty where it is not drawn. */
export const stepsAt = <F extends FeatureClass>(feature: F, level: Level): StandIn<F>[] =>
  (standIns[feature] as readonly Step<StandIn<F>>[])
    .filter(({ levels }) => inRange(level, levels))
    .map((entry) => entry.step);
