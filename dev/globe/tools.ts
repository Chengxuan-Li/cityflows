// Prototype (not for main): what an agent asks of the page's rules, and how it proposes others: where a
// rule wins, whether an edit can be taken, what it would change, and whether it changes anything that was
// not meant. All answers are plain JSON (`window.globe.tools`, bench/globe-tools.mjs). Nothing here
// changes the rules for good: a preview lies over them until it is dropped. No DOM, no three.js.
import { z } from 'zod';
import { hashText } from '../../src/geo/seed';
import { storeyM } from '../../src/render3d/roofs';
import { roofBy, type Pick as Picked } from './assemble';
import { isLaneRule, laneRows, type LaneRule, type LaneStreet } from './lanes';
import {
  EXTENT,
  lonLatToUnit,
  tileFrame,
  tileKey,
  unitToLonLat,
  type TileFrame,
  type TileId,
} from './overture';
import { patchSet, readPatchFile, wallMaterials, type PatchFile, type PatchSet } from './patches';
import { askedBy, resolvedBy, wonBy, type Uses } from './rebuild';
import type { Level } from './select';
import {
  lanesAt,
  roofChoices,
  rulingVersion,
  sheetsAt,
  worldSheet,
  type Property,
  type Resolved,
  type Scope,
  type Sheet,
  type Sheets,
} from './sheets';

// --- What the tools are given ---------------------------------------------------------------------

/** A tile that the page holds (tiles.ts `held`). */
export interface HeldTile {
  tile: TileId;
  level: Level;
  drawn: boolean;
  /** It does not show the rules and patches in force yet, it or the near detail over it. */
  rebuilding: boolean;
  /** What was to show them failed, and is given up or tried again later: not to be waited for. Where that
   * is its near detail, it is drawn without one. */
  failed?: boolean;
  /** Its buildings; none of a coarse tile, which does not tell them. Of these the tools read what the map
   * says. Why each is drawn as it is they work out themselves, since that is of older rules at times. */
  picks?: readonly Picked[];
  /** What a coarse tile was built by. */
  uses?: Uses;
  /** The streets of its near detail, if it has one: nothing else is drawn with lanes. */
  streets?: readonly LaneStreet[];
  /** Its near detail, if it is to have one: built by the rules and patches in force, awaited, or failed.
   * `errors`: what went wrong in it, each after the name of its layer (detail.ts). */
  near?: { state: 'built' | 'awaited' | 'failed'; errors: readonly string[] };
}

/** All rules and patches. */
export interface Rules {
  sheets: Sheets;
  patches: PatchSet;
}

export interface ToolsHost {
  /** What the tiles are drawn by, a preview included. */
  inForce(): { sheets: Sheets; patches?: PatchSet };
  held(): readonly HeldTile[];
  /** Has the tiles drawn by these, as after any edit. `inForce` gives the very same objects then. */
  put(sheets: Sheets, patches: PatchSet, how: 'preview' | 'drop'): void;
}

// --- What a proposal says -------------------------------------------------------------------------

const some = <T extends Partial<Record<string, number>>>(shares: T) =>
  Object.values(shares).some((share) => share !== undefined && share > 0);
