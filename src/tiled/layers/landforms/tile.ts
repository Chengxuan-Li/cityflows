/** Tiled region, step 3: what a `landforms` tile holds (build.ts makes it, view.ts draws it). */

export const LANDFORMS = 'landforms';

/** The app's counts of the tile's landforms (landforms.ts `LandformMeshes.counts`). */
export interface LandformsExtra {
  cliffs: number;
  faceVertices: number;
  boulders: number;
}
