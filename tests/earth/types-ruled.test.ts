/** What a type gives a building before it is drawn, and who wins over it (docs/building-types.md). */
import { describe, expect, it } from 'vitest';
import type { Rules, TileFeatures } from '../../src/earth/contract';
import { linesOf } from '../../src/earth/page/building-card';
import {
  applyArea,
  decodeRules,
  encodeRules,
  named,
  plain,
  withChanged,
  withoutTypes,
} from '../../src/earth/rules';
import { applyEdit } from '../../src/earth/rules/edit';
import { ruledBuildings } from '../../src/earth/rules/apply';
import { explainBuilding } from '../../src/earth/rules/explain';
import { rulesFor } from '../../src/earth/rules/regional';
import { typeNamesAt } from '../../src/earth/types/here';
import { typeNamed, type BuildingFacts, type TypedBuilding } from '../../src/earth/types';
import { heightTo } from '../../src/render/building-height';
import { lookOf } from '../../src/render3d/building-look';
import { buildContext, type RoofSource } from '../../src/render3d/context';
import { guessedRoof } from '../../src/render3d/guessed-roofs';
import { themeLayout } from '../../src/render3d/themes';

const facts: BuildingFacts = {
  ...{ areaM2: 208, widthM: 12.5, lengthM: 26.5, fills: 0.63, touches: 0.65, sidesDeg: 158 },
  ...{ built: 0.6, lon: 2.370268, lat: 48.862936 },
};
const rings = [
  [
    ...[
      { x: 0, y: 0 },
      { x: 12.5, y: 0 },
      { x: 12.5, y: 16.6 },
      { x: 0, y: 16.6 },
      { x: 0, y: 0 },
    ],
  ],
];
/** The Paris building of the first worked example, and one of Kanazawa. */
const paris = (values: Partial<TypedBuilding> = {}): TypedBuilding => ({
  ...{ kind: 'area', class: 'building', rings, facts },
  ...{ ref: 'overture:building/29a2e566-77cc-4f4c-99b7-85c1dabe9f78', ...values },
});
const ruled = (building: TypedBuilding, rules: Rules = plain) =>
  ruledBuildings([building], rules)[0]! as TypedBuilding;
const france = rulesFor('FR', 'FR-IDF');

describe('the type of a building', () => {
  it('is written on it, and is the one the rules already find there', () => {
    expect(ruled(paris()).type).toMatch(/^paris-/);
    expect(ruled(paris({ type: 'nyc-loft' })).type).toBe('nyc-loft');
    expect(typeNamed(ruled(paris({ type: 'gone' })).type)?.id).toMatch(/^paris-/);
  });
  it('is the same whatever is beside the building', () => {
    const once = ruled(paris());
    expect(ruled(once).type).toBe(once.type);
    expect(ruledBuildings([paris({ ref: 'other' }), paris()], plain)[1]).toEqual(once);
  });
  it('is for homes, shops, offices and what is not known, and for nothing else', () => {
    for (const sub of [undefined, 'yes', 'house', 'apartments', 'retail', 'office', 'hotel'])
      expect(ruled(paris({ sub })).type, sub).toBeDefined();
    for (const sub of [
      ...['religious', 'church', 'entertainment', 'education', 'school', 'civic', 'medical'],
      ...['transportation', 'industrial', 'agricultural', 'military', 'service', 'garage', 'roof'],
    ])
      expect(ruled(paris({ sub })).type, sub).toBeUndefined();
  });
  it('is none where the rules ask for none, outside the places, and for a church', () => {
    const away = { ...facts, lat: 10 };
    for (const [building, rules] of [
      [paris(), { ...plain, types: 'none' }],
      [paris({ facts: away }), plain],
      [paris({ sub: 'church' }), plain],
    ] as [TypedBuilding, Rules][]) {
      const one = ruled(building, rules);
      expect('type' in one).toBe(false);
      // As it was before there were types.
      const bare = { ...building, facts: undefined };
      expect({ ...one, facts: undefined }).toEqual(ruledBuildings([bare], rules)[0]);
    }
  });
});

