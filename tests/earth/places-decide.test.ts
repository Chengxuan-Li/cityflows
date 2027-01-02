import { describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { changedBetween } from '../../src/earth/contract';
import { applyPlaces } from '../../src/earth/places/apply';
import { decide, flagsOf, standingOf, type Claim } from '../../src/earth/places/decide';
import { rulesByBuilding } from '../../src/earth/places/ruled';
import { ruledBuildings } from '../../src/earth/rules/apply';
import { rulesFor } from '../../src/earth/rules/regional';
import { heightTo } from '../../src/render/building-height';
import type { ContextAreaFeature } from '../../src/schema/city';
import { pictureHash } from './freiburg-tile';
import { street } from './made-up';
import { area, box, made, one, place } from './places-made-up';

const rules = rulesFor('DE', 'DE-BW');
const tile = {
  ...made,
  features: street.map((f) => ({ ...f, ref: `made:${f.ref}` })),
};
const after = (...entries: Parameters<typeof place>) => applyPlaces(tile, [place(...entries)]);
const building = (applied: ReturnType<typeof after>, ref: string) =>
  applied.tile.features.find((f) => f.ref === `made:${ref}`) as ContextAreaFeature;
const changed = (...entries: Parameters<typeof place>) => {
  const [was, is] = [buildTile(tile, rules), buildTile(after(...entries).tile, rules)];
  return was.ids.filter((_, i) => was.drawn[i] !== is.drawn[i]).map((id) => id.slice(5));
};

describe('who wins', () => {
  const entry = one('x', 'a', { set: { heightM: 9 } });
  const claims: Claim<number>[] = [
    { layer: 'generator', value: 1 },
    { layer: 'region', value: 2 },
    { layer: 'area', value: 3, entry },
    { layer: 'machine', value: 4 },
    { layer: 'mapped', value: 5 },
    { layer: 'building', value: 6, entry },
  ];
  it('goes down the order, whatever order the claims come in', () => {
    for (let n = claims.length; n; n--) {
      const some = claims.slice(0, n);
      expect(decide(some)?.value).toBe(n);
      expect(decide([...some].reverse())?.value).toBe(n);
    }
    expect(decide([])).toBeUndefined();
  });

  it('an accepted entry for a building wins over the map, however sure it is of itself', () => {
    const applied = after(one('h', 'b', { set: { heightM: 20 } }, { confidence: 'A guess' }));
    expect(building(applied, 'b').heightM).toBe(20);
  });

  it('flags what contradicts a measured height or another entry, for the reviewer', () => {
    const flags = (...entries: Parameters<typeof place>) => {
      const standing = after(...entries).standings.get('made:b')!;
      return flagsOf(standing).join('; ');
    };
    // The map has 14 m and 4 storeys for `b`.
    expect(flags(one('h', 'b', { set: { heightM: 15 } }))).toBe('');
    expect(flags(one('h', 'b', { set: { heightM: 20 } }))).toMatch(/h says .*20.*14 m, measured/);
    expect(flags(one('s', 'b', { set: { levels: 4 } }))).toBe('');
    expect(flags(one('s', 'b', { set: { levels: 1 } }))).toMatch(/14 m, measured/);
    const roofs = ['gabled', 'hipped'] as const;
    const two = roofs.map((shape) => one(shape, 'b', { set: { roof: { shape } } }));
    expect(flags(...two)).toMatch(/roof\.shape: gabled says .*hipped says/);
  });

  it('a height that a machine estimated wins over an area’s, as a mapped one does', () => {
    const source = 'Microsoft ML Buildings';
    const estimated = (from: string, more: Partial<ContextAreaFeature> = {}) => ({
      ...tile,
      features: tile.features.map((f) =>
        f.ref === 'made:b'
          ? { ...f, levels: undefined, sources: { heightM: { source: from } }, ...more }
          : f,
      ) as typeof tile.features,
    });
    const guess = one('g', 'b', { set: { levels: 2 } });
    const rule = area('h', { set: { defaultHeightM: 5 } });
    const heightIn = (on: typeof tile, ...entries: Parameters<typeof place>) => {
      const applied = applyPlaces(on, [place(...entries)]);
      const { heightM, levels } = building(applied, 'b');
      return [heightM, levels, applied.standings.get('made:b')!.values.height?.layer];
    };
    expect(heightIn(estimated(source), guess)).toEqual([undefined, 2, 'building']);
    expect(heightIn(estimated(source), rule)).toEqual([14, undefined, 'machine']);
    // Given back to the map, it is the machine's again and no more than that.
    const back = one('c', 'b', { clear: ['heightM'] });
    expect(heightIn(estimated(source), back)).toEqual([14, undefined, 'machine']);
    // With storeys that somebody mapped, it is the map's.
    expect(heightIn(estimated(source, { levels: 4 }), rule)).toEqual([14, 4, 'mapped']);
  });

  it('storeys counted on a photo win over a mapped height, and are not lost beside it', () => {
    const b = building(after(one('s', 'b', { set: { levels: 2 } })), 'b');
    expect(b).toMatchObject({ levels: 2 });
    expect(b).not.toHaveProperty('heightM');
    // The other way round the map's storeys stay, for the windows.
    const tall = building(after(one('s', 'b', { set: { heightM: 13 } })), 'b');
    expect(tall).toMatchObject({ heightM: 13, levels: 4 });
  });

  it('puts metres that one entry guessed beside the storeys that another counted', () => {
    const counted = one('s', 'b', { set: { levels: 2, roof: { shape: 'gabled' } } });
    const set = { heightM: 9.5, roof: { heightM: 3 } };
    const guess = one('h', 'b', { set });
    for (const order of [
      [counted, guess],
      [guess, counted],
    ]) {
      const applied = after(...order);
      expect(building(applied, 'b')).toMatchObject({
        ...{ heightM: 9.5, levels: 2, roof: { shape: 'gabled', heightM: 3 } },
      });
      const { height } = applied.standings.get('made:b')!.values;
      expect(height).toMatchObject({ layer: 'building', besides: { layer: 'building' } });
      expect(height!.conflict).toBeUndefined();
    }
    // What it says otherwise is in conflict.
    const other = one('o', 'b', { set: { levels: 3, heightM: 12 } });
    const { height } = after(counted, other).standings.get('made:b')!.values;
    expect(height).toMatchObject({ value: { heightM: 12, levels: 2 }, conflict: [{}] });
  });

  it('keeps both of two that differ, draws the one that was accepted first, and says so', () => {
    const [first, second] = [
      one('r1', 'a', { set: { roof: { shape: 'gabled' } } }, { accepted: '2027-01-02' }),
      one('r2', 'a', { set: { roof: { shape: 'mansard' } } }, { accepted: '2027-01-05' }),
    ];
    for (const entries of [
      [first, second],
      [second, first],
    ] as const) {
      const applied = after(...entries);
      expect(building(applied, 'a').roof?.shape).toBe('gabled');
      const shape = applied.standings.get('made:a')!.values['roof.shape']!;
      expect(shape.entry?.history.id).toBe('r1');
      expect(shape.conflict?.map(({ entry }) => entry?.history.id)).toEqual(['r2']);
    }
    // The same said twice is no conflict, nor are two different fields.
    const agreed = after(first, one('r3', 'a', { set: { roof: { shape: 'gabled' } } }));
    expect(agreed.standings.get('made:a')!.values['roof.shape']).not.toHaveProperty('conflict');
    const apart = after(first, one('r4', 'a', { set: { colour: '#aabbcc' } }));
    for (const value of Object.values(apart.standings.get('made:a')!.values))
      expect(value).not.toHaveProperty('conflict');
  });

  it('draws no entry that is only proposed, or was replaced', () => {
    const edit = { set: { heightM: 30 } };
    for (const state of ['proposed', 'replaced'] as const)
      expect(after(one('p', 'a', edit, { state })).tile).toBe(tile);
    expect(building(after(one('p', 'a', edit, { state: 'locked' })), 'a').heightM).toBe(30);
  });

  it('gives a cleared field back to the map, else to the generator, over every rule', () => {
    const roofs = area('roofs', { set: { roofShapes: { mansard: 1 }, roofPitchDeg: 50 } });
    const clear = one('c', 'a', { clear: ['roof.shape', 'heightM'] });
    const applied = after(roofs, clear);
    const own = rulesByBuilding(applied.tile, rules)('made:a');
    expect(own).toMatchObject({ roofShapes: {}, apartmentRoofShapes: {}, roofPitchDeg: 50 });
    expect(own.defaultHeightM).toBe(10);
    // `b` has a mapped height, and keeps it.
    expect(building(after(one('c', 'b', { clear: ['heightM'] })), 'b').heightM).toBe(14);
  });
});

describe('an area', () => {
  it('changes the buildings within it and no other', () => {
    const walls = { set: { wallColours: [{ colour: '#224466', share: 1 }] } };
    // `a`, `b` and `c` stand in the box, `d` has its middle outside.
    expect(changed(area('walls', walls, { where: box(-5, -5, 75, 20) }))).toEqual(['a', 'b', 'c']);
  });

  it('lets through only what its filter does', () => {
    const edit = { set: { wallColours: [{ colour: '#224466', share: 1 }] } };
    const reached = (only: object) => [...after(area('f', edit, { only })).standings.keys()].sort();
    expect(reached({ kinds: ['office'] })).toEqual(['made:d']);
    expect(reached({ groundM2: [0, 130] })).toEqual(['made:a', 'made:b', 'made:c']);
    // By the map's height; what has none is not let through.
    expect(reached({ heightM: [13, 20] })).toEqual(['made:b', 'made:d']);
    expect(reached({ kinds: ['untagged'], heightM: [13, 20] })).toEqual(['made:b']);
  });

  it('leaves a building its own entries when its rule is revised', () => {
    const own = one('own', 'a', { set: { colour: '#aa3311', roof: { shape: 'hipped' } } });
    const rule = (colour: string) =>
      area('rule', { set: { wallColours: [{ colour, share: 1 }], roofShapes: { gabled: 1 } } });
    const [v1, v2] = ['#224466', '#99aa55'].map((colour) => after(rule(colour), own));
    expect(building(v1!, 'a')).toEqual(building(v2!, 'a'));
    const [one1, two] = [v1!, v2!].map(({ tile }) => buildTile(tile, rules));
    const followed = one1!.ids.filter((_, i) => one1!.drawn[i] !== two!.drawn[i]);
    expect(followed).toContain('made:c');
    expect(followed).not.toContain('made:a');
  });

  it('is in conflict with another area for a building in both, for the same rule alone', () => {
    const [a, b] = [30, 45].map((roofPitchDeg, i) =>
      area(`p${i}`, { set: { roofPitchDeg } }, { accepted: `2027-01-0${i + 2}` }),
    );
    const standing = after(a!, b!).standings.get('made:a')!;
    expect(standing.rules.roofPitchDeg).toMatchObject({ value: 30, conflict: [{ value: 45 }] });
    const c = area('c', { set: { roofColours: [] } });
    expect(after(a!, c).standings.get('made:a')!.rules.roofPitchDeg).not.toHaveProperty('conflict');
  });
});

describe('the tile that is built', () => {
  it('is the same to the byte without entries, and the one that was given is never changed', () => {
    const before = structuredClone(tile);
    const applied = after(one('h', 'b', { set: { heightM: 20, roof: { colour: '#883322' } } }));
    expect(tile).toEqual(before);
    expect(pictureHash(buildTile(after().tile, rules))).toBe(pictureHash(buildTile(tile, rules)));
    expect(changedBetween(buildTile(tile, rules), buildTile(applied.tile, rules))).toBe(1);
  });

  it('with one edit for every building is what the edited rules give', () => {
    const edit = { set: { roofPitchDeg: 50, wallColours: [{ colour: '#224466', share: 1 }] } };
    const all = { ...tile, edits: [{ edit, refs: tile.features.map(({ ref }) => ref!) }] };
    const edited = rulesByBuilding(all, rules)('made:a');
    expect(pictureHash(buildTile(all, rules))).toBe(pictureHash(buildTile(tile, edited)));
  });

  it('puts a given roof on a machine’s height, at the area’s pitch, as a made-up one stands', () => {
    const from = (source: string) => ({
      ...tile,
      features: tile.features.map((f) =>
        f.ref === 'made:b' ? { ...f, levels: undefined, sources: { heightM: { source } } } : f,
      ) as typeof tile.features,
    });
    const gable = one('r', 'b', { set: { roof: { shape: 'gabled' } } });
    const pitch = area('p', { set: { roofPitchDeg: 45 } });
    const drawn = (source: string, ...entries: Parameters<typeof place>) => {
      const { heightM, levels, roof } = building(
        applyPlaces(from(source), [place(...entries)]),
        'b',
      );
      return { heightM, levels, rise: roof?.heightM };
    };
    // `b` is 11 by 10 m: at 45 degrees its roof is 5 m high.
    const machine = drawn('Microsoft ML Buildings', gable, pitch);
    expect(machine.heightM).toBeCloseTo(19);
    expect(machine.rise).toBeCloseTo(5);
    expect(drawn('Microsoft ML Buildings', gable).rise).toBeCloseTo(3.5);
    // A measured height holds the roof; storeys have it on top by themselves.
    expect(drawn('USGS Lidar', gable, pitch)).toMatchObject({ heightM: 14, rise: undefined });
    const counted = drawn('USGS Lidar', one('s', 'b', { set: { levels: 2 } }), gable, pitch);
    expect(counted).toMatchObject({ heightM: undefined, levels: 2 });
    expect(counted.rise).toBeCloseTo(5);
  });

  it('takes a height that an entry gives to the ridge, also where a machine’s stood before', () => {
    const machines = {
      ...tile,
      features: tile.features.map((f) =>
        f.ref === 'made:b'
          ? { ...f, roof: undefined, sources: { heightM: { source: 'Microsoft ML Buildings' } } }
          : f,
      ) as typeof tile.features,
    };
    const reaches = (...entries: Parameters<typeof place>) => {
      const applied = applyPlaces(machines, [place(...entries)]);
      const [drawn] = ruledBuildings([building(applied, 'b')], rules);
      return heightTo(drawn!);
    };
    expect(reaches()).toBeUndefined();
    expect(reaches(one('h', 'b', { set: { heightM: 12 } }))).toBe('ridge');
  });

  it('leaves the roof shape open where an entry gives a roof only a colour', () => {
    const applied = after(one('c', 'a', { set: { roof: { colour: '#883322' } } }));
    expect(applied.tile.roofShapeUnmapped).toEqual(['made:a']);
    const shaped = after(one('c', 'a', { set: { roof: { shape: 'flat' } } }));
    expect(shaped.tile.roofShapeUnmapped).toBeUndefined();
  });
});

it('a shape that was only filled in is no claim of the map', () => {
  const roofed = { ...street[0]!, roof: { shape: 'flat' as const, colour: '#111111' } };
  expect(standingOf(roofed, [], true).values['roof.shape']).toBeUndefined();
  expect(standingOf(roofed, [], false).values['roof.shape']?.layer).toBe('mapped');
});
