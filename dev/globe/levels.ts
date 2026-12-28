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

/** Metres from the camera's target on the ground, `from` included and `to` not. */
export interface Band {
  from: number;
  to: number;
}

interface Step<Name extends string> {
  step: Name;
  levels: LevelRange;
  /** Where in a tile of the level it is drawn; everywhere, where nothing is said. */
  metres?: Band;
}
const step = <Name extends string>(
  name: Name,
  from: Level,
  to: Level = from,
  metres?: Band,
): Step<Name> => ({ step: name, levels: { from, to }, ...(metres && { metres }) });

/** The trees of the near detail by their distance from the camera (clumps.ts): a tile is 1.6 km wide in
 * Germany, so its far part is too far off for what its near part needs. A clump is some two
 * crowns wide: from nearer than its band one sees a wood of fewer and larger trees. (At 1.8 km a crown
 * is some 4 pixels wide in a picture 900 high; at 900 m, where the band began before, 8.) */
export const treeBands = {
  'model-crown': { from: 0, to: 300 },
  'low-crown': { from: 300, to: 1800 },
  clump: { from: 1800, to: Infinity },
} satisfies Record<string, Band>;

/** A tree or a clump stays what it is until the camera is this far past the edge of its band,
 * metres, so that a camera that moves to and fro does not make it flicker. */
export const TREE_MARGIN_M = 50;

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
    step('model-crown', 'N', 'N', treeBands['model-crown']),
    step('low-crown', 'N', 'N', treeBands['low-crown']),
    step('clump', 'N', 'N', treeBands.clump),
    step('blob', 'L1', 'L1-plain'),
    // Nothing builds clumps at L2 yet: until then the canopy tint alone shows woods there.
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
