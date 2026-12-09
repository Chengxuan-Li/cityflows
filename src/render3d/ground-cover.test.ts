import { describe, expect, test } from 'vitest';
import { grassPalette } from './grass';
import { coverDensity, groundCover } from './ground-cover';

// The model city's grass and ground cover (docs/decisions/2026-12-09-model-city-style.md).
describe('grass and ground cover', () => {
  test("a dry climate's summer lawn is drier than a temperate one, and winter dulls the green", () => {
    expect(grassPalette('mediterranean', 'summer').dryness).toBeGreaterThan(
      grassPalette('temperate', 'summer').dryness,
    );
    const summer = grassPalette('temperate', 'summer').lush.getHSL({ h: 0, s: 0, l: 0 });
    const winter = grassPalette('temperate', 'winter').lush.getHSL({ h: 0, s: 0, l: 0 });
    expect(winter.s).toBeLessThan(summer.s);
  });

  test('the cover follows the noise map, stays on the lawn and holds across rebuilds', () => {
    const lawn = [
      { x: 0, y: 0 },
      { x: 120, y: 0 },
      { x: 120, y: 120 },
      { x: 0, y: 120 },
    ];
    const features = [
      { kind: 'area', class: 'green', sub: 'park', rings: [lawn] },
      {
        kind: 'area',
        class: 'green',
        sub: 'pitch',
        rings: [lawn.map((p) => ({ x: p.x + 500, y: p.y }))],
      },
    ] as unknown as Parameters<typeof groundCover>[0];
    const build = () =>
      groundCover(features, () => 0, { x: 60, y: 60 }, 450, 'temperate', 'summer');
    const a = build(),
      b = build();
    expect(a.count).toBeGreaterThan(200);
    expect(a.count).toBe(b.count);
    const tufts = a.parts.tufts!;
    const m = tufts.instanceMatrix.array;
    for (let i = 0; i < tufts.count; i++) {
      const x = m[i * 16 + 12]!,
        z = m[i * 16 + 14]!;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(120);
      expect(coverDensity(x, z)).toBeGreaterThan(0.3);
    }
    // Less grows in an arid place.
    const arid = groundCover(features, () => 0, { x: 60, y: 60 }, 450, 'arid', 'summer');
    expect(arid.count).toBeLessThan(a.count);
    [a, b, arid].forEach((c) => c.dispose());
  });
});