describe('its height', () => {
  const like = (type: string, more: Partial<TypedBuilding> = {}) => ruled(paris({ type, ...more }));
  const { facade } = typeNamed('paris-haussmann')!;

  it('stays where it is surveyed or was worked out by a machine', () => {
    const sources = { heightM: { source: 'Microsoft ML Buildings' } };
    for (const more of [
      { heightM: 17.3 },
      { heightM: 17.3, levels: 4 },
      { heightM: 9.1, sources },
    ]) {
      const [typed, before] = [
        like('paris-haussmann', more),
        ruled(paris({ type: 'paris-haussmann', ...more }), { ...plain, types: 'none' }),
      ];
      expect(typed.heightM).toBe(more.heightM);
      expect(heightTo(typed)).toBe(heightTo(before));
    }
  });
  it('comes from the mapped floors with the storey of the type, to the eaves', () => {
    for (const levels of [2, 3, 5, 6, 8]) {
      const one = like('paris-haussmann', { levels });
      expect(one.heightM).toBeCloseTo(5.4 + (levels - 2) * 3.1 + 0.3);
      expect(one.levels).toBe(levels);
      // The drawing finds the same floors in it.
      if (levels > 2)
        expect(themeLayout(facade, one.heightM!, levels, false).storeys).toBe(levels - 2);
    }
    expect(like('paris-haussmann', { levels: 1 }).heightM).toBeCloseTo(3.1);
  });
  it('comes from the floors of the type where nothing is mapped', () => {
    const one = like('paris-haussmann');
    expect([15, 18.1, 21.2].some((heightM) => Math.abs(one.heightM! - heightM) < 0.01)).toBe(true);
    // Nobody mapped them.
    expect(one.levels).toBeUndefined();
  });
  it('is that of a place where the place has floors of its own', () => {
    // No type of Paris fits so large a building of one floor but the last, which has its own there.
    const seen = new Set<number>();
    for (let i = 0; i < 60; i++) {
      const one = ruled(paris({ ref: `${i}`, facts: { ...facts, areaM2: 30, touches: 0 } }));
      if (one.type === 'paris-court') seen.add(Math.round(one.heightM! * 10) / 10);
    }
    expect([...seen].sort()).toEqual([3.7, 6.5, 9.3]);
  });
  it('of a part keeps what is mapped for it', () => {
    const parts = [
      { ref: 'p', rings, heightM: 30 },
      { ref: 'q', rings, levels: 5 },
    ];
    const one = like('paris-haussmann', { parts });
    expect(one.parts!.map(({ heightM }) => heightM)).toEqual([30, expect.closeTo(15)]);
    expect(one.type).toBe('paris-haussmann');
  });
});

describe('the roof', () => {
  const rules = named({ ...plain, roofShapes: { gabled: 1 }, apartmentRoofShapes: { gabled: 1 } });
  const roof = { shape: 'gabled' } as const;
  it.each([
    ['nothing mapped', {}],
    ['mapped floors', { levels: 6 }],
    ['a mapped roof', { roof }],
    ['mapped floors and a mapped roof', { levels: 6, roof }],
  ] as [string, Partial<TypedBuilding>][])(
    'stands on walls of the height of the type, with %s',
    (_, more) => {
      const one = ruled(paris({ type: 'paris-haussmann', ...more }), rules);
      const { roofs, detailedBuildings } = buildContext(
        [one],
        ...([undefined, false, undefined, undefined, false, 'tile', false, false] as const),
        lookOf(rules),
      );
      detailedBuildings.dispose();
      const [source] = roofs as RoofSource[];
      expect(source!.wallM).toBeCloseTo(one.heightM!);
      const guessed = guessedRoof(source!, 'tile')?.built.roof;
      guessed?.computeBoundingBox();
      if (!more.roof) expect(guessed!.boundingBox!.min.y).toBeCloseTo(one.heightM!, 0);
      expect(guessed?.boundingBox!.max.y ?? source!.topM).toBeGreaterThan(one.heightM! + 2);
      expect(guessed?.boundingBox!.max.y ?? source!.topM).toBeLessThan(one.heightM! + 8);
    },
  );
});

