import { MeshBasicMaterial } from 'three';
import { guessedRoofs } from '../../render3d/guessed-roofs';
import { rooftopProps } from '../../render3d/rooftops';
import type { City, ContextAreaFeature } from '../../schema';
import {
  balconyFacts,
  roofFacts,
  sourceOf,
  type FlatRoofs,
  type RoofFacts,
} from '../../../dev/specimen/labels';
import { buildingFacts, regionOf, type Facts } from '../../../dev/specimen/rules';

// TASK-547: what the Model city's rules choose for each of the lab's buildings, from the rule
// functions on the buildings as the imported city holds them (the specimen town's labels,
// dev/specimen), so the panel is true to the code.

type Area = ContextAreaFeature;

export interface LabFacts {
  facts: Facts;
  roof: RoofFacts;
  balconies?: ReturnType<typeof balconyFacts>;
}

/** The facts of `features`, every building of the town among them; the flat roofs are planned
 * once for them all, as the scene plans them (the guessed roofs, then the props on the rest). */
export function labFacts(city: City, features: Area[]): LabFacts[] {
  const region = regionOf(city);
  const sun = (city.geo?.origin.lat ?? 1) < 0 ? -1 : 1;
  const centre = { x: 0, y: 0 };
  const reach =
    100 +
    Math.max(
      0,
      ...features.flatMap((f) =>
        f.rings[0]!.map((p) => Math.hypot(p.x - centre.x, p.y - centre.y)),
      ),
    );
  const facts = features.map((f) => buildingFacts(city, f));
  const material = new MeshBasicMaterial();
  const guessed = guessedRoofs(
    features.map((f, i) => sourceOf(f, facts[i]!)),
    city.context?.features ?? [],
    centre,
    reach,
    material,
    region,
    sun,
  );
  const props = rooftopProps(guessed.kept, () => 0, centre, reach, false, {
    region,
    sun,
    roofs: guessed.roofInfo,
  });
  const flat: FlatRoofs = { info: guessed.roofInfo, plans: props.plans };
  const out = features.map((f, i) => {
    const balconies = balconyFacts(city, f, facts[i]!);
    return {
      facts: facts[i]!,
      roof: roofFacts(city, f, facts[i]!, centre, flat),
      ...(balconies && { balconies }),
    };
  });
  props.dispose();
  guessed.dispose();
  material.dispose();
  return out;
}

/** A building's facade as the summary counts it: its kind, or a new block's look. */
export const facadeOf = (f: Facts) => (f.flats ? `new flats, ${f.flats.variant}` : f.kind);

export type Tally = [string, number][];
const tally = (values: string[]): Tally => {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
};

/** The stock's shares: counts by roof shape, roof finish, facade, age band and street storey. */
export function stockSummary(list: readonly LabFacts[]) {
  return {
    n: list.length,
    roof: tally(list.map((l) => l.roof.shape)),
    finish: tally(list.map((l) => l.roof.finish)),
    facade: tally(list.map((l) => facadeOf(l.facts))),
    age: tally(list.map((l) => l.facts.age)),
    ground: tally(list.map((l) => l.facts.ground)),
    /** Buildings whose built share reads as a dense centre (0.4 or more). */
    dense: list.filter((l) => l.facts.outline.built >= 0.4).length,
  };
}
export type StockSummary = ReturnType<typeof stockSummary>;