const share = z.number().nonnegative();
const noShare = 'gives no option a share';
const colours = z
  .record(z.string().regex(/^#[\da-f]{6}$/i, 'expected a colour as #rrggbb'), share)
  .refine(some, noShare);
const heightM = z.number().positive().max(1200);
/** Lanes a direction. The importer reads 32 at most, both together. */
const laneCount = z.union([z.literal('shared'), z.number().int().min(1).max(16)]);

/** What each rule may be set to. */
const settings: { [K in Property]: z.ZodType<NonNullable<Sheet[K]>> } = {
  'height.default': heightM,
  'height.outbuilding': heightM,
  'storey.height': z.number().positive().max(20),
  'roof.shape': z.partialRecord(z.enum(roofChoices), share).refine(some, noShare),
  'roof.flat-above-m2': z.number().nonnegative(),
  'roof.colour': colours,
  'wall.colour': colours,
  'wall.material': z.partialRecord(z.enum(wallMaterials), share).refine(some, noShare),
  'urban.built-missing': z.number().min(0).max(1),
  ...(Object.fromEntries(laneRows.map(({ rule }) => [rule, laneCount])) as {
    [K in LaneRule]: typeof laneCount;
  }),
};
const ruleNames = Object.keys(settings) as Property[];

const refs = z.array(z.string().min(1));
const selectSchema = z
  .strictObject({ refs: refs.optional(), classes: refs.optional() })
  .refine(({ refs, classes }) => refs ?? classes, 'names neither refs nor classes');
/** The objects that a proposal is meant to change: those named, and those of a class: of a building
 * `BuildingFacts.sub`, or `yes` where the map says none; of a street `street:` and what the map has it as. */
export type Selection = z.infer<typeof selectSchema>;

const sheetEditSchema = z.strictObject({
  /** `world`, or the name of the region that there is. */
  scope: z.string().default('world'),
  rules: z
    .array(
      z.strictObject({
        rule: z.enum(ruleNames),
        /** Null takes the rule away. */
        value: z.unknown().refine((value) => value !== undefined, 'is missing'),
        /** Buildings on the page, or streets, by their refs: those the rule has to win on in this scope,
         * and those it must not win on. */
        examples: z.strictObject({ match: refs.optional(), noMatch: refs.optional() }).optional(),
      }),
    )
    .min(1),
  select: selectSchema.optional(),
});
type SheetEdit = z.infer<typeof sheetEditSchema>;
type PatchEdit = Pick<PatchFile, 'header' | 'patches'> & { select?: Selection };
export type Edit = SheetEdit | PatchEdit;

export interface Problem {
  /** `match`, `noMatch`: an example of a rule that does not hold. `example-not-here`: one that no tile
   * on the page has, or as a street no near detail, so that it could not be tried. */
  code: 'schema' | 'match' | 'noMatch' | 'example-not-here';
  message: string;
  /** Where in the edit. */
  path?: string;
  rule?: Property;
  ref?: string;
}

/** A proposal that can be previewed. It holds all that there is to it: another page may be given it. */
export interface Accepted {
  status: 'accepted';
  id: string;
  /** What it was read at. */
  readVersion: string;
  edit: Edit;
}
export type Rejected = { status: 'rejected'; readVersion: string | null; message: string } & (
  { reason: 'stale'; now: string } | { reason: 'invalid'; problems: Problem[] }
);

// --- Sets of objects, before and after ------------------------------------------------------------

/** What is drawn of a building, by name; null where nothing states it and the generator chooses. */
export type Values = Record<string, string | number | null>;

export interface StyledObject {
  ref: string;
  tile: string;
  class: string;
  /** Longitude and latitude of its middle, which a patch may have as its anchor. */
  at: [number, number];
  values: Values;
  /** The rules it asks, each with the scope that answers (`askName`). */
  asks: string[];
}

export interface Difference extends Omit<StyledObject, 'values' | 'asks'> {
  /** The properties that differ; `there` for an object that is in one of the sets alone. */
  changed: string[];
  before: Values | null;
  after: Values | null;
}
/** How many objects differ, and in how many tiles. */
export interface Count {
  objects: number;
  tiles: number;
}
export interface Changes extends Count {
  byProperty: Record<string, Count>;
}

const SAMPLE = 12;
/** At most so many of a list, from all over it. */
const spread = <T>(list: readonly T[], most: number) =>
  list.length <= most
    ? [...list]
    : Array.from({ length: most }, (_, i) => list[Math.floor((i * list.length) / most)]!);

const rounded = (values: Values): Values =>
  Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      typeof value === 'number' ? Math.round(value * 100) / 100 : value,
    ]),
  );

/** Two sets of objects in pairs, whatever their order: an object of one set alone is there by itself.
 * Outlines of one ref in one tile are paired by their places, the first with the first. */
function pairsOf(before: readonly StyledObject[], after: readonly StyledObject[]) {
  const keyed = (objects: readonly StyledObject[]) => {
    const seen = new Map<string, number>();
    return new Map(
      objects.map((object) => {
        const name = `${object.tile} ${object.ref}`,
          n = seen.get(name) ?? 0;
        seen.set(name, n + 1);
        return [`${name} ${n}`, object];
      }),
    );
  };
  const was = keyed(before),
    is = keyed(after);
  return [
    ...[...is].map(([key, object]) => ({ from: was.get(key), to: object })),
    ...[...was].flatMap(([key, object]) => (is.has(key) ? [] : [{ from: object, to: undefined }])),
  ];
}
type Pair = ReturnType<typeof pairsOf>[number];

