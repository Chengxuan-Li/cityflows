// Prototype (not for main): what an agent asks of the page's rules, and how it proposes others: where a
// rule wins, whether an edit can be taken, what it would change, and whether it changes anything that was
// not meant. All answers are plain JSON (`window.globe.tools`, bench/globe-tools.mjs). Nothing here
// changes the rules for good: a preview lies over them until it is dropped. No DOM, no three.js.
import { z } from 'zod';
import { hashText } from '../../src/geo/seed';
import { storeyM } from '../../src/render3d/roofs';
import { roofBy, type Pick as Picked } from './assemble';
import { tileFrame, tileKey, unitToLonLat, type TileFrame, type TileId } from './overture';
import { patchSet, readPatchFile, wallMaterials, type PatchFile, type PatchSet } from './patches';
import { askedBy, resolvedBy, wonBy, type Uses } from './rebuild';
import type { Level } from './select';
import {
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
  /** It does not show the rules and patches in force yet: record and buildings are of those before. */
  rebuilding: boolean;
  uses?: Uses;
  /** Its buildings; none of a coarse tile, which does not tell them. */
  picks?: readonly Picked[];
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
};
const ruleNames = Object.keys(settings) as Property[];

const refs = z.array(z.string().min(1));
const selectSchema = z
  .strictObject({ refs: refs.optional(), classes: refs.optional() })
  .refine(({ refs, classes }) => refs ?? classes, 'names neither refs nor classes');
/** The objects that a proposal is meant to change: those named, and those of a class
 * (`BuildingFacts.sub`; `yes` where the map says none). */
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
        /** Buildings on the page by their refs: those the rule has to win on in this scope, and those
         * it must not win on. */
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
   * on the page has, so that it could not be tried. */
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

const keyOf = ({ tile, ref }: Pick<StyledObject, 'tile' | 'ref'>) => `${tile} ${ref}`;
const rounded = (values: Values): Values =>
  Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      typeof value === 'number' ? Math.round(value * 100) / 100 : value,
    ]),
  );