describe('the ridge of a type that has it along the street', () => {
  const machiya = (more: Partial<TypedBuilding> = {}) =>
    ruled(paris({ type: 'kanazawa-machiya', ...more }));
  it('falls along the walls between the neighbours', () => {
    expect(machiya().roof).toMatchObject({ directionDeg: 158, unmapped: true });
  });
  it('is left alone where it is mapped, and where the building stands by itself', () => {
    const roof = { shape: 'gabled', directionDeg: 20 } as const;
    expect(machiya({ roof }).roof).toEqual(roof);
    expect(machiya({ roof: { shape: 'gabled' } }).roof).toEqual({
      ...{ shape: 'gabled', directionDeg: 158 },
    });
    const alone = { ...facts };
    delete alone.sidesDeg;
    expect(machiya({ facts: alone }).roof).toBeUndefined();
    expect(ruled(paris({ type: 'paris-haussmann' })).roof).toBeUndefined();
  });
});

describe('who wins', () => {
  const changedBy = (set: Partial<Rules>) => withChanged(applyEdit(france, { set }), france);

  it('has the rules that differ from the region’s own as changed', () => {
    expect(withChanged(france, france).changed).toBeUndefined();
    expect(changedBy({ roofPitchDeg: 61 }).changed).toEqual(['roofPitchDeg']);
    expect(changedBy({ wallColours: [{ colour: '#ff0000', share: 1 }] }).changed).toEqual([
      'wallColours',
    ]);
    // Put back to the region's value, it is no change.
    const back = applyEdit(changedBy({ roofPitchDeg: 61 }), {
      set: { roofPitchDeg: france.roofPitchDeg },
    });
    expect(withChanged(back, france).changed).toBeUndefined();
  });

  it('gives a height that the visitor changed before that of the type, and no other', () => {
    const house = paris({ sub: 'house', type: 'paris-house' }),
      flats = paris({ sub: 'apartments', type: 'paris-haussmann' });
    const rules = changedBy({ defaultHeightM: 9 });
    expect(ruled(house, rules).heightM).toBe(9);
    expect(ruled(flats, rules).heightM).toBe(ruled(flats, france).heightM);
    expect(ruled(flats, changedBy({ apartmentHeightM: 33 })).heightM).toBe(33);
    // And still not before what is mapped.
    expect(ruled({ ...house, levels: 2 }, rules).heightM).toBeCloseTo(6.2);
  });

  it('gives an area’s rule before the type, and the visitor’s before the area’s', () => {
    const edit = { set: { roofPitchDeg: 12, defaultHeightM: 4 }, clear: [] };
    const area = applyArea(france, edit);
    expect([...area.changed!].sort()).toEqual(['defaultHeightM', 'roofPitchDeg']);
    const both = applyArea(changedBy({ roofPitchDeg: 61 }), edit);
    expect([both.roofPitchDeg, both.defaultHeightM]).toEqual([61, 4]);
    expect([...both.changed!].sort()).toEqual(['defaultHeightM', 'roofPitchDeg']);
    const same = changedBy({ roofPitchDeg: 61 });
    expect(applyArea(same, { set: { roofPitchDeg: 12 } })).toBe(same);
  });
});

