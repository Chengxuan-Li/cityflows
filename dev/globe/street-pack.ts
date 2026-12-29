// Prototype (not for main): what a street pack is: the hosted half of the near detail of one zoom-14
// tile, a few files and a manifest, baked in node by the code that the page runs. A pack is a cache and
// never the source: the page builds a tile itself where there is none, or where it refuses the one there
// is. Here is the manifest, why a pack is refused, the hash of the outlines that its ground was cut round,
// and which edits it outlives. pack-source.ts fetches it. No DOM, no network.
import { z } from 'zod';
import type { Pick as Picked } from './assemble';
import type { HeightSource, Sources } from './bake';
import type { DetailOptions } from './detail';
import { isLaneRule, type LaneRule, type LaneStreet } from './lanes';
import { tileKey, type TileFrame, type TileId } from './overture';
import { changedBy, drawnBy } from './rebuild';
import type { Box, Region } from './seams';
import { lanesAt, sheetsAt, worldSheet, type Ruling, type Sheet, type Sheets } from './sheets';

// --- What it holds ---

/** The files of a pack, in the order they are fetched. `decor`: lamps, signs and signals. `summary`: what
 * the builders of buildings read, who have neither the imported city nor the compiled network. */
export const packFiles = [
  'streets',
  'ground',
  'summary',
  'rail',
  'bridges',
  'footbridges',
  'water',
  'trees',
  'greenery',
  'decor',
  'airport',
] as const;
export type PackFileName = (typeof packFiles)[number];

/** How the files are written. The versions are raised by hand when the bytes of one change: `linked` with
 * linked.ts, `summary` with what writes the summary. Places are whole steps: the tile's side by
 * 2^`tileBits`, and `heightStep` metres (linked.ts `Fineness`). */
export interface PackForm {
  linked: string;
  summary: string;
  tileBits: number;
  heightStep: number;
}
export const packForm: PackForm = {
  linked: '1',
  summary: '1',
  tileBits: 21,
  heightStep: 1 / 1024,
};

export interface FileRecord {
  /** Its name beside the manifest. */
  file: string;
  bytes: number;
  /** Of its bytes as they are served, in hex. */
  sha256: string;
  /** `linked`: its meshes as linked.ts has them. `packed`: as cache.ts `packTile` makes them. */
  form: 'linked' | 'packed';
  /** Where what is in this file came from. */
  sources: Sources;
  /** Pictures that are not in it, since node draws none (bake.ts `LayerRecord`). */
  pictures?: number;
}

/** What a tile is built by, beside its rules. A pack is of a whole tile: `quarter` has none. */
export interface PackOptions extends Pick<DetailOptions, 'cells' | 'landCover' | 'crowns'> {
  unit: 'tile' | 'quarter';
}

/** `manifest.json`, written last. What it holds beside this is left in it. */
export interface PackManifest {
  tile: string;
  release: string;
  /** stored.ts `generatorsOf('N')`. */
  versions: Record<string, string>;
  /** bake.ts `BAKER`. */
  baker: string;
  form: PackForm;
  /** `worldHash` of the world sheet that it was baked by. */
  world: string;
  heights: HeightSource;
  options: PackOptions & { unit: 'tile' };
  /** As `DetailStats` (detail.ts) has these. */
  counts: Record<string, number>;
  ok: boolean;
  errors: string[];
  lasting?: number;
  stages: Record<string, number>;
  /** The streets that a rule gave their lanes. */
  lanes: LaneStreet[];
  /** `outlinesHash` of the buildings that were read, those beside the tile too. */
  outlines: string;
  /** The ground that was read, and which of it (seams.ts): they say which buildings beside the tile count. */
  read: Box;
  region: Region;
  /** The refs of the buildings whose height, floors or roof a hosted part reads. */
  readsHeights: string[];
  /** Every file by its name, and null where the layer is empty and there is none. */
  layers: Record<Exclude<PackFileName, 'summary'>, FileRecord | null> & { summary: FileRecord };
}

/** Where a file of a tile's pack lies, from the base of all packs: the one place that says so, for who
 * writes packs and who fetches them. */
