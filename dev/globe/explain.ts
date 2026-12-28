// Prototype (not for main): where each of a building's drawn values comes from. For one building,
// every property with its candidate values, the source of each, the one that is drawn, and why the
// others are not.
//
// The candidates stand in the order in which sheets.ts resolves them:
//   1. patches, a later one before an earlier (patches.ts: by date, then by file id);
//   2. the map's fact;
//   3. the rules of the sheets, a region's setting in place of the world's. A height: the floors
//      times the storey height, then the height of an outbuilding, then the default height. A roof
//      shape: flat from a footprint up, then a draw by shares;
//   4. the default: what the generator does where nothing states a value.
// The first is drawn, with two exceptions, where the first are listed and not used: floors the map
// gives beside a height (sheets.ts leaves them out), and what a flat roof cannot have where a patch
// made the roof flat (assemble.ts).
//
// The order is not written down again here: `resolve` is asked, then asked again without the value
// that won, until nothing is left. No DOM.
import { storeyM } from '../../src/render3d/roofs';
import { withFlatRoof } from './assemble';
import type { BuildingFacts, MapSource } from './overture';
import type { Section } from './panel';
import type { PatchHeader, PatchValues, PlacedPatch } from './patches';
import {
  resolve,
  sheetVersion,
  type Property,
  type Resolved,
  type Scope,
  type Sheet,
  type Why,
} from './sheets';

type Value = string | number;

/** What the map says of itself: Overture's attribute, and the dataset Overture had it from. */
export interface MapOrigin extends Partial<Omit<MapSource, 'property'>> {
  attribute: string;
}

export interface PatchOrigin extends PatchHeader {
  evidence?: string;
  confidence?: number;
}

export interface RuleOrigin {
  /** The sheet's name: `world`, or the region's. */
  sheet: string;
  scope: 'world' | 'region';
  rule: Property;
  /** What the sheet sets the rule to. */
  setting: Sheet[Property];
  /** Of the sheet's rules (`sheetVersion`). */
  version: string;
}

export interface DefaultOrigin {
  /** What the code does, in words. */
  note: string;
}

export type Candidate = {
  /** Null where the generator chooses the value and this file does not know it. */
  value: Value | null;
  /** The value as a person reads it. */
  text: string;
  /** Whether this is the one that is drawn. */
  won: boolean;
  /** Why it is not drawn, where it is not. */
  lost?: string;
} & (
  | { kind: 'map'; origin: MapOrigin }
  | { kind: 'patch'; origin: PatchOrigin }
  | { kind: 'rule'; origin: RuleOrigin }
  | { kind: 'default'; origin: DefaultOrigin }
);

export interface ExplainedProperty {
  /** The value drawn, and its kind: those of the candidate that won. A height worked out from
   * floors is that of the walls, with the roof on top. */
  value: Value | null;
  text: string;
  unit?: 'm' | 'degrees';
  from: Candidate['kind'];
  candidates: Candidate[];
}

/** What only the map states, listed where it does. */
type MapOnly = 'roofMaterial' | 'roofOrientation' | 'roofDirection' | 'minHeight';

export interface Explanation {
  ref: string;
  name?: string;
  /** The building's class or subtype. */
  sub?: string;
  /** Of the footprint. */
  areaM2: number;
  /** `world`, or the region it lies in. */
  scope: string;
  /** Where the outline comes from. */
  source?: Omit<MapSource, 'property'>;
  properties: Record<keyof PatchValues, ExplainedProperty> &
    Partial<Record<MapOnly, ExplainedProperty>>;
}

interface Row {
  label: string;
  fact: Exclude<keyof BuildingFacts, 'sources'>;
  /** Overture's name. */
  attribute: string;
  unit?: 'm' | 'degrees';
  /** What is drawn where nothing states the value. */
  note: string;
}