/** How the two of a pair differ, if they do. */
function differenceOf({ from, to }: Pair): Difference | undefined {
  const [was, is] = [from?.values, to?.values];
  const changed =
    was && is
      ? [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(
          (name) => was[name] !== is[name],
        )
      : ['there'];
  if (!changed.length) return undefined;
  const { ref, tile, class: kind, at } = (to ?? from)!;
  return {
    ...{ ref, tile, class: kind, at, changed },
    ...{ before: was ? rounded(was) : null, after: is ? rounded(is) : null },
  };
}

/** Every object that is not the same in two sets of them. */
export const differences = (
  before: readonly StyledObject[],
  after: readonly StyledObject[],
): Difference[] => pairsOf(before, after).flatMap((pair) => differenceOf(pair) ?? []);

const tilesIn = (objects: readonly { tile: string }[]) =>
  new Set(objects.map(({ tile }) => tile)).size;
const countOf = (objects: readonly { tile: string }[]): Count => ({
  objects: objects.length,
  tiles: tilesIn(objects),
});
function changesOf(found: readonly Difference[]): Changes {
  const names = [...new Set(found.flatMap(({ changed }) => changed))].sort();
  return {
    ...countOf(found),
    byProperty: Object.fromEntries(
      names.map((name) => [name, countOf(found.filter(({ changed }) => changed.includes(name)))]),
    ),
  };
}

export interface Comparison {
  /** Nothing changed but what was selected. */
  ok: boolean;
  looked: Count;
  /** How many objects were. */
  selected: number;
  inside: Changes;
  outside: Changes & { sample: Difference[] };
}

/** Whether two sets of objects differ in the selected ones alone. An object is selected if it is so in
 * either of them. */
export function compareSets(
  before: readonly StyledObject[],
  after: readonly StyledObject[],
  isSelected: (object: StyledObject) => boolean,
): Comparison {
  const pairs = pairsOf(before, after).map((pair) => ({
    isMeant: [pair.from, pair.to].some((object) => object && isSelected(object)),
    tile: (pair.to ?? pair.from)!.tile,
    difference: differenceOf(pair),
  }));
  const found = (meant: boolean) =>
    pairs.flatMap(({ isMeant, difference }) => (isMeant === meant && difference) || []);
  const outside = found(false);
  return {
    ok: !outside.length,
    looked: countOf(pairs),
    selected: pairs.filter(({ isMeant }) => isMeant).length,
    inside: changesOf(found(true)),
    outside: { ...changesOf(outside), sample: spread(outside, SAMPLE) },
  };
}

// --- The page's objects ---------------------------------------------------------------------------

/** One object's outlines are told apart by a number after its ref (assemble.ts). */
const wholeRef = (ref: string) => ref.replace(/#\d+$/, '');
const askName = (rule: Property, scope: string) => `${rule} ${scope}`;
const classOf = ({ facts }: Picked) => facts.sub ?? 'yes';

function middleOf({ cx, cy, mPerUnit }: TileFrame, { box: [x0, y0, x1, y1] }: Picked) {
  const { lon, lat } = unitToLonLat(cx + (x0 + x1) / 2 / mPerUnit, cy + (y0 + y1) / 2 / mPerUnit);
  const short = (degrees: number) => Math.round(degrees * 1e7) / 1e7;
  return [short(lon), short(lat)] satisfies [number, number];
}

/** What is drawn of a building, by the names that patches have for it (patches.ts `PatchValues`). */
function valuesOf({ facts, partFloors }: Picked, resolved: Resolved, { sheet }: Scope): Values {
  const { heightM, levels, why } = resolved;
  const roof = roofBy(facts, resolved);
  const floors = why.levels?.source === 'patch' ? Number(why.levels.value) : facts.levels;
  return {
    height: heightM ?? (levels ?? 0) * storeyM,
    // Worked out from floors it is that of the walls, and the roof comes on top.
    heightTo: heightM === undefined ? 'walls' : 'top',
    levels: levels === undefined ? null : (floors ?? null),
    roofShape: resolved.roofShape,
    roofHeight: roof?.heightM ?? null,
    roofMaterial: roof?.material ?? null,
    roofColour: resolved.roofColour ?? null,
    wallColour: resolved.wallColour ?? null,
    wallMaterial: resolved.wallMaterial ?? null,
    // Its parts with floors alone are so high a storey.
    ...(partFloors && { partStorey: sheet['storey.height'] }),
  };
}

type Zoom14 = HeldTile & { picks: readonly Picked[] };
/** Those that tell their buildings, from the north-west. */
const withBuildings = (held: readonly HeldTile[]) =>
  held
    .filter((tile): tile is Zoom14 => tile.picks !== undefined)
    .sort((a, b) => a.tile.y - b.tile.y || a.tile.x - b.tile.x);

/** The buildings of tiles, each resolved by the rules and patches as its tile has them. */
function eachBy<T>(
  tiles: readonly Zoom14[],
  { sheets, patches }: Rules,
  make: (pick: Picked, resolved: Resolved, scope: Scope, frame: TileFrame) => T,
): T[] {
  return tiles.flatMap(({ tile, level, picks }) => {
    const frame = tileFrame(tile);
    const ruling = { sheets: sheetsAt(sheets, level), patches: patches.at(tile).patches };
    return resolvedBy(frame, picks, ruling).map(({ resolved, scope }, i) =>
      make(picks[i]!, resolved, scope, frame),
    );
  });
}
const buildingsBy = (tiles: readonly Zoom14[], rules: Rules) =>
  eachBy(tiles, rules, (pick, resolved, scope, frame): StyledObject => ({
    ...{ ref: pick.ref, tile: tileKey(frame.tile), class: classOf(pick) },
    at: middleOf(frame, pick),
    values: valuesOf(pick, resolved, scope),
    asks: askedBy(pick, resolved.why, scope.sheet).map((rule) =>
      askName(rule, scope.from[rule] ?? 'world'),
    ),
  }));

const streetClass = (street: LaneStreet) => `street:${street.class}`;
/** The streets of a tile's near detail, each with the lanes that sheets give it. The near details of tiles
 * side by side both have those near the edge between them: a street is told of the tile its middle is in. */
function streetsBy({ tile, streets = [] }: HeldTile, sheets: Sheets) {
  const near = sheetsAt(sheets, 'N');
  const isOwn = ({ at }: LaneStreet) => {
    const [x, y] = lonLatToUnit(...at);
    return Math.floor(x / EXTENT) === tile.x && Math.floor(y / EXTENT) === tile.y;
  };
  return streets.filter(isOwn).map((street) => ({ street, by: lanesAt(near, street) }));
}
/** All that the tiles tell of: their buildings, and the streets of those that have near detail. */
const objectsBy = (tiles: readonly Zoom14[], rules: Rules): StyledObject[] => [
  ...buildingsBy(tiles, rules),
  ...tiles.flatMap((one) =>
    streetsBy(one, rules.sheets).map(({ street, by }) => ({
      ...{ ref: street.ref, tile: tileKey(one.tile), class: streetClass(street) },
      ...{ at: street.at, values: { lanes: by.lanes }, asks: [askName(street.rule, by.scope)] },
    })),
  ),
];

/** The rules that gave a building's drawn values, once each, with the scope and what each gave. Parts with
 * floors alone are so high a storey, which the building's own reasons do not say. */
function winsOf({ partFloors }: Picked, { why }: Resolved, { sheet, from }: Scope) {
  const wins = new Map(wonBy(why).map((by) => [by.rule, by]));
  const rule = 'storey.height';
  if (partFloors && !wins.has(rule))
    wins.set(rule, {
      rule,
      scope: from[rule] ?? 'world',
      value: `${sheet[rule]} m a storey, in parts`,
    });
  return [...wins.values()];
}

/** What the buildings of a tile ask of each rule. */
type Tally = Map<Property, { read: number; won: { at: number; scope: string; value: string }[] }>;
/** The tallies of tiles by the rules in force. It costs as much as to resolve the tile, so that is done
 * once for the rules, and once for the last preview over them. It goes by the tile's list of buildings: an
 * edit puts others in their places there, and what the map says of them stays. `below`: the version of the
 * rules without a preview. */
function talliesOf() {
  const kept = new WeakMap<readonly Picked[], Map<string, Tally>>();
  return (one: Zoom14, rules: Rules, version: string, below: string) => {
    let of = kept.get(one.picks);
    if (!of) kept.set(one.picks, (of = new Map()));
    const key = `${one.level} ${version}`;
    let tally = of.get(key);
    if (tally) return tally;
    tally = new Map();
    const entryOf = (rule: Property) => {
      const use = tally!.get(rule) ?? { read: 0, won: [] };
      tally!.set(rule, use);
      return use;
    };
    eachBy([one], rules, (pick, resolved, scope) => ({
      asks: askedBy(pick, resolved.why, scope.sheet),
      wins: winsOf(pick, resolved, scope),
    })).forEach(({ asks, wins }, at) => {
      for (const rule of asks) entryOf(rule).read++;
      for (const { rule, scope, value } of wins) entryOf(rule).won.push({ at, scope, value });
    });
    for (const old of of.keys()) if (old !== `${one.level} ${below}`) of.delete(old);
    of.set(key, tally);
    return tally;
  };
}

/** What a near detail is drawn without. */
export interface Lack {
  tile: string;
  /** `all` where there is no near detail, since it failed. */
  layers: string[];
  /** The first line of the first error that cost it one of these. */
  error: string;
}
export interface NearDetails {
  /** Those that are built by the rules told of, and those that are not yet: of these nothing is known. */
  built: number;
  awaited: number;
  /** Those that lack a layer by these rules. */
  lacking: Lack[];
  note?: string;
}

/** The layers that an error of a near detail cost it. The importer's own are of more than one (detail.ts). */
const layersOf = (error: string) =>
  error.startsWith('import: streets and rails left out')
    ? ['streets', 'rail']
    : error.startsWith('import: car parks left out')
      ? ['car parks']
      : [error.split(':')[0]!];
/** What a tile's near detail lacks beside what it `had` to do without already. */
function lackOf({ tile, near }: HeldTile, had: readonly string[] = []): Lack[] {
  if (!near || near.state === 'awaited' || had.includes('all')) return [];
  const costs = (near.errors.length || near.state === 'built' ? near.errors : ['no reason given'])
    .map((error) => ({ error, layers: near.state === 'failed' ? ['all'] : layersOf(error) }))
    .map(({ error, layers }) => ({ error, layers: layers.filter((name) => !had.includes(name)) }))
    .filter(({ layers }) => layers.length);
  if (!costs.length) return [];
  return [
    {
      tile: tileKey(tile),
      layers: [...new Set(costs.flatMap(({ layers }) => layers))],
      // A stack can follow on the same line.
      error: costs[0]!.error.split(/\n|\s{2,}at /)[0]!,
    },
  ];
}
function nearDetailsOf(tiles: readonly HeldTile[]): NearDetails {
  const count = (state: string) => tiles.filter(({ near }) => near?.state === state).length;
  const awaited = count('awaited');
  return {
    ...{ built: count('built'), awaited, lacking: tiles.flatMap((one) => lackOf(one)) },
    ...(awaited && {
      note: 'What those awaited will lack is not known before they are built: ask again once they are drawn.',
    }),
  };
}

// --- Whether an edit can be taken -----------------------------------------------------------------

const problemsOf = (error: z.ZodError, at: (string | number)[] = []): Problem[] =>
  error.issues.map(({ path, message }) => {
    const where = [...at, ...path.map(String)].join('.');
    return { code: 'schema', message, ...(where && { path: where }) };
  });
const schemaProblem = (message: string, path?: string): Problem[] => [
  { code: 'schema', message, ...(path && { path }) },
];

type Read = { problems: Problem[] } | { edit: Edit; after: Rules };

function readPatches(given: object, { sheets, patches }: Rules): Read {
  const { select: said, ...content } = given as { select?: unknown };
  const select = selectSchema.optional().safeParse(said);
  if (!select.success) return { problems: problemsOf(select.error, ['select']) };
  let file: PatchFile;
  try {
    file = readPatchFile(JSON.stringify(content));
  } catch (error) {
    return { problems: schemaProblem((error as Error).message) };
  }
  if (file.rejected.length)
    return {
      problems: file.rejected.map(({ index, ref, reason }) => ({
        ...{ code: 'schema', message: reason, path: `patches.${index}` },
        ...(ref !== undefined && { ref }),
      })),
    };
  if (!file.patches.length) return { problems: schemaProblem('has no patch', 'patches') };
  return {
    edit: {
      ...{ header: file.header, patches: file.patches },
      ...(select.data && { select: select.data }),
    },
    after: { sheets, patches: patchSet([...patches.files, file]) },
  };
}

function readSheetEdit(given: unknown, { sheets, patches }: Rules): Read {
  const read = sheetEditSchema.safeParse(given);
  if (!read.success) return { problems: problemsOf(read.error) };
  const edit = read.data,
    { scope, rules } = edit;
  const { world, region } = sheets;
  const isWorld = scope === 'world';
  if (!isWorld && scope !== region?.name)
    return {
      problems: schemaProblem(
        `there is no region "${scope}", only ${region ? `"${region.name}"` : 'the world'}`,
        'scope',
      ),
    };
  const problems: Problem[] = [];
  const sheet: Partial<Record<Property, unknown>> = { ...(isWorld ? world : region!.sheet) };
  const seen = new Set<Property>();
  rules.forEach(({ rule, value }, i) => {
    const path = `rules.${i}`;
    if (seen.has(rule)) problems.push(...schemaProblem(`sets ${rule} once more`, path));
    seen.add(rule);
    if (value === null) {
      if (isWorld && worldSheet[rule] !== undefined)
        problems.push(...schemaProblem(`the world has to have ${rule}`, `${path}.value`));
      delete sheet[rule];
      return;
    }
    const setting = settings[rule].safeParse(value);
    if (setting.success) sheet[rule] = setting.data;
    else problems.push(...problemsOf(setting.error, [path, 'value']));
  });
  if (problems.length) return { problems };
  return {
    edit,
    after: {
      sheets: isWorld
        ? { ...sheets, world: sheet as unknown as Sheet }
        : { ...sheets, region: { ...region!, sheet: sheet as Partial<Sheet> } },
      patches,
    },
  };
}

/** What the rules' own examples say against an edit: each is tried on the buildings of the page, by the
 * rules as they would be. */
function tryExamples(
  { scope, rules }: SheetEdit,
  after: Rules,
  held: readonly HeldTile[],
): Problem[] {
  const named = new Set(
    rules.flatMap(({ examples }) => [...(examples?.match ?? []), ...(examples?.noMatch ?? [])]),
  );
  if (!named.size) return [];
  const tiles = withBuildings(held)
    .map((tile) => ({
      ...tile,
      picks: tile.picks.filter(({ ref }) => named.has(ref) || named.has(wholeRef(ref))),
    }))
    .filter(({ picks }) => picks.length);
  const wins = new Map<string, Set<string>>();
  eachBy(tiles, after, (pick, resolved, scope) => {
    const { ref } = pick;
    const won = winsOf(pick, resolved, scope).map((by) => askName(by.rule, by.scope));
    for (const name of new Set([ref, wholeRef(ref)]))
      wins.set(name, new Set([...(wins.get(name) ?? []), ...won]));
  });
  // Of the parts of a street with one ref each can have another row.
  for (const one of withBuildings(held))
    for (const { street, by } of streetsBy(one, after.sheets))
      if (named.has(street.ref))
        wins.set(
          street.ref,
          new Set([...(wins.get(street.ref) ?? []), askName(street.rule, by.scope)]),
        );
  return rules.flatMap(({ rule, examples = {} }) =>
    (['match', 'noMatch'] as const).flatMap((code) =>
      (examples[code] ?? []).flatMap((ref): Problem[] => {
        const won = wins.get(ref);
        if (!won)
          return [
            {
              ...{ code: 'example-not-here', rule, ref },
              message: `${ref} is in no ${isLaneRule(rule) ? 'near detail' : 'zoom-14 tile'} on the page, so ${rule} cannot be tried on it`,
            },
          ];
        const does = won.has(askName(rule, scope));
        if (does === (code === 'match')) return [];
        return [
          {
            ...{ code, rule, ref },
            message: `${rule} of ${scope} ${does ? 'wins' : 'does not win'} on ${ref}`,
          },
        ];
      }),
    ),
  );
}

/** The objects a proposal is meant to change, and what says so: its own `select`; else of patches the
 * buildings they name, and of rules the buildings and streets that ask them in the scope that is edited,
 * before or after. */
function selectionOf(edit: Edit): {
  by: 'select' | 'refs' | 'asks';
  isSelected: (object: StyledObject) => boolean;
} {
  const { select } = edit;
  const isNamed = (names: readonly string[] = []) => {
    const all = new Set(names);
    return ({ ref }: StyledObject) => all.has(ref) || all.has(wholeRef(ref));
  };
  if (select) {
    const named = isNamed(select.refs),
      classes = new Set(select.classes);
    return { by: 'select', isSelected: (object) => named(object) || classes.has(object.class) };
  }
  if ('patches' in edit)
    return { by: 'refs', isSelected: isNamed(edit.patches.map(({ ref }) => ref)) };
  const asked = new Set(edit.rules.map(({ rule }) => askName(rule, edit.scope)));
  return { by: 'asks', isSelected: ({ asks }) => asks.some((name) => asked.has(name)) };
}

// --- The tools ------------------------------------------------------------------------------------

/** A building, or a street, that a rule wins on. */
export interface WonObject extends Pick<StyledObject, 'ref' | 'class' | 'at'> {
  /** What the rule gave, as a person reads it. */
  value: string;
  scope: string;
}

export interface Where {
  rule: Property;
  /** What the sheets in force set it to; null where one leaves it out. */
  settings: { world: Sheet[Property] | null; region?: { name: string; value: unknown } };
  /** Of the rules without a preview, as `read` tells it. */
  readVersion: string;
  /** The preview whose rules these are, if one is on: counts, settings and samples are by it. */
  preview: string | null;
  /** Buildings that it gives a drawn value, and those that ask it. Streets, of a rule for lanes: each is
   * asked of one row, which wins. */
  won: number;
  read: number;
  /** Tiles that are not drawn by these rules yet, and those that will not be, or not soon (`HeldTile`). */
  rebuilding: number;
  failed: number;
  /** What a rule for lanes cannot tell. */
  note?: string;
  /** The near details on the page by the rules in force, whatever rule is asked for. */
  nearDetail: NearDetails;
  /** The zoom-14 tiles whose buildings, or streets, ask it. */
  tiles: {
    tile: string;
    drawn: boolean;
    rebuilding: boolean;
    failed?: boolean;
    won: number;
    read: number;
    /** `won` by scope. */
    scopes: Record<string, number>;
    sample: WonObject[];
  }[];
  /** The coarser tiles whose record has it: they do not tell their buildings. */
  coarse: { tile: string; level: Level }[];
}

export type Previewed = {
  status: 'previewed';
  id: string;
  readVersion: string;
  /** Zoom-14 tiles that were asked, and the buildings and streets in them. */
  looked: Count;
  sample: Difference[];
  /** What it cannot tell of rules for lanes. */
  note?: string;
  /** By the rules of the preview. Those it changes are built after it has answered, and are `awaited`. */
  nearDetail: NearDetails;
  /** How many of its patches are of a ref that no tile on the page has, with the first of those. */
  notHere?: { count: number; refs: string[] };
} & Changes;

export type Compared = Comparison & {
  status: 'compared';
  id: string;
  readVersion: string;
  /** What said which objects were meant (`selectionOf`). */
  selection: 'select' | 'refs' | 'asks';
  /** Whether `ok` could have been false. Without a `select` the objects cannot make it so for an edit of
   * rules: a rule changes what asks it, and that is what was meant. */
  canFail: boolean;
  /** By the rules of the proposal, which is known while it is previewed and once it is drawn. `lost`: the
   * layers that a near detail had before the preview and lacks by it; `ok` is false then. */
  nearDetail: NearDetails & { lost: Lack[] };
  /** What to do about that, and what cannot be told of rules for lanes. */
  note?: string;
};

const cannotFail =
  'ok says nothing here: a rule changes only what asks it, and without a select that is what was meant. Give a select (refs, classes) for a real check.';
const onlyNear =
  'ok says only that no near detail lost a layer: a rule changes only what asks it, and without a select that is what was meant. Give a select (refs, classes) to check the objects.';
const notPreviewed =
  'What near details lack by this is known only while it is previewed: preview it, and compare again once it is drawn.';
/** Lanes are drawn in near details alone, and those alone tell their streets. */
const ofLanes = (tiles: readonly HeldTile[]) =>
  `lanes are drawn, and so told, in near details alone: ${tiles.filter(({ streets }) => streets).length} of the ${tiles.length} zoom-14 tiles held have one. A street whose middle is in a tile without one is not counted, though an edit can redraw it where it crosses into a tile that has one`;
const setsLanes = (edit: Edit) =>
  'rules' in edit && edit.rules.some(({ rule }) => isLaneRule(rule));

/** The tools over a page. */
export function agentTools(host: ToolsHost) {
  /** The preview that was put last, what it lies over and what was put. `lacked`: the layers that each near
   * detail lacked by the rules below, of those that were built by them. */
  let shown:
    { id: string; under: Rules; put: Rules; lacked: ReadonlyMap<string, string[]> } | undefined;

  /** It is there until anything else is drawn: an edit of the rules ends it. */
  const preview = () => {
    const { sheets, patches } = host.inForce();
    if (shown && (sheets !== shown.put.sheets || patches !== shown.put.patches)) shown = undefined;
    return shown;
  };
  const none = patchSet([]);
  /** The rules and patches without the preview: what an edit is an edit of. */
  const base = (): Rules => {
    const { sheets, patches = none } = host.inForce();
    return preview()?.under ?? { sheets, patches };
  };
  const versionOf = ({ sheets, patches }: Rules) => rulingVersion(sheets, patches.files);
  const tallyOf = talliesOf();

  /** An edit against the rules as they are now. */
  function check(
    given: unknown,
    readVersion: unknown,
  ): { rejected: Rejected } | { proposal: Accepted; before: Rules; after: Rules } {
    const before = base(),
      now = versionOf(before);
    const invalid = (problems: Problem[]): { rejected: Rejected } => ({
      rejected: {
        ...{ status: 'rejected', reason: 'invalid' },
        readVersion: typeof readVersion === 'string' ? readVersion : null,
        message: problems
          .map(({ path, message }) => (path ? `${path}: ${message}` : message))
          .join('; '),
        problems,
      },
    });
    if (typeof readVersion !== 'string')
      return invalid(
        schemaProblem(`give the version that was read; it is ${now} now`, 'readVersion'),
      );
    if (readVersion !== now)
      return {
        rejected: {
          ...{ status: 'rejected', reason: 'stale', readVersion, now },
          message: `the rules were read at ${readVersion} and are at ${now} now: read them again`,
        },
      };
    const read =
      typeof given === 'object' && given !== null && 'patches' in given
        ? readPatches(given, before)
        : readSheetEdit(given, before);
    if ('problems' in read) return invalid(read.problems);
    const { edit, after } = read;
    const against = 'rules' in edit ? tryExamples(edit, after, host.held()) : [];
    if (against.length) return invalid(against);
    const id = `p-${hashText(JSON.stringify([readVersion, edit]))
      .toString(16)
      .padStart(8, '0')}`;
    return { proposal: { status: 'accepted', id, readVersion, edit }, before, after };
  }
  /** A proposal as `propose` gave it, or from JSON: checked again, since the rules may be others now. */
  const open = (proposal: unknown) => {
    const { edit, readVersion } = (proposal ?? {}) as Partial<Accepted>;
    return check(edit, readVersion);
  };

  return {
    /** The rules and patches without a preview, for whoever edits them (main.ts). Not JSON. */
    base,
    /** The id of the preview that is on, for the panel: `read` tells it too, at the cost of all rules. */
    previewed: () => preview()?.id,

    /** What there is to propose edits of, with its version, and the id of the preview over it. Of each
     * patch file it tells how many patches it has, and up to `most` of them. `file`: that file alone, by
     * its id, with all its patches; a file that is proposed takes the place of the one of its id, so this is
     * what to begin from. */
    read(most = SAMPLE, file?: string) {
      const now = base();
      const { files } = now.patches;
      if (file !== undefined && !files.some(({ header }) => header.id === file))
        throw new Error(
          `There is no patch file "${file}". ${files.length ? `The files are ${files.map(({ header }) => header.id).join(', ')}.` : 'No patch file is in force.'}`,
        );
      const { sheets, patches } = structuredClone({
        sheets: now.sheets,
        patches: files
          .filter(({ header }) => file === undefined || header.id === file)
          .map(({ header, patches }) => ({
            ...{ header, count: patches.length },
            patches: file === undefined ? patches.slice(0, most) : patches,
          })),
      });
      const { world, region } = sheets;
      return {
        readVersion: versionOf(now),
        sheets: { world, ...(region && { region }) },
        patches,
        preview: preview()?.id ?? null,
      };
    },

    /** The buildings, or for lanes the streets, that a rule wins on, by tile, with up to `most` of each: by
     * the rules in force, a preview included, also where a tile is still drawn by those before
     * (`rebuilding`). */
    where(rule: string, most = 3): Where {
      if (!ruleNames.includes(rule as Property))
        throw new Error(`There is no rule "${rule}". The rules are ${ruleNames.join(', ')}.`);
      const name = rule as Property,
        held = host.held();
      const { sheets, patches = none } = host.inForce();
      const { world, region } = sheets,
        now = { sheets, patches },
        version = versionOf(now),
        over = preview();
      const below = over ? versionOf(over.under) : version;
      const sum = (list: readonly number[]) => list.reduce((all, n) => all + n, 0);
      /** What a tile's buildings, or its streets, ask of the rule, and how one that it wins on is told. */
      const useIn = (
        one: Zoom14,
      ): { read: number; won: { scope: string; tell(): WonObject }[] } => {
        if (isLaneRule(name)) {
          const won = streetsBy(one, sheets).flatMap(({ street, by: { count, scope } }) => {
            const { ref, at, oneWay, rule } = street;
            const value =
              count === 'shared' && !oneWay
                ? 'one lane for both directions'
                : `${count === 'shared' ? 1 : count} ${oneWay ? 'one way' : 'a direction'}`;
            const told = { ref, class: streetClass(street), at, value, scope };
            return rule === name ? [{ scope, tell: () => told }] : [];
          });
          return { read: won.length, won };
        }
        const { read, won } = tallyOf(one, now, version, below).get(name) ?? { read: 0, won: [] };
        const frame = tileFrame(one.tile);
        const tell = ({ at, value, scope }: (typeof won)[number]) => {
          const pick = one.picks[at]!;
          return { ref: pick.ref, class: classOf(pick), at: middleOf(frame, pick), value, scope };
        };
        return { read, won: won.map((by) => ({ scope: by.scope, tell: () => tell(by) })) };
      };
      const all = withBuildings(held);
      const tiles = all.flatMap((one) => {
        const { read, won } = useIn(one);
        if (!read && !won.length) return [];
        const { drawn, rebuilding, failed } = one,
          scopes: Record<string, number> = {};
        for (const { scope } of won) scopes[scope] = (scopes[scope] ?? 0) + 1;
        return [
          {
            ...{ tile: tileKey(one.tile), drawn, rebuilding, ...(failed && { failed }) },
            ...{ won: won.length, read, scopes },
            sample: spread(won, most).map(({ tell }) => tell()),
          },
        ];
      });
      return {
        rule: name,
        // A copy: whoever changes the answer does not change the page's rules.
        settings: structuredClone({
          world: world[name] ?? null,
          ...(region && { region: { name: region.name, value: region.sheet[name] ?? null } }),
        }),
        readVersion: below,
        preview: over?.id ?? null,
        won: sum(tiles.map(({ won }) => won)),
        read: sum(tiles.map(({ read }) => read)),
        rebuilding: held.filter(({ rebuilding }) => rebuilding).length,
        failed: held.filter(({ failed }) => failed).length,
        nearDetail: nearDetailsOf(all),
        ...(isLaneRule(name) && { note: ofLanes(all) }),
        tiles,
        coarse: held
          .filter(
            ({ picks, uses }) =>
              !picks && uses?.rules.some((use) => use.rule === name && use.read > 0),
          )
          .map(({ tile, level }) => ({ tile: tileKey(tile), level })),
      };
    },

    /** Whether an edit can be taken, `{ scope, rules: [{ rule, value, examples }] }` or a patch file
     * (patches.ts), either with `select`. `readVersion`: what `read` gave. */
    propose(edit: unknown, readVersion: unknown): Accepted | Rejected {
      const checked = check(edit, readVersion);
      return 'rejected' in checked ? checked.rejected : checked.proposal;
    },

    /** Has the page drawn by a proposal, in the place of any other preview, and tells what that changes
     * of the buildings and streets in the zoom-14 tiles on the page. The tiles are built after it has answered. */
    preview(proposal: unknown): Previewed | Rejected {
      const checked = open(proposal);
      if ('rejected' in checked) return checked.rejected;
      const { before, after } = checked,
        { id, readVersion, edit } = checked.proposal;
      const tiles = withBuildings(host.held());
      const now = objectsBy(tiles, before);
      const found = differences(now, objectsBy(tiles, after));
      const here = new Set(now.map(({ ref }) => wholeRef(ref)));
      const last = preview();
      // Known before it is put: if the page fails at that, the preview can be dropped all the same.
      const lacked =
        last?.lacked ??
        new Map(
          tiles
            .filter(({ near }) => near && near.state !== 'awaited')
            .map((one) => [tileKey(one.tile), lackOf(one).flatMap(({ layers }) => layers)]),
        );
      shown = { id, under: before, put: after, lacked };
      try {
        host.put(after.sheets, after.patches, 'preview');
      } catch (error) {
        // Or it did not come so far, and what was there is there still.
        if (!preview()) shown = last;
        throw error;
      }
      const missing =
        'patches' in edit && edit.patches.map(({ ref }) => ref).filter((ref) => !here.has(ref));
      return {
        ...{ status: 'previewed', id, readVersion },
        looked: { objects: now.length, tiles: tiles.length },
        ...changesOf(found),
        sample: spread(found, SAMPLE),
        ...(setsLanes(edit) && { note: ofLanes(tiles) }),
        nearDetail: nearDetailsOf(withBuildings(host.held())),
        ...(missing && { notHere: { count: missing.length, refs: missing.slice(0, SAMPLE) } }),
      };
    },

    /** Whether a proposal changes anything on the page that it was not meant to (`selectionOf`). It
     * works that out by the facts and draws nothing. What it costs the near details shows only when they are
     * built: that it tells of the proposal that is previewed. */
    compare(proposal: unknown): Compared | Rejected {
      const checked = open(proposal);
      if ('rejected' in checked) return checked.rejected;
      const { before, after } = checked,
        { id, readVersion, edit } = checked.proposal;
      const tiles = withBuildings(host.held());
      const { by, isSelected } = selectionOf(edit);
      const over = preview(),
        lacked = over?.id === id ? over.lacked : undefined;
      /** Those built by the proposal of which it is known what they lacked before. */
      const known = lacked
        ? tiles.filter(
            ({ tile, near }) => near && near.state !== 'awaited' && lacked.has(tileKey(tile)),
          )
        : [];
      const lost = known.flatMap((one) => lackOf(one, lacked!.get(tileKey(one.tile))));
      const nearDetail = nearDetailsOf(tiles);
      const unsure = nearDetail.lacking.filter(({ tile }) => !lacked?.has(tile)).length;
      if (!lacked) {
        const awaited = nearDetail.built + nearDetail.awaited + nearDetail.lacking.length;
        Object.assign(nearDetail, { built: 0, awaited, lacking: [] });
        if (awaited) nearDetail.note = notPreviewed;
      } else if (unsure)
        nearDetail.note = [
          ...(nearDetail.note ? [nearDetail.note] : []),
          `Of ${unsure} of those that lack a layer it is not known whether they had it before the preview, and ok does not say it.`,
        ].join(' Also: ');
      const isByObjects = by !== 'asks';
      const notes = [
        ...(isByObjects ? [] : [known.length ? onlyNear : cannotFail]),
        ...(setsLanes(edit) ? [ofLanes(tiles)] : []),
      ];
      const objects = compareSets(objectsBy(tiles, before), objectsBy(tiles, after), isSelected);
      return {
        ...{ status: 'compared', id, readVersion, selection: by },
        canFail: isByObjects || known.length > 0,
        ...(notes.length && { note: notes.join(' Also: ') }),
        ...objects,
        ok: objects.ok && !lost.length,
        nearDetail: { ...nearDetail, lost },
      };
    },

    /** Has the page drawn by the rules and patches that a preview lies over. */
    drop() {
      const over = preview();
      const readVersion = versionOf(base());
      if (!over) return { dropped: false, readVersion };
      const { sheets, patches } = over.under;
      host.put(sheets, patches, 'drop');
      shown = undefined;
      return { dropped: true, id: over.id, readVersion };
    },
  };
}