export const packPath = (tile: TileId, file = 'manifest.json') => `${tileKey(tile)}/${file}`;

/** The SHA-256 of bytes, in hex. */
export async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Names a world sheet: the SHA-256 of a text, the line `world sheet 1` and the sheet as JSON, the names in
 * it and in its rules sorted by their UTF-16 units, without what is undefined. The baker and the page both
 * take that of the code (`worldSheet`), not one that somebody edits on the page: whether a pack outlives an
 * edit is for `spoiledBy` to say, which takes the page's sheet for the one that the pack was baked by. */
export async function worldHash(sheet: Sheet = worldSheet) {
  const sorted = (_: string, value: unknown) =>
    value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value;
  return sha256(new TextEncoder().encode(`world sheet 1\n${JSON.stringify(sheet, sorted)}`));
}

// --- Whether it is the page's ---

/** Why a pack is refused:
 * `release`: it is of another release of the facts;
 * `version`: another version of the code that makes a tile, of the baker or of the form made it, or another
 * world sheet;
 * `option`: it was built by other options;
 * `heights`: its heights are from another source, or synthetic;
 * `lanes`: the page's sheets give one of its streets other lanes;
 * `outlines`: it was cut round other buildings;
 * `damaged`: a file is not what the manifest says, or cannot be read, or the manifest cannot be or tells of
 * an error that may not be there the next time. */
export type RefusalReason =
  'release' | 'version' | 'option' | 'heights' | 'lanes' | 'outlines' | 'damaged';
export interface Refusal {
  reason: RefusalReason;
  /** What differs, for whoever looks into it. */
  detail: string;
}

/** What the page would build a tile by. */
export interface PageBasis extends Pick<
  PackManifest,
  'release' | 'versions' | 'baker' | 'form' | 'world'
> {
  options: PackOptions;
  heights: HeightSource;
  /** Of these only the rules for lanes count, as they hold at the near detail. */
  sheets: Sheets;
}

const text = z.string().min(1);
const hash = z.string().regex(/^[\da-f]{64}$/);
const count = z.int().nonnegative();
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const numbers = z.record(z.string(), z.number());

/** What says whether the rest can be read at all: a pack of an older baker may be of another shape. */
const headSchema = z.looseObject({
  tile: text,
  release: text,
  versions: z.record(z.string(), z.string()),
  baker: text,
  form: z.looseObject({ linked: text, summary: text, tileBits: count, heightStep: z.number() }),
  world: z.unknown().optional(),
});
const optionsSchema = z.looseObject({
  options: z.record(z.string(), z.unknown()),
  heights: text,
});
const fileSchema = z.looseObject({
  // A name in the tile's folder, and no way out of it.
  file: z.string().regex(/^\w[\w.-]*$/),
  bytes: count,
  sha256: hash,
  form: z.enum(['linked', 'packed']),
  sources: z.looseObject({
    data: z.array(
      z.looseObject({
        name: text,
        of: z.string(),
        credit: text,
        licence: z.string().optional(),
        release: z.string().optional(),
      }),
    ),
    note: z.string(),
  }),
  pictures: count.optional(),
});
const layer = fileSchema.nullable();
const manifestSchema: z.ZodType<PackManifest> = headSchema.extend({
  world: hash,
  heights: z.enum(['mapterhorn', 'synthetic']),
  options: z.looseObject({
    unit: z.literal('tile'),
    cells: z.number(),
    landCover: z.boolean(),
    crowns: z.enum(['model', 'kit']),
  }),
  counts: numbers,
  ok: z.boolean(),
  errors: z.array(z.string()),
  lasting: count.optional(),
  stages: numbers,
  lanes: z.array(
    z.looseObject({
      ref: text,
      class: z.string(),
      at: z.tuple([z.number(), z.number()]),
      oneWay: z.boolean(),
      rule: z.custom<LaneRule>((rule) => typeof rule === 'string' && isLaneRule(rule)),
      lanes: count,
    }),
  ),
  outlines: hash,
  read: box,
  region: z.looseObject({ own: box, near: box, along: z.array(box), read: box }),
  readsHeights: z.array(text),
  layers: z.looseObject({
    ...{ streets: layer, ground: layer, summary: fileSchema, rail: layer, bridges: layer },
    ...{ footbridges: layer, water: layer, trees: layer, greenery: layer },
    ...{ decor: layer, airport: layer },
  }),
});

