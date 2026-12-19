import { expect, test } from 'vitest';
import { openFreiburg } from '../../bench/freiburg';
import { segmentDistance } from '../../src/geo/polyline';
import { compile } from '../../src/network';
import { buildFootbridges } from '../../src/render3d/footbridges';
import { cityHeights } from '../../src/render3d/heights';
import { limit } from '../timeouts';

// TASK-275: Freiburg's covered ways and handrails (TASK-262's follow-up).
test(
  'V275 Freiburg: railings follow the mapped handrails; covered ways get canopies where nothing is over them',
  async () => {
    const city = (await openFreiburg()).city;
    const links = Object.values(city.walk!.links);
    expect(links.filter((l) => l.covered)).toHaveLength(207);
    expect(links.filter((l) => l.handrail)).toHaveLength(263);
    const result = compile(city);
    if (!result.ok) throw new Error('compile');
    const { group, counts } = buildFootbridges(
      result.compiled,
      city,
      cityHeights(result.compiled, city),
    );
    // Lead merge (TASK-273, 276, 278, 281, 282): the combined Freiburg rebuild splits one covered
    // piece in two (167 to 168, 529 to 534 m² of light canopy).
    // TASK-271 (lead merge): covered passages at grade split four covered pieces (168 to 172).
    // TASK-254: Freiburg rebuilt with tagged widths and `placement`: one pier fewer (72 to 71).
    // TASK-518: Freiburg's footbridges over the Dreisam re-profiled from the water's surface: 61
    // piers (see V262); a footbridge deck covers the covered bank paths under it (wl:9170, 9179,
    // 9181), and the raised Schnewlinstraße covers more of wl:9151/9154 (90 to 89, 534 to 483 m²).
    // TASK-519: the covered bank paths wl:5315, 5899, 9190 and 9192 dip under the decks over them,
    // which now cover more of them (89 to 88, 483 to 444 m²).
    // Owner 2026-12-19: short footbridges keep their approaches' level (see V262: 61 to 48 piers);
    // lower decks cover less of the covered ways beside them (444 to 472 m²).
    expect(counts).toMatchObject({
      bridges: 65,
      links: 230,
      piers: 48,
      canopies: 2,
      canopyPosts: 18,
      handrailLinks: 58,
      centerRailM: 15,
      coveredLinks: 172,
      lightCanopies: 88,
      lightCanopyM2: 472,
    });
    const p = (
      group.children[2] as never as {
        geometry: {
          getAttribute(n: string): {
            count: number;
            getX(i: number): number;
            getZ(i: number): number;
          };
        };
      }
    ).geometry.getAttribute('position');
    const canopy = Array.from({ length: p.count }, (_, i) => ({ x: p.getX(i), y: p.getZ(i) }));
    const near = (osm: number, m: number) => {
      const lines = links.filter((l) => l.provenance.osmIds?.[0] === osm).map((l) => l.line);
      expect(lines.length).toBeGreaterThan(0);
      return canopy.some((v) =>
        lines.some((line) => segmentDistance(v, line[0]!, line.at(-1)!) < m),
      );
    };
    // The Schwabentorsteg (`bridge=covered`) and its covered approach at grade.
    expect(near(4746445, 1.5)).toBe(true);
    expect(near(124127875, 1.5)).toBe(true);
    // Stühlingerplatz: the covered path under the rail bridge (layer 2) has none.
    expect(near(461616503, 0.5)).toBe(false);
  },
  limit(120_000),
);
