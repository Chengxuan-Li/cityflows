import { expect, test } from 'vitest';
import { segmentDistance, segmentsIntersect } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { bandTouches, DESIGN_CAR } from '../../src/network/stops';

// `bandTouches` passes over the segments far from the box's bounds: the same answers as testing
// every segment (the test as it stood), for boxes like the design car's and boxes of no area.

function inside(p: Vec2, box: readonly Vec2[]) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = box[i]!,
      b = box[(i + 1) % 4]!;
    const s = Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    if (s && sign && s !== sign) return false;
    if (s) sign = s;
  }
  return true;
}
function everySegment(line: readonly Vec2[], box: readonly Vec2[]): boolean {
  const within = DESIGN_CAR.widthM / 2;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
    if (inside(a, box) || inside(b, box)) return true;
    for (let k = 0; k < 4; k++) {
      const c = box[k]!,
        d = box[(k + 1) % 4]!;
      if (
        segmentsIntersect(a, b, c, d) ||
        segmentDistance(c, a, b) < within ||
        segmentDistance(a, c, d) < within ||
        segmentDistance(b, c, d) < within
      )
        return true;
    }
  }
  return false;
}

function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

test('the same answer as testing every segment, near and far, at large coordinates', () => {
  const r = random(7);
  let touching = 0;
  const differ: number[] = [];
  for (let n = 0; n < 20_000; n++) {
    const ox = 400_000 + r() * 1000,
      oy = 5_500_000 + r() * 1000;
    const heading = r() * 2 * Math.PI,
      length = n % 50 === 0 ? 0 : DESIGN_CAR.lengthM * r() * 2,
      width = n % 37 === 0 ? 0 : DESIGN_CAR.widthM;
    const ux = Math.cos(heading),
      uy = Math.sin(heading);
    const box = [
      [1, 1],
      [1, -1],
      [-1, -1],
      [-1, 1],
    ].map(([l, w]) => ({
      x: ox + (l! * length * ux) / 2 - (w! * width * uy) / 2,
      y: oy + (l! * length * uy) / 2 + (w! * width * ux) / 2,
    }));
    const line: Vec2[] = [];
    let x = ox + (r() - 0.5) * 30,
      y = oy + (r() - 0.5) * 30;
    for (let k = 0, count = 2 + Math.floor(r() * 5); k < count; k++) {
      line.push({ x, y });
      x += (r() - 0.5) * 12;
      y += (r() - 0.5) * 12;
    }
    const expected = everySegment(line, box);
    if (expected) touching++;
    if (bandTouches(line, box) !== expected) differ.push(n);
  }
  expect(differ).toEqual([]);
  expect(touching).toBeGreaterThan(1000);
  expect(touching).toBeLessThan(19_000);
});
