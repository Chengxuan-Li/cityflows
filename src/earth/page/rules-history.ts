/** The visitor's changes of the rules at one place, to undo and to redo. No page here: rules-wire.ts
 * says what a step is and shows the state it gets back. */
import type { Rules } from '../contract';
import { encodeRules } from '../rules';
import type { RulesState } from './place-rules';
import { sameValues } from './whose';

/** So many steps can be undone. With one more the oldest is forgotten: the way back then ends after
 * it, and the panel's button still leads to the place's own rules. */
export const MOST_STEPS = 100;

/** The rules the panel has controls for, by what a step that changed only this one is called. */
const controls: Record<string, (rules: Rules) => Partial<Rules>> = {
  'house height': ({ defaultHeightM }) => ({ defaultHeightM }),
  'block height': ({ apartmentHeightM, defaultHeightM }) => ({
    apartmentHeightM: apartmentHeightM ?? defaultHeightM,
  }),
  'house roofs': ({ roofShapes }) => ({ roofShapes }),
  'block roofs': ({ apartmentRoofShapes, roofShapes }) => ({
    apartmentRoofShapes: apartmentRoofShapes ?? roofShapes,
  }),
  'roof pitch': ({ roofPitchDeg }) => ({ roofPitchDeg }),
  'roof colours': ({ roofColours, flatRoofColours }) => ({ roofColours, flatRoofColours }),
  'wall colours': ({ wallColours }) => ({ wallColours }),
};

/** What differs between two sets, in a word or two. */
function difference(from: Rules, to: Rules) {
  const all = Object.entries(controls).filter(([, of]) => {
    // Both are given the second height and mix that they may leave out.
    const whole = {
      ...from,
      ...controls['block height']!(from),
      ...controls['block roofs']!(from),
    };
    return !sameValues(whole, { ...whole, ...of(to) });
  });
  return all.length === 1 ? all[0]![0] : 'several rules';
}

/** What the address and the panel tell of a state; not why a rule is as it is. */
const same = (a: RulesState, b: RulesState) =>
  a.origin === b.origin &&
  (a.changed && encodeRules(a.changed)) === (b.changed && encodeRules(b.changed));

export interface Step {
  /** The state to show now. */
  state: RulesState;
  /** What was undone or redone. */
  did: string;
}

/** A history as it goes to the page that opens next in this tab. */
export interface KeptHistory {
  steps: Step[];
  at: number;
}

export class RulesHistory {
  private readonly steps: Step[];
  /** The one on screen. */
  private at = 0;
  /** The one that the last change began with. */
  private from = 0;

  /** `first` is what the place was opened with, `own` its own rules; `kept` goes on from another page's. */
  constructor(
    first: RulesState,
    private readonly own: Rules,
    kept?: KeptHistory,
  ) {
    this.steps = kept?.steps ?? [{ state: first, did: '' }];
    this.from = this.at = kept?.at ?? 0;
  }

  get kept(): KeptHistory {
    return { steps: this.steps, at: this.at };
  }

  get canUndo() {
    return this.at > 0;
  }
  get canRedo() {
    return this.at < this.steps.length - 1;
  }

  /** The state after a change, or, with `more`, after the next bit of the last one: a slider that is
   * dragged on. One that is dragged back to where it was is no step. */
  add(state: RulesState, { more = false, did = '' } = {}) {
    if (!more) this.from = this.at;
    const before = this.steps[this.from]!.state;
    const isStep = !same(before, state);
    // What they say of themselves may be other, such as a rule's reason: the history has what is there.
    if (!isStep) this.steps[this.from]!.state = state;
    if (!isStep && !more) return;
    this.steps.length = this.from + 1;
    if (isStep) {
      const rules = ({ changed = this.own }: RulesState) => changed;
      this.steps.push({ state, did: did || difference(rules(before), rules(state)) });
    }
    if (this.steps.length > MOST_STEPS + 1) {
      this.steps.shift();
      this.from--;
    }
    this.at = this.steps.length - 1;
  }

  undo(): Step | undefined {
    if (!this.canUndo) return;
    const { did } = this.steps[this.at]!;
    return { state: this.go(this.at - 1).state, did };
  }

  redo(): Step | undefined {
    return this.canRedo ? this.go(this.at + 1) : undefined;
  }

  private go(to: number) {
    this.from = this.at = to;
    return this.steps[to]!;
  }
}