/** The first of some named values that two do not have alike. */
function firstOther(pack: object, page: object) {
  const [of, by] = [pack, page] as Record<string, unknown>[];
  const name = [...new Set([...Object.keys(by!), ...Object.keys(of!)])].find(
    (key) => of![key] !== by![key],
  );
  return name === undefined ? undefined : `${name}: ${differs(of![name], by![name])}`;
}
const differs = (pack: unknown, page: unknown) =>
  `the pack has ${String(pack)}, the page ${String(page)}`;

/** The first street that the sheets give other lanes than it was built with. */
function otherLanes(streets: readonly LaneStreet[], sheets: Sheets) {
  const own = sheetsAt(sheets, 'N');
  for (const street of streets) {
    const { lanes } = lanesAt(own, street);
    if (lanes !== street.lanes) return `${street.ref}: ${differs(street.lanes, lanes)}`;
  }
  return undefined;
}

type Read = { manifest: PackManifest; refusal?: never } | { manifest?: never; refusal: Refusal };
const refused = (reason: RefusalReason, detail: string): Read => ({ refusal: { reason, detail } });
const unread = ({ issues: [issue] }: z.ZodError) =>
  refused('damaged', `the manifest cannot be read: ${issue!.path.join('.')}: ${issue!.message}`);

/** Reads a manifest, and looks whether its pack is one that the page would have built: all but the outlines
 * and the files, which are not there yet. The reasons are looked for in the order of `RefusalReason`, as far as
 * the manifest can be read, and the first is told: one of an older baker, of another shape, is of another
 * version and not damaged. */
export function readManifest(content: string, tile: TileId, page: PageBasis): Read {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return refused('damaged', 'the manifest is not JSON');
  }
  const head = headSchema.safeParse(data);
  if (!head.success) return unread(head.error);
  const { release, versions, baker, form, world } = head.data;
  if (head.data.tile !== tileKey(tile))
    return refused('damaged', `the manifest is of ${head.data.tile}, not of ${tileKey(tile)}`);
  if (release !== page.release) return refused('release', differs(release, page.release));
  const other =
    firstOther({ ...versions, baker }, { ...page.versions, baker: page.baker }) ??
    firstOther(form, page.form) ??
    (world === page.world ? undefined : `world sheet: ${differs(world ?? 'none', page.world)}`);
  if (other) return refused('version', other);

  const built = optionsSchema.safeParse(data);
  if (!built.success) return unread(built.error);
  const { unit, cells, landCover, crowns } = page.options;
  const { options, heights } = built.data;
  const asked = { unit, cells, landCover, crowns };
  const option = firstOther(
    Object.fromEntries(Object.keys(asked).map((name) => [name, options[name]])),
    asked,
  );
  if (option) return refused('option', option);
  if (heights === 'synthetic' || heights !== page.heights)
    return refused('heights', differs(heights, page.heights));

  const whole = manifestSchema.safeParse(data);
  if (!whole.success) return unread(whole.error);
  const manifest = whole.data;
  const lanes = otherLanes(manifest.lanes, page.sheets);
  if (lanes) return refused('lanes', lanes);
  const { ok, errors, lasting = 0 } = manifest;
  if (!ok || errors.length !== lasting)
    return refused('damaged', `it was not built whole: ${errors.join('; ') || 'no reason given'}`);
  return { manifest };
}

// --- The outlines ---

/** One outer ring of a building and its holes. A building that has several outer rings, or that is told in
 * pieces, has as many of these. */
