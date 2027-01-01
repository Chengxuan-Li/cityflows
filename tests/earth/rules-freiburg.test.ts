import { beforeAll, describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { changedBetween, type Rules, type TileFeatures } from '../../src/earth/contract';
import { current, named, plain } from '../../src/earth/rules';
import { ruledBuildings } from '../../src/earth/rules/apply';
import { isBlock, outlineM2, ruleHeightM } from '../../src/render/building-height';
import { storeysM } from '../../src/render3d/building-look';
import { facadeLayout } from '../../src/render3d/facade-style';
import type { ContextAreaFeature } from '../../src/schema/city';
import { freiburgTile, pictureHash } from './freiburg-tile';

let tile: TileFeatures;
beforeAll(async () => void (tile = await freiburgTile()));

const with_ = (values: Partial<Rules>) => named({ ...current, ...values });
const light = (rules: Rules, features = tile) => buildTile(features, rules, { detail: 'light' });
const areas = () => tile.features.filter((f): f is ContextAreaFeature => f.kind === 'area');
const only = (keep: (f: ContextAreaFeature) => boolean): TileFeatures => ({
  ...tile,
  features: areas().filter((f) => f.class !== 'building' || keep(f)),
});

describe('rules on Freiburg', () => {
  // Pinned anew since proto/earth 670fc025, before the generators read any rules, and not for any
  // rule: `town` and `full` when their walls and roofs went to the app's building shader; `light` for
  // its colours, which are now what that shader shows from afar, and its windows, which a small shader
  // draws; `town` once more when the pipes and edgings on roofs were left to `full`; all three when
  // small buildings and offices were no longer drawn all of glass, and when corners whose normals
  // differ by rounding became one; all three when rule heights came to end at the eaves of mapped roofs
  // and mapped heights at the ridges of guessed ones (rules-heights.test.ts). With the shader a vertex's colour is the generator's own, of which
  // it reads only how warm a roof is.
  it.each([
    ['light', 'c00748c0535a5d046a088282c80156109306eec52cb595834c7c90cbe78f2572'],
    ['town', '3b357d97d19e5b158135dfc9bfe1f56710b57e9c5d6fea8ee7bc39e331abf9da'],
    ['full', '35479e8456a16b9a0a825311c279b2bea43d1c87a7187cf21a7dfe85d38b97ad'],
  ] as const)('`current` draws the buildings as pinned, to the byte (%s)', (detail, hash) => {
    expect(pictureHash(buildTile(tile, current, { detail }))).toBe(hash);
  });

  it('draws the same twice, and each building alike whatever stands in the tile with it', () => {
    const whole = light(plain);
    expect(pictureHash(light(plain))).toBe(pictureHash(whole));
    // How new a building looks is guessed from its surroundings too, which differ here: most, not all,
    // of the buildings that are left when every second one is taken out are drawn as before.
    const rules = with_({ roofShapes: { gabled: 1, hipped: 1 }, wallColours: plain.wallColours });
    const ids = new Set(light(rules).ids.filter((_, i) => i % 2));
    const some = light(
      rules,
      only((f) => ids.has(f.ref!)),
    );
    const all = light(rules);
    const place = new Map(all.ids.map((id, i) => [id, i]));
    const same = some.ids.filter((id, i) => some.drawn[i] === all.drawn[place.get(id)!]).length;
    expect(same / some.ids.length).toBeGreaterThan(0.75);
  });

  it('leaves alone what the map gives', () => {
    const mapped = only(
      (f) =>
        !f.parts?.length &&
        (f.heightM ?? f.levels) !== undefined &&
        !!f.roof?.shape &&
        !!(f.colour ?? f.material) &&
        !!(f.roof.colour ?? f.roof.material),
    );
    expect(mapped.features.filter((f) => f.class === 'building').length).toBeGreaterThan(5);
    const loud = with_({
      ...{ defaultHeightM: 30, roofPitchDeg: 60, roofShapes: { pyramidal: 1 } },
      wallColours: [{ colour: '#ff0000', share: 1 }],
      roofColours: [{ colour: '#00ff00', share: 1 }],
    });
    const changed = changedBetween(light(current, mapped), light(loud, mapped));
    expect(changed).toBe(0);
  });

  it('redraws few buildings when a share moves a little, and none for a new name', () => {
    const shares = (gabled: number) =>
      with_({ roofShapes: { flat: 0.5 - gabled, gabled, hipped: 0.5 } });
    const [a, b] = [light(shares(0.3)), light(shares(0.35))];
    const moved = changedBetween(a, b);
    expect(moved).toBeGreaterThan(0);
    expect(moved / a.ids.length).toBeLessThan(0.08);
    expect(named({ ...plain, name: 'mine' }).version).toBe(plain.version);
    expect(with_({ defaultHeightM: 11 }).version).not.toBe(current.version);
  });

  it('gives blocks and houses each their own roofs', () => {
    const pitched = with_({ roofShapes: { gabled: 1 } });
    const flats = with_({ roofShapes: { gabled: 1 }, apartmentRoofShapes: { flat: 1 } });
    const [a, b] = [light(pitched), light(flats)];
    const moved = new Set(a.ids.filter((_, i) => a.drawn[i] !== b.drawn[i]));
    expect(moved.size).toBeGreaterThan(50);
    // Of buildings in one piece, none that counts as a house.
    const houses = areas().filter(
      (f) => f.class === 'building' && !f.parts?.length && !isBlock(f.sub, outlineM2(f.rings)),
    );
    expect(houses.length).toBeGreaterThan(500);
    expect(houses.filter((f) => moved.has(f.ref!))).toEqual([]);
  });

  it('draws whole storeys: a mean between one and two is some of each', () => {
    const houses = areas().filter(
      (f) =>
        f.class === 'building' &&
        !f.parts?.length &&
        !isBlock(f.sub, outlineM2(f.rings)) &&
        ruleHeightM(f, current) !== undefined,
    );
    const heights = (defaultHeightM: number) =>
      ruledBuildings(houses, with_({ defaultHeightM })).map(({ heightM }) => heightM!);
    expect(heights(5).length).toBeGreaterThan(50);
    expect(new Set(heights(5).map((m) => m.toFixed(1)))).toEqual(new Set(['3.1', '5.9']));
    const mean = heights(5).reduce((a, b) => a + b, 0) / heights(5).length;
    expect(Math.abs(mean - 5)).toBeLessThan(0.2);
    // Who has two keeps them as the mean goes up.
    expect(heights(5.4).every((m, i) => m >= heights(5)[i]!)).toBe(true);
    expect(new Set(heights(2))).toEqual(new Set([storeysM(1)]));
    expect(new Set(heights(7.3))).toEqual(new Set([7.3]));
    for (const n of [1, 2])
      expect(facadeLayout(storeysM(n), undefined, false, 3, 0).storeys).toBe(n);
  });

  it.each([
    ['height', { defaultHeightM: 6 }],
    ['roof shape', { roofShapes: { flat: 1 } }],
    ['roof pitch', { roofPitchDeg: 15 }],
    ['roof colour', { roofColours: [{ colour: '#335577', share: 1 }] }],
    ['wall colour', { wallColours: [{ colour: '#335577', share: 1 }] }],
  ] as [string, Partial<Rules>][])('each rule reaches the buildings: %s', (_, values) => {
    const share = changedBetween(light(current), light(with_(values))) / 2778;
    expect(share).toBeGreaterThan(0.2);
  });
});
