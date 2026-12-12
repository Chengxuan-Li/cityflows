import { describe, expect, it } from 'vitest';
import type { CompiledCity } from '../network';
import { mapPalettes } from '../render/style';
import type { ContextFeature } from '../schema';
import { buildFarLayer } from './far';
import type { Terrain } from './terrain';

const flat = { groundAt: () => 0 } as unknown as Terrain;
const square = (x: number, y: number, size: number) => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];

describe('far layer (TASK-523)', () => {
  it('stands each building as a prism of its height and leaves sheds out', () => {
    const features = [
      { kind: 'area', class: 'building', rings: [square(0, 0, 20)], heightM: 12 },
      { kind: 'area', class: 'building', rings: [square(100, 0, 3)] },
    ] as ContextFeature[];
    const far = buildFarLayer(
      { roads: [] } as unknown as CompiledCity,
      features,
      flat,
      mapPalettes.light,
    );
    const position = far.buildings.getAttribute('position');
    // One building: four corners at the foot and four at the top.
    expect(position.count).toBe(8);
    const heights = Array.from({ length: position.count }, (_, i) => position.getY(i));
    expect(Math.max(...heights)).toBeCloseTo(11.95);
    expect(Math.min(...heights)).toBe(0);
    // Four walls of two triangles and a roof of two.
    expect(far.buildings.index!.count).toBe(3 * (8 + 2));
    expect(far.buildings.getAttribute('farCentre').getX(0)).toBe(10);
  });
});
