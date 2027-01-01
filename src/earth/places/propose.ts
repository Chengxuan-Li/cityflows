/** Turns a proposal, as a visitor's issue holds it, into entries of a place file. The words of an issue
 * are a stranger's: they are read as data, checked as a place file is, and always begin as proposed. */
import type { RuleEdit, RuleName, Rules } from '../contract';
import { firstObject } from '../invite/answer';
import { valuesOf, validateEdit, validateRules } from '../rules';
import { cleanText, isObject, limits as ruleLimits } from '../rules/validate';
import { move, type Moved } from './move';
import { limits, readPlace } from './read';
import { FORMAT, subjectsOf, type Entry, type LonLat, type Place, type Step } from './types';

export interface Issue {
  number: number;
  /** Who opened it, by their login. */
  login: string;
  body: string;
  url: string;
  /** ISO 8601, the day it was opened. */
  date: string;
}
export type Proposed = { ok: true; entries: Entry[]; notes: string[] } | Failed;
type Failed = { ok: false; errors: string[] };
const failed = (...errors: string[]): Failed => ({ ok: false, errors });

/** What stands after a label, in an issue that the page wrote or that the form made. */
export function fieldOf(body: string, label: string): string | undefined {
  const lines = body.split(/\r?\n/);
  const line = lines.find((one) => one.startsWith(`${label}:`));
  const heading = lines.findIndex((one) => one.trim() === `### ${label}`);
  const below = heading < 0 ? undefined : lines.slice(heading + 1).find((one) => one.trim());
  const text = (line?.slice(label.length + 1) ?? below ?? '').trim().replace(/^`(.*)`$/, '$1');
  return text && text !== '_No response_' && text !== 'not named' ? cleanText(text) : undefined;
}

