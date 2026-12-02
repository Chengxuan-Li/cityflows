import { expect, test } from 'vitest';
import { generateStreets, planStreets, type StreetOptions } from '../../src/citygen/streets';
import { importGenerated } from '../../src/importers/generated';
import { compile } from '../../src/network';
import { limit } from '../timeouts';

// TASK-461: one option, `country`, moves a generated plan to its sea point; the importer gives the
// marking theme, driving side and country by its own rules. Germany's text is unchanged.

const countries = [
  { country: 'de', theme: 'de', side: 'right' },
  { country: 'gb', theme: 'uk', side: 'left' },
  { country: 'us', theme: 'us', side: 'right' },
] as const;

test.each(countries)(
  'T461 country $country: theme $theme, $side-hand, imported cleanly',
  ({ country, theme, side }) => {
    for (const pattern of ['organic', 'radial'] as const) {
      const options: StreetOptions = { pattern, seed: 1, blocks: 7, river: true, country };
      const result = importGenerated(options);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(-3)));
      const { city } = result;
      expect([city.markingTheme, city.drivingSide, city.country], pattern).toEqual([
        theme,
        side,
        country,
      ]);
      expect(city.geo!.source.generator!.options.country).toBe(country);
      const compiled = compile(city);
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
      const codes = [...result.diagnostics, ...compiled.diagnostics].map(
        (d) => `${d.severity}:${d.code}`,
      );
      expect(
        codes.filter(
          (c) =>
            c.startsWith('error') ||
            /:(road_too_short|disconnected_component|dead_end|node_no_movements|osm_unsupported_tag|signal_conflict|signal_unserved_movement)$/.test(
              c,
            ),
        ),
        pattern,
      ).toEqual([]);
      // The roundabout runs the way traffic keeps: counter-clockwise on the right, clockwise on
      // the left.
      const plan = planStreets(options);
      const ring = plan.ways.find((w) => w.class === 'ring')!;
      const byId = new Map(plan.nodes.map((n) => [n.id, n]));
      let twice = 0;
      for (let k = 0; k + 1 < ring.nodes.length; k++) {
        const a = byId.get(ring.nodes[k]!)!,
          b = byId.get(ring.nodes[k + 1]!)!;
        twice += a.x * b.y - b.x * a.y;
      }
      // Plan coordinates are y north: counter-clockwise has a positive sum.
      expect(Math.sign(twice), pattern).toBe(side === 'left' ? -1 : 1);
    }
  },
  limit(60_000),
);

test('T461 Germany as before: no country and `de` give the same bytes', () => {
  for (const pattern of ['organic', 'radial'] as const) {
    const options: StreetOptions = { pattern, seed: 3, blocks: 7 };
    expect(generateStreets({ ...options, country: 'de' })).toBe(generateStreets(options));
    expect(generateStreets({ ...options, country: 'gb' })).not.toBe(generateStreets(options));
  }
});
