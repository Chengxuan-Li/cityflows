import { beforeAll, describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { changedBetween, type Rules, type TileFeatures } from '../../src/earth/contract';
import { current, named, plain } from '../../src/earth/rules';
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
  // The hashes of proto/earth 670fc025, before the generators read any rules.
  it.each([
    ['light', '2a175077baf54133e58098d089e29cf95ad7c95212949deb96b01c05c3ef40c9'],
    ['town', '17106f93749f544d51ae826246eefcdc49d942785a149999dcd8830ce6fa4a4d'],
    ['full', '23fcc354f316ca7570f1f3d70d3f1b2c60fffa0a4d9ae3fd113e0671bcea839e'],
  ] as const)('`current` draws the buildings of before, to the byte (%s)', (detail, hash) => {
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