const rows: Record<keyof PatchValues | MapOnly, Row> = {
  height: { label: 'Height', fact: 'heightM', attribute: 'height', unit: 'm', note: '' },
  levels: {
    label: 'Floors',
    fact: 'levels',
    attribute: 'num_floors',
    note: 'the generator fits rows of windows to the height of the walls',
  },
  roofShape: { label: 'Roof', fact: 'roofShape', attribute: 'roof_shape', note: '' },
  roofHeight: {
    label: 'Roof height',
    fact: 'roofHeightM',
    attribute: 'roof_height',
    unit: 'm',
    note: 'the generator takes it from the shape of the roof and the width of the building',
  },
  roofColour: {
    label: 'Roof colour',
    fact: 'roofColour',
    attribute: 'roof_color',
    note: 'the generator chooses it, by the roof material where one is given',
  },
  wallColour: {
    label: 'Wall colour',
    fact: 'colour',
    attribute: 'facade_color',
    note: 'the generator chooses it, by the wall material where one is given',
  },
  wallMaterial: {
    label: 'Wall material',
    fact: 'material',
    attribute: 'facade_material',
    note: 'the generator chooses it by the kind of building, its size, its place and its id',
  },
  roofMaterial: {
    label: 'Roof material',
    fact: 'roofMaterial',
    attribute: 'roof_material',
    note: 'the generator chooses it',
  },
  roofOrientation: {
    label: 'Ridge',
    fact: 'roofOrientation',
    attribute: 'roof_orientation',
    note: 'the ridge runs along the building',
  },
  roofDirection: {
    label: 'Roof direction',
    fact: 'roofDirectionDeg',
    attribute: 'roof_direction',
    unit: 'degrees',
    note: 'the roof follows the outline',
  },
  minHeight: {
    label: 'Starts at',
    fact: 'minHeightM',
    attribute: 'min_height',
    unit: 'm',
    note: 'the building starts at the ground',
  },
};

const patchable = [
  'height',
  'levels',
  'roofShape',
  'roofHeight',
  'roofColour',
  'wallColour',
  'wallMaterial',
] as const satisfies readonly (keyof PatchValues)[];
const mapOnly = [
  'roofMaterial',
  'roofOrientation',
  'roofDirection',
  'minHeight',
] as const satisfies readonly MapOnly[];

const show = (value: Value, unit: Row['unit']) =>
  unit && typeof value === 'number'
    ? `${Math.round(value * 10) / 10}${unit === 'm' ? ' m' : '°'}`
    : String(value);

const without = <T extends object>(object: T, key: keyof T): T => {
  const rest = { ...object };
  delete rest[key];
  return rest;
};

/** The source of one of the map's values: the one named for its attribute, else the feature's. */
function mapOrigin({ sources = [] }: BuildingFacts, attribute: string): MapOrigin {
  const found =
    sources.find(({ property }) => property === attribute) ??
    sources.find(({ property }) => !property);
  return { attribute, ...(found && without(found, 'property')) };
}

function ruleOrigin({ sheets, sheet, region }: Scope, rule: Property): RuleOrigin {
  const own = region !== undefined ? sheets.region?.sheet : undefined;
  const regional = own?.[rule] !== undefined;
  return {
    sheet: regional ? region! : 'world',
    scope: regional ? 'region' : 'world',
    rule,
    setting: sheet[rule],
    version: sheetVersion(regional ? own : sheets.world),
  };
}

/** What `resolve` is asked with. */
interface Asked {
  facts: BuildingFacts;
  scope: Scope;
  patches: readonly PlacedPatch[];
}

