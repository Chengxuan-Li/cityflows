/** An entry's way from a proposal to what is drawn. Pure: each step gives a new place. */
import { isArea, type AreaEntry, type Entry, type Place, type State, type Step } from './types';

export type Moved = { ok: true; place: Place } | { ok: false; reason: string };

/** How often an entry was turned back to a state it had been in before: taken out again after it was
 * accepted, or taken in again after it was replaced. */
export const reversals = ({ history: { log } }: Entry) =>
  log.filter(({ state }, i) => state !== 'locked' && log.slice(0, i).some((s) => s.state === state))
    .length;

/** From each state, where it may go without a person. */
const ways: Record<State, readonly State[]> = {
  proposed: ['accepted', 'replaced'],
  accepted: ['replaced'],
  replaced: ['accepted'],
  locked: [],
};

const rulesOf = ({ edit: { set = {}, clear = [] } }: AreaEntry) => [...Object.keys(set), ...clear];

/** Moves an entry on. A second reversal is not done: it locks the entry as it was drawn, until a
 * person decides. A person may do all but skip the log and accept what they made. */
export function move(
  place: Place,
  id: string,
  to: Exclude<State, 'proposed' | 'locked'>,
  step: Omit<Step, 'state' | 'reviewer'> & {
    reviewer: NonNullable<Step['reviewer']>;
    /** The entry that takes its place. */
    for?: string;
  },
): Moved {
  const { for: successor, ...said } = step;
  const entry = place.entries.find(({ history }) => history.id === id);
  if (!entry) return { ok: false, reason: `There is no entry "${id}".` };
  const { state } = entry.history;
  const last = entry.history.log.at(-1)!;
  if (said.date < last.date) return { ok: false, reason: 'The day is before the last step.' };
  const as = (state: State): Moved => ({
    ok: true,
    place: {
      ...place,
      entries: place.entries.map((one) =>
        one === entry
          ? ({
              ...one,
              history: {
                ...one.history,
                state,
                log: [...one.history.log, { state, ...said }],
              },
            } as Entry)
          : one,
      ),
    },
  });
  if (to === 'accepted' && said.by === entry.author)
    return { ok: false, reason: 'Who made an entry does not accept it.' };
  if (said.reviewer === 'person')
    return state === to ? { ok: false, reason: `It is ${to} already.` } : as(to);
  // Else the card could show a person's word on what an AI decided after them.
  if (last.reviewer === 'person')
    return { ok: false, reason: 'A person decided it last: a person has to decide.' };
  if (!ways[state].includes(to))
    return {
      ok: false,
      reason:
        state === 'locked' ? 'It is locked: a person has to decide.' : `It is ${state}, not ${to}.`,
    };
  if (to === 'replaced' && state === 'accepted' && said.by !== entry.author) {
    // Else whoever comes second could end a conflict by taking the other entry away.
    const next = place.entries.find(({ history }) => history.id === successor);
    const revises =
      isArea(entry) &&
      next &&
      isArea(next) &&
      next.history.basedOn === id &&
      rulesOf(entry).every((rule) => rulesOf(next).includes(rule));
    if (!revises)
      return {
        ok: false,
        reason:
          'Only a person, its author, or a revision of an area rule that says something of all its rules replaces what is accepted.',
      };
  }
  const again = entry.history.log.some((s) => s.state === to);
  return as(again && reversals(entry) >= 1 ? 'locked' : to);
}
