import { beforeAll, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { changedBetween, type TileFeatures } from '../../src/earth/contract';
import { current, named, plain } from '../../src/earth/rules';
import { explainBuilding } from '../../src/earth/rules/explain';
import type { ContextAreaFeature } from '../../src/schema/city';
import { freiburgTile } from './freiburg-tile';

let tile: TileFeatures, buildings: ContextAreaFeature[];
beforeAll(async () => {
  tile = await freiburgTile();
  buildings = tile.features.filter(
    (f): f is ContextAreaFeature => f.kind === 'area' && f.class === 'building' && !f.parts?.length,
  );
});

it('says of each value whether the map, the rules or the generator gave it', () => {
  const said = buildings.slice(0, 400).map((b) => [b, explainBuilding(b, plain, tile)] as const);
  for (const [b, { heightM, roofShape, wallColour }] of said) {
    expect(heightM.from === 'mapped').toBe((b.heightM ?? b.levels) !== undefined);
    if (b.roof && b.roof.shape !== 'flat')
      expect(roofShape).toEqual({ value: b.roof.shape, from: 'mapped' });
    if (b.colour) expect(wallColour).toEqual({ value: b.colour, from: 'mapped' });
    if (wallColour.from === 'rule')
      expect(plain.wallColours.map(({ colour }) => colour)).toContain(wallColour.value);
  }
  for (const key of ['heightM', 'roofShape', 'roofColour', 'wallColour'] as const)
    expect(said.filter(([, s]) => s[key].from === 'rule').length, key).toBeGreaterThan(20);
  expect(explainBuilding(buildings[0]!, current, tile).rules).toEqual({ name: 'current' });
});

it('agrees with what is drawn: a rule it does not name changes nothing', () => {
  const some = { ...tile, features: buildings.slice(0, 400) };
  const red = named({ ...plain, wallColours: [{ colour: '#ff0000', share: 1 }] });
  const [a, b] = [plain, red].map((rules) => buildTile(some, rules, { detail: 'light' }));
  const ruled = buildings
    .slice(0, 400)
    .filter((f) => explainBuilding(f, red, tile).wallColour.from === 'rule');
  const changed = changedBetween(a!, b!);
  // One wall in twenty is drawn as glass, whatever its colour.
  expect(changed).toBeLessThanOrEqual(ruled.length);
  expect(changed).toBeGreaterThan(ruled.length * 0.9);
});