/** The same question without what gave the answer; nothing where no other rule is left. */
function next(asked: Asked, key: keyof PatchValues, why: Why): Asked | undefined {
  const { facts, scope, patches } = asked;
  if (why.source === 'patch') {
    const at = patches.findLastIndex(({ set }) => set[key] !== undefined);
    return {
      ...asked,
      patches: patches.map((patch, i) =>
        i === at ? { ...patch, set: without(patch.set, key) } : patch,
      ),
    };
  }
  if (why.source === 'mapped') return { ...asked, facts: without(facts, rows[key].fact) };
  switch (why.rule) {
    case 'storey.height':
      return {
        ...asked,
        facts: without(facts, 'levels'),
        patches: patches.map((patch) => ({ ...patch, set: without(patch.set, 'levels') })),
      };
    case 'height.outbuilding':
      return { ...asked, facts: without(facts, 'sub') };
    case 'roof.flat-above-m2':
      return {
        ...asked,
        scope: { ...scope, sheet: { ...scope.sheet, 'roof.flat-above-m2': Infinity } },
      };
    default:
      return undefined;
  }
}

/** The answer for one property: its value, and the record of where it comes from. A value of the
 * map that no patch competes with has no record of its own but for the height and the roof. */
function answer(
  key: keyof PatchValues,
  { facts }: Asked,
  resolved: Resolved,
): { value: Value; why: Why } | undefined {
  const why = resolved.why[key === 'roofShape' ? 'roof' : key];
  let value: Value | undefined;
  if (key === 'height') {
    // From floors, `levels` counts them in the builder's storeys.
    const { heightM, levels = 0 } = resolved;
    value = heightM ?? Math.round(levels * storeyM * 100) / 100;
  } else if (key === 'levels') {
    if (why?.source === 'patch') value = Number(why.value);
    else if (resolved.levels !== undefined) value = facts.levels;
  } else value = resolved[key === 'roofHeight' ? 'roofHeightM' : key];
  if (value === undefined) return undefined;
  return { value, why: why ?? { value: show(value, rows[key].unit), source: 'mapped' } };
}

function candidateOf({ value, why }: { value: Value; why: Why }, scope: Scope): Candidate {
  const said = { value, text: why.value, won: false };
  if (why.source === 'patch') {
    const { file, ...own } = why.patch!;
    return { kind: 'patch', ...said, origin: { ...file, ...own } };
  }
  // The one rule with no scope: `resolve` itself makes an outbuilding's roof flat.
  if (!why.rule || why.scope === undefined)
    return { kind: 'default', ...said, origin: { note: 'an outbuilding has a flat roof' } };
  return { kind: 'rule', ...said, origin: ruleOrigin(scope, why.rule) };
}

/** Why a candidate is not drawn where another is. */
function lostTo(winner: Candidate, loser: Candidate): string {
  if (loser.kind === 'default') return 'used only where nothing gives a value';
  if (winner.kind === 'patch')
    return {
      patch: 'a later patch sets this property too',
      map: 'a patch wins over the map for the properties it sets',
      rule: 'a patch sets this property, and a rule fills only what is left open',
    }[loser.kind];
  if (winner.kind === 'map') return 'a mapped value is never changed by a rule';
  if (winner.kind === 'default') return winner.origin.note;
  const { rule, setting } = winner.origin;
  if (rule === 'storey.height') return 'the floors are known, and they give the height';
  if (rule === 'roof.flat-above-m2')
    return `a footprint of ${String(setting)} m² or more has a flat roof`;
  return 'an outbuilding has a height of its own';
}

/** The candidates as one property. `unused` says why none but the default is drawn, where that is
 * so. */
function property(
  { unit, note }: Row,
  candidates: Candidate[],
  unused?: string,
): ExplainedProperty {
  if (note) {
    const origin = { note };
    candidates.push({ kind: 'default', value: null, text: 'not stated', won: false, origin });
  }
  const winner = unused === undefined ? candidates[0]! : candidates.at(-1)!;
  winner.won = true;
  for (const candidate of candidates)
    if (!candidate.won)
      candidate.lost =
        candidate.kind === 'default'
          ? lostTo(winner, candidate)
          : (unused ?? lostTo(winner, candidate));
  const { value, text, kind: from } = winner;
  return { value, text, ...(unit && { unit }), from, candidates };
}

