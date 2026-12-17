import { gated } from './gated';
import { grid } from './grid';
import { haussmann } from './haussmann';
import { japanese } from './japanese';
import { medieval } from './medieval';
import { sprawl } from './sprawl';
import { superblock } from './superblock';
import type { Morphology } from './types';
import { ukPostwar } from './uk-postwar';
import { ukTerrace } from './uk-terrace';

/** TASK-556: every morphology, in the order the lab lists them. One file each; phase 2 fills in
 * the six without `build` in their own files. */
export const morphologies: Morphology[] = [
  medieval,
  grid,
  superblock,
  haussmann,
  ukTerrace,
  ukPostwar,
  sprawl,
  gated,
  japanese,
];

/** The morphologies the pipeline can generate. */
export const builtMorphologies = () => morphologies.filter((m) => m.build);
