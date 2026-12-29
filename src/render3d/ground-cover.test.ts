import { describe, expect, test } from 'vitest';
import { grassPalette } from './grass';
import { Color } from 'three';
import { groundCover, modelShrub } from './ground-cover';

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

  test('tufts cover the lawn evenly, nothing grows where it is not clear, and it holds', () => {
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
    // A track bed across the lawn at y = 60.
    const clear = (p: { x: number; y: number }, r: number) => Math.abs(p.y - 60) > 2 + r;
    const build = (zone: 'temperate' | 'arid' = 'temperate') =>
      groundCover(features, () => 0, { x: 60, y: 60 }, 450, zone, 'summer', clear);
    const a = build(),
      b = build();
    expect(a.count).toBe(b.count);
    const tufts = a.parts.tufts!;
    // Even: about one tuft per 1.5 m square, in each quarter of the lawn alike.
    expect(tufts.count).toBeGreaterThan(((120 * 116) / 2.25) * 0.9);
    const quarters = [0, 0, 0, 0];
    const m = tufts.instanceMatrix.array;
    for (let i = 0; i < tufts.count; i++) {
      const x = m[i * 16 + 12]!,
        z = m[i * 16 + 14]!;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(120);
      expect(Math.abs(z - 60)).toBeGreaterThan(2);
      quarters[(x < 60 ? 0 : 1) + (z < 60 ? 0 : 2)]!++;
    }
    expect(Math.min(...quarters) / Math.max(...quarters)).toBeGreaterThan(0.9);
    for (const mesh of a.parts.bushes?.children ?? []) {
      const s = (mesh as typeof tufts).instanceMatrix.array;
      for (let i = 0; i < (mesh as typeof tufts).count; i++)
        expect(Math.abs(s[i * 16 + 14]! - 60)).toBeGreaterThan(2);
    }
    // Less grows in an arid place.
    const arid = build('arid');
    expect(arid.count).toBeLessThan(a.count);
    [a, b, arid].forEach((c) => c.dispose());
  });

  test('tufts on open ground keep their places when the cover is grown round another focus', () => {
    // Open ground (`openAt`) takes tufts within `openM` of the focus, on a grid started round the
    // focus: two foci start it at other cells, reached by other sums.
    const places = (focus: { x: number; y: number }) => {
      const c = groundCover(
        [] as unknown as Parameters<typeof groundCover>[0],
        () => 0,
        focus,
        450,
        'temperate',
        'summer',
        () => true,
        60000,
        () => true,
        80,
      );
      const out = new Set<string>();
      const m = c.parts.tufts!.instanceMatrix.array;
      for (let i = 0; i < c.parts.tufts!.count; i++) {
        const x = m[i * 16 + 12]!,
          z = m[i * 16 + 14]!;
        // Only where both foci reach.
        if (Math.hypot(x - 1000, z - 1000) < 40) out.add(`${x.toFixed(6)},${z.toFixed(6)}`);
      }
      c.dispose();
      return out;
    };
    const a = places({ x: 1000.3, y: 999.6 }),
      b = places({ x: 1017.9, y: 1011.2 });
    expect(a.size).toBeGreaterThan(300);
    expect([...a].filter((k) => !b.has(k))).toEqual([]);
    expect(b.size).toBe(a.size);
  });

  test("shrubs take the season's colours: green in summer, warm in autumn, twigs in winter", () => {
    const hsl = (hex: number) => new Color(hex).getHSL({ h: 0, s: 0, l: 0 });
    for (let u = 0; u < 1; u += 0.05) {
      expect(hsl(modelShrub('summer', u).colour).h).toBeGreaterThan(0.2);
      const autumn = modelShrub('autumn', u);
      if (u >= 0.2) expect(hsl(autumn.colour).h).toBeLessThan(0.12);
      const winter = modelShrub('winter', u);
      expect(winter.shape === 'twigs').toBe(u >= 0.35);
    }
  });
});
