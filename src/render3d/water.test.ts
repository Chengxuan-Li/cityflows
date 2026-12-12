import { describe, expect, it } from 'vitest';
import { mapPalettes } from '../render/style';
import type { ContextFeature } from '../schema';
import { buildFarWater, buildWater } from './water';

// A river 2 km long and 40 m wide, x east, y south; its ring closed as OSM's are.
const river = [
  { x: -1000, y: -20 },
  { x: 1000, y: -20 },
  { x: 1000, y: 20 },
  { x: -1000, y: 20 },
  { x: -1000, y: -20 },
];
const features = [{ kind: 'area', class: 'water', rings: [river] }] as ContextFeature[];
const box = { minX: -500, minY: -500, maxX: 500, maxY: 500 };

describe('water round the camera (TASK-523)', () => {
  it('cuts the whole outline to the focus, keeping its level and leaving the cut open', () => {
    const whole = buildWater({}, features, mapPalettes.light);
    const cut = buildWater({}, features, mapPalettes.light, [], { features, box });
    // The level of the whole river, not of the piece in the box.
    expect(cut.levels.map((l) => l.y)).toEqual(whole.levels.map((l) => l.y));
    expect(cut.levels[0]!.minX).toBeCloseTo(-500);
    // Banks along its two long sides only: none across the river at the box's edges.
    const banks = cut.stats.wallM + cut.stats.slopeM;
    expect(banks).toBeGreaterThan(1900);
    expect(banks).toBeLessThan(2050);
  });

  it('lays the far water at the same level, cut away inside the focus on the GPU', () => {
    const cut = buildWater({}, features, mapPalettes.light, [], { features, box });
    const far = buildFarWater(features, mapPalettes.light);
    expect(far.empty).toBe(false);
    expect(far.levels.map((l) => l.y)).toEqual(cut.levels.map((l) => l.y));
    // Four drop faces of two triangles, and the surface's two triangles in the body.
    const position = far.body.geometry.getAttribute('position');
    expect(far.wallVertices).toBe(4 * 6);
    expect(position.count).toBe(4 * 6 + 2 * 3);
    expect(far.surface.geometry.getAttribute('position').count).toBe(2 * 3);
  });
});