/** Where the proposal is, and the codes of its country and its part. */
export function spotOf(body: string): { at?: LonLat; country?: string; subdivision?: string } {
  const pair = /^(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(
    fieldOf(body, 'Latitude, longitude') ?? '',
  );
  const codes = fieldOf(body, 'Country and subdivision') ?? '';
  const subdivision = /\b[A-Z]{2}-[A-Z0-9]{1,3}\b/.exec(codes)?.[0];
  const country =
    /\(([A-Z]{2})\)/.exec(codes)?.[1] ?? subdivision?.slice(0, 2) ?? /^[A-Z]{2}$/.exec(codes)?.[0];
  return {
    ...(pair && { at: [Number(pair[2]), Number(pair[1])] as LonLat }),
    ...(country && { country }),
    ...(subdivision && { subdivision }),
  };
}

const names = [
  ...(['defaultHeightM', 'apartmentHeightM', 'roofShapes', 'apartmentRoofShapes'] as const),
  ...(['roofPitchDeg', 'roofColours', 'flatRoofColours', 'wallColours'] as const),
] satisfies RuleName[];
/** What a whole set of rules changes of the region's. */
function editBetween(region: Rules, rules: Rules): RuleEdit {
  const same = (name: RuleName) => JSON.stringify(region[name]) === JSON.stringify(rules[name]);
  const set = Object.fromEntries(
    names.filter((n) => rules[n] !== undefined && !same(n)).map((n) => [n, rules[n]]),
  );
  return { set };
}
/** An edit in parts, each about one subject, as an area's entry has to be. */
function bySubject({ set = {}, clear = [] }: RuleEdit) {
  const parts = new Map<string, Pick<RuleEdit, 'set' | 'clear'>>();
  const part = (name: RuleName) => {
    const [subject] = subjectsOf({ clear: [name] }) as [string];
    return parts.get(subject) ?? parts.set(subject, {}).get(subject)!;
  };
  for (const name of Object.keys(set) as RuleName[])
    Object.assign((part(name).set ??= {}), { [name]: set[name] });
  for (const name of clear) (part(name).clear ??= []).push(name);
  return parts;
}

/** The entries of an issue. It holds an entry of a place file, an edit of the rules, or a whole set of
 * rules; for the last two `area` says for which blocks, since an issue tells only where the view was.
 * `region`: the rules that are drawn there now. */
export function proposalOf(
  issue: Issue,
  region: Rules,
  { area, place }: { area?: LonLat[]; place?: Place } = {},
): Proposed {
  const text = firstObject(issue.body.slice(0, limits.file));
  let json: unknown;
  try {
    json = JSON.parse(text ?? '');
  } catch {
    return failed('The issue holds no JSON object that can be read.');
  }
  if (!isObject(json)) return failed('The issue holds no JSON object.');
  const notes: string[] = [];
  // The name to credit is only claimed; the login is GitHub's, and stands beside it.
  const claimed = fieldOf(issue.body, 'Your name (as it should be credited)');
  const author = claimed
    ? `${claimed.slice(0, 200)} (GitHub: ${issue.login})`
    : `${issue.login} (GitHub)`;
  const common = { author, source: `Proposal ${issue.url}`, licence: 'CC BY 4.0' };
  const log: Step[] = [{ state: 'proposed', by: author, date: issue.date }];
  const historyOf = (id: string, more: object = {}) => ({
    ...{ id, basedOn: null, rejected: [] },
    ...more,
    ...{ state: 'proposed', log },
  });

  if ('affects' in json) {
    const { history, ...said } = json;
    const own = isObject(history) ? history : {};
    if (own.state !== undefined && own.state !== 'proposed')
      notes.push('It called itself something else than proposed; it begins as proposed.');
    const id = typeof own.id === 'string' ? own.id : `issue-${issue.number}`;
    if (said.evidence !== 'estimate' && isObject(said.affects) && 'building' in said.affects)
      notes.push('It claims evidence, and would win over the map: look at the evidence itself.');
    const entry = {
      ...said,
      // What it was made from is the author's to say; who, where and when, the issue's.
      ...{ author, licence: said.licence ?? common.licence },
      source: typeof said.source === 'string' ? `${common.source}. ${said.source}` : common.source,
      date: issue.date,
      history: historyOf(id, {
        ...(own.basedOn !== undefined && { basedOn: own.basedOn }),
        ...(own.rejected !== undefined && { rejected: own.rejected }),
      }),
    };
    return checked([entry], notes, place);
  }

  const isEdit = 'set' in json || 'clear' in json;
  let edit: RuleEdit;
  if (isEdit) {
    const read = validateEdit(json);
    if (!read.ok) return read;
    edit = read.edit;
  } else {
    const read = validateRules(json);
    if (!read.ok) return read;
    if (valuesOf(read.rules) === valuesOf(region))
      return failed('These are the rules that are drawn there already.');
    edit = editBetween(region, read.rules);
  }
  if (!area)
    return failed('An issue tells only where the view was: say for which blocks with an area.');
  const why = edit.why ?? fieldOf(issue.body, 'What they improve, and what you know it from');
  if (!why) notes.push('The issue gives no reason.');
  const known = edit.evidence && edit.evidence !== 'estimate' ? edit.evidence : undefined;
  const url = known && /https:\/\/[^\s"'<>)]{4,500}/.exec(known)?.[0];
  const entries = [...bySubject(edit)].map(([subject, part]) => ({
    ...{ affects: { area }, edit: part },
    why: (why ?? `Proposed in issue ${issue.number} without a reason`).slice(0, limits.text),
    evidence: known ? [{ what: known, ...(url && { url }) }] : 'estimate',
    ...common,
    date: issue.date,
    history: historyOf(`issue-${issue.number}-${subject}`),
  }));
  if (entries.length > 1) notes.push('It is parted, for an entry is about one subject.');
  if (why && why.length > ruleLimits.text)
    notes.push(`Its reason is over ${ruleLimits.text} characters: the building card cuts it.`);
  return checked(entries, notes, place);
}

const within = (ring: readonly LonLat[], point: LonLat) =>
  ([0, 1] as const).every((i) => {
    const along = ring.map((corner) => corner[i]);
    return point[i] >= Math.min(...along) && point[i] <= Math.max(...along);
  });
const pointsOf = ({ affects }: Entry): LonLat[] =>
  'area' in affects
    ? affects.area
    : 'building' in affects
      ? affects.building.outline
      : [affects.junction.at];

/** The entries as a place file's check leaves them, with the entries of `place` above them. */
function checked(entries: unknown[], notes: string[], place?: Place): Proposed {
  const file = {
    ...{ format: FORMAT, name: 'A proposal', area: [] as LonLat[], ...place },
    entries: [...(place?.entries ?? []), ...entries],
  };
  // Without a place there is none yet whose area could be wrong.
  if (!place)
    file.area = [
      [0, 0],
      [0.1, 0],
      [0, 0.1],
    ];
  const read = readPlace(file);
  if (!read.ok) return read;
  const made = read.place.entries.slice(-entries.length);
  const outside = place && made.find((one) => !pointsOf(one).every((p) => within(place.area, p)));
  if (outside) return failed(`${outside.history.id} lies outside ${place.name}.`);
  return { ok: true, entries: made, notes };
}

/** What a person decides about an entry: nobody else does it by this command. */
export function decidedByPerson(
  place: Place,
  id: string,
  to: 'accepted' | 'replaced',
  step: { person: string; date: string; why?: string; for?: string },
): Moved {
  const person = cleanText(step.person);
  if (!person) return { ok: false, reason: 'A person has to decide: give their name.' };
  const { date, why } = step;
  return move(place, id, to, {
    ...{ by: person, person: true as const, date },
    ...(why && { why }),
    ...(step.for && { for: step.for }),
  });
}
