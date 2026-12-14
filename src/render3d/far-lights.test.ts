import { describe, expect, it } from 'vitest';
import { grid5x5 } from '../fixtures/grid5x5';
import { compile } from '../network';
import type { ContextFeature } from '../schema';
import { farLampPoints } from './far-lights';
import { lightGrid } from './light-grid';
import type { Terrain } from './terrain';

const flat = { groundAt: () => 0 } as unknown as Terrain;

describe('far lamps (TASK-523)', () => {
  const result = compile(grid5x5());
  if (!result.ok) throw new Error('grid5x5 does not compile');
  const city = result.compiled;

  // The whole grid built up (render/built-up.ts).
  const town = {
    kind: 'area',
    class: 'landuse',
    sub: 'residential',
    rings: [
      [
        { x: -5000, y: -5000 },
        { x: 5000, y: -5000 },
        { x: 5000, y: 5000 },
        { x: -5000, y: 5000 },
      ],
    ],
  } as ContextFeature;

  it('lights no road outside a built-up area, but keeps the mapped lamps there', () => {
    expect(farLampPoints(city, [], flat).length).toBe(0);
    const mapped = [
      { kind: 'point', class: 'street_lamp', pos: { x: 3, y: 4 } },
    ] as ContextFeature[];
    expect(farLampPoints(city, mapped, flat).length).toBe(4);
  });

  it('lights the lit road classes at the near spacing, and leaves room round a mapped lamp', () => {
    const points = farLampPoints(city, [town], flat);
    const lamps = points.length / 4;
    const lit = city.roads.filter(
      (r) =>
        r.grade >= 0 &&
        r.roadClass in { residential: 1, tertiary: 1, secondary: 1, primary: 1, service: 1 },
    );
    const metres = lit.reduce((sum, r) => {
      let length = 0;
      for (let i = 1; i < r.reference.length; i++)
        length += Math.hypot(
          r.reference[i]!.x - r.reference[i - 1]!.x,
          r.reference[i]!.y - r.reference[i - 1]!.y,
        );
      return sum + length;
    }, 0);
    expect(lamps).toBeGreaterThan(0);
    // One a curb every 30 to 40 m, on one or both curbs of a street.
    expect(lamps).toBeLessThan(metres / 15);
    for (let k = 0; k < points.length; k += 4) expect(points[k + 3]).toBeGreaterThanOrEqual(7);
    const first = { x: points[4]!, y: points[6]! };
    const mapped = [town, { kind: 'point', class: 'street_lamp', pos: first }] as ContextFeature[];
    const withMapped = farLampPoints(city, mapped, flat);
    // The mapped lamp is drawn; the generated ones within 25 m of it are not.
    expect(withMapped[0]).toBe(first.x);
    for (let k = 4; k < withMapped.length; k += 4)
      expect(
        Math.hypot(withMapped[k]! - first.x, withMapped[k + 2]! - first.y),
      ).toBeGreaterThanOrEqual(25);
  });

  it('pools far lamps into the light grid outside the focus only', () => {
    const points = new Float32Array([0, 0, 0, 7, 500, 0, 0, 7]);
    const hole = { minX: 400, minY: -100, maxX: 600, maxY: 100 };
    const grid = lightGrid([], undefined, undefined, 1, 4, 50, { points, hole })!;
    expect(grid.at(0, 0)[0]).toBeGreaterThan(0.5);
    expect(grid.at(500, 0)[0]).toBe(0);
    grid.dispose();
  });
});
