import type { Emitter } from '../../../render3d/plumes';

/** Tiled region, step 3: the plumes layer's name, and what its tile holds (`extra`): the emitters
 * whose outlet lies in it, each with its place in the whole place's list. */
export const PLUMES = 'plumes';
export interface PlumesExtra {
  emitters: (Emitter & { seed: number; index: number })[];
}
