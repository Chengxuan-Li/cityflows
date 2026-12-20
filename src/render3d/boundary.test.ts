import { describe, expect, it } from 'vitest';
import { boundaryLine, boundaryStyle, drapeRing } from './boundary';

describe('import boundary', () => {
  const square = [
    { x: 0, y: 0 },
    { x: 60, y: 0 },
    { x: 60, y: 60 },
    { x: 0, y: 60 },
  ];

  it('samples each edge of the closed ring and lifts it off the ground', () => {
    const points = drapeRing(square, (x) => x / 10, 6);
    // Ten samples a 60 m edge, four edges; the ring closes back to its first point by itself.
    expect(points.length / 3).toBe(40);
    expect(points.slice(0, 3)).toEqual([0, boundaryStyle.liftM, 0]);
    expect(points.slice(3, 6)).toEqual([6, 0.6 + boundaryStyle.liftM, 0]);
  });

  it('is a dashed line loop whose dashes are measured along the ground', () => {
    const line = boundaryLine(square, () => 0, 0x18202c);
    expect(line.material.dashSize).toBe(boundaryStyle.dashM);
    const distances = line.geometry.getAttribute('lineDistance');
    expect(distances.getX(distances.count - 1)).toBeCloseTo(234, 6);
  });
});