/** Where a building's values come from. The arguments are those `resolve` was drawn with: the map's
 * own facts, the ref, the footprint and the scope at the middle of the building's box. `patches`
 * may be a tile's whole list (`PatchSet.at`).
 *
 * It explains the values the generator is given. What it makes of them is not told here: a colour
 * is muted, and a pitched roof that does not fit its outline is built flat. */
export function explain(
  facts: BuildingFacts,
  ref: string,
  areaM2: number,
  scope: Scope,
  patches: readonly PlacedPatch[] = [],
): Explanation {
  const object = ref.replace(/#\d+$/, '');
  const first: Asked = { facts, scope, patches: patches.filter((patch) => patch.ref === object) };
  const ask = ({ facts, scope, patches }: Asked) => resolve(facts, ref, areaM2, scope, patches);
  const drawn = ask(first);
  // As assemble.ts draws it.
  const madeFlat = drawn.why.roof.source === 'patch' && drawn.roofShape === 'flat';
  const kept = madeFlat ? withFlatRoof(facts) : facts;

  const mapCandidate = (key: keyof typeof rows, value: Value): Candidate => ({
    kind: 'map',
    value,
    text: show(value, rows[key].unit),
    won: false,
    origin: mapOrigin(facts, rows[key].attribute),
  });
  const properties: Partial<Explanation['properties']> = {};
  for (const key of patchable) {
    const candidates: Candidate[] = [];
    let asked: Asked | undefined = first;
    while (asked) {
      const found = answer(key, asked, ask(asked));
      if (!found) break;
      candidates.push(
        found.why.source === 'mapped' ? mapCandidate(key, found.value) : candidateOf(found, scope),
      );
      asked = next(asked, key, found.why);
    }
    let unused: string | undefined;
    if (
      key === 'levels' &&
      facts.levels !== undefined &&
      !candidates.some((c) => c.kind === 'map')
    ) {
      if (!candidates.length)
        unused = 'the map gives a height too, and its floors are not used beside it';
      candidates.push(mapCandidate(key, facts.levels));
    }
    if (key === 'roofHeight' && madeFlat && candidates.length)
      unused = 'a patch made the roof flat, and a flat roof has no height';
    properties[key] = property(rows[key], candidates, unused);
  }
  for (const key of mapOnly) {
    const { fact } = rows[key];
    const value = facts[fact];
    if (value === undefined) continue;
    const unused =
      kept[fact] === undefined
        ? 'a patch made the roof flat, and this belongs on a pitched one'
        : undefined;
    properties[key] = property(rows[key], [mapCandidate(key, value)], unused);
  }

  const whole = facts.sources?.find(({ property }) => !property);
  return {
    ref,
    ...(facts.name && { name: facts.name }),
    ...(facts.sub && { sub: facts.sub }),
    areaM2: Math.round(areaM2 * 10) / 10,
    scope: scope.region ?? 'world',
    ...(whole && { source: whole }),
    properties: properties as Explanation['properties'],
  };
}

/** What the section shows: an explanation, and what else is known of the picked building. */
export interface Picked {
  explanation: Explanation;
  /** Overture's id. */
  gers?: string;
  /** When the map's object was last edited. */
  updated?: string;
  /** How many parts it is mapped in. */
  parts?: number;
  /** The tile that draws it. */
  tile?: string;
}

/** Text from the map or a patch file, safe between tags and in an attribute. panel.ts has the same
 * as `esc`; importing it would load the page's near detail with this file, in a worker too. */
const esc = (text: unknown) =>
  String(text).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const sourceText = ({ dataset, record, confidence }: Partial<MapSource>) =>
  [
    dataset ?? 'dataset not known',
    record,
    confidence !== undefined && `confidence ${Math.round(confidence * 100) / 100}`,
  ]
    .filter(Boolean)
    .join(', ');

/** A candidate's origin in a few words; `patchHtml` has the rest of a patch's. */
function originText(candidate: Candidate): string {
  switch (candidate.kind) {
    case 'map':
      return `mapped: ${sourceText(candidate.origin)}`;
    case 'patch':
      return `patch “${candidate.origin.id}”, ${candidate.origin.date}`;
    case 'rule': {
      const { rule, sheet, version } = candidate.origin;
      return `estimated by the rule ${rule} of the sheet “${sheet}”, version ${version}`;
    }
    case 'default':
      return candidate.origin.note;
  }
}

/** A patch that sets a value of the building or tried to: whom to credit, and what it rests on. */
function patchHtml({ id, credit, licence, date, source, evidence, confidence }: PatchOrigin) {
  const lines = [
    `Patch “${id}”, ${date}, by ${credit}, licence ${licence}`,
    `Source: ${source}`,
    evidence && `Evidence: ${evidence}`,
    confidence !== undefined && `Confidence: ${confidence}`,
  ];
  return `<p class="muted">${lines.filter(Boolean).map(esc).join('<br/>')}</p>`;
}

/** The page's own classes (globe.css); a patch has none yet. */
const classes = { map: 'mapped', patch: 'patch', rule: 'rule', default: 'muted' };

function propertyHtml(label: string, { text, from, candidates }: ExplainedProperty) {
  const drawn = candidates.find(({ won }) => won)!;
  const others = candidates
    .filter(({ won, kind }) => !won && kind !== 'default')
    .map(
      (other) =>
        `<br/><span class="muted">Not used: ${esc(other.text)} (${esc(originText(other))}), because ${esc(other.lost)}.</span>`,
    );
  return `<tr><td>${label}</td><td><b>${esc(text)}</b><br/><span class="${classes[from]}">${esc(originText(drawn))}</span>${others.join('')}</td></tr>`;
}

/** The panel's section for the picked building (`Section` of panel.ts): `current` gives it. */
export const explainSection = (current: () => Picked | undefined): Section => ({
  id: 'building',
  html() {
    const picked = current();
    if (!picked)
      return `<h2>Building</h2>
    <div class="explain"><p class="muted">Click a building in the 3D view.</p></div>`;
    const { explanation, gers, updated, parts, tile } = picked;
    const { ref, name, sub, areaM2, scope, source, properties } = explanation;
    const fact = (label: string, value: unknown) =>
      value === undefined ? '' : `<tr><td>${label}</td><td>${esc(value)}</td></tr>`;
    const listed = [...patchable, ...mapOnly].flatMap((key) => {
      const found = properties[key];
      return found ? [{ label: rows[key].label, found }] : [];
    });
    const open = listed.filter(
      ({ found }) => found.candidates.length === 1 && found.value === null,
    );
    const patches = new Set(
      listed.flatMap(({ found }) =>
        found.candidates.flatMap((c) => (c.kind === 'patch' ? [patchHtml(c.origin)] : [])),
      ),
    );
    return `<h2>Building</h2>
    <div class="explain"><table>
      ${fact('Name', name)}
      ${fact('Ref', ref)}
      ${fact('Overture id', gers)}
      ${fact('Outline', source && `${sourceText(source)}${updated ? `, last edited ${updated.slice(0, 10)}` : ''}`)}
      ${fact('Kind', sub)}
      ${fact('Footprint', `${Math.round(areaM2)} m²`)}
      ${fact('Region', scope)}
      ${fact('Drawn by tile', tile)}
      ${listed
        .filter((row) => !open.includes(row))
        .map(({ label, found }) => propertyHtml(label, found))
        .join('\n      ')}
    </table>
    ${[...patches].join('')}
    ${open.length ? `<p class="muted">Stated nowhere, so chosen by the generator: ${open.map(({ label }) => label.toLowerCase()).join(', ')}.</p>` : ''}
    ${parts ? `<p class="muted">Mapped in ${parts} part${parts > 1 ? 's' : ''}, each drawn with a roof of its own, and a height of its own where it has one. The values here are those of the whole building.</p>` : ''}</div>`;
  },
  on() {},
});
