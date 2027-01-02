/** Who wins: the one place where that is decided, for each field of each building by itself. */
import { isBlock, outlineM2 } from '../../render/building-height';
import type { ContextAreaFeature } from '../../schema/city';
import type { RuleEdit, RuleName } from '../contract';
import { machineSources } from './machine';
import {
  isArea,
  isBuilding,
  isModel,
  type AreaEntry,
  type BuildingEntry,
  type Entry,
  type Model,
  type ModelEntry,
} from './types';

/** From the strongest to the weakest. */
export const layers = [
  ...(['building', 'mapped', 'machine', 'area', 'region', 'generator'] as const),
] as const;
/** `building`: an accepted entry for this building, however it was made; `machine`: a height of the map
 * that was only worked out by a machine. */
export type Layer = (typeof layers)[number];

export interface Claim<V = unknown> {
  layer: Layer;
  /** Undefined: the field is given back to the map, else to the generator, whatever the rules say. */
  value: V | undefined;
  entry?: Entry;
}
export interface Decided<V = unknown> extends Claim<V> {
  /** Other entries of the same standing that say otherwise: a person has to decide. */
  conflict?: Claim<V>[];
  /** Of a height: another entry for the building that gave what this one left open, the metres beside
   * the storeys or the storeys beside the metres. */
  besides?: Claim<V>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const acceptedOn = ({ entry }: Claim) =>
  entry?.history.log.find(({ state }) => state === 'accepted')?.date ?? '';
const isLocked = ({ entry }: Claim) => entry?.history.state === 'locked';

/** What holds of the claims to one field; undefined without any. Of two entries of the same standing
 * that differ, both are kept: what was accepted first stays drawn until a person decides, so that a
 * newcomer changes nothing by being there. */
export function decide<V>(claims: readonly Claim<V>[]): Decided<V> | undefined {
  const [first] = layers.filter((layer) => claims.some((claim) => claim.layer === layer));
  if (!first) return undefined;
  const [won, ...others] = claims
    .filter(({ layer }) => layer === first)
    .sort(
      (a, b) =>
        Number(isLocked(b)) - Number(isLocked(a)) ||
        (acceptedOn(a) < acceptedOn(b) ? -1 : acceptedOn(a) > acceptedOn(b) ? 1 : 0),
    );
  const conflict = others.filter(({ value }) => !same(value, won!.value));
  return { ...won!, ...(conflict.length && { conflict }) };
}

type Measured = { heightM?: number; levels?: number };
/** Metres and storeys are decided as one thing, but one who counted the storeys said nothing against
 * another who measured the metres: the value takes in what it lacks from the next entry that has it. */
function completed(decided: Decided, claims: readonly Claim[]): Decided {
  const value = decided.value as Measured | undefined;
  if (!decided.entry || !value) return decided;
  const open = (['heightM', 'levels'] as const).filter((key) => value[key] === undefined);
  const has = (claim: Claim) => !!claim.entry && open.some((key) => key in Object(claim.value));
  const besides = decide(claims.filter((claim) => claim.entry !== decided.entry && has(claim)));
  if (!besides) return decided;
  const whole: Measured = { ...(besides.value as Measured), ...value };
  const against = ({ value }: Claim) =>
    !value || Object.entries(value).some(([key, one]) => whole[key as keyof Measured] !== one);
  const conflict = decided.conflict?.filter(against);
  return {
    ...{ layer: decided.layer, entry: decided.entry, value: whole },
    ...(conflict?.length && { conflict }),
    ...{ besides: { layer: besides.layer, entry: besides.entry, value: besides.value } },
  };
}

type Roof = NonNullable<ContextAreaFeature['roof']>;
/** What is decided by itself. A height and a number of storeys are one thing said in two ways, for the
 * walls as for the roof: else storeys counted on a photo would be lost beside a mapped height. */
export interface Values {
  sub: string;
  height: { heightM?: number; levels?: number };
  colour: string;
  material: string;
  'roof.shape': Roof['shape'];
  'roof.height': { heightM?: number; levels?: number };
  'roof.colour': string;
  'roof.material': string;
  'roof.orientation': Roof['orientation'];
  'roof.directionDeg': number;
}
export type Part = keyof Values;
const parts = [
  ...(['sub', 'height', 'colour', 'material', 'roof.shape', 'roof.height', 'roof.colour'] as const),
  ...(['roof.material', 'roof.orientation', 'roof.directionDeg'] as const),
];

/** The rules that reach what is decided, for a house and for a block. */
const rulesFor: Partial<Record<Part, readonly RuleName[]>> = {
  height: ['defaultHeightM', 'apartmentHeightM'],
  'roof.shape': ['roofShapes', 'apartmentRoofShapes'],
  'roof.height': ['roofPitchDeg'],
  'roof.colour': ['roofColours', 'flatRoofColours'],
  colour: ['wallColours'],
};

type Valued = Omit<Partial<ContextAreaFeature>, 'roof'> & { roof?: Partial<Roof> };
/** One value of a building, or of what an entry sets. */
function valueOf(from: Valued, part: Part): unknown {
  const { roof } = from;
  const measured = (of: { heightM?: number; levels?: number } | undefined) =>
    of?.heightM === undefined && of?.levels === undefined
      ? undefined
      : {
          ...(of.heightM !== undefined && { heightM: of.heightM }),
          ...(of.levels !== undefined && { levels: of.levels }),
        };
  if (part === 'height') return measured(from);
  if (part === 'roof.height') return measured(roof);
  return part.startsWith('roof.')
    ? roof?.[part.slice(5) as keyof Roof]
    : from[part as 'sub' | 'colour' | 'material'];
}
/** What the map's own value counts for. Storeys beside a machine's height were mapped by someone. */
const mapLayer = ({ levels, sources }: ContextAreaFeature, part: Part): Layer =>
  part === 'height' && levels === undefined && machineSources.has(sources?.heightM?.source ?? '')
    ? 'machine'
    : 'mapped';
const clears = ({ edit: { clear = [] } }: BuildingEntry, part: Part) =>
  part === 'height'
    ? clear.includes('heightM') || clear.includes('levels')
    : part === 'roof.height'
      ? clear.includes('roof.heightM') || clear.includes('roof.levels')
      : clear.includes(part);

export interface Standing {
  /** Of what the map or an entry for this building says something. */
  values: { [P in Part]?: Decided<Values[P]> };
  /** Of the rules that an area changes here. */
  rules: { [R in RuleName]?: Decided<NonNullable<RuleEdit['set']>[R]> };
  /** A model that takes the place of the whole building. */
  model?: Decided<Model>;
  /** Of a pitched roof that an entry gave without its height: the pitch it was drawn with, and where
   * it stands on a machine's height, that height (apply.ts `raised`). */
  roof?: { pitchDeg: number; eavesM?: number };
  /** The map's measured height, where an entry is drawn that says otherwise. */
  surveyedM?: number;
}

/** So far an entry's height may be from a measured one, metres or a part of it: another roof edge or
 * another ground is as much. */
const NEAR_M = 1,
  NEAR = 0.1;
/** What a storey may be high with its share of the roof, metres. */
const STOREY_M = [2.5, 6] as const;
/** Whether metres or storeys that an entry gives contradict a measured height. */
export function contradicts({ heightM, levels }: Measured, surveyedM: number): boolean {
  if (heightM !== undefined)
    return Math.abs(heightM - surveyedM) > Math.max(NEAR_M, NEAR * surveyedM);
  if (levels === undefined) return false;
  const each = surveyedM / levels;
  return each < STOREY_M[0] || each > STOREY_M[1];
}

/** What holds for one building. `entries` are those that stand and reach it; `shapeOpen`: its roof
 * shape was only filled in (`TileFeatures.roofShapeUnmapped`). */
export function standingOf(
  building: ContextAreaFeature,
  entries: readonly (AreaEntry | BuildingEntry | ModelEntry)[],
  shapeOpen = false,
): Standing {
  const standing: Standing = { values: {}, rules: {} };
  const own = entries.filter((entry): entry is BuildingEntry => isBuilding(entry));
  const model = decide(
    entries
      .filter(isModel)
      .map((entry): Claim<Model> => ({ layer: 'building', value: entry.edit.model, entry })),
  );
  if (model) standing.model = model;
  const areas = entries.filter(isArea);
  for (const part of parts) {
    const claims: Claim[] = [];
    const mapped = part === 'roof.shape' && shapeOpen ? undefined : valueOf(building, part);
    if (mapped !== undefined) claims.push({ layer: mapLayer(building, part), value: mapped });
    for (const entry of own) {
      const value = valueOf(entry.edit.set ?? {}, part);
      if (value !== undefined || clears(entry, part))
        claims.push({ layer: 'building', value, entry });
    }
    let decided = decide(claims);
    if (decided && (part === 'height' || part === 'roof.height'))
      decided = completed(decided, claims);
    // Given back to the map, which says something.
    if (decided && decided.value === undefined && mapped !== undefined)
      decided = {
        ...{ ...decided, layer: mapLayer(building, part) },
        ...{ value: mapped, entry: undefined },
      };
    if (decided) Object.assign(standing.values, { [part]: decided });
  }
  const { height } = standing.values;
  const { heightM: surveyedM } = building;
  if (surveyedM !== undefined && !machineSources.has(building.sources?.heightM?.source ?? ''))
    if (
      [height?.entry && height.value, model?.value].some((of) => of && contradicts(of, surveyedM))
    )
      standing.surveyedM = surveyedM;
  const names = new Set(
    areas.flatMap(({ edit }) => [...Object.keys(edit.set ?? {}), ...(edit.clear ?? [])]),
  ) as Set<RuleName>;
  for (const name of names) {
    const claims = areas.flatMap((entry): Claim[] =>
      entry.edit.set && Object.hasOwn(entry.edit.set, name)
        ? [{ layer: 'area', value: entry.edit.set[name], entry }]
        : entry.edit.clear?.includes(name)
          ? [{ layer: 'area', value: undefined, entry }]
          : [],
    );
    Object.assign(standing.rules, { [name]: decide(claims) });
  }
  return standing;
}

/** What changes the rules for this building alone; undefined where nothing does. */
export function ruleEditOf({ values, rules }: Standing): RuleEdit | undefined {
  const set: RuleEdit['set'] = {},
    clear = new Set<RuleName>();
  for (const [name, { value }] of Object.entries(rules) as [RuleName, Decided][])
    if (value === undefined) clear.add(name);
    else Object.assign(set, { [name]: value });
  // A value given back is not for the rules to fill either.
  for (const part of parts)
    if (values[part] && values[part].value === undefined)
      for (const name of rulesFor[part] ?? []) {
        clear.add(name);
        delete set[name];
      }
  if (!Object.keys(set).length && !clear.size) return undefined;
  return { ...(Object.keys(set).length && { set }), ...(clear.size && { clear: [...clear] }) };
}

/** What an area decided for a value that a rule gives: the rule that this building takes it from. */
export function areaRuleOf(
  { rules }: Standing,
  part: Part,
  building: Pick<ContextAreaFeature, 'sub' | 'rings'>,
  flat: boolean,
): Decided | undefined {
  const [usual, other] = rulesFor[part] ?? [];
  const byOther = part === 'roof.colour' ? flat : isBlock(building.sub, outlineM2(building.rings));
  // A rule for houses alone leaves the blocks as they were (rules/edit.ts `applyEdit`).
  const name = byOther && other ? other : usual;
  return name && rules[name];
}

/** What a reviewer has to look at: entries that contradict each other or a measured height. */
export function flagsOf({ values, rules, model, surveyedM }: Standing): string[] {
  const words = ({ entry, value }: Claim) => `${entry!.history.id} says ${JSON.stringify(value)}`;
  const flags = Object.entries({ ...values, ...rules, ...(model && { model }) } as Record<
    string,
    Decided
  >).flatMap(([name, { conflict, ...won }]) =>
    conflict ? [`${name}: ${[won, ...conflict].map(words).join(', ')}`] : [],
  );
  if (surveyedM !== undefined)
    for (const claim of [values.height, model])
      if (claim?.entry && claim.value && contradicts(claim.value, surveyedM))
        flags.push(`height: ${words(claim)}, the map has ${surveyedM} m, measured`);
  return flags;
}