export interface Outline {
  /** As overture.ts `refOf`. A number after it (`#1`, assemble.ts) is not looked at. The ground does not depend
   * on it. It does say which roof a rule draws for an outline and which of them gets the building's parts:
   * where two tiles number one object's outlines differently, a hosted footbridge could end at another roof
   * with the hash the same. That is very rare, and left. */
  ref: string;
  /** The outer ring first, then the holes: x and y in turn, in whole world units (overture.ts `WORLD`), as the
   * tiles give them. */
  rings: readonly ArrayLike<number>[];
}

/** The ref of the object an outline is of: its outlines are numbered in the order they were joined in. */
const objectOf = (ref: string) => ref.replace(/#\d+$/, '');

/** A ring from its least corner on, by x and then by y, without a last corner that is the first again. Of
 * several such corners, that from which on the ring is least. */
function fromLeast(ring: ArrayLike<number>): number[] {
  const corners = Array.from(ring);
  if (!corners.every(Number.isInteger))
    throw new Error('an outline has a number that is not whole');
  const last = corners.length - 2;
  if (last > 0 && corners[0] === corners[last] && corners[1] === corners[last + 1])
    corners.length = last;
  const { length } = corners;
  const before = (a: number, b: number) => {
    for (let i = 0; i < length; i++) {
      const by = corners[(a + i) % length]! - corners[(b + i) % length]!;
      if (by) return by < 0;
    }
    return false;
  };
  let least = 0;
  for (let at = 2; at < length; at += 2) if (before(at, least)) least = at;
  return [...corners.slice(least), ...corners.slice(0, least)];
}

/** Names the buildings that a hosted ground is cut round: a SHA-256, the same for the same outlines whatever
 * the order of the tiles they came from. It is of a text: `outlines 1`, and a line for each outline, sorted
 * by their UTF-16 units. A line is the JSON of `[ref, outer ring, hole, ...]`, a ring that of its numbers
 * (`fromLeast`), the holes sorted as the lines are. The way round a ring is told counts. It throws for a
 * number that is not whole: places in metres have passed through functions that engines round differently. */
export async function outlinesHash(outlines: readonly Outline[]) {
  const lines = outlines.map(({ ref, rings }) => {
    const [outer = '[]', ...holes] = rings.map((ring) => JSON.stringify(fromLeast(ring)));
    return `[${[JSON.stringify(objectOf(ref)), outer, ...holes.sort()].join()}]`;
  });
  return sha256(new TextEncoder().encode(['outlines 1', ...lines.sort()].join('\n')));
}

// --- Edits ---

/** What every pack is baked by (bake.ts): the world's rules, no region's and no patch. Those of a pack that
 * `readManifest` took are the page's (`PackManifest.world`). */
export const packRuling: Ruling = { sheets: { world: worldSheet } };

/** Why a tile may not use its pack under some rules and patches: they give one of its streets other `lanes`,
 * or a building whose height a hosted part reads another height, floors or roof (`heights`). Undefined if
 * it may, as by every other edit. They are held against what the pack was baked by, not against the edit
 * before: an edit that is taken back gives the pack back.
 *
 * `buildings`: the tile's own and those beside it (`Beside`, near-rebuild.ts), as they are resolved from. One
 * that the pack names and that is not among them counts as changed. `now`: as `nearUses` takes it, with the
 * patches of `PatchSet.round`. */
export function spoiledBy(
  frame: TileFrame,
  { lanes, readsHeights }: Pick<PackManifest, 'lanes' | 'readsHeights'>,
  buildings: readonly Pick<Picked, 'ref' | 'box' | 'facts' | 'areaM2' | 'partFloors'>[],
  now: Ruling,
  baked: Ruling = packRuling,
): 'lanes' | 'heights' | undefined {
  if (otherLanes(lanes, now.sheets)) return 'lanes';
  const refs = new Set(readsHeights.map(objectOf));
  const read = buildings.filter(({ ref }) => refs.has(objectOf(ref)));
  if (new Set(read.map(({ ref }) => objectOf(ref))).size < refs.size) return 'heights';
  const [was, is] = [baked, { ...now, sheets: sheetsAt(now.sheets, 'N') }].map((ruling) =>
    drawnBy(frame, read, ruling),
  );
  return changedBy(was!, is!).length ? 'heights' : undefined;
}
