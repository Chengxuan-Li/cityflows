/** What the building card says of place files: for each value who gave it, and under the values each
 * entry with its reason, its evidence and its terms. */
import type { ContextAreaFeature } from '../../schema/city';
import type { Line } from '../page/building-card';
import type { Decided as DecidedFor, Explained, From } from '../rules/explain';
import { areaRuleOf, type Claim, type Decided, type Part, type Standing } from './decide';
import { reviewOf, type Entry, type Model, type Words } from './types';

/** The card's lines, and what each is called in a place file. */
const parts: [line: string, part: Part, said: Exclude<keyof Explained, 'rules'>][] = [
  ['Height', 'height', 'heightM'],
  ['Roof shape', 'roof.shape', 'roofShape'],
  ['Roof pitch', 'roof.height', 'roofPitchDeg'],
  ['Roof colour', 'roof.colour', 'roofColour'],
  ['Wall colour', 'colour', 'wallColour'],
];

/** An entry's value in words. */
function wordsOf(value: unknown): string {
  if (value === undefined) return 'nothing of its own';
  if (typeof value !== 'object' || value === null) return String(value);
  const { heightM, levels } = value as { heightM?: number; levels?: number };
  if (heightM !== undefined || levels !== undefined)
    return [
      heightM !== undefined && `${heightM} m`,
      levels !== undefined && `${levels} ${levels === 1 ? 'storey' : 'storeys'}`,
    ]
      .filter(Boolean)
      .join(', ');
  if (Array.isArray(value)) return value.map(({ colour }: { colour: string }) => colour).join(', ');
  return Object.keys(value).join(', ');
}

/** What decided a value that is drawn: an entry, if one did. */
export function decidedBy(
  standing: Standing,
  part: Part,
  from: From,
  building: Pick<ContextAreaFeature, 'sub' | 'rings'>,
  flat: boolean,
): Decided | undefined {
  const own = standing.values[part];
  if (from === 'mapped') return own;
  const area = from === 'rule' ? areaRuleOf(standing, part, building, flat) : undefined;
  // An entry for the building may have given the value back to the generator.
  return area ?? own;
}

/** The same for the rules' own account of a building (`explainBuilding`). */
export const decidedFor =
  (standing: Standing, building: Pick<ContextAreaFeature, 'sub' | 'rings'>): DecidedFor =>
  (value, from, flat) => {
    const part = parts.find(([, , said]) => said === value)![1];
    const { layer, entry } = decidedBy(standing, part, from, building, flat) ?? {};
    if (!layer || !entry) return undefined;
    const { author, why, evidence } = entry;
    return {
      ...{ layer: layer === 'machine' ? 'mapped' : layer, author },
      ...(why && { why }),
      ...(evidence && { evidence }),
    };
  };

const layerWords: Partial<Record<Claim['layer'], string>> = {
  building: 'this building alone',
  area: 'area rule',
};
const named = ({ entry, value }: Claim) => `${wordsOf(value)} (${entry!.author})`;

/** The lines with the entries in them, and the entries that had a say. */
export function placeLines(
  lines: readonly Line[],
  said: Explained,
  standing: Standing,
  building: Pick<ContextAreaFeature, 'sub' | 'rings'>,
  asModel = false,
): { lines: Line[]; entries: Entry[] } {
  const model = standing.model && modelLine(standing.model, asModel);
  // Nothing of the generated building is seen.
  if (model && asModel) return { lines: [model.line, model.height], entries: model.entries };
  const entries = new Set<Entry>();
  const flat = said.roofShape.value === 'flat';
  const next = lines.map((line): Line => {
    const [, part, key] = parts.find(([name]) => name === line.name) ?? [];
    const { roof } = standing;
    const pitch = roof && part === 'roof.height';
    const from = pitch ? 'rule' : part && said[key!].from;
    const shown: Line = pitch
      ? { ...line, value: `${roof.pitchDeg}°`, from: 'generated' }
      : roof?.eavesM !== undefined && part === 'height'
        ? { ...line, value: `${Number(roof.eavesM.toFixed(1))} m, and the roof on it` }
        : line;
    const decided = part && decidedBy(standing, part, from!, building, flat);
    if (!decided) return shown;
    const { layer, entry, conflict = [], besides } = decided;
    for (const claim of [decided, besides, ...conflict]) if (claim?.entry) entries.add(claim.entry);
    return {
      ...shown,
      from: [
        entry ? `${layerWords[layer]}: ${entry.author}` : shown.from,
        ...(conflict.length
          ? [`In conflict: ${conflict.map(named).join('; ')}. A person has to decide.`]
          : []),
        ...(besides ? [`With another entry: ${named(besides)}`] : []),
        ...(part === 'height' && standing.surveyedM !== undefined
          ? [`The map has ${standing.surveyedM} m, measured.`]
          : []),
      ].join('\n'),
      ...(conflict.length && { conflict: true }),
    };
  });
  return {
    lines: [...(model ? [model.line] : []), ...next],
    entries: [...new Set([...(model?.entries ?? []), ...entries])],
  };
}

