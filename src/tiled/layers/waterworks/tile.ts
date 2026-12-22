/** Tiled region, step 3: the waterworks layer's name and meshes (what build.ts writes and view.ts
 * reads): render3d/waterworks.ts `buildWaterworks`'s meshes, by the names its group gives them. */
export const WATERWORKS = 'waterworks';
export const WORKS_MESHES = {
  concrete: 'works concrete',
  crests: 'works crests',
  gates: 'works gates',
  submerged: 'works submerged',
  foam: 'works foam',
  tint: 'works tint',
} as const;
export type WorksMesh = keyof typeof WORKS_MESHES;
