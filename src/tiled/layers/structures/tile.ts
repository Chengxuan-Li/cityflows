import type { ShapeName } from '../../../render3d/structure-shapes';

/** Tiled region, step 3: what a `structures` tile holds (build.ts makes it, view.ts draws it). */

export const STRUCTURES = 'structures';

export interface StructuresExtra {
  /** Instances by shape. */
  shapes: Partial<Record<ShapeName, number>>;
  /** The app's counts (structures.ts `StructureMeshes.counts`). */
  counts: Record<string, number>;
}