/** Every object that is not the same in two sets of them, whatever their order. */
export function differences(
  before: readonly StyledObject[],
  after: readonly StyledObject[],
): Difference[] {
  const was = new Map(before.map((object) => [keyOf(object), object]));
  const found: Difference[] = [];
  const note = (a: StyledObject | undefined, b: StyledObject | undefined) => {
    const [from, to] = [a?.values, b?.values];
    const changed =
      from && to
        ? [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(
            (name) => from[name] !== to[name],
          )
        : ['there'];
    if (!changed.length) return;
    const { ref, tile, class: kind, at } = (b ?? a)!;
    found.push({
      ...{ ref, tile, class: kind, at, changed },
      ...{ before: from ? rounded(from) : null, after: to ? rounded(to) : null },
    });
  };
  for (const object of after) {
    const key = keyOf(object);
    note(was.get(key), object);
    was.delete(key);
  }
  for (const object of was.values()) note(object, undefined);
  return found;
}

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
  const selected = new Set([...before, ...after].filter(isSelected).map(keyOf));
  const all = new Map([...before, ...after].map((object) => [keyOf(object), object]));
  const found = differences(before, after);
  const outside = found.filter((one) => !selected.has(keyOf(one)));
  return {
    ok: !outside.length,
    looked: countOf([...all.values()]),
    selected: selected.size,
    inside: changesOf(found.filter((one) => selected.has(keyOf(one)))),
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
const objectsBy = (tiles: readonly Zoom14[], rules: Rules) =>
  eachBy(tiles, rules, (pick, resolved, scope, frame): StyledObject => ({
    ...{ ref: pick.ref, tile: tileKey(frame.tile), class: classOf(pick) },
    at: middleOf(frame, pick),
    values: valuesOf(pick, resolved, scope),
    asks: askedBy(pick, resolved.why, scope.sheet).map((rule) =>
      askName(rule, scope.from[rule] ?? 'world'),
    ),
  }));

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
  eachBy(tiles, after, ({ ref }, { why }) => {
    const won = wonBy(why).map((by) => askName(by.rule, by.scope));
    for (const name of new Set([ref, wholeRef(ref)]))
      wins.set(name, new Set([...(wins.get(name) ?? []), ...won]));
  });
  return rules.flatMap(({ rule, examples = {} }) =>
    (['match', 'noMatch'] as const).flatMap((code) =>
      (examples[code] ?? []).flatMap((ref): Problem[] => {
        const won = wins.get(ref);
        if (!won)
          return [
            {
              ...{ code: 'example-not-here', rule, ref },
              message: `${ref} is in no zoom-14 tile on the page, so ${rule} cannot be tried on it`,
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
 * buildings they name, and of rules the buildings that ask them in the scope that is edited, before or
 * after. */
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

/** A building that a rule wins on. */
export interface WonObject extends Pick<StyledObject, 'ref' | 'class' | 'at'> {
  /** What the rule gave, as a person reads it. */
  value: string;
  scope: string;
}

export interface Where {
  rule: Property;
  /** What the sheets in force set it to; null where one leaves it out. */
  settings: { world: Sheet[Property] | null; region?: { name: string; value: unknown } };
  readVersion: string;
  /** Buildings whose drawn value it gave, and those that asked it. */
  won: number;
  read: number;
  /** Tiles that are still drawn by the rules before the last edit. */
  rebuilding: number;
  /** The zoom-14 tiles whose buildings ask it. */
  tiles: {
    tile: string;
    drawn: boolean;
    rebuilding: boolean;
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
  /** Zoom-14 tiles that were asked, and the buildings in them. */
  looked: Count;
  sample: Difference[];
  /** Refs of its patches that no tile on the page has. */
  notHere?: string[];
} & Changes;

export type Compared = Comparison & {
  status: 'compared';
  id: string;
  readVersion: string;
  /** What said which objects were meant (`selectionOf`). */
  selection: 'select' | 'refs' | 'asks';
};

/** The tools over a page. */
export function agentTools(host: ToolsHost) {
  /** The preview that was put last, what it lies over and what was put. */
  let shown: { id: string; under: Rules; put: Rules } | undefined;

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

    /** What there is to propose edits of, with its version, and the id of the preview over it. */
    read() {
      const now = base();
      const { sheets, patches } = structuredClone({
        sheets: now.sheets,
        patches: now.patches.files.map(({ header, patches }) => ({ header, patches })),
      });
      const { world, region } = sheets;
      return {
        readVersion: versionOf(now),
        sheets: { world, ...(region && { region }) },
        patches,
        preview: preview()?.id ?? null,
      };
    },

    /** The buildings that a rule wins on, by tile: counted by the tiles' records (rebuild.ts `Uses`), with
     * up to `most` of each tile, by the reasons that its buildings hold. It tells what is drawn, a
     * preview included. */
    where(rule: string, most = 3): Where {
      if (!ruleNames.includes(rule as Property))
        throw new Error(`There is no rule "${rule}". The rules are ${ruleNames.join(', ')}.`);
      const name = rule as Property,
        held = host.held(),
        { world, region } = host.inForce().sheets;
      const usesIn = ({ uses }: HeldTile) =>
        uses?.rules.filter((use) => use.rule === name && use.read > 0) ?? [];
      const sum = (list: readonly number[]) => list.reduce((all, n) => all + n, 0);
      const tiles = withBuildings(held).flatMap((one) => {
        const uses = usesIn(one);
        if (!uses.length) return [];
        const frame = tileFrame(one.tile);
        const winners = one.picks.flatMap((pick) => {
          const by = wonBy(pick.why).find((won) => won.rule === name);
          return by ? [{ pick, by }] : [];
        });
        return [
          {
            ...{ tile: tileKey(one.tile), drawn: one.drawn, rebuilding: one.rebuilding },
            won: sum(uses.map(({ won }) => won)),
            read: sum(uses.map(({ read }) => read)),
            scopes: Object.fromEntries(
              uses.filter(({ won }) => won).map(({ scope, won }) => [scope, won]),
            ),
            sample: spread(winners, most).map(({ pick, by: { value, scope } }) => ({
              ...{ ref: pick.ref, class: classOf(pick), at: middleOf(frame, pick), value, scope },
            })),
          },
        ];
      });
      return {
        rule: name,
        settings: {
          world: world[name] ?? null,
          ...(region && { region: { name: region.name, value: region.sheet[name] ?? null } }),
        },
        readVersion: versionOf(base()),
        won: sum(tiles.map(({ won }) => won)),
        read: sum(tiles.map(({ read }) => read)),
        rebuilding: held.filter(({ rebuilding }) => rebuilding).length,
        tiles,
        coarse: held
          .filter((one) => !one.picks && usesIn(one).length)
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
     * of the buildings in the zoom-14 tiles on the page. The tiles are built after it has answered. */
    preview(proposal: unknown): Previewed | Rejected {
      const checked = open(proposal);
      if ('rejected' in checked) return checked.rejected;
      const { before, after } = checked,
        { id, readVersion, edit } = checked.proposal;
      const tiles = withBuildings(host.held());
      const now = objectsBy(tiles, before);
      const found = differences(now, objectsBy(tiles, after));
      const here = new Set(now.map(({ ref }) => wholeRef(ref)));
      host.put(after.sheets, after.patches, 'preview');
      shown = { id, under: before, put: after };
      return {
        ...{ status: 'previewed', id, readVersion },
        looked: { objects: now.length, tiles: tiles.length },
        ...changesOf(found),
        sample: spread(found, SAMPLE),
        ...('patches' in edit && {
          notHere: edit.patches.map(({ ref }) => ref).filter((ref) => !here.has(ref)),
        }),
      };
    },

    /** Whether a proposal changes any building on the page that it was not meant to (`selectionOf`). It
     * works everything out by the facts and draws nothing. */
    compare(proposal: unknown): Compared | Rejected {
      const checked = open(proposal);
      if ('rejected' in checked) return checked.rejected;
      const { before, after } = checked,
        { id, readVersion, edit } = checked.proposal;
      const tiles = withBuildings(host.held());
      const { by, isSelected } = selectionOf(edit);
      return {
        ...{ status: 'compared', id, readVersion, selection: by },
        ...compareSets(objectsBy(tiles, before), objectsBy(tiles, after), isSelected),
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
