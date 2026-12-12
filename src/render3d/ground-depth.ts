import type { Material } from 'three';

/**
 * TASK-523: the flat ground is a stack of layers a few millimetres apart (the ground plane at
 * -40 mm, the basemap tiles at -30, the context ground at -25, the place tints at -20, the airside
 * at -16 to -10, the far roads at -12, the road surfaces at 0 and up). The canvas's depth buffer is
 * 24-bit fixed point, so with the camera's near plane at a tenth of its distance it resolves
 * z² / (near · 2²⁴): at 400 m out (near 40 m), 6 mm at 2 km and 4 cm at 5 km. Beyond a kilometre
 * or two the layers tie and the one drawn last shows in patches that crawl as the camera moves;
 * the context ground, drawn after the opaque layers without writing depth, paints over them.
 *
 * Each layer below the road surfaces is pushed back by polygon offset, the lower the further, so
 * the order holds at every distance: the offset is in the depth buffer's own steps (units, two a
 * tier) and in the depth's slope across a pixel (factor, a quarter a tier, for the rasterizer's
 * rounding on long thin views of the ground). A reversed depth buffer would not help here: it
 * evens out precision only in a floating-point depth buffer, and the canvas's is fixed point.
 */
export const groundTier = {
  base: 7,
  tiles: 6,
  context: 5,
  places: 4,
  apron: 3,
  taxiway: 2,
  farRoad: 2,
  runway: 1,
} as const;

/** Pushes `material`'s fragments back by `tier` of the ground's layers. */
export function setGroundTier(material: Material, tier: number) {
  material.polygonOffset = true;
  material.polygonOffsetFactor = tier / 4;
  material.polygonOffsetUnits = 2 * tier;
}
