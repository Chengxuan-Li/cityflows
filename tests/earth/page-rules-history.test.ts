import { beforeEach, describe, expect, it } from 'vitest';
import type { Rules } from '../../src/earth/contract';
import type { RulesState } from '../../src/earth/page/place-rules';
import { MOST_STEPS, RulesHistory } from '../../src/earth/page/rules-history';
import { named, plain } from '../../src/earth/rules';
import { rulesFor } from '../../src/earth/rules/regional';

const own = rulesFor('DE', 'DE-BW');
const first: RulesState = { origin: 'place' };
const changed = (values: Partial<Rules>, from = own): RulesState => ({
  changed: named({ ...from, name: `${own.name} (changed)`, ...values }),
  origin: 'place',
});
const high = (defaultHeightM: number) => changed({ defaultHeightM });

let history: RulesHistory;
beforeEach(() => void (history = new RulesHistory(first, own)));
/** All the states on the way to the start, or to the end. */
const all = (way: 'undo' | 'redo') => {
  const states = [];
  for (let step; (step = history[way]());) states.push(step.state);
  return states;
};

describe('the history of the rules', () => {
  it('gives ten mixed changes back one by one, and again', () => {
    const colour = changed({ wallColours: [{ colour: '#336699', share: 1 }] });
    const answer: RulesState = {
      changed: named({ ...plain, name: 'An answer', defaultHeightM: 30 }),
      origin: 'pasted',
      basis: 'Based on: a set',
    };
    const states = [first];
    const add = (state: RulesState, drag: RulesState[] = [], did?: string) => {
      [...drag, state].forEach((bit, i) => history.add(bit, { more: i > 0, did }));
      states.push(state);
    };
    add(high(9), [high(7), high(8)]);
    add(colour);
    add(changed({ roofPitchDeg: 50 }), [changed({ roofPitchDeg: 20 })]);
    add(answer, [], 'pasted rules');
    add({ ...answer, changed: named({ ...answer.changed!, defaultHeightM: 35 }) });
    add(first, [], 'reset');
    add(high(12), [high(20), high(16), high(13)]);
    add(changed({ roofColours: [] }));
    // The panel's own reset, to what it was last given.
    add(first);
    add(answer, [], 'pasted rules');
    expect(states).toHaveLength(11);

    expect([history.canUndo, history.canRedo]).toEqual([true, false]);
    const back = all('undo');
    expect(back).toHaveLength(10);
    back.forEach((state, i) => expect(state).toBe(states[9 - i]));
    expect([history.canUndo, history.canRedo]).toEqual([false, true]);
    all('redo').forEach((state, i) => expect(state).toBe(states[i + 1]));
    expect([history.canUndo, history.canRedo]).toEqual([true, false]);
  });

  it('drops what was undone at a new change', () => {
    for (const height of [7, 8, 9]) history.add(high(height));
    history.undo();
    history.undo();
    history.add(high(20));
    expect(history.canRedo).toBe(false);
    expect(all('undo')).toEqual([high(7), first]);
  });

  it('keeps no step that changes nothing', () => {
    history.add(high(7));
    history.undo();
    // The same rules once more leave the way forward.
    history.add({ ...first });
    expect(history.canRedo).toBe(true);
    // A slider that is dragged away and back to where it was, and then on.
    history.add(high(9));
    history.add(first, { more: true });
    expect([history.canUndo, history.canRedo]).toEqual([false, false]);
    history.add(high(10), { more: true });
    expect(all('undo')).toEqual([first]);
  });

  it('keeps the last reasons given for the same rules, without a step', () => {
    const plainly = high(9);
    const said = { ...plainly, changed: { ...plainly.changed!, reasons: { defaultHeightM: {} } } };
    history.add(plainly);
    history.add(said);
    history.undo();
    expect(history.canUndo).toBe(false);
    expect(history.redo()!.state).toBe(said);
  });

  it('never takes a change after undo for more of the one before', () => {
    history.add(high(7));
    history.add(high(8));
    history.undo();
    history.add(high(9), { more: true });
    expect(all('undo')).toEqual([high(7), first]);
  });

  it('forgets the oldest step when it is full', () => {
    for (let i = 1; i <= MOST_STEPS + 5; i++) {
      history.add(high(i / 2 + 100));
      history.add(high(i / 2), { more: true });
    }
    const back = all('undo');
    expect(back).toHaveLength(MOST_STEPS);
    expect(back.at(-1)).toEqual(high(2.5));
  });

  it('says what a step changed', () => {
    const said = (state: RulesState, did?: string) => {
      history.add(state, { did });
      return history.undo()!.did;
    };
    expect(said(high(20))).toBe('house height');
    expect(said(changed({ apartmentHeightM: 40 }))).toBe('block height');
    expect(said(changed({ roofShapes: { flat: 1 } }))).toBe('house roofs');
    expect(said(changed({ roofPitchDeg: 60 }))).toBe('roof pitch');
    expect(said(changed({ roofColours: [], flatRoofColours: undefined }))).toBe('roof colours');
    expect(said(changed({ wallColours: [] }))).toBe('wall colours');
    expect(said(changed({ wallColours: [], roofPitchDeg: 60 }))).toBe('several rules');
    expect(said(high(20), 'pasted rules')).toBe('pasted rules');
  });

  it('tells the houses from the blocks where one rule was for both', () => {
    const one = named({
      ...own,
      name: 'one',
      apartmentHeightM: undefined,
      apartmentRoofShapes: {},
    });
    delete one.apartmentRoofShapes;
    const of = new RulesHistory(first, one);
    // As the panel does: the second height comes with the first move of either.
    of.add(changed({ defaultHeightM: 20, apartmentHeightM: one.defaultHeightM }, one));
    expect(of.undo()!.did).toBe('house height');
  });
});
