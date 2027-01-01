import { beforeAll, describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import {
  changedBetween,
  type RuleEdit,
  type Rules,
  type TileFeatures,
} from '../../src/earth/contract';
import { applyEdit, current, named, plain } from '../../src/earth/rules';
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

describe('the reason of a rule', () => {
  const edited = (edit: RuleEdit, b: ContextAreaFeature) =>
    explainBuilding(b, applyEdit(plain, edit), tile);
  const reason = { why: 'Steep slate roofs', evidence: 'estimate' };
  /** A plain building of which nothing is mapped but its outline and its kind. */
  const corners = [
    [0, 0],
    [10, 0],
    [10, 12],
    [0, 12],
    [0, 0],
  ] as const;
  const bare = (sub: string): ContextAreaFeature => ({
    ...{ kind: 'area', class: 'building', ref: 'bare', sub },
    rings: [corners.map(([x, y]) => ({ x, y }))],
  });

  it('is told of each value it drew, and of no other', () => {
    const set = { defaultHeightM: 7, roofShapes: { gabled: 1 }, roofPitchDeg: 40 };
    const said = edited({ set, ...reason }, bare('house'));
    expect(said.heightM).toEqual({ value: 7, from: 'rule', reason });
    expect(said.roofShape).toEqual({ value: 'gabled', from: 'rule', reason });
    expect(said.roofPitchDeg).toEqual({ value: 40, from: 'rule', reason });
    expect(said.wallColour).not.toHaveProperty('reason');
  });

  it('is that of the blocks for a block, and of flat roofs for a flat one', () => {
    const houses = { set: { defaultHeightM: 7, roofShapes: { gabled: 1 } }, ...reason };
    expect(edited(houses, bare('apartments')).heightM).not.toHaveProperty('reason');
    const flat = [{ colour: '#aaaaaa', share: 1 }];
    const set = { apartmentRoofShapes: { flat: 1 }, apartmentHeightM: 20, flatRoofColours: flat };
    const said = edited({ set, ...reason }, bare('apartments'));
    expect(said.heightM).toEqual({ value: 20, from: 'rule', reason });
    expect(said.roofShape).toEqual({ value: 'flat', from: 'rule', reason });
    expect(said.roofColour).toEqual({ value: '#aaaaaa', from: 'rule', reason });
  });

  it('is none of a mapped value, nor where a rule was cleared', () => {
    const tall = { ...bare('house'), heightM: 31 };
    expect(edited({ set: { defaultHeightM: 7 }, ...reason }, tall).heightM).toEqual({
      ...{ value: 31, from: 'mapped' },
    });
    const cleared = edited({ clear: ['defaultHeightM', 'wallColours'], ...reason }, bare('house'));
    expect(cleared.heightM).toEqual({ value: 10, from: 'generator' });
    expect(cleared.wallColour).toEqual({ from: 'generator' });
  });
});

describe('a roof whose shape was filled in', () => {
  const square = (x: number, w = 10) => [
    [
      { x, y: 0 },
      { x: x + w, y: 0 },
      { x: x + w, y: 12 },
      { x, y: 12 },
      { x, y: 0 },
    ],
  ];
  const flat = named({ ...plain, roofShapes: { flat: 1 }, apartmentRoofShapes: undefined });
  const gabled = named({ ...plain, roofShapes: { gabled: 1 }, apartmentRoofShapes: undefined });
  /** An outline with one part that says no more of its roof than a colour. */
  const building = (roof?: ContextAreaFeature['roof']): ContextAreaFeature => ({
    ...{ kind: 'area', class: 'building', ref: 'o', heightM: 6, rings: square(0), roof },
    parts: [{ ref: 'p', heightM: 6, rings: square(0), roof: { shape: 'flat', colour: '#334455' } }],
  });
  const shapeOf = (b: ContextAreaFeature, rules: Rules, roofShapeUnmapped: string[]) =>
    explainBuilding(b, rules, { country: 'DE', frame: tile.frame, roofShapeUnmapped }).roofShape;

  it('in a part, is the mapped one of the building, whatever the rules say', () => {
    for (const rules of [flat, gabled, current])
      expect(shapeOf(building({ shape: 'hipped' }), rules, ['p'])).toEqual({
        ...{ value: 'hipped', from: 'mapped' },
      });
  });

  it('is the rules’ where nothing is mapped, and never called mapped', () => {
    const outline = building({ shape: 'flat', colour: '#334455' });
    for (const [b, open] of [
      [building(), ['p']],
      [outline, ['o', 'p']],
      [{ ...outline, parts: undefined }, ['o']],
    ] as const) {
      expect(shapeOf(b, gabled, [...open])).toEqual({ value: 'gabled', from: 'rule' });
      expect(shapeOf(b, flat, [...open])).toEqual({ value: 'flat', from: 'rule' });
      expect(shapeOf(b, current, [...open]).from).toBe('generator');
    }
  });

  it('leaves a mapped part alone, whatever its outline lacks', () => {
    const b = building({ shape: 'flat', colour: '#334455' });
    b.parts![0]!.roof = { shape: 'pyramidal' };
    expect(shapeOf(b, flat, ['o'])).toEqual({ value: 'pyramidal', from: 'mapped' });
    // Mapped as flat, and so not listed.
    b.parts![0]!.roof = { shape: 'flat' };
    expect(shapeOf(b, gabled, ['o'])).toEqual({ value: 'flat', from: 'mapped' });
  });
});