describe('a link from before there were types', () => {
  // As the page wrote it on 2026-12-31 in Freiburg, after one step of the pitch in the panel.
  const old =
    'r~5.7~11.4~f0.07s0.02g0.83h0.07_f0.25s0.03g0.62h0.1~38~a5492f*0.37-3d3f43*0.23-7a3b2a*0.17-6b4a3a*0.16-8c8c88*0.07~8c8c88*0.38-3d3f43*0.21-6f7f55*0.19-a5492f*0.12-7a3b2a*0.05-6b4a3a*0.04~f2efe6*0.45-e8dcc0*0.25-ead9a0*0.12-d6d6d2*0.1-d9b36c*0.08';

  it('keeps the visitor’s edit, as the one rule that differs from the region’s own', () => {
    const rules = decodeRules(old)!;
    expect(rules.changed).toBeUndefined();
    const known = withChanged(rules, rulesFor('DE', 'DE-BW'));
    expect(known.changed).toEqual(['roofPitchDeg']);
    expect(known.roofPitchDeg).toBe(38);
  });
  it('is still written as it was: a list of changes is never in a link', () => {
    const rules = withChanged(decodeRules(old)!, rulesFor('DE', 'DE-BW'));
    expect(encodeRules(rules)).toBe(encodeRules(decodeRules(old)!));
  });
  it('has the types, and one can say that it has none', () => {
    const none = withoutTypes(decodeRules(old)!);
    expect(decodeRules(encodeRules(none))).toEqual(none);
    expect(decodeRules(encodeRules(withoutTypes(france)))).toEqual(withoutTypes(france));
    expect(decodeRules(encodeRules(withoutTypes(plain)))?.types).toBe('none');
    expect(decodeRules(encodeRules(france))).toEqual(france);
  });
});

describe('the types of a place', () => {
  it('are named for the text for an agent, where there are any', () => {
    expect(typeNamesAt({ lon: 2.35, lat: 48.86 })).toContain('Haussmann block');
    expect(typeNamesAt({ lon: 7.85, lat: 47.99 })).toEqual([]);
  });
});

describe('the card', () => {
  const tile = { country: 'FR', frame: { lon: 2.37, lat: 48.86 } } as Pick<
    TileFeatures,
    'country' | 'frame'
  >;
  const said = (more: Partial<TypedBuilding> = {}, rules = france) =>
    explainBuilding(paris({ type: 'paris-haussmann', ...more }), rules, tile);

  it('names the type, and says so of each value that it gave', () => {
    const { type, heightM, roofShape, wallColour } = said();
    expect(type).toEqual({ id: 'paris-haussmann', name: 'Haussmann block' });
    for (const one of [heightM, roofShape, wallColour]) expect(one.from).toBe('type');
    expect(heightM.by).toMatchObject({ layer: 'type' });
  });
  it('does not say so of what is mapped or what the visitor changed', () => {
    expect(said({ heightM: 20 }).heightM).toMatchObject({ value: 20, from: 'mapped' });
    expect(said({ colour: '#aabbcc' }).wallColour.from).toBe('mapped');
    const set = { apartmentHeightM: 30, wallColours: [{ colour: '#ff0000', share: 1 }] };
    const changed = said({ sub: 'apartments' }, withChanged(applyEdit(france, { set }), france));
    expect(changed.heightM).toMatchObject({ value: 30, from: 'rule' });
    expect(changed.wallColour.from).not.toBe('type');
  });
  it('has floors that are mapped as mapped, whatever a floor measures', () => {
    expect(said({ levels: 6 }).heightM.from).toBe('mapped');
  });
  it('says nothing of types where there are none', () => {
    const without = said({}, withoutTypes(france));
    expect(without).not.toHaveProperty('type');
    expect(without.heightM.from).toBe('rule');
  });
  it('shows it', () => {
    const building = paris({ type: 'paris-haussmann' });
    const lines = linesOf(explainBuilding(building, france, tile), building, 'France');
    expect(lines[0]).toEqual({
      name: 'Type',
      value: 'Haussmann block',
      from: 'guessed from the map',
    });
    expect(lines[1]).toMatchObject({ name: 'Height', from: 'type: Haussmann block' });
  });
});