function modelLine({ entry, value, conflict = [] }: Decided<Model>, asModel: boolean) {
  const others = conflict.map((claim) => claim.entry!);
  const rivals = others.map(({ author, history }) => `${history.id} (${author})`).join('; ');
  const line: Line = {
    name: 'Model',
    value: asModel ? 'A 3D model of this building' : 'It could not be loaded: this is generated',
    from: [
      `${layerWords.building}: ${entry!.author}`,
      ...(rivals ? [`In conflict: ${rivals}. A person has to decide.`] : []),
    ].join('\n'),
    ...(rivals && { conflict: true as const }),
  };
  const height: Line = { name: 'Height', value: `${value!.heightM} m`, from: 'the model' };
  return { line, height, entries: [entry!, ...others] };
}

/** One entry for the card. */
export interface Note {
  title: string;
  /** Who accepted it. */
  review: string;
  said: [name: string, text: string][];
  terms: string;
}
const saidNames: Record<keyof Words, string> = {
  ...{ why: '', method: 'How', evidence: 'Evidence', confidence: 'How sure' },
};
export function noteOf(entry: Entry): Note {
  const { affects, history } = entry;
  const review = reviewOf(entry);
  const mark = 'building' in affects ? affects.building : undefined;
  return {
    title: [entry.author, entry.date, ...(history.state === 'locked' ? ['locked'] : [])].join(', '),
    review: !review
      ? 'Not reviewed yet.'
      : review.reviewer === 'person'
        ? `Reviewed by ${review.by}.`
        : `Reviewed by an AI alone (${review.by}).`,
    said: (Object.keys(saidNames) as (keyof Words)[]).flatMap((name) => {
      const text = entry[name];
      return text ? [[saidNames[name], text] as [string, string]] : [];
    }),
    terms: [
      `From ${entry.source.replace(/\.$/, '')}. ${entry.licence}.`,
      ...(mark?.outline ? [`Its outline: ${mark.outlineSource}, ${mark.outlineLicence}.`] : []),
      `Entry ${history.id}.`,
    ].join(' '),
  };
}

/** A text with its web addresses as links. */
function linked(text: string): (Node | string)[] {
  return text.split(/(https:\/\/[^\s"'<>)\]]{4,500}[^\s"'<>)\].,;:])/).map((part, i) => {
    if (i % 2 === 0) return part;
    const link = document.createElement('a');
    Object.assign(link, { href: part, target: '_blank', rel: 'noopener', textContent: part });
    return link;
  });
}

/** The notes as the card shows them: the texts are anyone's, and go in as text. */
export function notesOf(entries: readonly Entry[]): HTMLElement[] {
  const line = (className: string, ...children: (Node | string)[]) => {
    const p = document.createElement('p');
    p.className = className;
    p.append(...children);
    return p;
  };
  return entries.map((entry) => {
    const { title, review, said, terms } = noteOf(entry);
    const section = document.createElement('section');
    section.className = 'card-entry';
    section.append(
      line('card-who', title),
      line('', review),
      ...said.map(([name, text]) => line('', ...(name ? [`${name}: `] : []), ...linked(text))),
      line('card-id', ...linked(terms)),
    );
    return section;
  });
}
