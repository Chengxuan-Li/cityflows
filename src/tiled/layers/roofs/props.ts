import { BoxGeometry, ConeGeometry, CylinderGeometry, type BufferGeometry } from 'three';

/**
 * Tiled region, phase D: the roof props' shapes, as rooftops.ts `rooftopPropsSteps` makes them
 * (a unit box, a 12-sided tank and its cap, standing on their base), one instance set a shape.
 * Shared by the builder (which sorts the app's instanced meshes by shape) and the view (which
 * makes them again); tests/tiled/tiled-roofs.test.ts checks them against the app's.
 */

export const PROP_SETS = ['blocks', 'tanks', 'caps'] as const;
export type PropSet = (typeof PROP_SETS)[number];

/** The set of an app prop mesh, by its geometry's kind. */
export function propSetOf(geometry: BufferGeometry): PropSet | undefined {
  return geometry.type === 'BoxGeometry'
    ? 'blocks'
    : geometry.type === 'ConeGeometry'
      ? 'caps'
      : geometry.type === 'CylinderGeometry'
        ? 'tanks'
        : undefined;
}

/** A set's shape (rooftops.ts: `box`, `tankGeometry`, `capGeometry`). */
export function propGeometry(set: PropSet): BufferGeometry {
  return set === 'blocks'
    ? new BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
    : set === 'tanks'
      ? new CylinderGeometry(1, 1, 1, 12).translate(0, 0.5, 0)
      : new ConeGeometry(1, 1, 12).translate(0, 0.5, 0);
}
