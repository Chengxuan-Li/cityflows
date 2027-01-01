import { describe, expect, it } from 'vitest';
import type { RuleEdit, RuleName, Rules } from '../../src/earth/contract';
import {
  applyEdit,
  current,
  decodeRules,
  encodeRules,
  limits,
  named,
  plain,
  validateEdit,
  validateRules,
  valuesOf,
} from '../../src/earth/rules';
import { rulesFor } from '../../src/earth/rules/regional';
import { buildingSeed } from '../../src/render/lighting';
import { lookOf, ruledRoof } from '../../src/render3d/building-look';

const ours = rulesFor('DE', 'DE-BW');
/** Rules whose blocks and flat roofs follow the houses and the sloping roofs. */
const oneForAll = named({
  ...current,
  name: 'One for all',
  defaultHeightM: 7,
  roofShapes: { gabled: 1 },
  roofColours: [{ colour: '#884433', share: 1 }],
});
const errorsOf = (json: unknown) => {
  const read = validateEdit(json);
  return read.ok ? [] : read.errors;
};
const editOf = (json: unknown): RuleEdit => {
  const read = validateEdit(json);
  if (!read.ok) throw new Error(read.errors.join(' '));
  return read.edit;
};

/** An edit that sets each field, and what it sets. */
const sets: Required<NonNullable<RuleEdit['set']>> = {
  defaultHeightM: 5,
  apartmentHeightM: 21,
  roofShapes: { hipped: 1 },
  apartmentRoofShapes: { flat: 1 },
  roofPitchDeg: 38,
  roofColours: [{ colour: '#334455', share: 1 }],
  flatRoofColours: [{ colour: '#999999', share: 1 }],
  wallColours: [{ colour: '#eeddcc', share: 1 }],
};
const fields = Object.keys(sets) as RuleName[];

describe('an edit of the rules', () => {
  it('of the roofs leaves the walls alone, and all else it does not name', () => {
    const before = structuredClone(ours);
    const after = applyEdit(ours, { set: { roofPitchDeg: 38, roofShapes: { hipped: 1 } } });
    expect(after).toMatchObject({
      ...{ wallColours: ours.wallColours, roofColours: ours.roofColours },
      ...{ defaultHeightM: ours.defaultHeightM, apartmentRoofShapes: ours.apartmentRoofShapes },
      ...{ roofPitchDeg: 38, roofShapes: { hipped: 1 } },
    });
    expect(after.version).not.toBe(ours.version);
    // Undo is to go back to the rules from before: they are as they were.
    expect(ours).toEqual(before);
  });

  it('gives a cleared field back to the generator', () => {
    const after = applyEdit(ours, { clear: ['wallColours', 'roofPitchDeg', 'apartmentHeightM'] });
    expect(after).toMatchObject({ wallColours: [], roofPitchDeg: 0, apartmentHeightM: 10 });
    expect(after.roofColours).toEqual(ours.roofColours);
    const all = applyEdit(oneForAll, { clear: fields });
    expect(lookOf(all)).toBeUndefined();
  });

  it('of the houses leaves the blocks as they were, where one rule was for both', () => {
    const after = applyEdit(oneForAll, {
      set: { defaultHeightM: 4, roofShapes: { flat: 1 }, roofColours: sets.roofColours },
    });
    expect(after).toMatchObject({
      ...{ apartmentHeightM: 7, apartmentRoofShapes: { gabled: 1 } },
      flatRoofColours: oneForAll.roofColours,
    });
  });

  it('gives the same in either order, for any two fields, set or cleared', () => {
    const edits = fields.flatMap((field): [RuleName, RuleEdit][] => [
      [field, { set: { [field]: sets[field] }, why: `set ${field}` }],
      [field, { clear: [field], why: `clear ${field}` }],
    ]);
    for (const start of [current, plain, ours, oneForAll])
      for (const [a, first] of edits)
        for (const [b, second] of edits)
          if (a !== b)
            expect(
              applyEdit(applyEdit(start, first), second),
              JSON.stringify([first, second]),
            ).toEqual(applyEdit(applyEdit(start, second), first));
  });

  it('replaces a list as a whole', () => {
    const roofColours = [{ colour: '#112233', share: 1 }];
    expect(applyEdit(ours, { set: { roofColours } }).roofColours).toEqual(roofColours);
  });

  it('keeps the reason of each field until the field is changed again', () => {
    const one = applyEdit(ours, {
      ...{ set: { roofPitchDeg: 38, wallColours: sets.wallColours } },
      ...{ why: 'Steep slate roofs', evidence: 'estimate' },
    });
    const said = { why: 'Steep slate roofs', evidence: 'estimate' };
    expect(one.reasons).toEqual({ roofPitchDeg: said, wallColours: said });
    const two = applyEdit(one, { clear: ['wallColours'], why: 'Too mixed' });
    expect(two.reasons).toEqual({ roofPitchDeg: said, wallColours: { why: 'Too mixed' } });
    expect(applyEdit(two, { set: { roofPitchDeg: 30 } }).reasons).not.toHaveProperty(
      'roofPitchDeg',
    );
    // A reason is no part of what is drawn.
    expect(named({ ...one, reasons: undefined }).version).toBe(one.version);
  });

  it('says that the rules were changed, once, and keeps what they were made from', () => {
    const once = applyEdit(ours, { set: { roofPitchDeg: 38 } });
    const twice = applyEdit(once, { set: { defaultHeightM: 4 } });
    expect([once.name, twice.name]).toEqual(Array(2).fill(`${ours.name} (changed)`));
    expect(twice).toMatchObject({ source: ours.source, licence: ours.licence });
    expect(applyEdit(ours, { set: { roofPitchDeg: ours.roofPitchDeg } }).name).toBe(ours.name);
  });

  it('survives a link, whatever it cleared', () => {
    for (const field of fields)
      for (const edit of [{ clear: [field] }, { set: { [field]: sets[field] } }]) {
        const after = applyEdit(oneForAll, edit);
        expect(valuesOf(decodeRules(encodeRules(after))!), JSON.stringify(edit)).toBe(
          valuesOf(after),
        );
      }
  });

  it('can leave flat roofs to the generator while sloping ones have a colour', () => {
    const look = lookOf(applyEdit(oneForAll, { clear: ['flatRoofColours'] }));
    const seed = buildingSeed({ rings: [[{ x: 1, y: 2 }]] } as never);
    expect(ruledRoof(look, true, seed)).toBeUndefined();
    expect(ruledRoof(look, false, seed)).toBe(0x884433);
  });
});

