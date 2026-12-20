import { BufferGeometry, Float32BufferAttribute, LineDashedMaterial, LineLoop } from 'three';
import type { Vec2 } from '../geo/vec2';

/**
 * Plan v2, step 4 (owner, 2026-12-19): the edge of the imported area, a dashed line draped on the
 * ground in the label ink, like an administrative boundary on a printed map. Its dashes are in
 * metres, so they keep their place on the ground as the camera moves. Real administrative
 * boundaries need boundary data in the city file (plan step 9).
 */

export const boundaryStyle = {
  /** Samples along the ring this far apart, so the line follows the terrain. */
  stepM: 6,
  /** Above the ground, clear of its surface and of the road surfaces near it. */
  liftM: 0.6,
  dashM: 14,
  gapM: 8,
  opacity: 0.7,
};

/** The closed ring sampled every `stepM` along each edge, each point at the ground's height plus
 * `liftM`, as x, height, y triples (the scene's axes). */
export function drapeRing(
  ring: readonly Vec2[],
  groundAt: (x: number, y: number) => number,
  stepM = boundaryStyle.stepM,
): number[] {
  const out: number[] = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / stepM));
    for (let k = 0; k < steps; k++) {
      const x = a.x + ((b.x - a.x) * k) / steps,
        y = a.y + ((b.y - a.y) * k) / steps;
      out.push(x, groundAt(x, y) + boundaryStyle.liftM, y);
    }
  });
  return out;
}

/** The dashed line along `ring`, in `colour`. */
export function boundaryLine(
  ring: readonly Vec2[],
  groundAt: (x: number, y: number) => number,
  colour: number,
): LineLoop<BufferGeometry, LineDashedMaterial> {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(drapeRing(ring, groundAt), 3));
  const line = new LineLoop(
    geometry,
    new LineDashedMaterial({
      color: colour,
      dashSize: boundaryStyle.dashM,
      gapSize: boundaryStyle.gapM,
      transparent: true,
      opacity: boundaryStyle.opacity,
      depthWrite: false,
    }),
  );
  line.computeLineDistances();
  line.name = 'boundary';
  line.renderOrder = 3;
  return line;
}
