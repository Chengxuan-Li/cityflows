import { describe, expect, it } from 'vitest';
import { drawableAreas } from './geometry';

const square = (x: number, y: number, size: number) => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];
const area = (triangles: number[]) => {
  let sum = 0;
  for (let i = 0; i < triangles.length; i += 6) {
    const [ax, ay, bx, by, cx, cy] = triangles.slice(i, i + 6) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    sum += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
  }
  return sum;
};

describe('drawableAreas (TASK-523)', () => {
  it('fills a block traced round a dead end without fans outside it', () => {
    // A 100 m block whose outline runs up a cul-de-sac into it and back.
    const ring = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 60 },
      { x: 50, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const [block] = drawableAreas([{ ring, kind: 'work' }]);
    expect(area(block!.triangles)).toBeCloseTo(10_000, 0);
  });

  it('cuts a smaller block out of a larger one that covers it', () => {
    const [inner, outer] = drawableAreas([
      { ring: square(0, 0, 1000), kind: 'big' },
      { ring: square(400, 400, 100), kind: 'small' },
    ]);
    expect(inner!.kind).toBe('small');
    expect(area(inner!.triangles)).toBeCloseTo(10_000, 0);
    expect(outer!.kind).toBe('big');
    expect(area(outer!.triangles)).toBeCloseTo(1_000_000 - 10_000, 0);
  });

  it('fills a ring that crosses itself once, not twice', () => {
    // Two 10 m squares drawn as one figure of eight.
    const ring = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 10 },
      { x: 20, y: 20 },
      { x: 10, y: 20 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    const [shape] = drawableAreas([{ ring, kind: 'retail' }]);
    expect(area(shape!.triangles)).toBeCloseTo(200, 0);
  });
});