describe('an edit from outside', () => {
  it('is read as it was meant', () => {
    const edit = {
      ...{ set: { roofPitchDeg: 38 }, clear: ['wallColours'] },
      ...{ why: 'Steep slate roofs on most houses', evidence: 'estimate' },
    };
    expect(editOf(edit)).toEqual(edit);
    expect(editOf(JSON.stringify(edit))).toEqual(edit);
    // A colour may be a bare text, as in a file of rules.
    expect(editOf({ set: { wallColours: ['#AABBCC'] } }).set).toEqual({
      wallColours: [{ colour: '#aabbcc', share: 1 }],
    });
    expect(editOf({ clear: ['wallColours'], why: 'a\u202eb\nc' }).why).toBe('a b c');
  });

  it('takes an empty list as the generator’s own', () => {
    const edit = editOf({ set: { roofColours: [], flatRoofColours: [], roofShapes: {} } });
    expect(edit.set).toEqual({ roofColours: [], flatRoofColours: [], roofShapes: {} });
  });

  it.each<[string, unknown]>([
    ['text', 'alert(1)'],
    ['a list', []],
    ['nothing', null],
    ['no change', { why: 'x' }],
    ['an empty change', { set: {}, clear: [] }],
    ['a rule beside the set', { set: { roofPitchDeg: 3 }, defaultHeightM: 5 }],
    ['an unknown field', { set: { roofPitchDeg: 3 }, script: 'x' }],
    ['an unknown rule', { set: { chimneys: 3 } }],
    ['a name among the rules', { set: { roofPitchDeg: 3, name: 'x' } }],
    ['a hidden prototype', '{"set": {"__proto__": {"a": 1}, "roofPitchDeg": 3}}'],
    ['a prototype beside it', '{"__proto__": {"a": 1}, "set": {"roofPitchDeg": 3}}'],
    ['a set that is no object', { set: [3] }],
    ['a height over the limit', { set: { defaultHeightM: limits.heightM[1] + 1 } }],
    ['a height as text', { set: { defaultHeightM: '10' } }],
    ['a colour that is CSS', { set: { wallColours: ['url(//x)'] } }],
    ['a clear that is no list', { clear: 'wallColours' }],
    ['an unknown rule to clear', { clear: ['constructor'] }],
    ['a rule both set and cleared', { set: { roofPitchDeg: 3 }, clear: ['roofPitchDeg'] }],
    ['a long reason', { clear: ['wallColours'], why: 'x'.repeat(limits.text + 1) }],
    ['a reason that is no text', { clear: ['wallColours'], evidence: 3 }],
    ['a long file', `{"why":"${'x'.repeat(limits.file)}"}`],
  ])('is refused with a reason: %s', (_, edit) => {
    expect(errorsOf(edit).join(' ')).toMatch(/\w/);
  });
});

describe('what was there before edits', () => {
  it('an old answer goes on as a whole set: what it leaves out is the generator’s', () => {
    const read = validateRules({ roofPitchDeg: 40, flatRoofColours: [] }) as { rules: Rules };
    expect(read.rules).toEqual(
      named({ ...current, name: 'Unnamed rules', roofPitchDeg: 40 } satisfies Rules),
    );
  });

  it('old links look the same', () => {
    // As links were written before; an empty fifth part is no colour for flat roofs of their own.
    const link = 'r~6~12~f0.5g0.33_f1~25~8c6f60-9a8478*0.5~~e8e2d6~Mine';
    const rules = decodeRules(link)!;
    expect(rules).toEqual(
      named({
        ...{ name: 'Mine', defaultHeightM: 6, apartmentHeightM: 12 },
        ...{ roofShapes: { flat: 0.5, gabled: 0.33 }, apartmentRoofShapes: { flat: 1 } },
        roofPitchDeg: 25,
        roofColours: [
          { colour: '#8c6f60', share: 1 },
          { colour: '#9a8478', share: 0.5 },
        ],
        wallColours: [{ colour: '#e8e2d6', share: 1 }],
      }),
    );
    expect(rules.version).toBe('185thzf128hnqr');
    expect(encodeRules(rules)).toBe(link);
  });
});
