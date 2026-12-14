import { describe, expect, it } from 'vitest';
import type { CompiledCity } from '../network';
import { mapPalettes } from '../render/style';
import type { ContextFeature } from '../schema';
import { buildFarLayer } from './far';
import type { Terrain } from './terrain';

const flat = { groundAt: () => 0 } as unknown as Terrain;
const box = (x: number, y: number, w: number, d: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + d },
  { x, y: y + d },
];
const build = (features: unknown[]) =>
  buildFarLayer(
    { roads: [] } as unknown as CompiledCity,
    features as ContextFeature[],
    flat,
    mapPalettes.light,
  );

/** Every triangle's normal, from its winding (three's front faces). */
function normals(far: ReturnType<typeof build>) {
  const p = far.buildings.getAttribute('position'),
    index = far.buildings.index!;
  const result: [number, number, number][] = [];
  for (let i = 0; i < index.count; i += 3) {
    const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    const u = [p.getX(b) - p.getX(a), p.getY(b) - p.getY(a), p.getZ(b) - p.getZ(a)];
    const v = [p.getX(c) - p.getX(a), p.getY(c) - p.getY(a), p.getZ(c) - p.getZ(a)];
    result.push([
      u[1]! * v[2]! - u[2]! * v[1]!,
      u[2]! * v[0]! - u[0]! * v[2]!,
      u[0]! * v[1]! - u[1]! * v[0]!,
    ]);
  }
  return result;
}

describe('far layer (TASK-523)', () => {
  it('stands each building as a prism of its height, walls facing out, and leaves sheds out', () => {
    // A hall (no guessed roof), its ring wound either way.
    const ring = box(0, 0, 20, 30);
    const far = build([
      { kind: 'area', class: 'building', sub: 'industrial', rings: [ring], heightM: 12 },
      {
        kind: 'area',
        class: 'building',
        sub: 'industrial',
        rings: [box(100, 0, 20, 30).reverse()],
        heightM: 12,
      },
      { kind: 'area', class: 'building', rings: [box(200, 0, 3, 3)] },
    ]);
    const position = far.buildings.getAttribute('position');
    // Two buildings: four corners at the foot and four at the top.
    expect(position.count).toBe(16);
    expect(far.counts).toEqual({ buildings: 2, ridges: 0, guessed: 0 });
    const heights = Array.from({ length: position.count }, (_, i) => position.getY(i));
    expect(Math.max(...heights)).toBeCloseTo(11.95);
    expect(Math.min(...heights)).toBe(0);
    // Four walls of two triangles and a roof of two, each.
    expect(far.buildings.index!.count).toBe(2 * 3 * (8 + 2));
    expect(far.buildings.getAttribute('farCentre').getX(0)).toBe(10);
    const all = normals(far);
    for (const [i, n] of all.entries()) {
      const centre = i < all.length / 2 ? { x: 10, z: 15 } : { x: 110, z: 15 };
      const index = far.buildings.index!.getX(i * 3);
      const out = { x: position.getX(index) - centre.x, z: position.getZ(index) - centre.z };
      // Roofs up, walls away from the middle.
      if (Math.abs(n[1]) > 1e-6) expect(n[1]).toBeGreaterThan(0);
      else expect(n[0] * out.x + n[2] * out.z).toBeGreaterThan(0);
    }
  });

  it('puts a ridge on pitched roofs, and a guessed one that rises only where guessed', () => {
    const far = build([
      {
        kind: 'area',
        class: 'building',
        rings: [box(0, 0, 16, 10)],
        heightM: 9,
        roof: { shape: 'gabled' },
      },
      { kind: 'area', class: 'building', sub: 'house', rings: [box(100, 0, 14, 9)], levels: 2 },
    ]);
    // Whether the house is guessed a roof is its outline's hash (guessed-roofs.ts).
    expect(far.counts.ridges).toBe(1);
    const centre = far.buildings.getAttribute('farCentre');
    const position = far.buildings.getAttribute('position');
    const rises = Array.from({ length: centre.count }, (_, i) => centre.getZ(i)).filter(
      (r) => r !== 0,
    );
    // Two ridge points on the gable, at most 8 m and half the height; the eaves below them.
    const gable = rises.filter((r) => r > 0);
    expect(gable).toHaveLength(2);
    expect(gable[0]).toBeCloseTo(Math.min(4.5, 5 * Math.tan((35 * Math.PI) / 180)));
    const eaves = Array.from({ length: 8 }, (_, i) => position.getY(i));
    expect(Math.max(...eaves)).toBeCloseTo(9 - gable[0]! - 0.05);
    expect(rises.filter((r) => r < 0)).toHaveLength(2 * far.counts.guessed);
    // Facade kinds and seeds ride along for the drawn styles and the lit windows.
    expect(far.buildings.getAttribute('windowSeed').getX(0)).toBeGreaterThan(0);
  });
});
