import { describe, expect, it } from 'vitest';
import { buildingFacts, regionOf } from '../../dev/specimen/rules';
import {
  plotFeatures,
  specimenCity,
  specimenRegions,
  specimenXml,
} from '../../dev/specimen/specimen';

// TASK-545: the specimen towns are the same on every run, lie in their roofing region, and reach
// the age bands their columns name wherever the rules allow; the new-flats cells (TASK-544) show
// the look they name.
describe('specimen city', () => {
  it('is deterministic', () => {
    expect(specimenXml('tile')).toBe(specimenXml('tile'));
    const a = specimenCity('slate'),
      b = specimenCity('slate');
    expect(JSON.stringify(a.city)).toBe(JSON.stringify(b.city));
  });

  for (const region of specimenRegions)
    it(`resolves to ${region} and its age columns`, () => {
      const t = performance.now();
      const { city, plots, unreached } = specimenCity(region);
      console.log(
        region,
        (performance.now() - t).toFixed(0),
        'ms',
        unreached.map((p) => `${p.row.id}×${p.column.id}`),
      );
      expect(regionOf(city)).toBe(region);
      const features = plotFeatures(city);
      const bands = new Set<string>();
      plots.forEach((plot, i) => {
        const facts = buildingFacts(city, features[i]!);
        expect(facts.region).toBe(region);
        if (plot.column.age && !unreached.includes(plot)) {
          expect(facts.age).toBe(plot.column.age);
          bands.add(facts.age);
        }
        const want = plot.cell?.want;
        if (want && !unreached.includes(plot)) {
          if (want.age) expect(facts.age).toBe(want.age);
          if (want.variant) expect(facts.flats?.variant).toBe(want.variant);
          if (want.penthouse) expect(facts.flats?.penthouse).toBe(true);
          if (want.allTall) expect(facts.flats?.allTall).toBe(true);
          if (want.green) expect(facts.green).toBeDefined();
          if (want.balcony) expect(facts.balcony?.kind).toBe(want.balcony);
          if (want.staggered) expect(facts.balcony?.staggered).toBe(true);
        }
      });
      expect([...bands].sort()).toEqual(['modern', 'old', 'postwar']);
      // Every new-flats cell is reached.
      expect(unreached.filter((p) => p.cell)).toEqual([]);
    });
});
