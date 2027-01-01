/** What the building card says of place files: for each value who gave it, and under the values each
 * entry with its reason, its evidence and its terms. */
import type { ContextAreaFeature } from '../../schema/city';
import type { Line } from '../page/building-card';
import type { Decided as DecidedFor, Explained, From } from '../rules/explain';
import { areaRuleOf, type Claim, type Decided, type Part, type Standing } from './decide';
import { hasEvidence, type Entry, type Evidence } from './types';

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
    const evidence = hasEvidence(entry)
      ? (entry.evidence as Evidence[]).map(({ what }) => what).join(' ')
      : 'estimate';
    return {
      layer: layer === 'machine' ? 'mapped' : layer,
      author: entry.author,
      why: entry.why,
      evidence,
    };
  };

const layerWords: Partial<Record<Claim['layer'], string>> = {
  correction: 'this building alone, with evidence',
  exception: 'this building alone, an estimate',
  area: 'area rule',
};
const named = ({ entry, value }: Claim) => `${wordsOf(value)} (${entry!.author})`;

/** The lines with the entries in them, and the entries that had a say. */
export function placeLines(
  lines: readonly Line[],
  said: Explained,
  standing: Standing,
  building: Pick<ContextAreaFeature, 'sub' | 'rings'>,
): { lines: Line[]; entries: Entry[] } {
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
    const { layer, entry, conflict = [], overruled = [], besides } = decided;
    for (const claim of [decided, besides, ...conflict, ...overruled])
      if (claim?.entry) entries.add(claim.entry);
    return {
      ...shown,
      from: [
        entry ? `${layerWords[layer]}: ${entry.author}` : shown.from,
        ...(conflict.length
          ? [`In conflict: ${conflict.map(named).join('; ')}. A person has to decide.`]
          : []),
        ...(besides ? [`With ${layerWords[besides.layer]}: ${named(besides)}`] : []),
        ...overruled.map((claim) => `Not taken: ${named(claim)}`),
      ].join('\n'),
      ...(conflict.length && { conflict: true }),
    };
  });
  return { lines: next, entries: [...entries] };
}

/** One entry for the card. */
export interface Note {
  title: string;
  why: string;
  evidence: 'an estimate' | Evidence[];
  terms: string;
}
export const noteOf = (entry: Entry): Note => ({
  title: [entry.author, entry.date, ...(entry.history.state === 'locked' ? ['locked'] : [])].join(
    ', ',
  ),
  why: entry.why,
  evidence: hasEvidence(entry) ? (entry.evidence as Evidence[]) : 'an estimate',
  terms: [
    `From ${entry.source.replace(/\.$/, '')}. ${entry.licence}.`,
    ...('building' in entry.affects
      ? [
          `Its outline: ${entry.affects.building.outlineSource}, ${entry.affects.building.outlineLicence}.`,
        ]
      : []),
    `Entry ${entry.history.id}.`,
  ].join(' '),
});

/** The notes as the card shows them: the texts are anyone's, and go in as text. */
export function notesOf(entries: readonly Entry[]): HTMLElement[] {
  const line = (className: string, ...children: (Node | string)[]) => {
    const p = document.createElement('p');
    p.className = className;
    p.append(...children);
    return p;
  };
  return entries.map((entry) => {
    const { title, why, evidence, terms } = noteOf(entry);
    const shown =
      evidence === 'an estimate'
        ? [line('', 'An estimate, without evidence.')]
        : evidence.map(({ what, url, credit }) => {
            const link = document.createElement('a');
            if (url) Object.assign(link, { href: url, target: '_blank', rel: 'noopener' });
            link.textContent = what;
            return line('', 'Evidence: ', link, ...(credit ? [` (${credit})`] : []));
          });
    const section = document.createElement('section');
    section.className = 'card-entry';
    section.append(line('card-who', title), line('', why), ...shown, line('card-id', terms));
    return section;
  });
}
